/* Tourplan-Connector für Claude (MCP über HTTP, ohne Sitzung).
   Claude bereinigt diktierte/getippte Adressen, dieser Server prüft sie optional und baut einen Link,
   der die Tour in der Tourplan-Web-App öffnet. Gesucht und sortiert wird dann in der App selbst
   (Straßenverzeichnis, Korrekturen, Optimierung mit echten Fahrzeiten). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { DurableObject } from 'cloudflare:workers';
import { STARTLISTE } from './startliste';

type Env = { APP_URL: string; SECRET?: string; STRASSEN?: string; LISTEN?: DurableObjectNamespace<Listen> };

/** Speicher pro Nutzer: ein Durable Object je Kennung, darin die Liste als Text. */
export class Listen extends DurableObject {
  async lesen(): Promise<string | null> { return (await this.ctx.storage.get<string>('liste')) ?? null; }
  async schreiben(t: string) { await this.ctx.storage.put('liste', t); }
}
const store = (env: Env, user: string) => env.LISTEN!.get(env.LISTEN!.idFromName(user));
/** Jeder Nutzer hat seine eigene Straßenliste: Connector-Adresse …/<geheim>/<kennung>/mcp (ohne Kennung = „standard“). */
type Ctx = { env: Env; user: string; list: Entry[] };
type Entry = { name: string; bez?: string; nr?: string };

const INSTRUCTIONS = `Tourplan hilft einem Paketzusteller in Deutschland, seine Zustelltour zu planen.
Ablauf: Der Nutzer diktiert oder tippt Adressen (oft mit Hörfehlern). Zerlege den Text selbst in einzelne Stopps:
- Jede Hausnummer ist ein eigener Stopp („Lindenweg 3 und 5“ = zwei Stopps).
- Paketzahl aus „Pakete“, „x“ oder einer Zahl nach Bindestrich („Hauptstraße 5 - 3“ = 3 Pakete).
- Paketgröße, wenn genannt, in groesse – je Paket ein Eintrag: Päckchen, S, M, L, XL, XXL, Schwer, Sperrgut
  („Lindenweg 3 zwei M und ein XL schwer“ = pakete 3, groesse ["M","M","XL","Schwer"]). Größen in der Vorschau mit anzeigen.
- Korrigiere offensichtliche Hörfehler bei Straßennamen; erfinde keine Adressen.
- Ort nur angeben, wenn genannt oder eindeutig.
Dann tour_link_erstellen aufrufen. Das Werkzeug prüft jede Adresse und meldet, was nicht gefunden wurde,
was nicht in der Straßenliste des Zustellers steht und was unsicher ist.
Zeig dem Nutzer IMMER zuerst diese Vorschau: kurze Liste der Stopps, Warnungen (⚠/✗) deutlich oben, mit Korrekturvorschlag.
Bei ✗ oder ⚠ frag nach, ob du korrigieren sollst, und erstelle dann einen neuen Link.
Den Link gibst du am Ende – er öffnet die App auf dem Handy; dort erscheint eine Vorschau mit allen Punkten auf der Karte,
erst danach wird die Route berechnet. Antworte auf Deutsch, kurz.
Straßenliste: Jeder Nutzer hat seine eigene Liste seines Zustellgebiets. Schickt der Nutzer seine Liste (Text oder Foto
eines Straßenverzeichnisses), schreib sie vollständig ab (Abkürzung „Str.“ ausschreiben, Bezirk und Hausnummernbereich mitnehmen)
und speichere sie mit strassenliste_speichern. strassenliste_anzeigen zeigt, was gespeichert ist.`;

const Stop = z.object({
  adresse: z.string().min(3).describe('Straße und Hausnummer, z. B. „Hauptstraße 5“ oder „Am Markt 3a“'),
  ort: z.string().optional().describe('Ort oder PLZ + Ort, nur wenn genannt oder eindeutig'),
  pakete: z.number().int().min(1).max(99).optional().describe('Anzahl Pakete, wenn genannt'),
  groesse: z.array(z.string()).max(60).optional().describe('Paketgrößen, wenn genannt – je Paket ein Eintrag: Päckchen, S, M, L, XL, XXL, Schwer, Sperrgut (z. B. ["M","M","XL","Schwer"])'),
});

/** Base64url wie in der App (UTF-8 → btoa). */
const b64url = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Größen zusammenfassen: ["M","M","XL"] → „2×M, XL“ (die App liest das in eckigen Klammern) */
const SIZES = ['Päckchen', 'S', 'M', 'L', 'XL', 'XXL', 'Sperrgut', 'Schwer'];
function sizeOf(t: string) {
  const x = t.toLowerCase();
  if (/sperr/.test(x)) return 'Sperrgut'; if (/schwer|heavy/.test(x)) return 'Schwer';
  if (/päckchen|packchen|kleinpaket|warenpost/.test(x)) return 'Päckchen';
  const m = x.replace(/paket|größe|grosse|dhl|connect/g, '').trim().match(/^(xxl|xl|xs|s|m|l)$/); return m ? (m[1] === 'xs' ? 'S' : m[1].toUpperCase()) : '';
}
const sizeText = (g?: string[]) => { const c: Record<string, number> = {}; (g || []).map(sizeOf).filter(Boolean).forEach(k => { c[k] = (c[k] || 0) + 1; }); const t = SIZES.filter(k => c[k]).map(k => (c[k] > 1 ? c[k] + '×' : '') + k).join(', '); return t ? ` [${t}]` : ''; };
const line = (s: z.infer<typeof Stop>) => [s.adresse.trim(), s.ort?.trim(), s.pakete ? `${s.pakete} Paket${s.pakete === 1 ? '' : 'e'}` : ''].filter(Boolean).join(', ') + sizeText(s.groesse);

async function photon(q: string, near?: string) {
  const r = await fetch(`https://photon.komoot.io/api/?limit=3&lang=de&q=${encodeURIComponent(near ? `${q}, ${near}` : q)}`, { headers: { 'User-Agent': 'Tourplan-MCP/1.0' } });
  if (!r.ok) throw new Error('Adresssuche nicht erreichbar (' + r.status + ')');
  const feats = ((await r.json()) as any).features || [];
  return [...new Set<string>(feats.filter((f: any) => f.properties.countrycode === 'DE').map((f: any) => {
    const p = f.properties, city = p.city || p.town || p.village || p.district || '';
    return [[p.street || p.name, p.housenumber].filter(Boolean).join(' '), [p.postcode, city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  }))];
}

const norm = (x: string) => x.toLowerCase().replace(/ß/g, 'ss').replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/str\.?\b/g, 'strasse').replace(/[^a-z0-9]/g, '');
function lev(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[b.length];
}
const streetOf = (a: string) => a.split(/[,\d]/)[0].trim();
/** Straßenliste des Zustellers (Umgebungsvariable STRASSEN, eine Straße pro Zeile oder mit Komma/Semikolon getrennt) */
/** Liste lesen: eine Straße pro Zeile, optional „Straße | Bezirk | Hausnummern“ (z. B. „Dorfstraße | 07 | 37 bis 91; 40 bis 90“). */
function parseList(text: string): Entry[] {
  return text.split(/\n+/).map(l => l.trim()).filter(Boolean).map(l => {
    const [name, bez, nr] = l.split('|').map(x => x.trim());
    return { name: name.replace(/(?<=[a-zäöüß])str\.$/, 'straße').replace(/([ -])Str\.$/, '$1Straße'), bez: bez || undefined, nr: nr || undefined };
  }).filter(e => e.name.length > 1);
}
const listText = (l: Entry[]) => l.map(e => [e.name, e.bez, e.nr].filter(Boolean).join(' | ')).join('\n');
async function loadList(env: Env, user: string): Promise<Entry[]> {
  const t = env.LISTEN ? await store(env, user).lesen() : null;
  if (t != null) return parseList(t);
  if (user === 'standard' && env.STRASSEN) return parseList(env.STRASSEN.replace(/;/g, '\n'));
  return user === 'standard' ? parseList(STARTLISTE) : [];
}
/** Passt die Hausnummer zu „1 bis 115; 2 bis 102“ (Bereiche gleicher Parität = eine Straßenseite)? */
function nrFits(spec: string, hn: string) {
  const n = parseInt(hn, 10); if (!n) return true;
  return spec.split(';').some(part => {
    const m = part.match(/(\d+)[a-z]?\s*(?:bis\s*(\d+))?/i); if (!m) return false;
    const a = +m[1], b = m[2] ? +m[2] : a;
    return n >= a && n <= b && (a === b || a % 2 !== b % 2 || n % 2 === a % 2);
  });
}
function listCheck(list: Entry[], adresse: string): { ok: boolean; vorschlag?: string; bezirk?: string } {
  if (!list.length) return { ok: true };
  const w = norm(streetOf(adresse)); if (!w) return { ok: true };
  const hits = list.filter(x => norm(x.name) === w);
  if (hits.length) {
    const hn = (adresse.match(/\d+/) || [''])[0];
    const fit = hits.length === 1 ? hits : hits.filter(x => !x.nr || nrFits(x.nr, hn));
    const bez = [...new Set((fit.length ? fit : hits).map(x => x.bez).filter(Boolean))];
    return { ok: true, bezirk: bez.length ? 'Bezirk ' + bez.join('/') : undefined };
  }
  let best = '', bd = 99;
  for (const x of list) { const d = lev(w, norm(x.name)); if (d < bd) { bd = d; best = x.name; } }
  return { ok: false, vorschlag: bd <= Math.max(2, Math.round(w.length * .35)) ? best : undefined };
}
type Check = { icon: string; text: string };
async function checkStops(list: Entry[], stopps: z.infer<typeof Stop>[], gegend?: string): Promise<{ checks: Check[]; skipped: boolean }> {
  const checks: Check[] = [];
  const geo = stopps.length <= 45;                          // Cloudflare Free: max. 50 Unteranfragen je Aufruf
  for (let i = 0; i < stopps.length; i += 3) {
    const part = await Promise.all(stopps.slice(i, i + 3).map(async (x): Promise<Check> => {
      const lc = listCheck(list, x.adresse), notes: string[] = [];
      if (lc.bezirk) notes.push(lc.bezirk);
      if (!lc.ok) notes.push(`nicht in deiner Straßenliste${lc.vorschlag ? ` – meintest du „${lc.vorschlag}“?` : ''}`);
      let icon = lc.ok ? '✓' : '⚠';
      if (geo) {
        try {
          const hits = await photon([x.adresse, x.ort].filter(Boolean).join(', '), x.ort ? undefined : gegend);
          const want = norm(streetOf(x.adresse));
          const same = hits.filter(h => norm(streetOf(h)) === want);
          if (!hits.length) { icon = '✗'; notes.push('nicht gefunden'); }
          else if (!same.length) { icon = icon === '✓' ? '⚠' : icon; notes.push(`Straße nicht gefunden – ähnlich: ${hits.slice(0, 2).join(' | ')}`); }
          else if (new Set(same.map(h => h.split(',').slice(1).join(',').trim())).size > 1 && !x.ort) notes.push(`gibt es in mehreren Orten: ${same.slice(0, 3).map(h => h.split(',').slice(1).join(',').trim()).join(', ')}`);
          else notes.push(same[0].split(',').slice(1).join(',').trim());
        } catch { notes.push('Prüfung nicht möglich'); }
      }
      return { icon, text: `${line(x)}${notes.length ? ' — ' + notes.join('; ') : ''}` };
    }));
    checks.push(...part);
  }
  return { checks, skipped: !geo };
}

function server({ env, user, list }: Ctx) {
  const s = new McpServer({ name: 'tourplan', version: '1.0.0' }, { instructions: INSTRUCTIONS });

  s.registerTool('tour_link_erstellen', {
    title: 'Tour-Link für die Tourplan-App erstellen',
    description: 'Baut aus den bereinigten Stopps einen Link, der die Tour in der Tourplan-App öffnet. Die App sucht die Adressen im Zustellgebiet und sortiert sie nach Fahrzeit (außer reihenfolge_beibehalten = true).',
    inputSchema: {
      stopps: z.array(Stop).min(1).max(300),
      reihenfolge_beibehalten: z.boolean().optional().describe('true = genau diese Reihenfolge fahren, nicht neu sortieren'),
      rundtour: z.boolean().optional().describe('true = am Ende zurück zum Depot; weglassen = Einstellung der App'),
      gegend: z.string().optional().describe('Ort oder PLZ des Zustellgebiets für die Prüfung, falls bei den Stopps kein Ort steht'),
    },
  }, async ({ stopps, reihenfolge_beibehalten, rundtour, gegend }) => {
    const data: Record<string, unknown> = { a: stopps.map(line) };
    if (reihenfolge_beibehalten) data.k = 1;
    if (typeof rundtour === 'boolean') data.r = rundtour;
    const url = `${env.APP_URL}#tour=${b64url(JSON.stringify(data))}`;
    const pk = stopps.reduce((a, x) => a + (x.pakete || 1), 0);
    const { checks, skipped } = await checkStops(list, stopps, gegend);
    const warn = checks.filter(c => c.icon !== '✓').length;
    const zeilen = checks.map((c, i) => `${c.icon} ${i + 1}. ${c.text}`).join('\n');
    const head = warn ? `ACHTUNG: ${warn} von ${stopps.length} Stopps prüfen (✗ = nicht gefunden, ⚠ = unsicher / nicht in der Straßenliste).` : `Alle ${stopps.length} Stopps gefunden.`;
    return { content: [{ type: 'text', text: `${head}\n${stopps.length} Stopps, ${pk} Pakete${reihenfolge_beibehalten ? ' (Reihenfolge bleibt)' : ' – die App sortiert nach Fahrzeit'}.${skipped ? '\n(Mehr als 45 Stopps: Adressen werden erst in der App geprüft.)' : ''}${list.length ? '' : '\n(Noch keine Straßenliste gespeichert – schick mir dein Straßenverzeichnis, dann prüfe ich künftig dagegen.)'}\n\n${zeilen}\n\nLink zum Öffnen auf dem Handy (zeigt zuerst eine Vorschau mit Karte):\n${url}` }] };
  });

  s.registerTool('adressen_pruefen', {
    title: 'Adressen prüfen',
    description: 'Sucht bis zu 25 Adressen in OpenStreetMap und zeigt die besten Treffer – um Hörfehler bei Straßennamen zu erkennen. Nicht nötig, wenn die Adressen eindeutig sind.',
    inputSchema: {
      adressen: z.array(z.string().min(3)).min(1).max(25).describe('z. B. „Hauptstraße 5, Wittingen“'),
      gegend: z.string().optional().describe('Ort oder PLZ des Zustellgebiets, falls in den Adressen kein Ort steht'),
    },
  }, async ({ adressen, gegend }) => {
    const out: string[] = [];
    for (let i = 0; i < adressen.length; i += 3) {                      // höchstens 3 gleichzeitig (Photon sperrt sonst)
      const part = await Promise.all(adressen.slice(i, i + 3).map(async a => {
        try { const hits = await photon(a, /,/.test(a) ? undefined : gegend); return `• ${a} → ${hits.length ? hits.join(' | ') : 'NICHT GEFUNDEN'}`; }
        catch (e: any) { return `• ${a} → Fehler: ${e.message}`; }
      }));
      out.push(...part);
    }
    return { content: [{ type: 'text', text: out.join('\n') }] };
  });
  s.registerTool('strassenliste_speichern', {
    title: 'Eigene Straßenliste speichern',
    description: 'Speichert die Straßenliste des Zustellgebiets für diesen Nutzer (nur für ihn). Eine Straße pro Zeile, optional „Straße | Bezirk | Hausnummern“.',
    inputSchema: {
      strassen: z.string().min(3).describe('Eine Straße pro Zeile, z. B. „Dorfstraße | 07 | 37 bis 91; 40 bis 90“ oder nur „Ahornweg“'),
      modus: z.enum(['ersetzen', 'ergaenzen', 'entfernen']).optional().describe('ersetzen (Standard) = ganze Liste neu; ergaenzen = hinzufügen; entfernen = diese Straßen löschen'),
    },
  }, async ({ strassen, modus }) => {
    if (!env.LISTEN) return { content: [{ type: 'text', text: 'Speicher nicht eingerichtet.' }], isError: true };
    const neu = parseList(strassen);
    let out = neu;
    if (modus === 'ergaenzen') out = [...list, ...neu.filter(n => !list.some(o => norm(o.name) === norm(n.name) && o.nr === n.nr))];
    if (modus === 'entfernen') out = list.filter(o => !neu.some(n => norm(n.name) === norm(o.name)));
    await store(env, user).schreiben(listText(out));
    return { content: [{ type: 'text', text: `Gespeichert: ${new Set(out.map(e => e.name)).size} Straßen (${out.length} Einträge) für „${user}“.` }] };
  });

  s.registerTool('strassenliste_anzeigen', {
    title: 'Eigene Straßenliste anzeigen',
    description: 'Zeigt die gespeicherte Straßenliste dieses Nutzers, optional gefiltert.',
    inputSchema: { suche: z.string().optional().describe('Nur Straßen, die diesen Text enthalten, oder eine Bezirksnummer') },
  }, async ({ suche }) => {
    if (!list.length) return { content: [{ type: 'text', text: 'Noch keine Straßenliste gespeichert.' }] };
    const q = suche ? norm(suche) : '';
    const rows = q ? list.filter(e => norm(e.name).includes(q) || e.bez === suche?.trim().padStart(2, '0')) : list;
    return { content: [{ type: 'text', text: `${new Set(list.map(e => e.name)).size} Straßen gespeichert${q ? `, ${rows.length} Treffer` : ''}:\n${listText(rows.slice(0, 400))}` }] };
  });
  return s;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const path = new URL(req.url).pathname;
    const base = env.SECRET ? `/${env.SECRET}` : '';
    const m = path.startsWith(base + '/') ? path.slice(base.length).match(/^(?:\/([a-z0-9][a-z0-9-]{1,39}))?\/mcp$/i) : null;
    if (!m) return new Response('Tourplan-Connector', { status: path === '/' ? 200 : 404 });
    const user = (m[1] || 'standard').toLowerCase();
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server({ env, user, list: await loadList(env, user) }).connect(transport);
    return transport.handleRequest(req);
  },
};

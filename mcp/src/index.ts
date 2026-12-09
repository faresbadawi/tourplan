/* Tourplan-Connector für Claude (MCP über HTTP, ohne Sitzung).
   Claude bereinigt diktierte/getippte Adressen, dieser Server prüft sie optional und baut einen Link,
   der die Tour in der Tourplan-Web-App öffnet. Gesucht und sortiert wird dann in der App selbst
   (Straßenverzeichnis, Korrekturen, Optimierung mit echten Fahrzeiten). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';

type Env = { APP_URL: string; SECRET?: string; STRASSEN?: string };

const INSTRUCTIONS = `Tourplan hilft einem Paketzusteller in Deutschland, seine Zustelltour zu planen.
Ablauf: Der Nutzer diktiert oder tippt Adressen (oft mit Hörfehlern). Zerlege den Text selbst in einzelne Stopps:
- Jede Hausnummer ist ein eigener Stopp („Lindenweg 3 und 5“ = zwei Stopps).
- Paketzahl aus „Pakete“, „Päckchen“, „x“ oder einer Zahl nach Bindestrich („Hauptstraße 5 - 3“ = 3 Pakete).
- Korrigiere offensichtliche Hörfehler bei Straßennamen; erfinde keine Adressen.
- Ort nur angeben, wenn genannt oder eindeutig.
Dann tour_link_erstellen aufrufen. Das Werkzeug prüft jede Adresse und meldet, was nicht gefunden wurde,
was nicht in der Straßenliste des Zustellers steht und was unsicher ist.
Zeig dem Nutzer IMMER zuerst diese Vorschau: kurze Liste der Stopps, Warnungen (⚠/✗) deutlich oben, mit Korrekturvorschlag.
Bei ✗ oder ⚠ frag nach, ob du korrigieren sollst, und erstelle dann einen neuen Link.
Den Link gibst du am Ende – er öffnet die App auf dem Handy; dort erscheint eine Vorschau mit allen Punkten auf der Karte,
erst danach wird die Route berechnet. Antworte auf Deutsch, kurz.`;

const Stop = z.object({
  adresse: z.string().min(3).describe('Straße und Hausnummer, z. B. „Hauptstraße 5“ oder „Am Markt 3a“'),
  ort: z.string().optional().describe('Ort oder PLZ + Ort, nur wenn genannt oder eindeutig'),
  pakete: z.number().int().min(1).max(99).optional().describe('Anzahl Pakete, wenn genannt'),
});

/** Base64url wie in der App (UTF-8 → btoa). */
const b64url = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const line = (s: z.infer<typeof Stop>) => [s.adresse.trim(), s.ort?.trim(), s.pakete ? `${s.pakete} Paket${s.pakete === 1 ? '' : 'e'}` : ''].filter(Boolean).join(', ');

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
const streetList = (env: Env) => (env.STRASSEN || '').split(/[\n;]+/).map(x => x.split(',')[0].trim()).filter(Boolean);
function listCheck(list: string[], adresse: string): { ok: boolean; vorschlag?: string } {
  if (!list.length) return { ok: true };
  const w = norm(streetOf(adresse)); if (!w) return { ok: true };
  if (list.some(x => norm(x) === w)) return { ok: true };
  let best = '', bd = 99;
  for (const x of list) { const d = lev(w, norm(x)); if (d < bd) { bd = d; best = x; } }
  return { ok: false, vorschlag: bd <= Math.max(2, Math.round(w.length * .35)) ? best : undefined };
}
type Check = { icon: string; text: string };
async function checkStops(env: Env, stopps: z.infer<typeof Stop>[], gegend?: string): Promise<{ checks: Check[]; skipped: boolean }> {
  const list = streetList(env), checks: Check[] = [];
  const geo = stopps.length <= 45;                          // Cloudflare Free: max. 50 Unteranfragen je Aufruf
  for (let i = 0; i < stopps.length; i += 3) {
    const part = await Promise.all(stopps.slice(i, i + 3).map(async (x): Promise<Check> => {
      const lc = listCheck(list, x.adresse), notes: string[] = [];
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

function server(env: Env) {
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
    const { checks, skipped } = await checkStops(env, stopps, gegend);
    const warn = checks.filter(c => c.icon !== '✓').length;
    const list = checks.map((c, i) => `${c.icon} ${i + 1}. ${c.text}`).join('\n');
    const head = warn ? `ACHTUNG: ${warn} von ${stopps.length} Stopps prüfen (✗ = nicht gefunden, ⚠ = unsicher / nicht in der Straßenliste).` : `Alle ${stopps.length} Stopps gefunden.`;
    return { content: [{ type: 'text', text: `${head}\n${stopps.length} Stopps, ${pk} Pakete${reihenfolge_beibehalten ? ' (Reihenfolge bleibt)' : ' – die App sortiert nach Fahrzeit'}.${skipped ? '\n(Mehr als 45 Stopps: Adressen werden erst in der App geprüft.)' : ''}${streetList(env).length ? '' : '\n(Keine Straßenliste hinterlegt – Abgleich mit deiner DHL-Liste passiert in der App.)'}\n\n${list}\n\nLink zum Öffnen auf dem Handy (zeigt zuerst eine Vorschau mit Karte):\n${url}` }] };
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
  return s;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const path = new URL(req.url).pathname;
    const want = env.SECRET ? `/${env.SECRET}/mcp` : '/mcp';
    if (path !== want) return new Response('Tourplan-Connector', { status: path === '/' ? 200 : 404 });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server(env).connect(transport);
    return transport.handleRequest(req);
  },
};

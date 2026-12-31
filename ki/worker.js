// Cloudflare Worker „tourplan-ki“: gemeinsame KI und Adresssuche für alle Nutzer der App, ohne eigenen Schlüssel.
// Rechnet mit Workers AI (Freikontingent 10.000 Neuronen am Tag). Kein allgemeiner KI-Zugang: die Aufgaben stehen fest hier drin.
//   POST /video  { frames: [JPEG-Daten-URL, …], names: [Straße, …] } → { total, rows, model }
//   POST /bilder { frames, names } → { total, images: [[Zeile, …], …], model }
//   POST /text   { text, names: [Straße, …] }                        → { stops, model }
//   POST /adresse { q, lat?, lon? } → { results } – TomTom, Schlüssel als Secret TOMTOM_KEY (Cloudflare → tourplan-ki → Settings → Variables and Secrets)
import { DurableObject } from 'cloudflare:workers';

const ORIGINS = ['https://faresbadawi.github.io', 'http://localhost:8931'];
// Neuronen je Token (Preisliste Workers AI): Eingabe, Ausgabe
const MODELS = {
  '@cf/google/gemma-4-26b-a4b-it': [0.0091, 0.0273],
};
const DAY = 9000;            // Neuronen am Tag für alle zusammen – bleibt unter dem Freikontingent, also nie Kosten
const PER_IP = 6000;         // Neuronen am Tag je Anschluss (mehrere lange Touren)
const RESERVE = 60;          // wird vor jeder Anfrage vorgemerkt, danach durch den echten Verbrauch ersetzt
const TT_DAY = 2000, TT_IP = 1000;      // TomTom-Suchen am Tag: alle zusammen / je Anschluss (frei waren zuletzt etwa 2.500)
const MAX_FRAMES = 6, MAX_BODY = 3e6;

const VIDEO = `Die Bilder stammen der Reihe nach aus einem Video vom Bildschirm eines DHL-Zustellgeräts (Scanner). Darauf wird langsam durch die Liste der Sendungen gescrollt; aufeinanderfolgende Bilder überlappen stark.
Jede Zeile der Liste ist GENAU EIN Paket: links eine große Stopp-Nummer, daneben fett „Straße Hausnummer, Name“, darunter die Sendungsart mit Größe (z. B. „Paket M“, „DHL Kleinpaket“, „DHL Connect L“, „Paket XL schwer“).
Aufgabe: Schreibe ALLE Paket-Zeilen der Liste in der Reihenfolge der Liste auf – jede Zeile genau einmal, auch wenn sie auf mehreren Bildern zu sehen ist.
- Dieselbe Adresse mehrmals untereinander = mehrere Pakete: jede Zeile einzeln aufführen (Name und Sendungsart helfen beim Unterscheiden).
- Ignoriere Hinweise wie zustellen, Merkkarte, Achtung, PRIO, Wunschtag, Filial-Routing, Einzelablage, Dialogpost (die Zeile selbst zählt aber als Paket).
- Ignoriere „Zum Standort fahren“ (Depot), Knöpfe und Kopfzeilen.
- n ist die große Stopp-Nummer ganz links. Ist sie nicht im Bild oder abgeschnitten, schreibe null – niemals selbst durchzählen und nicht mit der Hausnummer verwechseln.
- Halb abgeschnittene Zeilen nur, wenn die Adresse lesbar ist; nichts erfinden.
- Hausnummern mit Buchstaben genau übernehmen (1b, 3A → 3a). „Str.“ ausschreiben als „Straße“.
- Steht irgendwo eine Gesamtzahl wie „146 Paket“, gib sie als total an, sonst null.
Antworte nur mit JSON: {"total":Zahl oder null,"rows":[{"n":Stopp-Nummer oder null,"street":"…","number":"…","name":"nur erstes Wort des Namens","kind":"Sendungsart kurz"}]}`;
// Bildweise abschreiben; das Zusammensetzen macht die App (Reihenfolge + Mehrheit), das ist genauer als die KI zählen zu lassen
const IMAGES = `Du bekommst nacheinander einzelne Bilder vom Bildschirm eines Zustellgeräts mit einer Liste von Sendungen. Schreibe für JEDES Bild einzeln ab, welche Zeilen darauf zu sehen sind, von oben nach unten.
Aufbau einer Zeile: links bis zu zwei kleine Zahlen übereinander (oben und unten, können fehlen); rechts fett „Straße Hausnummer“, danach ein Komma und der Name; darunter die Sendungsart (z. B. Paket M, DHL Kleinpaket, Päckchen).
Regeln:
- Jede Zeile einzeln aufschreiben, auch wenn dieselbe Adresse mehrmals direkt untereinander steht.
- Zeilen, die auf mehreren Bildern vorkommen, bei jedem Bild wieder aufschreiben. Nichts zusammenfassen, nichts ergänzen, was auf dem Bild nicht steht.
- Zeilen weglassen, bei denen Straße oder Hausnummer abgeschnitten, vom Finger verdeckt oder doppelt verschwommen und nicht sicher lesbar sind.
- „Zum Standort fahren“ (Depot), Knöpfe und Kopfzeile weglassen. Hinweise (zustellen, Achtung, PRIO, Merkkarte, Filial-Routing) nicht aufschreiben.
- Sendungsart immer mit Größe genau abschreiben (Päckchen, Kleinpaket, S, M, L, XL, XXL). Steht bei der Zeile „schwer“, „Schwergut“, ein Gewicht über 20 kg oder „Sperrgut“, das hinten an die Sendungsart anhängen (z. B. „Paket L schwer“).
- Hausnummer genau mit Buchstaben (21a und 21d sind verschieden). „Str.“ als „Straße“ ausschreiben.
- total: die Zahl direkt vor dem Wort „Paket“ in der Kopfzeile (z. B. „82 Paket“), sonst null.
Jede Zeile als ein Text mit senkrechten Strichen: obere Zahl|untere Zahl|Straße|Hausnummer|Name|Sendungsart. Fehlt etwas, bleibt das Feld leer.
Antworte nur mit JSON, ein Eintrag in images je Bild, in der Reihenfolge der Bilder: {"total":Zahl oder null,"images":[["4|2|Musterstraße|32c|Marianne Schmidt|Paket L","…"],["…"]]}`;
const TEXT = `Du hilfst einem Paketzusteller in Deutschland. Er diktiert oder tippt Adressen; die Spracherkennung macht Fehler.
Zerlege den Text in einzelne Zustell-Adressen.
Regeln:
- Jede Hausnummer ist ein eigener Stopp („Lindenweg 3 und 5“ = zwei Stopps).
- Paketzahl: „Pakete“, „Päckchen“, „x“, oder eine Zahl nach einem Bindestrich hinter der Hausnummer („Hauptstraße 5 - 3“ oder gesprochen „Hauptstraße 5 minus 3“ = Hausnummer 5, 3 Pakete; niemals rechnen). Ohne Angabe: null.
- Straßennamen: nimm wenn möglich genau einen Namen aus der Liste (auch bei anders gehörtem, ähnlich klingendem Namen). Mit * markierte liegen außerhalb des Gebiets – nur wenn eindeutig gemeint.
- place: nur wenn der Ort genannt wurde oder die Straße nur in einem Ort der Liste vorkommt, sonst leer.
- Erfinde keine Adressen.
Antworte nur mit JSON: {"stops":[{"street":"…","number":"…","place":"…","packages":Zahl oder null}]}
Straßen im Gebiet: `;

/** Verbrauch des Tages, eine Instanz für alle */
export class Tag extends DurableObject {
  async take(ip) {
    const day = new Date().toISOString().slice(0, 10);          // Cloudflare zählt nach UTC-Tagen
    let s = await this.ctx.storage.get('s');
    if (!s || s.day !== day) s = { day, all: 0, ip: {} };
    const mine = s.ip[ip] || 0;
    if (s.all + RESERVE > DAY || mine + RESERVE > PER_IP) return false;
    s.all += RESERVE; s.ip[ip] = mine + RESERVE;
    await this.ctx.storage.put('s', s); return true;
  }
  /** Eine TomTom-Suche zählen; false = Tagesgrenze */
  async search(ip) {
    const day = new Date().toISOString().slice(0, 10);
    let t = await this.ctx.storage.get('t');
    if (!t || t.day !== day) t = { day, all: 0, ip: {} };
    if (t.all >= TT_DAY || (t.ip[ip] || 0) >= TT_IP) return false;
    t.all++; t.ip[ip] = (t.ip[ip] || 0) + 1;
    await this.ctx.storage.put('t', t); return true;
  }
  async settle(ip, used) {
    const s = await this.ctx.storage.get('s'); if (!s) return;
    const d = used - RESERVE; s.all = Math.max(0, s.all + d); s.ip[ip] = Math.max(0, (s.ip[ip] || 0) + d);
    await this.ctx.storage.put('s', s);
  }
}

const parse = t => { if (t && typeof t === 'object') return t; const s = String(t || ''); return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); };

/** Adresse bei TomTom suchen, nur Deutschland; zurück geht nur, was die App braucht */
async function adresse(b, key) {
  const u = new URL(`https://api.tomtom.com/search/2/geocode/${encodeURIComponent(b.q.trim())}.json`);
  for (const [k, v] of Object.entries({ key, countrySet: 'DE', language: 'de-DE', limit: '5' })) u.searchParams.set(k, v);
  if (Number.isFinite(b.lat) && Number.isFinite(b.lon)) { u.searchParams.set('lat', b.lat); u.searchParams.set('lon', b.lon); }
  const r = await fetch(u, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('TomTom ' + r.status);
  return ((await r.json()).results || []).filter(x => x.address && x.position).map(({ address: a, position: p }) => ({
    lat: p.lat, lon: p.lon, street: a.streetName || '', number: a.streetNumber || '', postcode: a.postalCode || '', city: a.municipality || '', part: a.municipalitySubdivision || '' }));
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '', okOrigin = ORIGINS.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': okOrigin ? origin : ORIGINS[0], 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
    const out = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    const no = (status, message, code) => out(status, { error: { message, code } });
    if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    if (!okOrigin) return no(403, 'Nur aus der App');
    if (req.method !== 'POST') return no(405, 'Nur POST');
    if (+(req.headers.get('Content-Length') || 0) > MAX_BODY) return no(413, 'Anfrage zu groß');
    let b; try { b = await req.json(); } catch { return no(400, 'Kein JSON'); }
    const path = new URL(req.url).pathname;
    if (path === '/adresse') {
      if (!b || typeof b.q !== 'string' || !b.q.trim() || b.q.length > 200) return no(400, 'Adresse fehlt oder zu lang');
      if (!env.TOMTOM_KEY) return no(503, 'TomTom ist nicht eingerichtet', 'aus');
      if (!await env.TAG.get(env.TAG.idFromName('alle')).search(req.headers.get('CF-Connecting-IP') || 'x')) return no(429, 'Tagesgrenze der Adresssuche erreicht', 'day');
      try { return out(200, { results: await adresse(b, env.TOMTOM_KEY.trim()) }); }
      catch (e) { console.log('TomTom-Fehler', String(e && e.message).slice(0, 100)); return no(502, 'TomTom antwortet gerade nicht'); }
    }
    const names = (Array.isArray(b.names) ? b.names : []).filter(x => typeof x === 'string').slice(0, 450).map(x => x.slice(0, 60)).join('; ');
    let messages;
    if (path === '/video' || path === '/bilder') {
      const f = b.frames;
      if (!Array.isArray(f) || !f.length || f.length > MAX_FRAMES || !f.every(x => typeof x === 'string' && x.startsWith('data:image/jpeg;base64,'))) return no(400, 'Bilder fehlen oder zu viele');
      messages = [{ role: 'user', content: [{ type: 'text', text: (path === '/video' ? VIDEO : IMAGES) + (names ? `\nSchreibe jede Straße so ab, wie sie im Bild steht. Bekannte Straßen, nur als Hilfe bei schlecht lesbaren Buchstaben: ${names}` : '') }, ...f.flatMap((url, i) => [...(path === '/bilder' ? [{ type: 'text', text: `Bild ${i + 1} von ${f.length}:` }] : []), { type: 'image_url', image_url: { url } }]), ...(path === '/bilder' ? [{ type: 'text', text: `Jetzt das JSON mit genau ${f.length} ${f.length > 1 ? 'Einträgen' : 'Eintrag'} in images: Bild 1${f.length > 1 ? ' bis Bild ' + f.length : ''}, jedes für sich, auch wenn sich Bilder stark ähneln.` }] : [])] }];
    } else if (path === '/text') {
      if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 4000) return no(400, 'Text fehlt oder zu lang');
      messages = [{ role: 'system', content: TEXT + (names || '(keine Liste)') }, { role: 'user', content: 'Text: ' + b.text }];
    } else return no(404, 'Unbekannt');

    const ip = req.headers.get('CF-Connecting-IP') || 'x', tag = env.TAG.get(env.TAG.idFromName('alle'));
    if (!await tag.take(ip)) return no(429, 'Tagesgrenze der gemeinsamen KI erreicht', 'day');
    let used = 0, last;
    try {
      for (const model of [...Object.keys(MODELS), Object.keys(MODELS)[0]]) {          // bei Fehler ein zweiter Versuch
        try {
          const r = await env.AI.run(model, { messages, temperature: 0, max_tokens: 4000, chat_template_kwargs: { enable_thinking: false } });
          const u = r.usage || {}, p = MODELS[model];
          used += u.neurons || (u.prompt_tokens || 3000) * p[0] + (u.completion_tokens || 1500) * p[1];
          const j = parse(r.response ?? r.choices?.[0]?.message?.content);
          if (path === '/bilder') { if (!Array.isArray(j.images)) throw new Error('Antwort ohne Bilder'); return out(200, { total: +j.total || null, images: j.images, model, usage: u }); }
          return out(200, path === '/video' ? { total: +j.total || null, rows: Array.isArray(j.rows) ? j.rows : [], model, usage: u } : { stops: Array.isArray(j.stops) ? j.stops : [], model, usage: u });
        } catch (e) { last = e; }
      }
      console.log('KI-Fehler', String(last && last.message).slice(0, 300));
      return /neuron|allocation|4006/i.test(String(last && last.message)) ? no(429, 'Tagesgrenze der gemeinsamen KI erreicht', 'day') : no(502, 'KI antwortet gerade nicht: ' + String(last && last.message).slice(0, 160));
    } finally { await tag.settle(ip, used); }
  },
};

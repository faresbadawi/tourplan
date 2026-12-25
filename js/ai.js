/* Optionale KI-Texterkennung: Groq (kostenloser Schlüssel „gsk_…“ von console.groq.com).
   Zerlegt diktierten Text in Adressen und gleicht Straßennamen mit dem eigenen Gebiet ab.
   (Jeder andere Schlüssel – Google Gemini, alte „AIza…“ oder neuere Formate – gilt als Gemini.) */
(function () {
  const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
  const GEMINI_MODELS = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
  const GROQ_VISION = ['qwen/qwen3.8-27b'];
  const good = {};
  const spent = {};                                  // Modell → Tageskontingent aufgebraucht (bis Mitternacht oder Neustart)
  const today = () => new Date().toDateString();
  const lists = {};
  /** Welche Modelle gibt es gerade? Anbieter schalten alte ab – deshalb beim Anbieter nachfragen, feste Namen nur als Ersatz.
      Jedes Gemini-Modell hat ein eigenes Kontingent: erst das genaue Flash, dann Flash-Lite, dann ältere. */
  async function models(key, vision) {
    const k = kind(key), id = k + String(key).trim();
    if (!lists[id]) lists[id] = (async () => {
      const r = await fetch(k === 'groq' ? 'https://api.groq.com/openai/v1/models' : 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
        { headers: k === 'groq' ? { 'Authorization': 'Bearer ' + String(key).trim() } : { 'x-goog-api-key': String(key).trim() }, signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error('Liste ' + r.status);
      const j = await r.json();
      return k === 'groq' ? (j.data || []).filter(m => m.active !== false).map(m => m.id)
        : (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace('models/', ''));
    })().catch(() => { delete lists[id]; return []; });
    const all = await lists[id];
    if (k === 'groq') {
      if (!vision) return [...new Set([...GROQ_MODELS.filter(m => !all.length || all.includes(m)), ...GROQ_MODELS])];
      return [...new Set([...all.filter(m => /^qwen\/qwen3\.[6-9]|vision|-vl\b|llama-4/i.test(m)).sort().reverse(), ...GROQ_VISION])];
    }
    const ver = m => +(m.match(/^gemini-([\d.]+)-/) || [])[1] || 0;
    const pick = re => all.filter(m => re.test(m)).sort((a, b) => ver(b) - ver(a));
    const flash = pick(/^gemini-[\d.]+-flash$/), lite = pick(/^gemini-[\d.]+-flash-lite$/);
    if (!flash.length && !lite.length) return GEMINI_MODELS;
    return [...new Set([...flash.slice(0, 1), ...lite.slice(0, 1), ...flash.slice(1, 3), ...lite.slice(1, 2)])];
  }
  /** Gemini-Fehler lesen: Tages- oder Minutengrenze? Steht nur in den Details, nicht in der Meldung */
  async function geminiError(r) {
    const body = await r.text().catch(() => ''); let m = 'Fehler ' + r.status;
    try { m = JSON.parse(body).error.message || m; } catch (_) {}
    const e = new Error(r.status === 429 ? 'KI-Kontingent erschöpft' : /api key/i.test(m) ? 'Gemini-Schlüssel ungültig' : m);
    e.status = r.status; e.key = /api key/i.test(m);
    e.model = !e.key && (r.status === 404 || (r.status === 400 && /model/i.test(m)));
    if (r.status === 429 || r.status >= 500) {
      const mm = body.match(/retry in\s*([\d.]+)s/i) || body.match(/"retryDelay":\s*"([\d.]+)s"/);
      e.wait = mm ? +mm[1] : 12; e.daily = r.status === 429 && (/per ?day/i.test(body) || /limit:\s*0\b/.test(m));
    }
    return e;
  }
  const kind = key => /^gsk_/i.test(String(key).trim()) ? 'groq' : 'gemini';   // Groq-Schlüssel beginnen mit gsk_, alles andere = Gemini

  async function groq(key, model, system, user, timeout) {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(timeout),
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    });
    if (!r.ok) {
      let m = 'Fehler ' + r.status; try { m = (await r.json()).error.message || m; } catch (_) {}
      const e = new Error(r.status === 401 ? 'Schlüssel ungültig' : r.status === 429 ? 'Kontingent kurz erschöpft – gleich nochmal' : m);
      e.model = r.status === 404 || (r.status === 400 && /model/i.test(m)); e.status = r.status; throw e;
    }
    const j = await r.json();
    return ((j.choices || [])[0] || {}).message?.content || '';
  }
  async function gemini(key, model, system, user, timeout) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': String(key).trim() }, signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: system + '\n\n' + user }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
    });
    if (!r.ok) throw await geminiError(r);
    const j = await r.json();
    return (((j.candidates || [])[0] || {}).content || { parts: [] }).parts.map(p => p.text || '').join('');
  }
  async function ask(key, system, user, timeout = 12000) {
    const k = kind(key), list = await models(key), fn = k === 'groq' ? groq : gemini;
    let last;
    for (const m of good[k] ? [good[k], ...list.filter(x => x !== good[k])] : list) {
      try { const t = await fn(key, m, system, user, timeout); good[k] = m; return t; }
      catch (e) { last = e; if (!e.model && e.status !== 429 && !(e.status >= 500)) throw e; }       // Modell weg oder Grenze erreicht → nächstes
    }
    throw last;
  }

  /* Gemeinsame KI der App (Cloudflare Worker, Ordner ki/): Standard, ohne Schlüssel */
  const SHARED = 'https://tourplan-ki.stretching-reminder-worker.workers.dev';
  async function shared(path, body, timeout) {
    let r;
    try { r = await fetch(SHARED + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) }); }
    catch (e) { throw new Error(e.name === 'TimeoutError' ? 'Die KI braucht gerade zu lange – nochmal versuchen' : 'Keine Verbindung zur KI – Internet prüfen'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(r.status === 429 ? 'Tagesgrenze der KI erreicht – morgen geht es wieder' : (j.error || {}).message || 'KI antwortet gerade nicht'); e.daily = r.status === 429; throw e; }
    return j;
  }
  /** Teil über die gemeinsame KI lesen; einmal wiederholen */
  async function sharedVision(frames, names) {
    for (let i = 0; ; i++) {
      try { const j = await shared('/video', { frames, names }, 60000); j.model = 'gemeinsame KI'; return j; }
      catch (e) { if (e.daily || i >= 1) throw e; await new Promise(r => setTimeout(r, 1500)); }
    }
  }

  /** Text → Adresszeilen „Straße Nr, Ort, N Pakete“ */
  async function parse(text, key, streets) {
    if (!key) { const seen = new Set(), n = []; for (const s of streets) { const x = `${s.n} (${s.p})${s.a ? '' : '*'}`; if (seen.has(x)) continue; seen.add(x); n.push(x); if (n.length >= 450) break; } return toLines((await shared('/text', { text, names: n }, 12000)).stops); }
    // eigenes Gebiet zuerst, Liste knapp halten (kostenlose Kontingente zählen Wörter)
    const seen = new Set(), names = [];
    for (const s of streets) { const k = s.n + '|' + s.p; if (seen.has(k)) continue; seen.add(k); names.push(`${s.n} (${s.p})${s.a ? '' : '*'}`); if (names.length >= 450) break; }
    const system = `Du hilfst einem Paketzusteller in Deutschland. Er diktiert oder tippt Adressen; die Spracherkennung macht Fehler.
Zerlege den Text in einzelne Zustell-Adressen.
Regeln:
- Jede Hausnummer ist ein eigener Stopp („Lindenweg 3 und 5“ = zwei Stopps).
- Paketzahl: „Pakete“, „Päckchen“, „x“, oder eine Zahl nach einem Bindestrich hinter der Hausnummer („Hauptstraße 5 - 3“ oder gesprochen „Hauptstraße 5 minus 3“ = Hausnummer 5, 3 Pakete; niemals rechnen). Ohne Angabe: null.
- Straßennamen: nimm wenn möglich genau einen Namen aus der Liste (auch bei anders gehörtem, ähnlich klingendem Namen). Mit * markierte liegen außerhalb des Gebiets – nur wenn eindeutig gemeint.
- place: nur wenn der Ort genannt wurde oder die Straße nur in einem Ort der Liste vorkommt, sonst leer.
- Erfinde keine Adressen.
Antworte nur mit JSON: {"stops":[{"street":"…","number":"…","place":"…","packages":Zahl oder null}]}
Straßen im Gebiet: ${names.join('; ') || '(keine Liste)'}`;
    const out = await ask(key, system, 'Text: ' + text);
    const j = JSON.parse(out.replace(/^```(json)?|```$/g, '').trim());
    return toLines(j.stops);
  }
  function toLines(stops) {
    return (stops || []).filter(s => s && s.street).map(s => {
      const pk = +s.packages > 0 ? +s.packages : 0;
      return [[s.street, s.number].filter(Boolean).join(' ').trim(), (s.place || '').trim(), pk ? `${pk} Paket${pk === 1 ? '' : 'e'}` : ''].filter(Boolean).join(', ');
    });
  }
  async function test(key) {
    await ask(key, 'Antworte nur mit JSON.', 'Gib {"ok":true} zurück.', 12000);
    return (kind(key) === 'groq' ? 'Groq · ' : 'Gemini · ') + good[kind(key)];
  }


  /* ---------- Video vom Zustellgerät: Bilder → alle Paket-Zeilen ---------- */
  const VIDEO_RULES = `Die Bilder stammen der Reihe nach aus einem Video vom Bildschirm eines DHL-Zustellgeräts (Scanner). Darauf wird langsam durch die Liste der Sendungen gescrollt; aufeinanderfolgende Bilder überlappen stark.
Jede Zeile der Liste ist GENAU EIN Paket: links eine große Stopp-Nummer, daneben fett „Straße Hausnummer, Name“, darunter die Sendungsart (z. B. „Paket M“, „DHL Kleinpaket“, „DHL Connect L“).
Aufgabe: Schreibe ALLE Paket-Zeilen der Liste in der Reihenfolge der Liste auf – jede Zeile genau einmal, auch wenn sie auf mehreren Bildern zu sehen ist.
- Dieselbe Adresse mehrmals untereinander = mehrere Pakete: jede Zeile einzeln aufführen (Name und Sendungsart helfen beim Unterscheiden).
- Ignoriere Hinweise wie zustellen, Merkkarte, Achtung, PRIO, Wunschtag, Filial-Routing, Einzelablage, Dialogpost (die Zeile selbst zählt aber als Paket).
- Ignoriere „Zum Standort fahren“ (Depot), Knöpfe und Kopfzeilen.
- n ist die große Stopp-Nummer ganz links. Ist sie nicht im Bild oder abgeschnitten, schreibe null – niemals selbst durchzählen und nicht mit der Hausnummer verwechseln.
- Halb abgeschnittene Zeilen nur, wenn die Adresse lesbar ist; nichts erfinden.
- Hausnummern mit Buchstaben genau übernehmen (1b, 3A → 3a). „Str.“ ausschreiben als „Straße“.
- Steht irgendwo eine Gesamtzahl wie „146 Paket“, gib sie als total an, sonst null.
Antworte nur mit JSON: {"total":Zahl oder null,"rows":[{"n":Stopp-Nummer oder null,"street":"…","number":"…","name":"nur erstes Wort des Namens","kind":"Sendungsart kurz"}]}`;

  const norm = t => String(t || '').toLowerCase().replace(/ß/g, 'ss').replace(/str\.?\b/g, 'strasse').replace(/[^a-z0-9äöü]/g, '');
  const rowKey = r => [r.n || '', norm(r.number), norm(r.street).slice(0, 8), norm(r.name).slice(0, 4), norm(r.kind).replace(/paket|dhl/g, '')].join('|');
  const coreKey = r => [r.n || '', norm(r.number), norm(r.street).slice(0, 8)].join('|');

  /** Zwei überlappende Teillisten zusammenfügen (Ende von a ≈ Anfang von b).
      Verträgt einzelne falsch gelesene oder ausgelassene Zeilen am Rand: gesucht wird die beste Zuordnung, nicht die exakte. */
  function mergeRows(a, b) {
    if (!a.length) return b.slice(); if (!b.length) return a.slice();
    const off = Math.max(0, a.length - 60), A = a.slice(off), n = A.length, m = Math.min(b.length, 60);
    const same = (x, y) => {
      if (norm(x.number) !== norm(y.number) || norm(x.street).slice(0, 6) !== norm(y.street).slice(0, 6)) return -4;
      const p = norm(x.name).slice(0, 5), q = norm(y.name).slice(0, 5); let d = Math.abs(p.length - q.length); for (let i = 0; i < Math.min(p.length, q.length); i++) d += p[i] !== q[i];
      return p && q && d > 1 ? -1 : 3;                                          // gleiche Adresse, anderer Name = meist ein weiteres Paket
    };
    const GAP = -1.5, D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1)), W = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
    for (let y = 1; y <= m; y++) { D[0][y] = y * GAP; W[0][y] = 2; }              // Anfang von a darf frei übrig bleiben (Spalte 0 = 0)
    for (let x = 1; x <= n; x++) for (let y = 1; y <= m; y++) {
      const d = D[x - 1][y - 1] + same(A[x - 1], b[y - 1]), u = D[x - 1][y] + GAP, l = D[x][y - 1] + GAP;
      D[x][y] = Math.max(d, u, l); W[x][y] = D[x][y] === d ? 1 : D[x][y] === u ? 3 : 2;
    }
    let y = 0; for (let k = 1; k <= m; k++) if (D[n][k] > D[n][y]) y = k;         // Rest von b darf frei übrig bleiben
    if (!y) return a.concat(b);
    let x = n; const mid = [], rest = b.slice(y);
    while (y > 0) {
      if (x > 0 && W[x][y] === 1) { x--; y--; mid.push(A[x]); if (same(A[x], b[y]) < 0) mid.splice(mid.length - 1, 0, b[y]); }
      else if (x > 0 && W[x][y] === 3) mid.push(A[--x]);
      else mid.push(b[--y]);
    }
    return a.slice(0, off + x).concat(mid.reverse(), rest);
  }
  /** Teillisten verbinden – auch wenn ein Teil später nachgefilmt wurde. Die Stopp-Nummer sagt, welche Zeilen zusammengehören:
      Steht ein Stopp in beiden Teilen, zählt die größere Paketzahl. Ohne Stopp-Nummern: nur Überlappung am Rand. */
  function join(a, b) {
    if (!a.length) return b.slice(); if (!b.length) return a.slice();
    const many = L => L.filter(r => +r.n > 0).length >= L.length * .8;
    if (!many(a) || !many(b)) return mergeRows(a, b);
    const key = r => +r.n > 0 ? +r.n + '|' + norm(r.number) : '|' + norm(r.number) + '|' + norm(r.street).slice(0, 8);
    const group = L => { const m = new Map(); L.forEach(r => { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }); return m; };
    const A = group(a), B = group(b), lastA = key(a[a.length - 1]), firstB = key(b[0]);
    const out = [...A].map(([k, rows]) => {
      const o = B.get(k); if (!o) return rows;
      let res = o.length > rows.length ? o : rows;
      if (k === lastA && k === firstB) {          // Stopp genau an der Schnittstelle: beide Hälften zusammenzählen, Gleiches nur einmal
        const left = o.slice(); rows.forEach(r => { const i = left.findIndex(x => rowKey(x) === rowKey(r)); if (i >= 0) left.splice(i, 1); });
        if (rows.length + left.length > res.length && left.length < o.length) res = rows.concat(left);
      }
      return res;
    });
    B.forEach((rows, k) => {
      if (A.has(k)) return;
      const n = +rows[0].n || Infinity; let i = out.length;
      while (i > 0 && (+out[i - 1][0].n || 0) > n) i--;
      out.splice(i, 0, rows);
    });
    return out.flat();
  }
  /** Lücken in den Stopp-Nummern, z. B. „12, 23–27“ */
  function gaps(rows) {
    const s = new Set(rows.map(r => +r.n).filter(n => n > 0 && n < 1000)); if (s.size < 5 || rows.filter(r => +r.n > 0).length < rows.length * .8) return '';
    const max = Math.max(...s), out = [];
    for (let i = 1; i <= max; i++) if (!s.has(i)) { let j = i; while (j < max && !s.has(j + 1)) j++; out.push(i === j ? `${i}` : `${i}–${j}`); i = j; }
    return out.length > 8 ? '' : out.join(', ');
  }
  const parseJson = out => JSON.parse(String(out).replace(/^[\s\S]*?(\{)/, '$1').replace(/\}[^}]*$/, '}'));

  async function geminiVision(key, model, prompt, frames, timeout) {
    const parts = [{ text: prompt }];
    frames.forEach((f, i) => { parts.push({ text: `Bild ${i + 1}` }); parts.push({ inline_data: { mime_type: 'image/jpeg', data: f.split(',')[1] } }); });
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': String(key).trim() }, signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 32000 } }),
    });
    if (!r.ok) throw await geminiError(r);
    const j = await r.json();
    return (((j.candidates || [])[0] || {}).content || { parts: [] }).parts.map(p => p.text || '').join('');
  }
  async function groqVision(key, model, prompt, frames, timeout) {
    const content = [{ type: 'text', text: prompt }];
    frames.forEach(f => content.push({ type: 'image_url', image_url: { url: f } }));
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(timeout),
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0, max_completion_tokens: 3000, ...(/^qwen/.test(model) ? { reasoning_effort: 'none' } : {}), response_format: { type: 'json_object' }, messages: [{ role: 'user', content }] }),
    });
    if (!r.ok) {
      let m = 'Fehler ' + r.status; try { m = (await r.json()).error.message || m; } catch (_) {}
      const e = new Error(r.status === 401 ? 'Groq-Schlüssel ungültig' : r.status === 429 ? 'Groq-Kontingent erschöpft' : r.status === 413 ? 'Bilder zu groß für Groq' : 'Groq: ' + m);
      e.model = r.status === 404 || (r.status === 400 && /model|content must be a string/i.test(m)); e.status = r.status; e.key = r.status === 401;
      if (r.status === 429 || r.status >= 500) {                                  // Groq sagt, wie lange man warten soll
        const ra = +r.headers.get('retry-after'), mm = m.match(/try again in\s*(?:(\d+)m)?\s*([\d.]+)s/i);
        e.wait = ra > 0 ? ra : mm ? (+(mm[1] || 0)) * 60 + +mm[2] : 12;
        e.daily = /per day|\bRPD\b|\bTPD\b/i.test(m);
      }
      throw e;
    }
    const j = await r.json();
    return ((j.choices || [])[0] || {}).message?.content || '';
  }
  async function visionAsk(key, prompt, frames, timeout, onWait) {
    const k = kind(key), list = await models(key, true), fn = k === 'groq' ? groqVision : geminiVision, gk = k + 'V';
    let last, daily = 0;
    for (const m of good[gk] ? [good[gk], ...list.filter(x => x !== good[gk])] : list) {
      if (spent[m] === today()) { daily++; continue; }
      let bad = 0;
      for (let attempt = 0; attempt < 8; attempt++) {
        try { const out = parseJson(await fn(key, m, prompt, frames, timeout)); good[gk] = m; out.model = m; return out; }
        catch (e) {
          last = e;
          if (e.key || /zu groß/.test(e.message)) throw e;
          if (e.model) break;                                                    // Modell gibt es nicht (mehr) → nächstes
          if (e.daily) { spent[m] = today(); daily++; if (good[gk] === m) delete good[gk]; break; }      // Tagesgrenze → nächstes Modell
          if (e.wait && (e.status === 429 ? attempt < 6 : ++bad < 3)) {          // Minutengrenze: abwarten und weiter
            const sec = Math.min(65, Math.ceil(e.wait) + 1);
            onWait && onWait(sec);
            await new Promise(r => setTimeout(r, sec * 1000));
            continue;
          }
          if (e.wait || ++bad >= 2) break;                                       // überlastet oder unlesbar → nächstes Modell
          await new Promise(r => setTimeout(r, 1500));
        }
      }
    }
    if (daily && (!last || last.daily || last.model)) throw new Error('Tagesgrenze der kostenlosen KI erreicht – morgen geht es wieder');
    if (last instanceof SyntaxError) throw new Error('KI-Antwort unlesbar – nochmal versuchen');
    if (last && last.model) throw new Error(k === 'groq' ? 'Groq kann gerade keine Bilder lesen – bitte Gemini-Schlüssel eintragen' : 'Kein passendes KI-Modell gefunden');
    throw last && /Failed to fetch|network|timed? ?out|aborted/i.test(last.message) ? new Error('Keine Verbindung zur KI – Internet prüfen') : last;
  }

  /** frames: JPEG-Daten-URLs in Video-Reihenfolge → { total, rows }. Zuerst die gemeinsame KI, ein eigener Schlüssel ist nur Ersatz */
  async function video(frames, key, streets, onStep) {
    try { return await readAll(frames, '', streets, onStep); }
    catch (e) { if (!key) throw e; return readAll(frames, key, streets, onStep); }
  }
  async function readAll(frames, key, streets, onStep) {
    const own = !!key, groq = own && kind(key) === 'groq';
    // Groq (kostenlos): wenige Wörter pro Minute → Straßenliste weglassen (die App gleicht danach selbst ab), höchstens 40 Bilder
    if (groq && frames.length > 40) { const st = frames.length / 40; frames = Array.from({ length: 40 }, (_, i) => frames[Math.floor(i * st)]); }
    const seen = new Set(), names = [];
    if (!groq) for (const s of streets || []) { if (seen.has(s.n)) continue; seen.add(s.n); names.push(s.n); if (names.length >= 500) break; }
    const prompt = VIDEO_RULES + (names.length ? `\nWichtig: Schreibe jede Straße so ab, wie sie im Bild steht. Diese Liste bekannter Straßen dient nur als Hilfe bei schlecht lesbaren Buchstaben. Steht im Bild eine andere Straße, bleibt es bei der aus dem Bild: ${names.join('; ')}` : '');
    const size = groq ? 3 : own ? 32 : 5, overlap = own && !groq ? 2 : 0;          // Groq: höchstens 3 Bilder je Anfrage; die Bilder selbst überlappen schon
    const chunks = [];
    for (let i = 0; i < frames.length; i += size - overlap) { chunks.push(frames.slice(i, i + size)); if (i + size >= frames.length) break; }
    const res = new Array(chunks.length); let done = 0, next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const i = next++;
        res[i] = !own ? await sharedVision(chunks[i], names) : await visionAsk(key, prompt, chunks[i], 150000, sec => onStep && onStep(done, chunks.length, `KI ist kurz ausgelastet, weiter in ${sec} s …`));
        onStep && onStep(++done, chunks.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(groq ? 1 : 3, chunks.length) }, worker));     // Groq nacheinander
    let rows = [], total = null; const model = (res.find(r => r && r.model) || {}).model || '';
    for (const r of res) {
      const rs = (r.rows || []).filter(x => x && x.street && x.number != null).map(x => {
        const m = String(x.number).trim().match(/^\d+(?:\s?[a-z](?![a-zäöüß]))?(?:\s?[-\/]\s?\d+(?:\s?[a-z](?![a-zäöüß]))?)?/i);      // „11, Beck“ → 11
        return { ...x, number: m ? m[0].replace(/\s+/g, '') : '' };
      }).filter(x => x.number);
      rows = join(rows, rs);
      if (+r.total > 0) total = Math.max(total || 0, +r.total);
    }
    return { total, rows, model };
  }

  window.AI = { parse, test, video, join, gaps, _merge: mergeRows };
})();

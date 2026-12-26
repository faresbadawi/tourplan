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
  /** Fehlt in der Antwort ein Bild, werden die Bilder in zwei Hälften nochmal gelesen */
  async function sharedVision(frames, names) {
    const j = await sharedOnce(frames, names);
    if (j.images.length === frames.length || frames.length < 2) return j;
    const h = Math.ceil(frames.length / 2), [x, y] = await Promise.all([sharedOnce(frames.slice(0, h), names), sharedOnce(frames.slice(h), names)]);
    return { ...x, total: x.total || y.total || j.total, images: x.images.concat(y.images) };
  }
  async function sharedOnce(frames, names) {
    for (let i = 0; ; i++) {
      try { const j = await shared('/bilder', { frames, names }, 60000); j.model = 'gemeinsame KI'; return j; }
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
  /* Zeilen: { a, b: die zwei kleinen Zahlen links (a fängt mitten in der Liste neu an – kein Schlüssel!), street, number, name, kind, votes } */
  const near = (p, q) => {                                                         // höchstens wenige Buchstaben verschieden
    if (p === q) return true; if (!p || !q) return false;
    if (p.slice(0, 5) === q.slice(0, 5) && Math.abs(p.length - q.length) <= 2) return true;
    if (Math.abs(p.length - q.length) > 1) return false;
    let d = 0; for (let i = 0; i < Math.max(p.length, q.length); i++) d += p[i] !== q[i]; return d <= 2;
  };
  const nm = r => norm(r.name).slice(0, 6), pos = r => r.a && r.b ? r.a + '/' + r.b : '';
  const nameFits = (x, y) => { const p = nm(x), q = nm(y); if (!p || !q) return 0; const l = Math.min(p.length, q.length); let d = 0; for (let i = 0; i < l; i++) d += p[i] !== q[i]; return d <= 1 ? 1 : -1; };
  /** Ist es dieselbe Zeile? > 0 = ja */
  function same(x, y) {
    const num = norm(x.number) === norm(y.number), str = near(norm(x.street), norm(y.street)), f = nameFits(x, y), P = pos(x), Q = pos(y);
    if (num && str) { if (f < 0) return -2; return 3 + f + (P && P === Q ? 1 : 0) - (x.kind && y.kind && norm(x.kind) !== norm(y.kind) ? 1 : 0) - (!x.mid !== !y.mid ? .1 : 0); }      // bei Gleichstand sichere Zeile zu sicherer Zeile
    return f > 0 && P && P === Q && (num || str) ? 1.5 : -4;                       // Straße oder Nummer verlesen, Rest passt
  }
  const vote = (x, y) => { const v = { ...(x.votes || { [x.street + '|' + x.number]: 1 }) }; for (const [k, c] of Object.entries(y.votes || { [y.street + '|' + y.number]: 1 })) v[k] = (v[k] || 0) + c; return { ...x, a: x.a || y.a, b: x.b || y.b, mid: (x.mid || 0) + (y.mid || 0), name: (y.name || '').length > (x.name || '').length ? y.name : x.name, votes: v }; };
  /** Beste Zuordnung von b am Ende von a. b darf hinten überstehen (weiter gescrollt) oder ganz in a liegen (kurz zurück). */
  function align(a, b) {
    const off = Math.max(0, a.length - 60), A = a.slice(off), n = A.length, m = b.length, GAP = -1.5, gb = r => r.mid === 0 ? -.05 : GAP;      // unsichere Randzeile darf leicht übersprungen werden
    const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1)), W = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
    for (let y = 1; y <= m; y++) { D[0][y] = D[0][y - 1] + gb(b[y - 1]); W[0][y] = 2; }
    for (let x = 1; x <= n; x++) for (let y = 1; y <= m; y++) {
      const d = D[x - 1][y - 1] + same(A[x - 1], b[y - 1]), u = D[x - 1][y] + GAP, l = D[x][y - 1] + gb(b[y - 1]);
      D[x][y] = Math.max(d, u, l); W[x][y] = D[x][y] === d ? 1 : D[x][y] === u ? 3 : 2;
    }
    let ex = n, ey = 0; for (let y = 1; y <= m; y++) if (D[n][y] > D[ex][ey]) ey = y;
    for (let x = 1; x < n; x++) if (D[x][m] > D[ex][ey]) { ex = x; ey = m; }
    let x = ex, y = ey, hits = 0; const mid = [];
    while (y > 0) {
      if (x > 0 && W[x][y] === 1) { x--; y--; if (same(A[x], b[y]) > 0) { mid.push(vote(A[x], b[y])); hits++; } else mid.push(b[y], A[x]); }
      else if (x > 0 && W[x][y] === 3) mid.push(A[--x]);
      else mid.push(b[--y]);
    }
    return { hits, rows: a.slice(0, off + x).concat(mid.reverse(), A.slice(ex), b.slice(ey)) };
  }
  function mergeRows(a, b) { if (!a.length) return b.slice(); if (!b.length) return a.slice(); return align(a, b).rows; }
  /** Teillisten verbinden. Schließen sie nicht aneinander an (später nachgefilmt), wird über Adresse + Name abgeglichen und an der passenden Stelle eingefügt. */
  function join(a, b) {
    if (!a.length) return b.slice(); if (!b.length) return a.slice();
    const r = align(a, b), used = new Set(), at = b.map(y => { const i = a.findIndex((x, i) => !used.has(i) && same(x, y) > 0); if (i >= 0) used.add(i); return i; });
    if (r.hits >= used.size) return r.rows;
    const out = a.map((x, i) => { const k = at.indexOf(i); return [k >= 0 ? vote(x, b[k]) : x]; }), head = [];
    let last = -1; const first = at.find(i => i >= 0);
    b.forEach((y, k) => { if (at[k] >= 0) last = at[k]; else if (last >= 0) out[last].push(y); else if (first > 0) out[first - 1].push(y); else head.push(y); });
    return head.concat(out.flat());
  }
  /** Ein Bild → Zeilen. Text „obere Zahl|untere Zahl|Straße|Hausnummer|Name|Art“; verrutschte Felder werden toleriert. */
  function readImage(L) {
    const rows = (Array.isArray(L) ? L : []).map(z => {
      const f = String(z).split('|').map(v => v.trim()), i = f.findIndex((v, k) => /[a-zäöü]{3}/i.test(v) && !/^(paket|päckchen|dhl)\b/i.test(v) && /^\d/.test(f[k + 1] || ''));
      if (i < 0) return null;
      const n = f.slice(0, i).filter(v => /^\d+$/.test(v));
      return clean({ a: n[0] || '', b: n[1] || '', street: f[i], number: f[i + 1], name: f[i + 2] || '', kind: f[i + 3] || '' });
    }).filter(x => x && x.street && x.number && !/standort/i.test(x.kind + x.name) && (x.a || x.name || x.kind));      // ohne alles = „Zum Standort fahren“ (Depot)
    // Oberste Zeile halb verdeckt: die KI rät dann gern (Name nur „…“ oder Kopie der nächsten Zeile mit anderen Zahlen)
    if (rows.length && /^([.…\s]+$|paket|päckchen|dhl )/i.test(rows[0].name)) rows.shift();
    // Dieselbe Sendung direkt zweimal, aber mit verschiedenen Zahlen links: die KI hat obere und untere Zahl als zwei Zeilen geschrieben. Echte Doppelte haben gleiche Zahlen.
    const out = [];
    for (const r of rows) {
      const q = out[out.length - 1];
      if (q && norm(q.name) && q.a !== r.a && ['street', 'number', 'name'].every(k => norm(q[k]) === norm(r[k]))) { if (r.b || !q.b) out[out.length - 1] = r.b ? r : { ...q, b: r.a }; } else out.push(r);
    }
    out.forEach((r, i) => { r.mid = i ? 1 : 0; });                                  // mitten im Bild gesehen = sicher; nur ganz oben = vielleicht halb verdeckt und geraten
    return out;
  }
  const clean = x => {
    const m = String(x.number ?? '').trim().match(/^\d+(?:\s?[a-z](?![a-zäöüß]))?(?:\s?[-\/]\s?\d+(?:\s?[a-z](?![a-zäöüß]))?)?/i);      // „11, Beck“ → 11
    const street = String(x.street || '').trim().replace(/str\.?$/i, s => s[0] === 'S' ? 'Straße' : 'straße');
    return { ...x, street, number: m ? m[0].replace(/\s+/g, '').toLowerCase() : '' };
  };
  /** Mehr Zeilen als der Scanner anzeigt: zuerst die streichen, die nie mitten im Bild zu sehen waren */
  function trim(rows, total) {
    const over = total ? rows.length - total : 0; if (over <= 0) return rows;
    const sum = r => Object.values(r.votes || { x: 1 }).reduce((a, c) => a + c, 0);
    const weak = rows.map((r, i) => ({ r, i })).filter(o => o.i && o.r.mid === 0).sort((p, q) => sum(p.r) - sum(q.r)).slice(0, over), out = new Set(weak.map(o => o.i));
    return rows.filter((r, i) => !out.has(i));
  }
  /** Fast gleich geschrieben: ein Buchstabe anders/zu viel oder zwei vertauscht */
  const twin = (p, q) => {
    if (p === q || Math.min(p.length, q.length) < 8 || Math.abs(p.length - q.length) > 1) return false;
    let i = 0; while (p[i] === q[i]) i++; const r = p.slice(i), s = q.slice(i);
    return r.slice(1) === s.slice(1) || r.slice(1) === s || r === s.slice(1) || (r[0] === s[1] && r[1] === s[0] && r.slice(2) === s.slice(2));
  };
  /** Am Ende entscheidet die Mehrheit der Lesungen – je Zeile und bei Straßennamen über die ganze Liste. names = bekannte Straßen des Zustellers */
  function settle(rows, names) {
    const known = new Set((names || []).map(norm));
    const out = rows.map(r => { if (!r.votes) return r; const [k] = Object.entries(r.votes).sort((p, q) => q[1] - p[1])[0], i = k.lastIndexOf('|'); return { ...r, street: k.slice(0, i), number: k.slice(i + 1) }; });
    const cnt = new Map(); rows.forEach(r => Object.entries(r.votes || { [r.street + '|' + r.number]: 1 }).forEach(([k, c]) => { const s = k.slice(0, k.lastIndexOf('|')); cnt.set(s, (cnt.get(s) || 0) + c); }));
    const best = new Map(); for (const [s, c] of cnt) { let b = s, w = c + (known.has(norm(s)) ? 1e6 : 0); if (!known.has(norm(s))) for (const [q, d] of cnt) { const v = d + (known.has(norm(q)) ? 1e6 : 0); if (v > w && twin(norm(s), norm(q))) { b = q; w = v; } } best.set(s, b); }
    return out.map(r => ({ ...r, street: best.get(r.street) || r.street }));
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
    const totals = {};
    for (const r of res) {
      const lists = r.images ? r.images.map(readImage) : [(r.rows || []).filter(Boolean).map(clean).filter(x => x.street && x.number)];
      for (const L of lists) rows = mergeRows(rows, L);
      if (+r.total > 0) totals[+r.total] = (totals[+r.total] || 0) + 1;
    }
    total = +(Object.entries(totals).sort((p, q) => q[1] - p[1])[0] || [])[0] || null;
    return { total, rows, model };
  }

  window.AI = { parse, test, video, join, settle, trim, _merge: mergeRows, _read: readImage };
})();

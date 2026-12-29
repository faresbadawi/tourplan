/* KI der App: zerlegt diktierten Text in Adressen und liest Videos vom Zustellgerät.
   Läuft über den gemeinsamen Cloudflare-Dienst (Ordner ki/), ohne Schlüssel. */
(function () {
  /* Gemeinsame KI der App (Cloudflare Worker, Ordner ki/): ohne Schlüssel */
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
  async function parse(text, streets) {
    const seen = new Set(), names = [];                                             // eigenes Gebiet zuerst, Liste knapp halten
    for (const st of streets) { const x = `${st.n} (${st.p})${st.a ? '' : '*'}`; if (seen.has(x)) continue; seen.add(x); names.push(x); if (names.length >= 450) break; }
    return toLines((await shared('/text', { text, names }, 12000)).stops);
  }
  function toLines(stops) {
    return (stops || []).filter(s => s && s.street).map(s => {
      const pk = +s.packages > 0 ? +s.packages : 0;
      return [[s.street, s.number].filter(Boolean).join(' ').trim(), (s.place || '').trim(), pk ? `${pk} Paket${pk === 1 ? '' : 'e'}` : ''].filter(Boolean).join(', ');
    });
  }
  /* ---------- Video vom Zustellgerät: Bilder → alle Paket-Zeilen ---------- */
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
  /** frames: JPEG-Daten-URLs in Video-Reihenfolge → { total, rows, model } */
  async function video(frames, streets, onStep) {
    const names = [...new Set((streets || []).map(x => x.n))].slice(0, 450), size = 5, chunks = [];      // die Bilder selbst überlappen schon
    for (let i = 0; i < frames.length; i += size) chunks.push(frames.slice(i, i + size));
    const res = new Array(chunks.length); let done = 0, next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const i = next++;
        res[i] = await sharedVision(chunks[i], names);
        onStep && onStep(++done, chunks.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, worker));
    let rows = []; const totals = {};
    for (const r of res) {
      for (const L of r.images.map(readImage)) rows = mergeRows(rows, L);
      if (+r.total > 0) totals[+r.total] = (totals[+r.total] || 0) + 1;
    }
    const total = +(Object.entries(totals).sort((p, q) => q[1] - p[1])[0] || [])[0] || null;
    return { total, rows, model: (res.find(r => r && r.model) || {}).model || '' };
  }

  window.AI = { parse, video, join, settle, trim, _merge: mergeRows, _read: readImage };
})();

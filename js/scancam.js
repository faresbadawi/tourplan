/* Kamera zum Abfilmen der Paketliste: Vorschau → begin() → Aufnahme → stop().
   Statt einer Videodatei entstehen gleich scharfe Einzelbilder. Alle ~120 ms wird ein kleines Graubild verglichen: Wie weit ist die Liste gewandert? Ist das Bild scharf?
   Fest alle EVERY ms ein Bild (blasse, verwackelte Bilder täuschen die Bewegungserkennung), dazu sofort eines, wenn die Liste erkennbar gut ein Drittel weiter ist. */
(function () {
  const W = 96, H = 144;                         // kleines Graubild des Rahmens
  const FAST = .6, SLOW = .05;                   // Tempo in Rahmenhöhen pro Sekunde
  const EVERY = 1100;                            // ms, spätestens dann ein neues Bild
  const STEP = .38, MAXSTEP = .55;                // neues Bild spätestens nach so viel Weg

  /** Wie weit ist das Bild gewandert? Vergleicht den mittleren Bereich (Kopf- und Fußzeile des Geräts stehen still).
      dy > 0: Liste ist nach oben gewandert (= nach unten gescrollt). ok = false: nicht wiederzuerkennen (zu schnell oder verwackelt) */
  function shift(a, b) {
    const M = 52, y0 = Math.round(H * .2), y1 = Math.round(H * .8), x0 = 12, x1 = W - 12;
    let best = Infinity, dy = 0, sum = 0, n = 0;
    const costs = [];
    for (let s = -M; s <= M; s++) {
      let min = Infinity;
      for (let dx = -2; dx <= 2; dx += 2) {
        let c = 0, k = 0;
        for (let y = Math.max(y0, y0 - s); y < Math.min(y1, y1 - s); y += 2) for (let x = x0; x < x1; x += 2) { c += Math.abs(a[(y + s) * W + x + dx] - b[y * W + x]); k++; }
        c /= k || 1; if (c < min) min = c;
      }
      costs.push(min); sum += min; n++;
      if (min < best - 1e-6 || (Math.abs(min - best) < 1e-6 && Math.abs(s) < Math.abs(dy))) { best = min; dy = s; }
    }
    const mean = sum / n, still = costs[M];
    if (still <= best * 1.08 + .15) dy = 0;       // steht praktisch still
    return { dy: dy / H, ok: mean < 1.2 || best < mean * .72 };
  }
  const sharpness = g => { let s = 0, s2 = 0, n = 0; for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - W] - g[i + W]; s += l; s2 += l * l; n++; } return s2 / n - (s / n) ** 2; };

  class ScanCam {
    /** video: <video>, frame: Rahmen-Element darüber, width: Bildbreite; onFrame(jpeg), onFast(ja/nein) */
    constructor({ video, frame, width = 1000, onFrame, onFast }) { Object.assign(this, { video, frame, width, onFrame, onFast }); this.on = false; }
    async start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Kamera wird hier nicht unterstützt');
      const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (this.dead) { st.getTracks().forEach(t => t.stop()); return; }
      this.stream = st;
      const tr = st.getVideoTracks()[0];
      try { const c = tr.getCapabilities ? tr.getCapabilities() : {}; if ((c.focusMode || []).includes('continuous')) await tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (_) {}
      this.video.srcObject = st; this.video.muted = true; this.video.playsInline = true;
      await this.video.play().catch(() => {});
      this.small = document.createElement('canvas'); this.small.width = W; this.small.height = H; this.sx = this.small.getContext('2d', { willReadFrequently: true });
      this.big = document.createElement('canvas');
      this.reset(); this.on = true; this.loop();
    }
    reset() { this.prev = null; this.pos = 0; this.saved = null; this.top = 0; this.v = 0; this.stillT = this.t0 = performance.now(); this.lost = 0; this.force = false; this.fastT = -1e9; this.count = 0; }
    /** Letztes Bild beim Stoppen: das Ende der Liste */
    last() { if (this.rec && this.on && this.video.videoWidth) { try { this.save(this.crop()); } catch (_) {} } }
    begin() { this.reset(); this.rec = true; }
    stop() { this.dead = true; this.on = false; clearTimeout(this.timer); if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; this.video.srcObject = null; }
    /** Rahmen auf dem Bildschirm → Ausschnitt im Kamerabild (Video füllt die Fläche, object-fit: cover) */
    crop() {
      const v = this.video, r = v.getBoundingClientRect(), f = this.frame.getBoundingClientRect(), k = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
      const ox = (v.videoWidth * k - r.width) / 2, oy = (v.videoHeight * k - r.height) / 2;
      const x = Math.max(0, (f.left - r.left + ox) / k), y = Math.max(0, (f.top - r.top + oy) / k);
      return { x, y, w: Math.min(v.videoWidth - x, f.width / k), h: Math.min(v.videoHeight - y, f.height / k) };
    }
    loop() {
      if (!this.on) return;
      const t = performance.now();
      if (this.rec && this.video.videoWidth && this.video.readyState >= 2) { try { this.look(t); } catch (e) { console.warn('Kamera-Bild:', e); } }
      this.timer = setTimeout(() => this.loop(), Math.max(30, 120 - (performance.now() - t)));
    }
    look(t) {
      const c = this.crop();
      this.sx.drawImage(this.video, c.x, c.y, c.w, c.h, 0, 0, W, H);
      const d = this.sx.getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
      for (let i = 0; i < g.length; i++) { g[i] = d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11; }
      const sh = sharpness(g); this.top = Math.max(sh, this.top * .995);
      const sharp = sh > 25 && sh > this.top * .5;
      const dt = this.prev ? Math.max(.03, (t - this.prevT) / 1000) : .12;
      const m = this.prev ? shift(this.prev, g) : { dy: 0, ok: true };
      // Gleich hohe Zeilen können bei sehr schnellem Wischen verwechselt werden → so nah an der Messgrenze gilt der Weg als unsicher
      const unsure = Math.max(this.v, Math.abs(m.dy) / dt) * dt > .3;
      this.prev = g; this.prevT = t;
      if (m.ok) { this.pos += m.dy; this.lost = 0; this.v = this.v * .6 + Math.abs(m.dy) / dt * .4; }
      else { this.lost++; this.v = this.v * .5 + 1.2 * .5; }
      if (this.v > SLOW) this.stillT = t;
      const way = this.saved == null ? 0 : Math.abs(this.pos - this.saved);
      if (this.lost >= 2 || unsure || way > MAXSTEP * 1.4) this.force = true;            // Weg unklar → sofort ein neues Bild
      if (this.saved == null) { if (sharp || t - this.t0 > 700) this.save(c); }
      else if (!this.lost && ((way >= STEP && sharp) || way >= MAXSTEP || (this.force && sharp))) this.save(c);
      else if (t - this.savedT > EVERY && (sharp || t - this.savedT > EVERY + 350)) this.save(c);      // möglichst scharf, sonst trotzdem
      if (this.v > FAST) this.fastT = t;
      this.onFast(t - this.fastT < 900);
    }
    /** Gespeichert wird mehr als der Rahmen: volle Breite und etwas Rand oben/unten – sonst fehlen bei schiefer Haltung Stopp-Nummern oder die Gesamtzahl */
    save(c) {
      const V = this.video, pad = c.h * .1, y0 = Math.max(0, c.y - pad); c = { x: 0, y: y0, w: V.videoWidth, h: Math.min(V.videoHeight, c.y + c.h + pad) - y0 };
      const w = Math.round(Math.min(this.width, c.w)), h = Math.round(c.h * w / c.w);
      if (this.big.width !== w || this.big.height !== h) { this.big.width = w; this.big.height = h; }
      this.big.getContext('2d').drawImage(this.video, c.x, c.y, c.w, c.h, 0, 0, w, h);
      this.saved = this.pos; this.savedT = performance.now(); this.force = false; this.count++;
      this.onFrame(this.big.toDataURL('image/jpeg', .8));
    }
  }
  ScanCam._shift = shift;
  window.ScanCam = ScanCam;
})();

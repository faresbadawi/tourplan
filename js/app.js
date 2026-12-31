/* Tourplan – App-Logik */
(function () {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10);

  /* ---------- Zustand ---------- */
  const DEFAULTS = { name: '', depot: null, nav: 'waze', theme: 'auto', roundtrip: true, smart: true, stopMin: 2, sound: true, pois: true, accent: 'blue', mapStyle: 'vec', area: null, deliveryStreets: [], meIcon: 'arrow' };
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (_) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  let settings = Object.assign({}, DEFAULTS, load('tp.settings', {}));
  if (!settings.mapV2) { settings.mapStyle = 'vec'; settings.mapV2 = 1; }       // neue Vektorkarte als Standard
  // Einrichtung von einem anderen Gerät übernehmen (Link aus den Einstellungen)
  let imported = false;
  try {
    const m = location.hash.match(/^#setup=(.+)$/);
    if (m) {
      const data = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')))));
      if (data && data.depot && typeof data.depot.lat === 'number') { settings = Object.assign({}, DEFAULTS, data, { onboarded: true }); save('tp.settings', settings); imported = true; }
      history.replaceState(null, '', location.pathname + location.search);
    }
  } catch (_) {}
  // Eigene Schlüssel gibt es nicht mehr – alte Einträge (auch aus Einrichtungs-Link oder Sicherung) vom Gerät löschen
  if (['tomtom', 'here', 'aiKey', 'geminiKey'].filter(k => k in settings && delete settings[k]).length) save('tp.settings', settings);
  let stops = load('tp.stops', []);
  let route = load('tp.route', null);
  // Tour aus einem Link übernehmen (#tour=…, z. B. vom Tourplan-Connector in Claude). Die Zeilen laufen wie getippte Adressen durch die App.
  let tourLink = null, planAfterGeo = null;
  try {
    const m = location.hash.match(/^#tour=(.+)$/);
    if (m) {
      history.replaceState(null, '', location.pathname + location.search);
      const t = JSON.parse(decodeURIComponent(escape(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')))));
      if (Array.isArray(t.a) && t.a.length) tourLink = t;
    }
  } catch (_) {}
  if (route) delete route._sum;                     // Altlast aus Version 4/5
  let history_ = load('tp.history', []);
  const persist = () => { save('tp.settings', settings); save('tp.stops', stops); save('tp.route', route); };

  /* ---------- Navi-Apps ---------- */
  const NAV = {
    waze:   { name: 'Waze', color: '#33CCFF', ink: '#0B2C3A', icon: '<svg viewBox="0 0 24 24"><path d="M5 15.5a7.5 7.5 0 1 1 14.6-2.4c0 2.7-1.8 4.6-4.6 5.3"/><circle cx="9.5" cy="10.5" r=".6" fill="currentColor"/><circle cx="14.5" cy="10.5" r=".6" fill="currentColor"/><path d="M9.5 13.5c1.3 1.2 3.7 1.2 5 0"/><circle cx="8" cy="19" r="1.6"/><circle cx="15" cy="19" r="1.6"/></svg>' },
    google: { name: 'Google Maps', color: '#1A73E8', ink: '#fff', icon: '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>' },
    apple:  { name: 'Apple Karten', color: '#34C759', ink: '#fff', icon: '<svg viewBox="0 0 24 24"><path d="M4 7l5-2 6 2 5-2v12l-5 2-6-2-5 2z"/><path d="M9 5v12M15 7v12"/></svg>' },
    geo:    { name: 'Andere Karten-App', color: '#7B61FF', ink: '#fff', icon: '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>' },
    mapsme: { name: 'MAPS.ME', color: '#2FB75A', ink: '#fff', icon: '<svg viewBox="0 0 24 24"><path d="M4 6.5 9 4l6 2.5L20 4v13.5L15 20l-6-2.5L4 20z"/><path d="M9 4v13.5M15 6.5V20"/></svg>' },
  };
  const ll = p => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  const IS_APPLE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_ANDROID = /Android/i.test(navigator.userAgent);
  /** Apple Karten gibt es nur auf Apple-Geräten; auf Android öffnet der Link nur eine Webseite – dort nimmt die App Google Maps */
  const navKey = () => ((settings.nav === 'apple' && !IS_APPLE) || (settings.nav === 'geo' && !IS_ANDROID) ? 'google' : (NAV[settings.nav] ? settings.nav : 'google'));
  function mapsmeUrl(dll, name, me) {       // Route (mit Startpunkt) oder nur der Zielpunkt
    const n = encodeURIComponent(name || 'Ziel');
    const q = me ? `route?sll=${me.lat.toFixed(6)},${me.lon.toFixed(6)}&saddr=${encodeURIComponent('Mein Standort')}&dll=${dll}&daddr=${n}&type=vehicle` : `map?v=1&ll=${dll}&n=${n}`;
    if (!IS_ANDROID) return `mapsme://${q}`;
    const store = encodeURIComponent('https://play.google.com/store/apps/details?id=com.mapswithme.maps.pro');
    return `intent://${q}#Intent;scheme=mapsme;package=com.mapswithme.maps.pro;S.browser_fallback_url=${store};end`;
  }
  function navUrl(p, app = navKey()) {
    if (app === 'waze') return `https://waze.com/ul?ll=${ll(p)}&navigate=yes`;
    if (app === 'geo') return `geo:${ll(p)}?q=${ll(p)}(${encodeURIComponent((p.label || p.name || 'Ziel').split(',')[0])})`;   // Android fragt, welche Karten-App (z. B. MAPS.ME, Organic Maps)
    if (app === 'apple') return `https://maps.apple.com/?daddr=${ll(p)}&dirflg=d`;
    if (app === 'mapsme') return `#nav-mapsme:${ll(p)}:${encodeURIComponent((p.label || p.name || 'Ziel').split(',')[0])}`;   // wird beim Antippen mit deinem Standort geöffnet
    return `https://www.google.com/maps/dir/?api=1&destination=${ll(p)}&travelmode=driving`;
  }
  function googleMultiUrl(origin, pts, dest) {
    const u = new URL('https://www.google.com/maps/dir/');
    u.searchParams.set('api', '1');
    if (origin) u.searchParams.set('origin', ll(origin));   // ohne Start = aktueller Standort
    u.searchParams.set('destination', ll(dest));
    if (pts.length) u.searchParams.set('waypoints', pts.map(ll).join('|'));
    u.searchParams.set('travelmode', 'driving');
    return u.toString();
  }

  /* ---------- Theme ---------- */
  const mqDark = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => settings.theme === 'dark' || (settings.theme === 'auto' && mqDark.matches);
  function applyTheme() {
    const root = document.documentElement;
    if (settings.theme === 'auto') root.removeAttribute('data-theme'); else root.dataset.theme = settings.theme;
    root.dataset.accent = ACCENTS[settings.accent] ? settings.accent : 'blue';
    document.querySelectorAll('meta[name="theme-color"]').forEach(m => m.setAttribute('content', isDark() ? '#080E19' : '#EDF1F6'));
    Map_.setTiles();
  }
  mqDark.addEventListener('change', applyTheme);

  /* ---------- Toast (optional mit Aktion, z. B. „Rückgängig“) ---------- */
  let toastT;
  function toast(msg, ms = 2600, action) {
    const t = $('#toast'), btn = $('#toast-act');
    $('#toast-msg').textContent = msg; $('#toast-msg').hidden = !msg;
    t.style.transform = ''; t.style.opacity = '';
    btn.hidden = !action;
    if (action) { btn.textContent = action.label; btn.onclick = () => { t.classList.remove('show'); action.run(); }; }
    t.classList.toggle('has-act', !!action);
    t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), action ? 6000 : ms);
  }

  // Hinweis-Blase wegwischen
  (function () {
    const t = $('#toast'); let x0 = null, dx = 0;
    t.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; x0 = e.clientX; dx = 0; t.style.transition = 'none'; });
    addEventListener('pointermove', e => { if (x0 == null) return; dx = e.clientX - x0; t.style.transform = `translate(calc(-50% + ${dx}px), 0)`; t.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 160)); });
    addEventListener('pointerup', () => {
      if (x0 == null) return; x0 = null; t.style.transition = '';
      if (Math.abs(dx) > 60) { t.classList.remove('show'); clearTimeout(toastT); setTimeout(() => { t.style.transform = ''; t.style.opacity = ''; }, 250); }
      else { t.style.transform = ''; t.style.opacity = ''; }
    });
  })();

  /* ---------- Töne & Vibration ---------- */
  const Sfx = {
    ctx: null,
    ac() {
      if (!settings.sound) return null;
      try {
        if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (this.ctx.state === 'suspended') this.ctx.resume();
        return this.ctx;
      } catch (_) { return null; }
    },
    tone(freq, at, dur, vol, type = 'sine') {
      const c = this.ac(); if (!c) return;
      const t = c.currentTime + at, o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.05);
    },
    // Glocke: Grundton + leise Obertöne, weich ein- und lang ausklingend
    bell(freq, at, dur, vol) {
      [[1, 1], [2.76, .22], [5.4, .07]].forEach(([m, v]) => this.tone(freq * m, at, dur / (m > 1 ? m * .8 : 1), vol * v));
    },
    // „Erledigt“-Ton: kurzer Klick, dann zwei helle, aufsteigende Glockentöne (wie Bezahlt/Aufgabe erledigt)
    check() {
      const c = this.ac(); if (!c) return;
      this.tone(2600, 0, .025, .05, 'triangle');
      this.bell(1318.5, .015, .35, .2);
      this.bell(1975.5, .1, .9, .22);
      if (navigator.vibrate) navigator.vibrate([10, 60, 22]);
    },
    uncheck() { this.tone(520, 0, .1, .1); if (settings.sound && navigator.vibrate) navigator.vibrate(8); },
    remove() { this.tone(330, 0, .09, .1, 'triangle'); this.tone(247, .06, .14, .1, 'triangle'); if (settings.sound && navigator.vibrate) navigator.vibrate(20); },
    done() { [1046.5, 1318.5, 1568, 2093].forEach((f, i) => this.bell(f, i * .11, i === 3 ? 1.4 : .6, .17)); if (settings.sound && navigator.vibrate) navigator.vibrate([15, 50, 15, 50, 40]); },
  };

  /* ---------- Formatierung ---------- */
  const fmtKm = m => (m / 1000).toLocaleString('de-DE', { maximumFractionDigits: m < 10000 ? 1 : 0 }) + ' km';
  const fmtDur = s => { const m = Math.round(s / 60); return m < 60 ? `${m} Min` : `${Math.floor(m / 60)} Std ${m % 60} Min`; };
  const fmtTime = d => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

  /* ---------- Segmented / Choice UI ---------- */
  function renderNavChoices(el, compact) {
    el.innerHTML = Object.entries(NAV).filter(([k]) => (k !== 'apple' || IS_APPLE) && (k !== 'geo' || IS_ANDROID)).map(([k, v]) =>
      `<button class="choice" data-nav="${k}" aria-pressed="${navKey() === k}">
         <span class="logo" style="background:${v.color};color:${v.ink}">${v.icon}</span>${compact ? v.name.replace(' Maps', '').replace(' Karten', '') : v.name}
       </button>`).join('');
    el.onclick = e => {
      const b = e.target.closest('[data-nav]'); if (!b) return;
      el.dataset.value = b.dataset.nav;
      el.querySelectorAll('[data-nav]').forEach(x => x.setAttribute('aria-pressed', x === b));
    };
    el.dataset.value = navKey();
  }
  function renderMapStyleChoices(el) {
    const keys = Object.keys(MAP_STYLES);
    el.innerHTML = keys.map(k => `<button data-ms="${k}" aria-pressed="${mapStyle() === k}">${MAP_STYLES[k].name}</button>`).join('');
    el.onclick = e => {
      const b = e.target.closest('[data-ms]'); if (!b) return;
      el.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      settings.mapStyle = b.dataset.ms; persist(); Map_.setTiles();
    };
  }
  const ACCENTS = { blue: ['Blau', '#1EA7F0'], yellow: ['Gelb-Orange', '#FFB400'], red: ['Rot', '#F0555C'], green: ['Grün', '#22B573'] };
  function renderAccentChoices(el) {
    el.innerHTML = Object.entries(ACCENTS).map(([k, [name, col]]) => `<button type="button" data-accent-opt="${k}" aria-pressed="${(settings.accent || 'blue') === k}" aria-label="${name}" title="${name}"><i style="background:${col}"></i><span>${name}</span></button>`).join('');
    el.onclick = e => {
      const b = e.target.closest('[data-accent-opt]'); if (!b) return;
      el.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      settings.accent = b.dataset.accentOpt; applyTheme(); persist(); Map_.lastFit = ''; Map_.render(true);
    };
  }
  function renderThemeChoices(el) {
    const opts = { auto: 'Automatisch', light: 'Hell', dark: 'Dunkel' };
    el.innerHTML = Object.entries(opts).map(([k, v]) => `<button data-theme-opt="${k}" aria-pressed="${settings.theme === k}">${v}</button>`).join('');
    el.onclick = e => {
      const b = e.target.closest('[data-theme-opt]'); if (!b) return;
      el.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      settings.theme = b.dataset.themeOpt; applyTheme(); persist();
    };
  }

  /* ---------- Adress-Vorschläge ---------- */
  const PIN_ICON = '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.2"/></svg>';
  function showSuggestions(box, list, onPick) {
    if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = list.map((r, i) => `<button type="button" data-i="${i}">${PIN_ICON}<span><b>${esc(r.title)}</b><small>${esc(r.sub)}${r.km != null && r.km >= 1 ? ' · ' + Math.round(r.km) + ' km' : ''}</small></span></button>`).join('');
    box.hidden = false;
    box.onpointerdown = e => e.preventDefault();          // Fokus im Feld behalten
    box.onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; box.hidden = true; onPick(list[+b.dataset.i]); };
  }
  /** Vorschläge für ein einzeiliges Feld */
  function attachSuggest(input, box, getBias, onPick) {
    let t;
    input.addEventListener('input', () => {
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 3) { box.hidden = true; return; }
      t = setTimeout(async () => {
        try {
          const list = await suggestFor(q, getBias());
          if (document.activeElement === input && input.value.trim() === q) showSuggestions(box, list, r => { input.value = r.label; onPick(r); });
        } catch (_) {}
      }, 150);
    });
    input.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 150));
  }
  async function suggestFor(q, depot) {
    const local = depot ? Geo.streetSuggest(q, depot) : [];
    if (local.length) return local;
    return Geo.suggest(q, depot);
  }
  const picked = new Map();        // gewählter Vorschlag (Text) → Koordinaten
  const pickedPlace = new Map();   // gewählte Straße → Ort, falls die Zeile noch ohne Ort ist

  /* ---------- Depot-Prüfung (Onboarding + Einstellungen) ---------- */
  function showDepotResult(el, r, note) {
    el.hidden = false; el.className = 'geo-result ok';
    el.innerHTML = `<svg viewBox="0 0 24 24" style="color:var(--ok)"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><span><b>${esc(r.label)}</b>${note}</span>`;
  }
  async function checkDepot(query, resultEl, box) {
    resultEl.hidden = false; resultEl.className = 'geo-result'; resultEl.textContent = 'Suche …';
    const list = await Geo.candidates(query, null);
    let r = list[0] || await Geo.geocode(query, null);
    if (!r) {
      resultEl.className = 'geo-result err';
      resultEl.innerHTML = '<span>Adresse nicht gefunden. Bitte mit PLZ und Ort angeben.</span>';
      return null;
    }
    showDepotResult(resultEl, r, list.length > 1 ? 'Bester Treffer – darunter weitere zur Auswahl' : r.approx ? 'Hausnummer ungefähr' : 'Gefunden');
    if (box && list.length > 1) return new Promise(done => {
      // weitere Treffer anbieten; ohne Auswahl gilt der erste
      showSuggestions(box, list.slice(1), pick => { showDepotResult(resultEl, pick, 'Ausgewählt'); box.dataset.pick = JSON.stringify(pick); });
      done(r);
    });
    return r;
  }

  /* ---------- Onboarding ---------- */
  function startOnboarding() {
    $('#onboarding').hidden = false; $('#app').hidden = true;
    let step = 0, foundDepot = settings.depot;
    const steps = [...document.querySelectorAll('.ob-step')];
    const show = i => {
      step = i;
      steps.forEach((s, k) => s.hidden = k !== i);
      document.querySelectorAll('.ob-progress span').forEach((s, k) => s.classList.toggle('on', k <= i));
      const f = steps[i].querySelector('input'); if (f && matchMedia('(pointer:fine)').matches) f.focus();
    };
    const btn = $('#ob-depot-check');
    $('#ob-name').value = settings.name;
    $('#ob-depot-name').value = settings.depot?.name || '';
    $('#ob-depot-addr').value = settings.depot?.query || '';
    renderNavChoices($('#ob-nav'));
    renderThemeChoices($('#ob-theme'));

    document.querySelectorAll('[data-next]').forEach(b => b.onclick = () => { settings.name = $('#ob-name').value.trim(); show(step + 1); });
    document.querySelectorAll('[data-back]').forEach(b => b.onclick = () => show(step - 1));
    $('#ob-name').onkeydown = e => { if (e.key === 'Enter') $('[data-next]').click(); };
    $('#ob-depot-addr').addEventListener('input', () => { foundDepot = null; $('#ob-depot-result').hidden = true; btn.innerHTML = 'Prüfen &amp; weiter'; });
    $('#ob-depot-addr').onkeydown = e => { if (e.key === 'Enter') btn.click(); };
    attachSuggest($('#ob-depot-addr'), $('#ob-suggest'), () => null, r => {
      if (!r.exact) return;            // Hausnummer noch unbekannt → normal prüfen lassen
      foundDepot = r; showDepotResult($('#ob-depot-result'), r, 'Ausgewählt'); btn.textContent = 'Weiter';
    });

    $('#ob-locate').onclick = () => {
      if (!navigator.geolocation) return toast('Standort nicht verfügbar');
      toast('Standort wird ermittelt …');
      navigator.geolocation.getCurrentPosition(async pos => {
        const r = await Geo.reverse(pos.coords.latitude, pos.coords.longitude).catch(() => null);
        if (!r) return toast('Adresse zum Standort nicht gefunden');
        $('#ob-depot-addr').value = r.label;
        foundDepot = r; showDepotResult($('#ob-depot-result'), r, 'Aktueller Standort'); btn.textContent = 'Weiter';
      }, () => toast('Standortfreigabe abgelehnt'), { enableHighAccuracy: true, timeout: 10000 });
    };

    btn.onclick = async () => {
      const q = $('#ob-depot-addr').value.trim();
      if (!q) return toast('Bitte die Depot-Adresse eingeben');
      if (!foundDepot) {
        btn.classList.add('loading');
        delete $('#ob-suggest').dataset.pick;
        foundDepot = await checkDepot(q, $('#ob-depot-result'), $('#ob-suggest')).catch(() => null);
        btn.classList.remove('loading');
        if (!foundDepot) return;
        btn.textContent = 'Weiter';
        return;   // erst Ergebnis zeigen, dann bestätigen
      }
      if ($('#ob-suggest').dataset.pick) { foundDepot = JSON.parse($('#ob-suggest').dataset.pick); delete $('#ob-suggest').dataset.pick; }
      $('#ob-suggest').hidden = true;
      settings.depot = Object.assign({}, foundDepot, { query: q, name: $('#ob-depot-name').value.trim() || 'Depot' });
      btn.innerHTML = 'Prüfen &amp; weiter';
      show(2);
    };

    $('#ob-finish').onclick = () => {
      settings.nav = $('#ob-nav').dataset.value;
      settings.onboarded = true;
      persist();
      $('#onboarding').hidden = true;
      startApp();
    };
    show(settings.depot && settings.onboarded ? 1 : 0);
  }

  /* ---------- Karte ---------- */
  const wide = () => matchMedia('(min-width: 960px)').matches;
  const HOME_ICON = '<svg viewBox="0 0 24 24" style="width:15px;height:15px;stroke-width:2.4"><path d="M3 10.5 12 4l9 6.5V20H3z"/></svg>';
  const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const MAP_STYLES = {
    vec: { name: 'Straßen & Hausnummern', filter: false, vector: true, attr: '&copy; <a href="https://openfreemap.org">OpenFreeMap</a> &copy; OpenMapTiles, Daten von OpenStreetMap' },
    de: { name: 'Deutschland', filter: true, attr: OSM_ATTR + ' · openstreetmap.de', url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png' },
    hot: { name: 'Klar', filter: true, attr: OSM_ATTR + ' · Humanitarian OSM Team', url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png' },
    osm: { name: 'Standard', filter: true, attr: OSM_ATTR, url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' },
    sat: { name: 'Satellit', filter: false, attr: 'Bilder &copy; Esri, Maxar, Earthstar Geographics', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}' },
  };
  /** Karte hell oder dunkel – unabhängig vom Design der App wählbar */
  const mapDark = () => settings.mapMode === 'dark' ? true : settings.mapMode === 'light' ? false : isDark();
  /* ---------- Vektorkarte von OpenFreeMap: Straßennamen, Hausnummern, Gebäude; Offline-Speichern ist dort ausdrücklich erlaubt ---------- */
  const OFM = 'https://tiles.openfreemap.org';
  /* Farben für den Dunkelmodus (selbst gebaut, aus dem hellen Stil abgeleitet: helle Straßen, hellgraue Gebäude, weiße Schrift) */
  const DK = {
    bg: '#161E2D', park: '#1F3B2E', wood: '#1C3527', grass: '#203D2D', resid: '#1B2536', water: '#1F4670', waterway: '#2F6AA3',
    pitch: '#27442F', cemetery: '#243A2D', hospital: '#3B2A3A', school: '#2B3446', sand: '#3B3828', aero: '#26324A',
    bldg: '#6A778C', bldgLine: '#A3B0C6', casing: '#0C121D', minor: '#9AA8C6', service: '#7C8AA8', path: '#7A87A3',
    sec: '#E2C467', primary: '#F0A85A', motorway: '#F08A4A', rail: '#6F7A92', boundary: '#7480A0',
    text: '#F4F7FF', halo: '#0B1220', water_t: '#8DB7F0', poi: '#C9D3E8', path_t: '#C8B994'
  };
  function darkenStyle(style) {
    const L = style.layers;
    for (const l of L) {
      const id = l.id, t = l.type, p = l.paint = l.paint || {}, ly = l.layout = l.layout || {};
      if (t === 'background') p['background-color'] = DK.bg;
      else if (t === 'raster') ly.visibility = 'none';
      else if (t === 'fill') {
        const c = id.startsWith('park') ? DK.park : id === 'landcover_wood' ? DK.wood : id === 'landcover_grass' ? DK.grass : id === 'landuse_residential' ? DK.resid
          : id === 'water' ? DK.water : id === 'landuse_pitch' || id === 'landuse_track' ? DK.pitch : id === 'landuse_cemetery' ? DK.cemetery : id === 'landuse_hospital' ? DK.hospital
          : id === 'landuse_school' ? DK.school : id === 'landcover_sand' ? DK.sand : id === 'landcover_ice' ? DK.resid : id === 'aeroway_fill' ? DK.aero : id === 'building' ? DK.bldg : null;
        if (c) { p['fill-color'] = c; if (id === 'building') { p['fill-outline-color'] = DK.bldgLine; p['fill-opacity'] = 1; } }
      } else if (t === 'line') {
        let c = null;
        if (id.startsWith('park_outline')) c = DK.park;
        else if (id.startsWith('waterway')) c = DK.waterway;
        else if (id.startsWith('aeroway')) c = DK.aero;
        else if (id.startsWith('boundary')) c = DK.boundary;
        else if (/rail|transit/.test(id)) c = DK.rail;
        else if (/casing/.test(id)) c = DK.casing;
        else if (/motorway/.test(id)) c = DK.motorway;
        else if (/trunk_primary|_link/.test(id)) c = DK.primary;
        else if (/secondary_tertiary/.test(id)) c = DK.sec;
        else if (/path_pedestrian/.test(id)) c = DK.path;
        else if (/service_track/.test(id)) c = DK.service;
        else if (/_minor|_street/.test(id)) c = DK.minor;
        if (c) p['line-color'] = c;
      } else if (t === 'symbol' && ly['text-field']) {
        p['text-color'] = /water|waterway/.test(id) ? DK.water_t : /poi/.test(id) ? DK.poi : id === 'highway-name-path' ? DK.path_t : DK.text;
        p['text-halo-color'] = DK.halo; p['text-halo-width'] = 1.8;
      }
    }
    return style;
  }
  /** Straßennamen früher, größer und kräftiger – sonst sieht man sie auf dem Handy kaum */
  function boldNames(style, dark) {
    for (const l of style.layers) {
      if (!/^highway-name-(minor|major|path)$/.test(l.id)) continue;
      l.minzoom = l.id === 'highway-name-major' ? 12 : 13.5;
      l.layout = Object.assign({}, l.layout, { 'text-font': ['Noto Sans Bold'], 'symbol-spacing': 200, 'text-padding': 2,
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 11, 15, 13, 17, 16, 19, 19] });
      l.paint = Object.assign({}, l.paint, { 'text-halo-width': 2.2 });
      if (!dark) { l.paint['text-color'] = '#1F2937'; l.paint['text-halo-color'] = '#FFFFFF'; }
    }
    return style;
  }
  async function vecStyle(dark, keep3d) {
    const key = 'tp.vstyle.l';
    let style = null;
    try { const r = await fetch(`${OFM}/styles/liberty`); if (r.ok) { style = await r.json(); try { localStorage.setItem(key, JSON.stringify(style)); } catch (_) {} } } catch (_) {}
    if (!style) { try { style = JSON.parse(localStorage.getItem(key)); } catch (_) {} }
    if (!style) return null;
    style.layers = style.layers.filter(l => keep3d || l.id !== 'building-3d').map(l => {
      if (l.id === 'building-3d') return Object.assign({}, l, { minzoom: 15, paint: Object.assign({}, l.paint, { 'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, .75] }) });
      if (l.id !== 'building') return l; const n = Object.assign({}, l, { minzoom: 12 }); delete n.maxzoom; return n; });
    if (dark) darkenStyle(style);
    boldNames(style, dark);
    style.layers.push({ id: 'tp-housenumber', type: 'symbol', source: 'openmaptiles', 'source-layer': 'housenumber', minzoom: 16,
      layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 16, 12, 19, 17], 'text-padding': 1,
        'text-allow-overlap': ['step', ['zoom'], false, 17.5, true], 'text-offset': [0, 0] },
      paint: { 'text-color': dark ? '#FFFFFF' : '#1F2937', 'text-halo-color': dark ? '#0B1220' : '#FFFFFF', 'text-halo-width': 2 } });
    return style;
  }
  /** Grundkarte an eine Leaflet-Karte hängen (Rasterkacheln oder Vektorkarte) */
  async function attachBase(owner, map, st, dark, nativeZoom) {
    const token = owner.token = (owner.token || 0) + 1;
    if (owner.tiles) { owner.tiles.remove(); owner.tiles = null; }
    if (st.vector) {
      if (!window.L || !L.maplibreGL) { toast('Vektorkarte konnte nicht geladen werden – bitte einen anderen Kartenstil wählen', 4000); return; }
      const style = await vecStyle(dark);
      if (token !== owner.token) return;
      if (!style) { toast('Karte gerade nicht erreichbar', 3500); return; }
      owner.tiles = L.maplibreGL({ style, attribution: st.attr }).addTo(map);
      if (owner.onBase) owner.onBase();          // Route jetzt in die Vektorkarte (unter die Straßennamen) legen
    } else {
      owner.tiles = L.tileLayer(typeof st.url === 'function' ? st.url(dark) : st.url, { maxZoom: 19, subdomains: 'abc', detectRetina: false, attribution: st.attr }).addTo(map);
    }
  }
  /* ---------- Hauptkarte direkt mit MapLibre (statt Leaflet): neigen (3D), drehen, Gebäude in 3D.
     Kleiner Adapter mit den wenigen Leaflet-Aufrufen, die die Karte braucht (Marker, Pop-up, Ebenen, Kamera). ---------- */
  const llOf = p => Array.isArray(p) ? [p[1], p[0]] : p && p.lat != null ? [p.lon != null ? p.lon : p.lng, p.lat] : p;
  function rasterStyle(st, dark) {
    const url = typeof st.url === 'function' ? st.url(dark) : st.url;
    const tiles = url.includes('{s}') ? ['a', 'b', 'c'].map(x => url.replace('{s}', x)) : [url];
    return { version: 8, glyphs: OFM + '/fonts/{fontstack}/{range}.pbf',
      sources: { base: { type: 'raster', tiles, tileSize: 256, maxzoom: 19, attribution: st.attr } },
      layers: [{ id: 'bg', type: 'background', paint: { 'background-color': dark ? '#161E2D' : '#EEF1F5' } },
        // Dunkel wie früher (invertiert): hell ↔ dunkel tauschen, Farbton zurückdrehen, etwas entsättigen
        { id: 'base', type: 'raster', source: 'base', paint: st.filter && dark ? { 'raster-brightness-min': .86, 'raster-brightness-max': .06, 'raster-hue-rotate': 180, 'raster-saturation': -.4, 'raster-contrast': -.05, 'raster-fade-duration': 0 } : { 'raster-fade-duration': 0 } }] };
  }
  class GLLayer {
    constructor(map) { this.map = map; this.items = new Set(); }
    clearLayers() { this.items.forEach(m => m.remove(true)); this.items.clear(); }
  }
  class GLMarker {
    constructor(p, { html, anchor = 'center', z = 0, offset = [0, 0] } = {}) {
      this.p = llOf(p); this.z = z;
      this.el = document.createElement('div'); this.el.className = 'gl-mk'; this.el.innerHTML = html;
      this.mk = new maplibregl.Marker({ element: this.el, anchor, offset });
      this.mk.setLngLat(this.p); this.ev = {};
      this.el.addEventListener('click', e => {
        if (e.target.closest('button,a')) return;
        e.stopPropagation();
        if (this.popup) this.togglePopup(); (this.ev.click || []).forEach(f => f());
      });
    }
    on(k, f) { (this.ev[k] = this.ev[k] || []).push(f); return this; }
    fire(k) { (this.ev[k] || []).forEach(f => f()); }
    bindTooltip(t) { this.el.title = t.replace(/<[^>]+>/g, ''); return this; }
    bindPopup(html, o = {}) { this.popHtml = html; this.popOpt = o; this.popup = true; return this; }
    togglePopup() { if (this.pp && this.pp.isOpen()) this.closePopup(); else this.openPopup(); }
    openPopup(noPan) {
      if (!this.owner) return;
      const map = this.owner.map;
      map.closePopup();
      const o = this.popOpt || {};
      this.pp = new maplibregl.Popup({ closeButton: false, closeOnClick: true, offset: o.offset || 24, className: o.className || '', maxWidth: (o.maxWidth || 240) + 'px', anchor: o.anchor })
        .setLngLat(this.p).setHTML(this.popHtml).addTo(map.gl);
      map.openPop = this; this.fire('popupopen');
      this.pp.on('close', () => { if (map.openPop === this) map.openPop = null; this.fire('popupclose'); });
      if (!noPan) map.keepVisible(this.p, o.padTop || 80, o.padBottom || 200, this.pp.getElement());
    }
    closePopup() { if (this.pp) this.pp.remove(); this.pp = null; }
    addTo(owner) {
      const map = owner instanceof GLLayer ? owner.map : owner;
      this.owner = owner instanceof GLLayer ? owner : { map };
      if (owner instanceof GLLayer) owner.items.add(this);
      this.mk.addTo(map.gl); this.setZIndexOffset(this.z); return this;
    }
    remove(fromLayer) { if (this.pp) { const pp = this.pp; this.pp = null; pp.remove(); } this.mk.remove(); if (!fromLayer && this.owner && this.owner.items) this.owner.items.delete(this); }
    getElement() { return this.el; }
    setZIndexOffset(z) { this.z = z; this.el.style.zIndex = String(10 + z); return this; }
    setLatLng(p) { this.p = llOf(p); this.mk.setLngLat(this.p); return this; }
    setHtml(h) { this.el.innerHTML = h; return this; }
  }
  class GLMap {
    constructor(el) {
      this.gl = new maplibregl.Map({ container: el, style: { version: 8, sources: {}, layers: [] }, center: [10, 51], zoom: 5,
        attributionControl: { compact: true }, maxPitch: 70, pitchWithRotate: true, dragRotate: true, touchPitch: true, fadeDuration: 150 });
      this.openPop = null;
      const h = k => ({ enable: () => this.gl[k].enable(), disable: () => this.gl[k].disable() });
      this.dragging = { enable: () => { this.gl.dragPan.enable(); this.gl.dragRotate.enable(); }, disable: () => { this.gl.dragPan.disable(); this.gl.dragRotate.disable(); } };
      this.touchZoom = { enable: () => { this.gl.touchZoomRotate.enable(); this.gl.touchPitch.enable(); }, disable: () => { this.gl.touchZoomRotate.disable(); this.gl.touchPitch.disable(); } };
      this.scrollWheelZoom = h('scrollZoom'); this.doubleClickZoom = h('doubleClickZoom');
    }
    on(k, f) { if (k === 'dragstart') this.gl.on('dragstart', e => { if (e.originalEvent) f(e); }); else this.gl.on(k, f); return this; }
    getZoom() { return this.gl.getZoom(); }
    invalidateSize() { this.gl.resize(); }
    closePopup() { if (this.openPop) this.openPop.closePopup(); this.openPop = null; }
    pad() { return this.padding || { top: 0, bottom: 0, left: 0, right: 0 }; }
    setView(p, z) { this.gl.jumpTo({ center: llOf(p), zoom: z, padding: this.pad() }); }
    flyTo(p, z, o = {}) { this.gl.flyTo({ center: llOf(p), zoom: z, duration: (o.duration || .8) * 1000, padding: this.pad(), essential: true }); }
    panTo(p, o = {}) { this.gl.easeTo({ center: llOf(p), duration: (o.duration || .5) * 1000, padding: this.pad() }); }
    fitBounds(pts, o = {}) {
      const b = new maplibregl.LngLatBounds();
      pts.forEach(p => b.extend(llOf(p)));
      const pd = o.padding ? o.padding[0] : 40, P = this.pad();
      try { this.gl.fitBounds(b, { padding: { top: pd + P.top, bottom: pd + P.bottom, left: pd + P.left, right: pd + P.right }, maxZoom: o.maxZoom || 17, duration: 0, bearing: this.gl.getBearing(), pitch: this.gl.getPitch() }); } catch (_) {}
    }
    /** Pop-up nicht unter Leisten verstecken */
    keepVisible(ll, top, bottom, el) {
      if (el) {                                       // echte Größe des Fensters → so verschieben, dass es ganz frei liegt
        const c = this.gl.getContainer().getBoundingClientRect(), r = el.getBoundingClientRect();
        const dy = r.top - c.top < top ? r.top - c.top - top : r.bottom - c.top > c.height - bottom ? r.bottom - c.top - (c.height - bottom) : 0;
        const dx = r.left - c.left < 8 ? r.left - c.left - 8 : r.right - c.left > c.width - 8 ? r.right - c.left - (c.width - 8) : 0;
        if (dx || dy) this.gl.panBy([dx, dy], { duration: 300 });
        return;
      }
      const pt = this.gl.project(ll), H = this.gl.getContainer().clientHeight, W = this.gl.getContainer().clientWidth;
      const need = pt.y - 160 < top ? pt.y - 160 - top : pt.y > H - bottom ? pt.y - (H - bottom) : 0;
      const half = 120, side = pt.x - half < 8 ? pt.x - half - 8 : pt.x + half > W - 8 ? pt.x + half - (W - 8) : 0;   // nicht links/rechts abschneiden
      if (need || side) this.gl.panBy([side, need], { duration: 300 });
    }
  }
  /** Kreis (Genauigkeit des Standorts) als GeoJSON-Polygon */
  function circleGeo(lat, lon, r) {
    const c = [], k = Math.cos(lat * Math.PI / 180);
    for (let i = 0; i <= 48; i++) { const a = i / 48 * 2 * Math.PI; c.push([lon + r * Math.sin(a) / (111320 * k), lat + r * Math.cos(a) / 110540]); }
    return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [c] } };
  }
  const mapStyle = () => MAP_STYLES[settings.mapStyle] ? settings.mapStyle : 'vec';
  const Map_ = {
    map: null, tiles: null, layers: null, poiLayer: null, me: null, full: false, lastFit: '',
    place() {                       // Karte in den passenden Platz hängen (Handy: im Ergebnis, breit: rechts, Vollbild: direkt in die Seite)
      const wrap = $('#map-wrap'), slot = this.full ? document.body : wide() ? $('#map-slot-desktop') : route ? $('#map-slot-mobile') : $('#map-slot-home');
      if (wrap.parentNode !== slot) {
        slot.appendChild(wrap);
        // neuer Platz = neue Größe → neu einpassen, sobald das Layout steht
        this.lastFit = '';
        if (this.map) setTimeout(() => { this.map.invalidateSize(); this.lastFit = ''; this.render(true); }, 120);
      }
    },
    ensure() {
      if (!window.maplibregl) return null;
      this.place();
      if (this.map) return this.map;
      this.map = new GLMap($('#map'));
      this.layers = new GLLayer(this.map);
      this.poiLayer = new GLLayer(this.map);
      this.setTiles();
      this.map.gl.on('style.load', () => { this.styleReady = true; this.onBase(); Me.accDraw(); Van.restyle(); });
      this.map.on('dragstart', () => { this.stopPlay(); this.peeking = 0; Me.pause(); });
      this.map.gl.on('rotate', () => { Me.rotate(); this.compassDraw(); }); this.map.gl.on('pitch', () => this.compassDraw());
      this.map.gl.on('pitchend', () => this.sync3d()); this.map.gl.on('rotateend', () => this.sync3d());
      this.map.gl.on('click', () => this.map.closePopup());
      this.map.gl.on('idle', () => Me.resnap());
      this.map.gl.on('zoom', () => Me.zoomCheck());
      // Finger auf der Karte: Blickrichtung greift nicht ein (sonst bricht sie Zoomen und Schieben ab)
      const touch = e => { this.touching = e.originalEvent && e.originalEvent.touches ? e.originalEvent.touches.length : 0; if (this.touching > 1) Me.userZoom(); if (!this.touching) Me.hold(400); };
      ['touchstart', 'touchend', 'touchcancel'].forEach(k => this.map.gl.on(k, touch));
      this.map.gl.on('wheel', () => { Me.userZoom(); Me.hold(400); });
      this.tileErr = 0;
      this.map.gl.on('error', e => {
        // Eine ungültige Ebene darf nie die ganze Karte leer lassen → diese Ebene weglassen und Stil neu setzen
        const m = e && e.error && /^layers\[(\d+)\]/.exec(e.error.message || '');
        if (m && this.lastStyle && (this.styleFix = (this.styleFix || 0) + 1) < 5) {
          console.warn('Kartenstil: Ebene entfernt –', e.error.message);
          this.lastStyle.layers.splice(+m[1], 1); this.styleReady = false; this.map.gl.setStyle(this.lastStyle, { diff: false }); return;
        }
        // Kacheln dieses Stils lassen sich nicht laden → einmal Bescheid geben
        if (!e || !e.sourceId || e.sourceId !== 'base') return;
        if (++this.tileErr === 12) toast('Dieser Kartenstil lädt gerade nicht – über den Ebenen-Knopf einen anderen wählen', 4000);
      });
      return this.map;
    },
    /** 3D-Knopf: Karte neigen (Gebäude in 3D) oder wieder flach und nach Norden */
    toggle3d() {
      const gl = this.map && this.map.gl; if (!gl) return;
      if (Me.driveView()) {                          // beim Fahren: geneigte Ansicht dauerhaft an oder aus
        settings.driveFlat = !settings.driveFlat; persist(); Me.cam(700);
        toast(settings.driveFlat ? 'Fahransicht flach' : 'Fahransicht geneigt'); return;
      }
      const head = Me.headOn();                      // Blickrichtung an: nur neigen, nicht nach Norden drehen
      const tilted = gl.getPitch() > 5 || (!head && Math.abs(gl.getBearing()) > 2);
      Me.hold(750);
      gl.easeTo(tilted ? { pitch: 0, bearing: head ? gl.getBearing() : 0, duration: 600 } : { pitch: 60, zoom: Math.max(gl.getZoom(), 16.5), duration: 700 });
      if (!tilted) toast('3D: mit zwei Fingern hoch/runter wischen = neigen, drehen = drehen', 3200);
    },
    compassDraw() {
      const gl = this.map && this.map.gl, n = $('#map-compass .needle'); if (!gl || !n) return;
      n.style.transform = `rotate(${-gl.getBearing()}deg)`;
      $('#map-compass').classList.toggle('turned', Math.abs(gl.getBearing()) > 1 || gl.getPitch() > 5);
    },
    sync3d() { const gl = this.map && this.map.gl; const b = $('#map-3d'); if (gl && b) b.classList.toggle('on', gl.getPitch() > 5); },
    async setTiles() {
      if (!this.map) return;
      const st = MAP_STYLES[mapStyle()], dark = mapDark();
      const token = this.styleToken = (this.styleToken || 0) + 1;
      let style = st.vector ? await vecStyle(dark, true) : rasterStyle(st, dark);
      if (token !== this.styleToken) return;
      if (!style) { toast('Karte gerade nicht erreichbar – Kartenstil „Deutschland“ wird genutzt', 3500); style = rasterStyle(MAP_STYLES.de, dark); }
      this.tileErr = 0; this.styleFix = 0; this.lastStyle = style; this.styleReady = false;
      this.map.gl.setStyle(style, { diff: false });
    },
    cycleStyle() {
      const keys = Object.keys(MAP_STYLES);
      settings.mapStyle = keys[(keys.indexOf(mapStyle()) + 1) % keys.length]; persist(); this.setTiles();
      const old = $('#map-wrap .map-style-chip'); if (old) old.remove();
      const chip = document.createElement('div'); chip.className = 'map-style-chip'; chip.textContent = MAP_STYLES[mapStyle()].name;
      $('#map-wrap').appendChild(chip); setTimeout(() => chip.remove(), 1400);
    },
    // Stopp-Nadel steht ÜBER der Adresse (Spitze zeigt aufs Haus) → die Hausnummer darunter bleibt lesbar
    // Punkt genau auf der Adresse, Blase schräg darüber daneben → Hausnummer (knapp unter dem Punkt) bleibt frei
    pin(p, html, cls, center) {
      if (center) return new GLMarker(p, { html: `<div class="pin ${cls || ''}">${html}</div>` });
      return new GLMarker(p, { html: `<div class="pin ${cls || ''}">${html}</div>`, anchor: 'bottom', offset: [0, -20] });
    },
    render(refit) {
      const depot = settings.depot;
      const hasStops = stops.some(s => s.status === 'ok');
      $('#map-empty').hidden = hasStops || !!route;
      const m = this.ensure(); if (!m || !depot) return;
      this.rendering = true; this.reopen = null;
      this.layers.clearLayers();
      const bounds = [[depot.lat, depot.lon]];
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

      this.glRoute(m.gl, route ? route.geometry : null, accent);
      if (route) {
        const cur = currentIndex();
        route.order.forEach((id, i) => {
          const s = stopById(id); if (!s) return;
          const cls = route.done[id] === 'skip' ? 'done skipped' : route.done[id] ? 'done' : (i === cur ? 'current' : '');
          const pk = s.pk || 1;
          const parts = s.label.split(','), street = parts[0], town = parts.slice(1, 3).join(',').replace(/\b\d{5}\b\s*/, '').trim();
          const zi = route.done[id] || !zonesOnMap() ? null : zoneIdx(id);
          const st0 = route.done[id] === 'skip' ? 'skip' : route.done[id] ? 'done' : 'open';
          const pq = s.poi ? null : Geo.parseQuery(s.query);
          const pStreet = s.poi ? street : (pq.street || street), pHn = pq && pq.housenumber ? pq.housenumber : '';
          // Groß in der Blase: Paketzahl · kleines Schild oben links: Stopp-Nummer
          const badges = `<i class="pnr" title="Stopp ${i + 1}">${i + 1}</i>${zi != null ? `<i class="pz" style="--zc:${ZONE_COLORS[zi]}" title="Bereich ${ZONE_LETTERS[zi]}">${ZONE_LETTERS[zi]}</i>` : ''}`;
          // Fenster am Punkt: breit statt hoch – links Straße klein, rechts Pakete und Knöpfe; erledigte lassen sich wieder öffnen
          const mk = this.pin(s, (cls === 'current' ? pinBox(s) : pinBoxSm(pk, st0 === 'skip')) + badges, cls + (cls === 'current' ? ' boxed' : ' boxsm') + (zi == null ? ' nozone' : '')).bindPopup(`<div class="pq pq-two ${st0}">
            <div class="pq-top"><span class="pq-pk" title="${pk} Paket${pk === 1 ? '' : 'e'}">${ICON.box}<b>${pk}</b></span><span class="pq-txt"><b>${esc(pStreet)}${pHn ? ` <em>${esc(pHn)}</em>` : ''}</b></span>${zi != null ? `<span class="pq-zone" style="--zc:${ZONE_COLORS[zi]}" title="Bereich ${ZONE_LETTERS[zi]}">${ZONE_LETTERS[zi]}</span>` : ''}</div>${szHtml(s, 'pq')}
            <div class="pq-bot">${st0 === 'open'
              ? `<button type="button" class="pq-b ok" data-pin-done="${id}" aria-label="Erledigt">${ICON.check}</button><button type="button" class="pq-b skip" data-pin-skip="${id}" aria-label="Überspringen">${ICON.skip}</button>`
              : `<button type="button" class="pq-b undo" data-pin-${st0 === 'skip' ? 'skip' : 'done'}="${id}" aria-label="Wieder offen" title="Wieder offen">${ICON.undo}</button>`}<a class="pq-b go" href="${navUrl(s)}" target="_blank" rel="noopener" aria-label="Navigieren">${ICON.nav}</a>${st0 === 'open' ? '' : `<button type="button" class="pq-b list" data-pin-focus="${id}" aria-label="In der Liste zeigen">${ICON.list}</button>`}</div></div>`,
            { offset: { bottom: [0, -64], top: [0, 6], left: [22, -34], right: [-22, -34], 'bottom-left': [0, -64], 'bottom-right': [0, -64], 'top-left': [0, 6], 'top-right': [0, 6] }, className: 'pin-popup pq-popup', anchor: 'bottom', padTop: this.full && !wide() ? 350 : this.full ? 80 : 10, padBottom: this.full && !wide() ? 200 : 16, maxWidth: 260 })
            .on('popupopen', () => { if (!this.rendering) this.popId = id; }).on('popupclose', () => { if (!this.rendering) this.popId = null; }).addTo(this.layers);
          if (this.popId === id) this.reopen = mk;
          const pinEl = this.pinEls[id] = mk.getElement().querySelector('.pin');
          // Abgehakt: Paket hüpft, bekommt einen Haken und wird klein; danach hebt sich das nächste. Bei erneutem Zeichnen läuft es weiter statt neu
          const fxAge = this.fx ? Date.now() - this.fx.at : Infinity;
          if (fxAge < 1000 && route.done[this.fx.id] && (id === this.fx.id || cls === 'current')) {
            pinEl.classList.add(cls === 'current' ? 'fx-rise' : st0 === 'skip' ? 'fx-skip' : 'fx-done');
            pinEl.style.setProperty('--fx', -fxAge + 'ms');
          }
          if (cls === 'current') mk.setZIndexOffset(1000);
          bounds.push([s.lat, s.lon]);
        });
        route.geometry.forEach(c => bounds.push(c));
      } else {
        this.seen = this.seen || new Set();
        stops.filter(s => s.status === 'ok').forEach(s => {
          const fresh = !this.seen.has(s.id); this.seen.add(s.id);        // neue Adressen „fallen“ auf die Karte
          this.pin(s, s.pk && s.pk > 1 ? `<span>${s.pk}</span>` : '', 'dot' + (fresh ? ' drop' : '')).bindTooltip(esc(s.label)).addTo(this.layers); bounds.push([s.lat, s.lon]);
        });
      }
      this.pin(depot, HOME_ICON, 'depot', true).bindTooltip(esc(depot.name)).setZIndexOffset(-50).addTo(this.layers);
      this.renderPois();
      if (this.reopen) this.reopen.openPopup(true);
      this.rendering = false;
      // nur neu einpassen, wenn sich die Punkte geändert haben – nicht bei jedem Haken
      const key = (route ? route.order.join() : stops.filter(s => s.status === 'ok').map(s => s.id).join()) + '|' + depot.lat + '|' + this.zoomOn();
      $('#map-zoom').classList.toggle('on', this.zoomOn()); $('#map-zoom').hidden = !route;
      if (key === this.lastFit && !refit) return;
      this.lastFit = key;
      setTimeout(() => {
        m.invalidateSize();
        const nx = Me.following() ? null : this.nextStop();
        if (Me.driveView()) Me.cam(600);
        else if (Me.following()) { const q = Me.show || Me.pos; m.setView([q.lat, q.lon], Math.max(17, m.getZoom())); }
        else if (nx) m.setView([nx.lat, nx.lon], Math.max(17, m.getZoom() > 17.5 ? m.getZoom() : 17));
        else if (bounds.length > 1) m.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 }); else m.setView(bounds[0], 13);
      }, 50);
    },
    /** Vektorkarte: Route unter die Straßennamen legen, damit Namen und Hausnummern lesbar bleiben */
    /** Wo liegt jeder Stopp auf der Routenlinie? (Meter ab Start) – aus den Teilstrecken des Routendienstes.
        Nicht einfach der nächste Linienpunkt: Führt die Route zweimal durch eine Straße, träfe das leicht die spätere Durchfahrt. */
    stopIdx() {
      const G = route.geometry, n = route.order.length, L = route.legs || [];
      if (this._idxG === G && this._idxKey === route.order.join()) return this._idx;
      const cum = [0];
      for (let j = 1; j < G.length; j++) cum.push(cum[j - 1] + Geo.haversine(G[j - 1][0], G[j - 1][1], G[j][0], G[j][1]));
      const total = cum[cum.length - 1], sum = L.reduce((a, l) => a + l.dist, 0);
      let at;
      if (this.straight()) at = route.order.map((_, i) => cum[Math.min(i + 1, cum.length - 1)]);
      else if (sum > 0 && (L.length === n || L.length === n + 1)) { let d = 0; at = route.order.map((_, i) => (d += L[i].dist) * total / sum); }
      else {                                    // alte Tour ohne passende Teilstrecken → nächster Linienpunkt, der Reihe nach
        let from = 0;
        at = route.order.map(id => {
          const s = stopById(id); let best = from, bd = Infinity;
          if (s) for (let j = from; j < G.length; j++) { const d = (G[j][0] - s.lat) ** 2 + ((G[j][1] - s.lon) * .62) ** 2; if (d < bd) { bd = d; best = j; } }
          from = best; return cum[best];
        });
      }
      this._idxG = G; this._idxKey = route.order.join(); return this._idx = { cum, at, total };
    },
    /** Ohne Routendienst besteht die Linie nur aus den Stopps selbst (Luftlinie) */
    straight() { return !!route && !!route.geometry && route.geometry.length <= route.order.length + 2; },
    /** Stück einer Linie zwischen zwei Stellen (Meter ab Start) */
    slice(G, cum, a, b) {
      const pt = d => { let j = 1; while (j < cum.length - 1 && cum[j] < d) j++; const l = cum[j] - cum[j - 1], f = l ? Math.max(0, Math.min(1, (d - cum[j - 1]) / l)) : 0; return [G[j - 1][0] + f * (G[j][0] - G[j - 1][0]), G[j - 1][1] + f * (G[j][1] - G[j - 1][1])]; };
      if (b - a < .5) return [];
      return [pt(a), ...G.filter((_, j) => cum[j] > a && cum[j] < b), pt(b)];
    },
    /** Standort auf ein Linienstück setzen → { d: Abstand, at: Meter ab Start } */
    project(G, cum, a, b, pos) {
      const kx = Math.cos(pos.lat * Math.PI / 180), px = pos.lon * kx, py = pos.lat;
      let best = { d: Infinity, at: a };
      for (let j = 0; j < G.length - 1; j++) {
        if (cum[j + 1] < a || cum[j] > b) continue;
        const ax = G[j][1] * kx, ay = G[j][0], bx = G[j + 1][1] * kx, by = G[j + 1][0], L = (bx - ax) ** 2 + (by - ay) ** 2;
        const f = L ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L)) : 0;
        const at = Math.max(a, Math.min(b, cum[j] + f * (cum[j + 1] - cum[j])));
        const d = Geo.haversine(ay + f * (by - ay), (ax + f * (bx - ax)) / kx, pos.lat, pos.lon);
        if (d < best.d) best = { d, at };
      }
      return best;
    },
    /** Route teilen: gefahren (grau), Weg zum nächsten Ziel (kräftig blau) und der Rest der Tour (blasser) */
    routeParts() {
      const G = route.geometry; if (!G || G.length < 2) return { done: [], next: [], rest: [] };
      const cur = currentIndex(), { cum, at, total } = this.stopIdx(), n = at.length;
      if (cur === -1 && !route.roundtrip) return { done: G, next: [], rest: [] };
      const lo = cur === -1 ? at[n - 1] || 0 : cur > 0 ? at[cur - 1] : 0, hi = cur === -1 ? total : at[cur];
      const goal = cur === -1 ? settings.depot : stopById(route.order[cur]);
      const pos = Me.pos && Date.now() - (Me.pos.t || 0) < 60000 ? Me.pos : null;
      const rest = this.slice(G, cum, hi, total);
      let from = lo;
      if (pos || this.straight()) {
        const pr = pos && !this.straight() ? this.project(G, cum, lo, hi, pos) : null;
        if (pr && pr.d <= 60) from = pr.at;
        else if (goal) {                         // abseits der Route (oder nur Luftlinie) → eigener Weg von dir zum Ziel
          const start = pos || (cur > 0 ? stopById(route.order[cur - 1]) : settings.depot);
          const way = this.detour(start, goal);
          if (way) return { done: this.slice(G, cum, 0, lo), next: way, rest };
        }
      }
      return { done: this.slice(G, cum, 0, from), next: this.slice(G, cum, from, hi), rest };
    },
    /** Weg auf echten Straßen von dir zum nächsten Ziel. Neu geholt wird nur, wenn nötig (höchstens alle 10 s). */
    _way: null,
    detour(from, goal) {
      const key = goal.lat + ',' + goal.lon, w = this._way && this._way.key === key ? this._way : null;
      const pr = w && this.project(w.G, w.cum, 0, w.cum[w.cum.length - 1], from);
      const ok = pr && pr.d <= 60;
      if (!ok && Geo.haversine(from.lat, from.lon, goal.lat, goal.lon) > 60 && navigator.onLine && !this._wayBusy) {
        const again = ms => { clearTimeout(this._wayR); this._wayR = setTimeout(() => { this._progT = 0; if (document.visibilityState === 'visible') this.progress(); }, ms); };
        const wait = (this._wayT || 0) + (this._wayKey !== key ? 3000 : 10000) - Date.now();
        if (wait > 0) again(wait + 50);
        else {
          this._wayBusy = true; this._wayT = Date.now(); this._wayKey = key;
          Geo.route([from, goal]).then(R => {
            if (R.source !== 'osrm' || R.geometry.length < 2) { this._wayT = Date.now() + 20000; return; }      // Dienst überlastet → länger warten
            const cum = [0]; for (let j = 1; j < R.geometry.length; j++) cum.push(cum[j - 1] + Geo.haversine(...R.geometry[j - 1], ...R.geometry[j]));
            this._way = { key, G: R.geometry, cum };
          }).finally(() => { this._wayBusy = false; again(0); });
        }
      }
      return ok ? this.slice(w.G, w.cum, pr.at, w.cum[w.cum.length - 1]) : null;
    },
    /** Vektorkarte: Route unter die Straßennamen legen, damit Namen und Hausnummern lesbar bleiben */
    glRoute(gl, geom, accent, light) {
      const line = c => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: (c || []).map(([a, b]) => [b, a]) } });
      const run = () => {
        try {
          const dark = mapDark();
          const parts = geom && route ? this.routeParts() : { done: [], next: [], rest: geom || [] };
          if (!geom && !gl.getSource('tp-route')) return;
          const fresh = !gl.getSource('tp-route');
          if (fresh) {
            const sym = (gl.getStyle().layers.find(l => l.type === 'symbol') || {}).id, join = { 'line-join': 'round', 'line-cap': 'round' };
            const w = (a, b) => ['interpolate', ['linear'], ['zoom'], 12, a, 17, b];
            gl.addSource('tp-route-done', { type: 'geojson', data: line(parts.done) });
            gl.addSource('tp-route', { type: 'geojson', data: line(parts.rest) });
            gl.addSource('tp-route-next', { type: 'geojson', data: line(parts.next) });
            gl.addLayer({ id: 'tp-route-done', type: 'line', source: 'tp-route-done', layout: join, paint: { 'line-width': w(3, 6), 'line-opacity': .85 } }, sym);
            gl.addLayer({ id: 'tp-route-case', type: 'line', source: 'tp-route', layout: join, paint: { 'line-width': w(6, 10), 'line-opacity': .5 } }, sym);
            gl.addLayer({ id: 'tp-route-line', type: 'line', source: 'tp-route', layout: join, paint: { 'line-width': w(3, 6), 'line-opacity': .5 } }, sym);
            gl.addLayer({ id: 'tp-route-next-case', type: 'line', source: 'tp-route-next', layout: join, paint: { 'line-width': w(9, 16), 'line-opacity': .9 } }, sym);
            gl.addLayer({ id: 'tp-route-next', type: 'line', source: 'tp-route-next', layout: join, paint: { 'line-width': w(5, 10), 'line-opacity': 1 } }, sym);
          } else { gl.getSource('tp-route').setData(line(parts.rest)); gl.getSource('tp-route-next').setData(line(parts.next)); gl.getSource('tp-route-done').setData(line(parts.done)); }
          if (light && !fresh) return;                      // nur neue Position: Stopps und Farben bleiben, wie sie sind
          // Stopp-Adresse: gefüllter Kreis mit der Hausnummer groß in Weiß (blau = offen, grau = erledigt, orange = übersprungen)
          const cIdx = route ? currentIndex() : -1;
          const ring = { type: 'FeatureCollection', features: route && geom ? route.order.map((id, i) => { const st = stopById(id); if (!st) return null;
            const hn = st.poi ? '' : (Geo.parseQuery(st.query).housenumber || '');
            return { type: 'Feature', properties: { s: route.done[id] === 'skip' ? 'skip' : route.done[id] ? 'done' : i === cIdx ? 'cur' : 'open', hn }, geometry: { type: 'Point', coordinates: [st.lon, st.lat] } }; }).filter(Boolean) : [] };
          const col = ['match', ['get', 's'], 'done', '#8E99AB', 'skip', '#F57C00', accent];
          if (!gl.getSource('tp-stops')) {
            gl.addSource('tp-stops', { type: 'geojson', data: ring });
            gl.addLayer({ id: 'tp-stop-ring', type: 'circle', source: 'tp-stops', paint: {
              'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 4, 15.5, 7, 16.5, 12, 18, 15, 20, 19],
              'circle-color': col, 'circle-opacity': 1,
              'circle-stroke-width': ['match', ['get', 's'], 'cur', 3.5, 2.5], 'circle-stroke-color': '#FFFFFF' } });
            gl.addLayer({ id: 'tp-stop-hn', type: 'symbol', source: 'tp-stops', minzoom: 16,
              layout: { 'text-field': ['get', 'hn'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 16, 12, 18, 15, 20, 19],
                'text-allow-overlap': true, 'text-ignore-placement': true },
              paint: { 'text-color': '#FFFFFF', 'text-halo-color': 'rgba(0,0,0,.35)', 'text-halo-width': 1 } });
          } else gl.getSource('tp-stops').setData(ring);
          gl.setPaintProperty('tp-stop-ring', 'circle-color', col);
          // vor dir: kräftiges Blau mit Rand · gefahren: Grau
          gl.setPaintProperty('tp-route-case', 'line-color', dark ? '#000' : '#fff');
          gl.setPaintProperty('tp-route-line', 'line-color', accent);
          // Ohne Routendienst ist die Linie nur Luftlinie von Stopp zu Stopp → dünn gestrichelt, damit sie nicht wie ein Weg aussieht
          const straight = !!geom && this.straight();
          gl.setPaintProperty('tp-route-line', 'line-dasharray', straight ? [1.2, 1.6] : [1, 0]);
          gl.setPaintProperty('tp-route-case', 'line-opacity', straight ? 0 : .5);
          gl.setPaintProperty('tp-route-next-case', 'line-color', dark ? '#000' : '#fff');
          gl.setPaintProperty('tp-route-next', 'line-color', accent);
          if (straight) this.fixGeometry();
          gl.setPaintProperty('tp-route-done', 'line-color', dark ? '#6B7689' : '#9AA3B2');
        } catch (e) { console.warn('Route in Vektorkarte:', e); }
      };
      // Nicht isStyleLoaded(): das ist auch „nein“, solange nur Kacheln nachladen – beim Fahren also fast immer.
      // Ist der Stil selbst noch nicht da, zeichnet „style.load“ gleich alles neu.
      if (this.styleReady) run();
    },
    /** Route war nur Luftlinie (Routendienst nicht erreichbar) → später im Hintergrund die echten Straßen nachladen */
    async fixGeometry() {
      if (!route || this._fixing || !navigator.onLine || Date.now() - (this._fixT || 0) < 60000) return;
      this._fixing = true; this._fixT = Date.now();
      try {
        const pts = [settings.depot, ...route.order.map(stopById).filter(Boolean), ...(route.roundtrip ? [settings.depot] : [])];
        const R = await Geo.route(pts);
        if (R.source === 'osrm' && route && route.order.length + (route.roundtrip ? 2 : 1) === pts.length) {
          route.geometry = R.geometry; route.legs = R.legs; this._idxKey = null; persist(); this.render();
        }
      } catch (_) {} finally { this._fixing = false; }
    },
    /** Bei neuer Position nur die Linie nachziehen (höchstens alle 3 s, beim Fahren jede Sekunde) */
    progress() {
      if (!this.map || !route || Date.now() - (this._progT || 0) < (Me.drive ? 900 : 3000)) return;
      this._progT = Date.now(); this.poiBtn();
      this.glRoute(this.map.gl, route.geometry, getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), true);
    },
    onBase() { if (this.map && settings.depot) this.render(); },
    renderPois() {
      if (!this.poiLayer) return;
      this.poiLayer.clearLayers();
      this.poiBtn();
      const list = settings.pois && route ? Pois.list : [];
      list.forEach(p => {
        const st = Pois.state(p);
        new GLMarker(p, { z: -200, html: `<div class="poi-pin ${p.kind} ${st.open === false ? 'closed' : ''}">${p.kind === 'locker' ? 'P' : MAIL_ICON}</div>` })
          .bindTooltip(esc(p.name)).on('click', () => openPoiSheet(p.id)).addTo(this.poiLayer);
      });
    },
    /** Knopf links: kleines Ausrufezeichen, sobald eine Paketstelle in der Nähe ist; grau = ausgeschaltet */
    poiBtn() {
      const b = $('#poi-btn'), near = settings.pois && route ? Pois.near() : [];
      b.hidden = !route;
      b.classList.toggle('off', !settings.pois);
      b.classList.toggle('near', near.length > 0);
      b.setAttribute('aria-label', !settings.pois ? 'Paketstellen (ausgeschaltet)' : near.length ? `Paketstellen: ${near.length} in der Nähe` : 'Paketstellen an der Route');
    },
    // Mitzoomen zum nächsten Stopp – für Vollbild und kleine Karte getrennt ein-/ausschaltbar
    zoomOn() { return this.full || wide() ? settings.zoomFull !== false : !!settings.zoomSmall; },
    nextStop() { const cur = currentIndex(); return route && cur !== -1 && this.zoomOn() ? stopById(route.order[cur]) : null; },
    toggleZoom() {
      const k = this.full || wide() ? 'zoomFull' : 'zoomSmall';
      settings[k] = !this.zoomOn(); persist();
      toast(this.zoomOn() ? 'Karte folgt dem nächsten Stopp' : 'Karte zeigt die ganze Tour');
      this.lastFit = ''; this.render(true);
    },
    flyTo(p, zoom = 17, duration = .6) { if (this.map) this.map.flyTo([p.lat, p.lon], zoom, { duration }); },
    /* Kurz zeigen, wo der nächste Stopp liegt: herauszoomen (Standort + Stopp), Blase aufblinken, dann zurück */
    peeking: 0,
    async peek(s) {
      if (!this.map || !s || !Number.isFinite(s.lat) || this.playing) return;
      const gl = this.map.gl, tok = ++this.peekTok || (this.peekTok = 1);
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const me = Me.pos ? (Me.show || Me.pos) : null, follow = Me.following(), z0 = gl.getZoom();
      this.peeking = tok; this.peekT = Date.now();
      this.map.closePopup();
      if (me) {
        const b = new maplibregl.LngLatBounds([me.lon, me.lat], [me.lon, me.lat]); b.extend([s.lon, s.lat]);
        const P = this.map.pad(), H = gl.getContainer().clientHeight;
        // Der Kartenabstand der Fahransicht zählt sonst doppelt → kurz auf null rechnen (wird nicht sichtbar)
        const zero = { top: 0, bottom: 0, left: 0, right: 0 }, was = gl.getPadding();
        gl.setPadding(zero);
        const cam = gl.cameraForBounds(b, { padding: { top: 90 + P.top, bottom: Math.min(H * .35, 110 + P.bottom), left: 60 + P.left, right: 60 + P.right }, maxZoom: 17, bearing: gl.getBearing() });
        gl.setPadding(was);
        if (cam) gl.easeTo({ padding: zero, center: cam.center, zoom: Math.min(cam.zoom, 17), bearing: gl.getBearing(), ...(Me.headOn() ? { pitch: 0 } : {}), duration: 1200, essential: true });
      } else this.map.flyTo([s.lat, s.lon], 16, { duration: 1.2 });
      await wait(1250); if (this.peeking !== tok) return;
      const pin = this.pinEls[s.id]; if (pin) { pin.classList.remove('flash'); void pin.offsetWidth; pin.classList.add('flash'); }
      await wait(1600); if (this.peeking !== tok) return;
      this.peeking = 0; Me.hold(1150);
      if (follow && Me.following()) { const q = Me.show || Me.pos; this.map.flyTo([q.lat, q.lon], Math.max(z0, 17), { duration: 1.1 }); }
      else if (!me || this.zoomOn()) this.map.flyTo([s.lat, s.lon], 17, { duration: 1.1 });
    },
    visible() { return this.map && (this.full || wide() || (!$('#result').hidden && $('#map-wrap').getBoundingClientRect().bottom > 0)); },
    /* Route abspielen: Stopp für Stopp hinfliegen, dann wieder alles zeigen */
    playing: 0,
    async play(max = Infinity) {
      if (!route || !this.map) return;
      if (this.playing) return this.stopPlay();
      const run = ++this.playToken || (this.playToken = 1);
      this.playing = run; document.querySelector('#map-play')?.classList.add('on');
      const ids = route.order.filter(id => !route.done[id]).slice(0, max);
      const wait = ms => new Promise(r => setTimeout(r, ms));
      for (const id of ids) {
        if (this.playing !== run) return;
        const s = stopById(id); if (!s) continue;
        this.map.flyTo([s.lat, s.lon], 17, { duration: 1.1 });
        await wait(1150);
        const pin = this.pinEls[id]; if (pin) { pin.classList.remove('flash'); void pin.offsetWidth; pin.classList.add('flash'); }
        await wait(650);
      }
      if (this.playing !== run) return;
      this.stopPlay(); this.lastFit = ''; this.render(true);
    },
    stopPlay() { this.playing = 0; document.querySelector('#map-play')?.classList.remove('on'); },
    pinEls: {},
    fx: null,                                                            // gerade abgehakter Stopp (für die kurze Animation)
    setFull(on, viaHistory) {
      if (on === this.full) return;
      this.full = on;
      $('#map-wrap').classList.toggle('full', on);
      document.body.classList.toggle('map-full', on);
      $('#map-close').hidden = !on; $('#map-full').hidden = on;
      this.place(); renderMapBar();
      if (this.map) this.map.padding = on && !wide() ? { top: 70, bottom: 190, left: 0, right: 0 } : null;
      if (on) history.pushState({ mapFull: true }, '');
      else if (!viaHistory && history.state && history.state.mapFull) history.back();
      this.syncTouch();
      setTimeout(() => {
        if (!this.map) return;
        this.map.invalidateSize(); this.lastFit = ''; this.render();
        if (on) Me.auto();
      }, 60);
    },
    syncTouch() {                    // eingebettet auf dem Handy: Antippen öffnet Vollbild, Seite bleibt scrollbar
      const inline = !this.full && !wide();
      $('#map-tap').hidden = !inline;
      if (!this.map) return;
      ['dragging', 'touchZoom', 'scrollWheelZoom', 'doubleClickZoom'].forEach(h => this.map[h][inline ? 'disable' : 'enable']());
      // klein und beim Öffnen des Vollbilds: immer flach (2D) und genordet – 3D nur über den 3D-Knopf
      if ((inline || this.full) && (this.map.gl.getPitch() > 0 || this.map.gl.getBearing() !== 0)) this.map.gl.jumpTo({ pitch: 0, bearing: 0 });
      this.sync3d();
    },
  };
  const MAIL_ICON = '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3.5 7.5 12 13l8.5-5.5"/></svg>';
  $('#map').addEventListener('click', e => {
    const f = e.target.closest('[data-pin-focus]'); if (f) { Map_.map.closePopup(); focusRouteItem(f.dataset.pinFocus); return; }
    const d = e.target.closest('[data-pin-done]'); if (d) { Map_.map.closePopup(); toggleDone(d.dataset.pinDone); return; }
    const sk = e.target.closest('[data-pin-skip]'); if (sk) { Map_.map.closePopup(); skipStop(sk.dataset.pinSkip); }
  });
  $('#map-tap').onclick = () => Map_.setFull(true);
  $('#map-full').onclick = () => Map_.setFull(true);
  $('#map-close').onclick = () => Map_.setFull(false);
  $('#map-layers').onclick = openLayerSheet;
  $('#map-3d').onclick = () => Map_.toggle3d();
  $('#map-zin').onclick = () => Map_.map && Me.userZoom() && Me.hold(300) && Map_.map.gl.zoomIn({ duration: 250 });
  $('#map-zout').onclick = () => Map_.map && Me.userZoom() && Me.hold(300) && Map_.map.gl.zoomOut({ duration: 250 });
  $('#map-compass').onclick = () => { Me.setHeadUp(false); const gl = Map_.map && Map_.map.gl; if (gl) gl.easeTo({ bearing: 0, pitch: 0, duration: 500 }); };
  addEventListener('online', () => Map_.setTiles()); addEventListener('offline', () => Map_.setTiles());
  $('#map-zoom').onclick = () => Map_.toggleZoom();
  /* ---------- Bildschirm anlassen (Screen Wake Lock) ----------
     Gilt, solange Tourplan sichtbar ist. Der Browser gibt die Sperre beim Wechseln der App frei → beim Zurückkommen neu holen. */
  const Awake = {
    lock: null, busy: false,
    btn() { const b = $('#map-awake'), on = !!this.lock; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); },
    async sync() {
      if (!settings.awake) { const l = this.lock; this.lock = null; this.btn(); if (l) await l.release().catch(() => {}); return true; }
      if (this.lock || this.busy || !navigator.wakeLock || document.visibilityState !== 'visible') return !!this.lock;
      this.busy = true;
      try {
        const l = await navigator.wakeLock.request('screen');
        l.addEventListener('release', () => { if (this.lock === l) { this.lock = null; this.btn(); } });
        if (settings.awake && !l.released) this.lock = l; else l.release().catch(() => {});
      } catch (_) {}
      this.busy = false; this.btn();
      return !!this.lock;
    },
    async toggle() {
      if (!navigator.wakeLock) return toast('Dieser Browser kann den Bildschirm nicht anlassen', 3500);
      settings.awake = !this.lock; persist();
      const ok = await this.sync();
      toast(!settings.awake ? 'Bildschirm geht wieder normal aus' : ok ? 'Bildschirm bleibt an, solange Tourplan offen ist' : 'Bildschirm lässt sich gerade nicht anlassen – Energiesparmodus ausschalten und nochmal tippen', settings.awake && !ok ? 4500 : 2800);
    },
  };
  $('#map-awake').onclick = () => Awake.toggle();
  document.addEventListener('visibilitychange', () => Awake.sync());
  // Manche Browser erlauben es erst nach einer Berührung → dann nachholen
  document.addEventListener('click', e => { if (settings.awake && !Awake.lock && !e.target.closest('#map-awake')) Awake.sync(); });
  Awake.sync();
  $('#map-headup').onclick = () => {
    if (settings.headUp) { Me.setHeadUp(false); Map_.map && Map_.map.gl.easeTo({ bearing: 0, pitch: 0, duration: 500 }); toast('Karte zeigt wieder nach Norden'); return; }
    Me.setHeadUp(true); settings.meOff = false; persist(); Me.start(true);
    toast('Karte dreht sich mit dir – beim Fahren geneigt und näher dran', 2800);
  };
  $('#map-locate').onclick = () => {
    if (Me.follow && Me.paused) { clearTimeout(Me.resumeT); Me.resume(); return; }                    // verschoben → sofort zurück zu dir
    if (Me.follow) { if (settings.headUp) { Me.setHeadUp(false); Map_.map.gl.easeTo({ bearing: 0, pitch: 0, duration: 500 }); } Me.stop(); settings.meOff = true; settings.follow = false; persist(); toast('Standort ausgeschaltet – antippen zum Einschalten'); }      // nur Antippen schaltet aus
    else { settings.meOff = false; persist(); Me.start(true); toast('Karte folgt dir – nochmal tippen zum Ausschalten', 2800); }
  };

  /* ---------- Eigener Standort mit Blickrichtung (Pfeil, Lieferwagen oder Punkt) ---------- */
  const ME_ICONS = {
    arrow: { name: 'Pfeil', svg: '<svg viewBox="0 0 44 44"><path d="M22 5 34 35 22 28.5 10 35Z" fill="#1A73E8" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>' },
    van: { name: 'Gelber Bus (3D)', svg: '<svg viewBox="0 0 44 44"><rect x="10.5" y="13" width="3.5" height="4.5" rx="1.2" fill="#6b5500"/><rect x="30" y="13" width="3.5" height="4.5" rx="1.2" fill="#6b5500"/><rect x="13" y="4.5" width="18" height="35" rx="5.5" fill="#FFCC00" stroke="#6b5500" stroke-width="1.6"/><path d="M15.2 11.8Q22 8.2 28.8 11.8L27.8 16.4Q22 14.6 16.2 16.4Z" fill="#26282B"/><rect x="15.5" y="19" width="13" height="17.5" rx="2" fill="#FFD84D"/><rect x="13.8" y="25" width="16.4" height="2.6" fill="#D40511"/></svg>' },
    dot: { name: 'Punkt', svg: '<svg viewBox="0 0 44 44"><path class="cone" d="M22 22 13 4h18Z" fill="#1A73E8" opacity=".28"/><circle cx="22" cy="22" r="8.5" fill="#1A73E8" stroke="#fff" stroke-width="3.5"/></svg>' },
  };
  /* ---------- Standort auf die Straße setzen ----------
     GPS liegt oft ein paar Meter daneben (auf Häusern, Höfen). Für die Anzeige wird der Punkt auf die nächste Straße
     gezogen: zuerst auf die eigene Route, sonst auf Straßen der Vektorkarte (bis 120 m, in Gebäuden ist GPS ungenau).
     Die Richtung folgt dann der Straße (passend zur Fahrtrichtung). Rechnen (Fortschritt, Ankunft) tut die App weiter mit dem echten GPS. */
  const ROAD_CLASSES = /^(motorway|trunk|primary|secondary|tertiary|minor|service|residential|living_street|unclassified|road|track)$/;
  function nearestOnLines(lines, pos) {
    const kx = Math.cos(pos.lat * Math.PI / 180), px = pos.lon * kx, py = pos.lat;
    let best = null;
    for (const L of lines) for (let j = 0; j < L.length - 1; j++) {
      const ax = L[j][0] * kx, ay = L[j][1], bx = L[j + 1][0] * kx, by = L[j + 1][1];
      const len = (bx - ax) ** 2 + (by - ay) ** 2; if (!len) continue;
      const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len));
      const lon = (ax + t * (bx - ax)) / kx, lat = ay + t * (by - ay), d = Geo.haversine(lat, lon, pos.lat, pos.lon);
      if (!best || d < best.d) best = { d, lat, lon, seg: Math.atan2((bx - ax), (by - ay)) * 180 / Math.PI };   // Richtung des Straßenstücks (0 = Nord)
    }
    return best;
  }
  /** Straßen rund um den Standort aus den geladenen Kartendaten – unabhängig von Zoom und Bildausschnitt. Kurz gemerkt, damit es beim Fahren schnell bleibt. */
  const Roads = {
    at: null, t: 0, main: [], side: [],
    near(gl, pos) {
      const now = Date.now(), fresh = this.at && Geo.haversine(this.at.lat, this.at.lon, pos.lat, pos.lon) < 100 && this.main.length && now - this.t < 20000;
      if (fresh) return this;
      const R = 350, dy = R / 111320, dx = dy / Math.cos(pos.lat * Math.PI / 180);
      const hit = L => { let a = 180, b = -180, c = 90, d = -90; for (const [x, y] of L) { if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y; } return a < pos.lon + dx && b > pos.lon - dx && c < pos.lat + dy && d > pos.lat - dy; };
      const main = [], side = [], src = (Map_.lastStyle && Map_.lastStyle.sources) || {};
      Object.keys(src).filter(k => src[k].type === 'vector' && gl.getSource(k)).forEach(k => gl.querySourceFeatures(k, { sourceLayer: 'transportation' }).forEach(f => {
        const c = f.properties.class || ''; if (!ROAD_CLASSES.test(c)) return;
        const g = f.geometry, to = /^(service|track)$/.test(c) ? side : main;
        (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []).forEach(L => { if (hit(L)) to.push(L); });
      }));
      this.at = { lat: pos.lat, lon: pos.lon }; this.t = now; this.main = main; this.side = side;
      return this;
    },
  };
  function snapRoad(pos, heading) {
    const out = (b, max) => {
      if (!b || b.d > max) return null;
      let h = (b.seg + 360) % 360;                        // Straßenrichtung, die näher an der bisherigen Fahrtrichtung liegt
      if (heading != null && Math.abs(((h - heading + 540) % 360) - 180) > 90) h = (h + 180) % 360;
      return { lat: b.lat, lon: b.lon, heading: h, snapped: true };
    };
    try {
      if (route && route.geometry && route.geometry.length > 1 && !Map_.straight()) {      // Luftlinien gehen quer durch Häuser
        const r = out(nearestOnLines([route.geometry.map(([a, b]) => [b, a])], pos), 25);
        if (r) return r;
      }
      const gl = Map_.map && Map_.map.gl;
      if (gl && Map_.styleReady) {
        const S = Roads.near(gl, pos), a = nearestOnLines(S.main, pos), b = nearestOnLines(S.side, pos);
        // Zufahrten und Feldwege nur, wenn sie deutlich näher sind als eine richtige Straße
        const r = out(b && (!a || b.d + 15 < a.d) ? b : a, 120);
        if (r) return r;
      }
    } catch (_) {}
    return { lat: pos.lat, lon: pos.lon, heading: null, snapped: false };
  }

  /* Eigenes 3D-Fahrzeug (GLB): bleibt nur auf diesem Gerät (IndexedDB), wird nie hochgeladen */
  const ModelStore = {
    db() { return new Promise((res, rej) => { const r = indexedDB.open('tp-model', 1); r.onupgradeneeded = () => r.result.createObjectStore('m'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async run(mode, f) { const db = await this.db(); return new Promise((res, rej) => { const t = db.transaction('m', mode), q = f(t.objectStore('m')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); },
    get() { return this.run('readonly', st => st.get('van')); },
    set(buf) { return this.run('readwrite', st => st.put(buf, 'van')); },
    del() { return this.run('readwrite', st => st.delete('van')); },
  };
  /* Gelber Bus als echtes 3D-Modell (three.js, wird erst bei Bedarf geladen) */
  const Van = {
    obj: null, loading: null, failed: false,
    on() { return settings.meIcon === 'van' && !Me.exact && !this.failed && !!window.WebGLRenderingContext; },
    ensure() {
      if (this.obj || this.failed) return Promise.resolve(this.obj);
      if (!this.loading) this.loading = import('./van3d.js').then(async m => {
        this.obj = m.createVan(Map_.map.gl); this.obj.add();
        const buf = await ModelStore.get().catch(() => null);
        if (buf) await this.obj.setModel(buf, settings.vanRot || 0).catch(e => { console.warn('Eigenes Modell:', e); toast('Eigenes 3D-Modell ließ sich nicht laden – eingebauter Bus wird gezeigt', 4000); });
        return this.obj; })
        .catch(e => { console.warn('3D-Bus nicht verfügbar:', e); this.failed = true; Me.redraw(); return null; });
      return this.loading;
    },
    sync() {
      if (!Map_.map) return;
      if (!this.on() || !Me.pos) { if (this.obj) this.obj.hide(); return; }
      this.ensure().then(o => { if (o && Me.pos && this.on()) { const q = Me.disp || Me.show || Me.pos; o.update(q.lat, q.lon, Me.dir()); } });
    },
    restyle() { if (this.obj) this.obj.add(); },
  };
  const Me = {
    watchId: null, marker: null, acc: null, pos: null, heading: null, follow: false, compassOn: false, first: true,
    html() { const k = !this.exact && ME_ICONS[settings.meIcon] ? settings.meIcon : 'arrow'; if (k === 'van' && Van.on()) return '<div class="me me-van3d"></div>'; return `<div class="me me-${k}${this.heading == null ? ' no-heading' : ''}"><div class="me-rot">${ME_ICONS[k].svg}</div></div>`; },
    redraw() {
      if (!this.marker) return;
      this.marker.setHtml(this.html());
      this.rotate();
    },
    rotate() {
      const el = this.marker && this.marker.getElement(); if (!el) return;
      const b = Map_.map ? Map_.map.gl.getBearing() : 0;
      Van.sync();
      const hd = this.dir();
      const r = el.querySelector('.me-rot'); if (r) r.style.transform = `rotate(${(hd || 0) - b}deg)`;
      el.firstElementChild.classList.toggle('no-heading', this.heading == null);
    },
    /** Fährst du gerade (oder stehst nur kurz, z. B. an der Ampel)? Dann zählt die Fahrtrichtung, nicht der Kompass. */
    driving() { return !!this.driveT && Date.now() - this.driveT < 90000; },
    /** Richtung für Pfeil und Karte: beim Fahren entlang der Straße, mit eingeschalteter Blickrichtung zu Fuß genau dorthin, wohin du dich drehst */
    dir() {
      const road = this.show && this.show.snapped && this.roadHeading != null && this.heading != null;
      return road && (!settings.headUp || this.driving()) ? this.roadHeading : this.heading;
    },
    /* Karte in Blickrichtung drehen: „vorwärts“ ist immer oben. Nur in der großen Karte, die kleine bleibt genordet. */
    headOn() { return !!settings.headUp && (Map_.full || wide()); },
    holdT: 0,
    hold(ms) { return this.holdT = Math.max(this.holdT, Date.now() + ms); },          // laufende Kamerafahrt nicht unterbrechen
    setHeadUp(on) { settings.headUp = on; persist(); this.btn(); this.rotate(); },
    /* Fahransicht (wie im Navi): beim Fahren geneigt, Zoom passend zum Tempo, du im unteren Drittel.
       Beim Halten wieder flach und einmal kurz der Weg zum nächsten Stopp. Gehört zum Knopf „Blickrichtung“. */
    drive: false, fastN: 0, fastT: 0, zoomT: 0,
    driveView() { return this.drive && this.headOn() && this.following(); },
    userZoom() { return this.zoomT = Date.now(); },              // selbst gezoomt → 30 s lang nicht automatisch zoomen
    driveCheck(speed) {
      const now = Date.now();
      if (speed != null) { if (speed > 1.5) this.fastT = now; this.fastN = speed > 3.5 ? this.fastN + 1 : 0; }
      if (!this.drive && this.fastN >= 2) { this.drive = true; Map_.peeking = 0; if (this.headOn()) this.holdT = 0; }
      else if (this.drive && now - this.fastT > 6000) {
        const view = this.driveView(); this.drive = false; this.fastN = 0;
        if (!view) return;
        const cur = currentIndex(), s = route && cur !== -1 ? stopById(route.order[cur]) : null;
        if (s && Geo.haversine(this.pos.lat, this.pos.lon, s.lat, s.lon) > 80 && now - (Map_.peekT || 0) > 60000 && !Map_.touching && !Map_.map.openPop) Map_.peek(s);
        else { this.hold(900); const q = this.show || this.pos; Map_.map.gl.easeTo({ center: [q.lon, q.lat], pitch: 0, zoom: 17.3, padding: Map_.map.pad(), duration: 900 }); }
      }
    },
    driveCam(gl) {
      const v = (this.pos.speed || 0) * 3.6, H = gl.getContainer().clientHeight, P = Map_.map.pad();
      const cur = currentIndex(), s = route && cur !== -1 ? stopById(route.order[cur]) : null;
      const near = s && Geo.haversine(this.pos.lat, this.pos.lon, s.lat, s.lon) < 150;
      const zoom = near ? 17.8 : v < 35 ? 17.4 : v < 60 ? 16.9 : v < 90 ? 16.1 : 15.4;
      return { pitch: settings.driveFlat ? 0 : 55, padding: { ...P, top: Math.max(P.top, Math.round((H - P.bottom) * .55)) },
        ...(Date.now() - this.zoomT > 30000 && Math.abs(zoom - gl.getZoom()) > .15 ? { zoom } : {}), easing: x => x };
    },
    /** Zeichen gleitet zur neuen Position, statt jede Sekunde zu springen */
    glide(to, ms) {
      cancelAnimationFrame(this.glideR);
      const a = this.disp, put = q => { this.disp = q; if (this.marker) this.marker.setLatLng([q.lat, q.lon]); Van.sync(); };
      if (!a || !ms || Geo.haversine(a.lat, a.lon, to.lat, to.lon) > 150) return put({ lat: to.lat, lon: to.lon });
      const t0 = performance.now(), step = t => {
        const f = Math.max(0, Math.min(1, (t - t0) / ms));
        put({ lat: a.lat + (to.lat - a.lat) * f, lon: a.lon + (to.lon - a.lon) * f });
        if (f < 1) this.glideR = requestAnimationFrame(step);
      };
      this.glideR = requestAnimationFrame(step);
    },
    /** Angezeigt wird der Punkt auf der Straße (nicht auf einem Gebäude). Im Stand bleibt er liegen, auch wenn das GPS etwas wandert. */
    snap(acc) {
      const a = this.anchor, p = this.pos;
      if (this.exact) {                          // ganz nah dran: echter Standort; im Stand nur kleines GPS-Zittern (bis 5 m) weglassen
        if (a && this.show && p.speed < 1 && Geo.haversine(this.show.lat, this.show.lon, p.lat, p.lon) < 5) return;
        this.show = { lat: p.lat, lon: p.lon, heading: null, snapped: false }; this.anchor = { lat: p.lat, lon: p.lon };
        return;
      }
      if (a && this.show && this.show.snapped && p.speed < 1 && Geo.haversine(a.lat, a.lon, p.lat, p.lon) < Math.max(12, Math.min(acc || 0, 40))) return;
      this.show = snapRoad(p, this.heading); this.anchor = this.show.snapped ? { lat: p.lat, lon: p.lon } : null;
      if (this.show.heading != null) this.roadHeading = this.show.heading;
    },
    /** Zwei klare Stufen: normal steht das Fahrzeug auf der Straße, sehr nah (ab Zoom 18,5) zeigt ein Pfeil den echten Standort.
        Zurück erst unter 18,2 – sonst würde es an der Grenze hin- und herspringen. */
    exact: false,
    zoomCheck() {
      const z = Map_.map.gl.getZoom(), on = this.exact ? z >= 18.2 : z >= 18.5;
      if (on === this.exact) return;
      this.exact = on; this.anchor = null;
      if (!this.pos || !this.marker) return;
      this.snap(); this.redraw(); this.glide(this.show, 300);
      clearTimeout(this.exactT); this.exactT = setTimeout(() => this.cam(400), 700);
    },
    /** Karte fertig geladen: Standort nachträglich auf die Straße setzen, falls sie vorher noch fehlte */
    resnap() {
      if (!this.pos || !this.marker || !this.show || this.show.snapped || this.exact) return;
      this.snap(); if (!this.show.snapped) return;
      this.glide(this.show, 0); this.rotate(); this.cam(400);
    },
    /** Karte auf dich zentrieren und (falls eingeschaltet) in deine Richtung drehen */
    cam(ms, turnOnly) {
      const gl = Map_.map && Map_.map.gl, q = this.show || this.pos;
      if (!gl || !q || !this.following() || Map_.peeking || Map_.playing || Map_.touching || Date.now() < this.holdT) return;
      let h = this.headOn() ? this.dir() : null;
      // Kleine Abweichungen ignorieren: zu Fuß wackelt das Handy in der Hand, beim Fahren ist die Richtung stabiler
      const still = h != null && Math.abs(((h - gl.getBearing() + 540) % 360) - 180) < (this.driving() ? 6 : 15);
      if (turnOnly) {
        if (h == null || Map_.map.openPop || Date.now() - (this.camT || 0) < 600 || still) return;
      }
      if (still) h = null;                       // nur mitlaufen, nicht drehen
      this.camT = Date.now();
      gl.easeTo({ center: [q.lon, q.lat], ...(h == null ? {} : { bearing: h }), duration: ms, padding: Map_.map.pad(), essential: true, ...(this.driveView() ? this.driveCam(gl) : {}) });
    },
    async compass(fromClick) {
      const ask = fromClick && !this.compassAsked && window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function';   // iPhone/iPad: Erlaubnis nur nach Antippen möglich
      if (this.compassOn && !ask) return;
      try {
        if (fromClick && window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
          if (await DeviceOrientationEvent.requestPermission() !== 'granted') return;
          this.compassAsked = true;
        }
      } catch (_) { return; }
      if (this.compassOn) return;
      this.compassOn = true;
      const onOri = e => {
        let h = null;
        if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;          // iPhone/iPad
        else if (e.absolute && typeof e.alpha === 'number') h = 360 - e.alpha;                // Android
        if (h == null || (this.pos && this.pos.speed > 2.5) || (settings.headUp ? this.driving() : this.moveT && Date.now() - this.moveT < 90000)) return;   // in Fahrt und kurz danach zählt die Fahrtrichtung, nicht der Kompass
        h = (h + ((screen.orientation && screen.orientation.angle) || 0)) % 360;
        // Kompass glätten (träge, etwa eine halbe Sekunde); nach einer Pause sofort übernehmen
        const now = Date.now(), dt = now - (this.oriT || 0); this.oriT = now;
        const old = this.heading;
        if (old != null && dt < 2000) h = (old + (((h - old + 540) % 360) - 180) * (1 - Math.exp(-dt / 500)) + 360) % 360;
        this.heading = h; this.rotate(); this.cam(700, true);
      };
      addEventListener('ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation', onOri, true);
    },
    start(fromClick) {
      const m = Map_.ensure(); if (!m) return;
      this.follow = settings.follow !== false;
      if (fromClick) { this.compass(true); this.follow = true; settings.follow = true; persist(); this.paused = 0; const q = this.show || this.pos; if (q) { this.hold(650); m.flyTo([q.lat, q.lon], Math.max(m.getZoom(), 17), { duration: .6 }); setTimeout(() => this.cam(400), 700); } }
      this.btn();
      if (this.watchId != null) return;
      if (!navigator.geolocation) return toast('Standort wird hier nicht unterstützt');
      clearInterval(this.driveI); this.driveI = setInterval(() => { if (this.drive) this.driveCheck(); }, 1500);     // im Stand meldet das GPS oft nichts mehr
      this.watchId = navigator.geolocation.watchPosition(p => {
        const c = p.coords;
        this.pos = { lat: c.latitude, lon: c.longitude, speed: c.speed || 0, t: Date.now() };
        // Fahrtrichtung: GPS-Richtung beim Fahren, sonst aus der Bewegung (≥ 8 m seit dem letzten Punkt).
        // Danach hält das Fahrzeug seine Richtung – der Kompass im Auto (Metall, Halterung) dreht es sonst oft verkehrt herum.
        const now = Date.now();
        if (c.heading != null && !isNaN(c.heading) && (c.speed || 0) > 2.5) { this.heading = c.heading; this.moveT = this.driveT = now; this.lastFix = { lat: c.latitude, lon: c.longitude }; }
        else if (!this.lastFix) this.lastFix = { lat: c.latitude, lon: c.longitude };
        else if ((c.accuracy || 99) <= 30) {
          const lf = this.lastFix, d = Geo.haversine(lf.lat, lf.lon, c.latitude, c.longitude);
          if (d >= 8) {
            const r = Math.PI / 180, y = Math.sin((c.longitude - lf.lon) * r) * Math.cos(c.latitude * r);
            const x = Math.cos(lf.lat * r) * Math.sin(c.latitude * r) - Math.sin(lf.lat * r) * Math.cos(c.latitude * r) * Math.cos((c.longitude - lf.lon) * r);
            // zu Fuß mit Blickrichtung zählt nur der Kompass – sonst springt die Karte zwischen beiden hin und her
            if (!(settings.headUp && !this.driving() && now - (this.oriT || 0) < 2000)) this.heading = (Math.atan2(y, x) / r + 360) % 360;
            this.moveT = now;
            if (c.speed != null && c.speed < 2.2 && this.driveT && now - this.driveT > 10000) this.driveT = 0;      // ausgestiegen und zu Fuß unterwegs → Kompass zählt wieder
            this.lastFix = { lat: c.latitude, lon: c.longitude };
          }
        }
        this.snap(c.accuracy);
        if (!this.marker) this.marker = new GLMarker([this.show.lat, this.show.lon], { z: 2000, html: this.html() }).addTo(m);
        this.driveCheck(c.speed || 0);
        this.glide(this.show, this.driveView() ? 1000 : 0);
        this.accPos = { lat: c.latitude, lon: c.longitude, r: c.accuracy }; this.accDraw();
        Map_.progress();
        this.rotate();
        if (this.follow && !this.paused && !Map_.peeking) {
          if (this.first) { m.setView([this.show.lat, this.show.lon], Math.max(m.getZoom(), 17)); this.first = false; }
          this.cam(this.driveView() ? 1000 : 500);
        }
      }, err => {
        this.watchId = null;
        if (fromClick) toast(err.code === 1 ? 'Standort nicht freigegeben – in den Browser-Einstellungen erlauben' : 'Standort gerade nicht verfügbar', 3500);
      }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    },
    accDraw() {                  // Genauigkeitskreis um den Standort
      const gl = Map_.map && Map_.map.gl; if (!gl || !Map_.styleReady) return;
      try {
        const a = this.accPos, data = a ? circleGeo(a.lat, a.lon, Math.min(a.r || 0, 300)) : { type: 'FeatureCollection', features: [] };
        if (!gl.getSource('tp-acc')) {
          gl.addSource('tp-acc', { type: 'geojson', data });
          gl.addLayer({ id: 'tp-acc', type: 'fill', source: 'tp-acc', paint: { 'fill-color': '#1A73E8', 'fill-opacity': .1, 'fill-outline-color': 'rgba(26,115,232,.35)' } });
        } else gl.getSource('tp-acc').setData(data);
      } catch (_) {}
    },
    stop() {                     // Standort ganz ausschalten: Anzeige weg, kein Mitlaufen, keine GPS-Abfrage mehr
      if (this.watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(this.watchId);
      clearTimeout(this.resumeT); this.paused = 0;
      clearInterval(this.driveI); cancelAnimationFrame(this.glideR); this.drive = false; this.fastN = 0; this.disp = null; this.anchor = null;
      this.watchId = null; this.follow = false; this.first = true; this.pos = null; this.show = null; this.roadHeading = null;
      if (this.marker) this.marker.remove();
      if (Van.obj) Van.obj.hide();
      this.marker = null; this.accPos = null; this.accDraw();
      $('#map-locate').classList.remove('on');
    },
    /** Folgen bleibt an, bis du es ausschaltest. Karte verschieben pausiert nur kurz (8 s), dann springt sie zurück zu dir. */
    following() { return this.follow && !this.paused && !!this.pos; },
    btn() { const b = $('#map-locate'); b.classList.toggle('on', this.follow && !this.paused); b.classList.toggle('paused', this.follow && !!this.paused);
      const h = $('#map-headup'); h.classList.toggle('on', !!settings.headUp); h.setAttribute('aria-pressed', String(!!settings.headUp)); },
    pause() {
      if (!this.follow) return;
      this.paused = Date.now(); this.btn();
      clearTimeout(this.resumeT);
      this.resumeT = setTimeout(() => this.resume(), 8000);
    },
    resume() {
      if (!this.follow) return;
      this.paused = 0; this.btn();
      this.cam(600);
    },
    auto() {                     // Standort schon erlaubt → im Vollbild gleich anzeigen (ohne Nachfrage), außer du hast ihn ausgeschaltet
      if (settings.meOff || this.watchId != null || !navigator.permissions) return;
      navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') { this.start(false); this.compass(false); } }).catch(() => {});
    },
  };

  /* ---------- Kartenstil und Standort-Symbol selbst wählen ---------- */
  const STYLE_INFO = { vec: 'Straßennamen, Hausnummern und Gebäude – auch offline', de: 'deutsche Beschriftung, gut lesbar', hot: 'ruhig, Häuser und Wege deutlich', osm: 'die klassische OpenStreetMap', sat: 'Luftbild – Einfahrten und Höfe erkennen' };
  function openLayerSheet() {
    const keys = Object.keys(MAP_STYLES);
    openSheet('Karte', `<div class="menu">${keys.map(k => `<button class="menu-item${mapStyle() === k ? ' now' : ''}" data-style="${k}">${ICON.route}<span><b>${MAP_STYLES[k].name}</b><small>${STYLE_INFO[k]}</small></span>${mapStyle() === k ? ICON.check : ''}</button>`).join('')}</div>
      <h3 class="mini">Karte hell oder dunkel</h3>
      <div class="segmented" id="ly-mode">${[['auto', 'Wie die App'], ['light', 'Hell'], ['dark', 'Dunkel']].map(([k, v]) => `<button data-mapmode="${k}" aria-pressed="${(settings.mapMode || 'auto') === k}">${v}</button>`).join('')}</div>
      <h3 class="mini">Mein Standort als</h3>
      <div class="me-choices">${Object.entries(ME_ICONS).map(([k, v]) => `<button data-meicon="${k}" aria-pressed="${(settings.meIcon || 'arrow') === k}"><span class="me-prev">${v.svg}</span>${v.name}</button>`).join('')}</div>`);
  }
  $('#sheet-body').addEventListener('click', e => {
    const st = e.target.closest('[data-style]');
    if (st) { settings.mapStyle = st.dataset.style; persist(); Map_.setTiles(); closeSheet(); return; }
    const mm = e.target.closest('[data-mapmode]');
    if (mm) { settings.mapMode = mm.dataset.mapmode; persist(); Map_.setTiles(); Map_.lastFit = ''; Map_.render(); document.querySelectorAll('[data-mapmode]').forEach(b => b.setAttribute('aria-pressed', b === mm)); return; }
    const mi = e.target.closest('[data-meicon]');
    if (mi) { settings.meIcon = mi.dataset.meicon; persist(); Me.redraw(); document.querySelectorAll('[data-meicon]').forEach(b => b.setAttribute('aria-pressed', b === mi)); }
  });
  addEventListener('popstate', () => { if (Map_.full) Map_.setFull(false, true); });
  let lastWide = wide();
  addEventListener('resize', () => {
    const w = wide();
    if (w !== lastWide) { lastWide = w; Map_.place(); Map_.syncTouch(); Map_.lastFit = ''; Map_.render(); }
    else if (Map_.map) Map_.map.invalidateSize();
  });

  /* ---------- Packstationen & Postfilialen ---------- */
  const Pois = {
    list: [], key: '', loading: false, failed: false,
    /** Entfernung zu dir (Standort höchstens 1 Minute alt), sonst zum nächsten Stopp */
    dist(p) {
      const cur = currentIndex(), me = Me.pos && Date.now() - (Me.pos.t || 0) < 60000 ? Me.pos : null;
      const q = me || (route && cur !== -1 ? stopById(route.order[cur]) : null);
      return q ? { m: Geo.haversine(q.lat, q.lon, p.lat, p.lon), me: !!me } : null;
    },
    near() { return this.list.filter(p => { const d = this.dist(p); return d && d.m <= 500; }); },
    passTime(p) {                    // ungefähr wann man dort vorbeikommt
      if (!route) return new Date();
      const cur = currentIndex(), n = route.order.length;
      const doneShare = cur === -1 ? 1 : cur / Math.max(1, n);
      const total = route.legs.reduce((a, l) => a + l.dur, 0) + n * serviceSec();
      return new Date(Date.now() + Math.max(0, p.at - doneShare) * total * 1000);
    },
    state(p) { return Geo.openState(p.hours, this.passTime(p)); },
    refresh() { return this.job = this.loading ? this.job : this.load(); },      // läuft schon eine Suche → auf diese warten
    async load() {
      if (!settings.pois || !route) { this.list = []; this.key = ''; Map_.renderPois(); return; }
      const key = route.order.join() + '|' + route.geometry.length;
      if (key === this.key || this.loading) return;
      this.loading = true; this.failed = false;
      try {
        const found = await Geo.postPoints(route.geometry);
        const used = new Set(stops.map(s => s.poi).filter(Boolean));
        this.list = found.filter(p => !used.has(p.id));
        this.key = key;
      } catch (_) { this.list = []; this.failed = true; }
      this.loading = false;
      if (!settings.pois) { this.list = []; this.key = ''; }          // während des Ladens ausgeschaltet
      Map_.renderPois();
    },
  };

  /* ---------- Stopps ---------- */
  const stopById = id => stops.find(s => s.id === id);
  const seenIds = new Set();
  let geoWorkers = 0;
  const fmtNum1 = x => (Math.round(x * 10) / 10).toLocaleString('de-DE');
  const pkLabel = n => `${n} Paket${n === 1 ? '' : 'e'}`;
  const lineOf = s => s.query + (s.pk ? ', ' + pkLabel(s.pk) : '') + szText(s);
  /* Paketgrößen: s.sz = ['M','M','XL'] → „2×M · XL“, als kleine Kennzeichen unter der Straße */
  function szGroups(s) {
    const c = {}; (s && s.sz || []).forEach(x => { c[x] = (c[x] || 0) + 1; });
    return Speech.SIZES.filter(k => c[k]).map(k => ({ k, n: c[k] }));
  }
  const szText = s => { const g = szGroups(s); return g.length ? ' [' + g.map(x => (x.n > 1 ? x.n + '×' : '') + x.k).join(', ') + ']' : ''; };
  const szCls = k => k === 'Schwer' || k === 'Sperrgut' ? 'heavy' : k === 'XL' || k === 'XXL' ? 'big' : k === 'Päckchen' ? 'small' : '';
  const szHtml = (s, extra = '') => { const g = szGroups(s); return g.length ? `<span class="sz ${extra}">${g.map(x => `<i class="${szCls(x.k)}">${x.n > 1 ? `<u>${x.n}×</u>` : ''}${x.k === 'Päckchen' ? 'Päck.' : x.k}</i>`).join('')}</span>` : ''; };

  /* Paket-Symbole: Größe steht auf dem Paket, Anzahl daneben („×3“). Für die Leiste der nächsten Station */
  const PKB = { 'Päckchen': [24, 'P', 13], S: [26, 'S', 13], M: [30, 'M', 15], L: [34, 'L', 15], XL: [40, 'XL', 16], XXL: [48, 'XXL', 16], Sperrgut: [66, 'Sperrgut', 13], Schwer: [56, 'Schwer', 14], '?': [28, '', 13] };
  function pkbSvg(k, n) {
    const [w, label, f] = PKB[k], heavy = szCls(k) === 'heavy', h = heavy ? 26 : Math.round(14 + w * .36), d = 6;
    const [front, top, side, ink] = heavy ? ['#C9353A', '#EE8286', '#8F2024', '#fff'] : ['#E3B778', '#F3D6A8', '#B98A4B', '#3A2408'];
    const face = label ? `<text x="${w / 2}" y="${d + h / 2}" text-anchor="middle" dominant-baseline="central" fill="${ink}" font-size="${f}" font-weight="800">${label}</text>` : `<rect x="${w / 2 - 3}" y="${d}" width="6" height="${h}" fill="${top}"/>`;
    return `<svg width="${w + d}" height="${h + d}" viewBox="0 0 ${w + d} ${h + d}" role="img" aria-label="${n} × ${k === '?' ? 'Paket ohne Größe' : k}"><polygon points="0,${d} ${d},0 ${w + d},0 ${w},${d}" fill="${top}"/><polygon points="${w},${d} ${w + d},0 ${w + d},${h} ${w},${h + d}" fill="${side}"/><rect y="${d}" width="${w}" height="${h}" fill="${front}"/>${face}</svg>`;
  }
  function pkHtml(s, extra = '') {
    const g = szGroups(s); if (!g.length) return '';
    const rest = (s.pk || 1) - g.reduce((a, x) => a + x.n, 0);
    if (rest > 0) g.push({ k: '?', n: rest });                          // Pakete ohne erkannte Größe
    return `<span class="pks ${extra}">${g.map(x => `<span class="pkb">${pkbSvg(x.k, x.n)}${x.n > 1 ? `<b>×${x.n}</b>` : ''}</span>`).join('')}</span>`;
  }

  /* Nächster Stopp auf der Karte: ein Paket mit der Anzahl; die Größen stehen unten in der Leiste */
  /* Alle anderen Stopps: dasselbe Paket, kleiner und fest stehend. Als flaches SVG, damit die Karte auch bei vielen Stopps flüssig bleibt */
  const pinBoxSm = (n, skip) => { const c = skip ? ['#FF962B', '#C25E00', '#FFCB8F', '#F57C00'] : ['#E2B374', '#A87438', '#F8E1BC', '#D8B27C'];
    return `<svg class="pbs" width="28.5" height="28.8" viewBox="0 0 28.5 28.8" role="img" aria-label="${pkLabel(n)}"><g stroke="#FFF1D8" stroke-width="1" stroke-linejoin="round"><polygon points="1.5,7.8 19.1,11.4 19.1,27.3 1.5,23.7" fill="${c[0]}"/><polygon points="19.1,11.4 27.0,5.1 27.0,21.0 19.1,27.3" fill="${c[1]}"/><polygon points="9.4,1.5 27.0,5.1 19.1,11.4 1.5,7.8" fill="${c[2]}"/></g><polygon points="16.4,3.0 19.9,3.7 12.0,10.0 8.5,9.3" fill="${c[3]}"/><text transform="matrix(0.891,0.185,0,0.914,10.3,17.6)" text-anchor="middle" dominant-baseline="central" font-size="${n > 9 ? 12 : 14}">${n}</text></svg>`; };
  function pinBox(s) {
    return `<span class="pbx" role="img" aria-label="${pkLabel(s.pk || 1)}${esc(szText(s))}"><span class="pbx-b"><i class="cube"><i class="cf"><b>${s.pk || 1}</b></i><i class="cr"></i><i class="ct"></i></i></span></span>`;
  }

  function addAddresses(lines) {
    const known = new Map(stops.map(s => [s.query.toLowerCase(), s]));
    let added = 0;
    for (const line of lines) {
      let { query, pk, sz } = Speech.parseLine(line);
      if (query.length < 3) continue;
      let fixedFrom = null;
      const fx = !picked.has(query) && applyFix(query);                  // früher selbst korrigiert → gleich übernehmen
      if (fx) { fixedFrom = query; query = fx; }
      const lf = !fx && !picked.has(query) && Geo.listFix(query);              // Verhörer → passende Straße aus deiner DHL-Liste
      if (lf) { fixedFrom = query; query = lf.line; }
      const auto = !fx && !lf && !picked.has(query) && Geo.streetAuto(query);   // eindeutiger Verhörer im Zustellgebiet → gleich richtig schreiben
      if (auto) { fixedFrom = query; query = auto; }
      let ask = null;
      if (!Geo.hasPlaceIn(query)) {                 // Ort aus Auswahl, Gelerntem oder Straßenverzeichnis ergänzen
        const key = Geo.norm(Geo.parseQuery(query).street);
        const pl = Geo.streetPlaces(query, settings.depot);
        const manual = (settings.deliveryStreets || []).filter(x => Geo.norm(x.street) === key);
        const selected = manual.filter(x => !settings.area?.length || settings.area.some(a => Geo.norm(a) === Geo.norm(x.place)));
        const choices = selected.length ? selected : manual;
        const configured = choices.length ? pl.filter(p => choices.some(x => Geo.norm(x.place) === Geo.norm(p.place))) : [];
        const withNo = Geo.addrPlaces(query);   // bekannte Hausnummer kann bei gleichnamigen Straßen den Ort eindeutig machen
        const narrowed = withNo && withNo.length ? pl.filter(p => withNo.some(c => Geo.norm(c) === Geo.norm(p.place))) : pl;
        const home = narrowed.filter(p => p.inArea);
        const learned = (settings.learn || {})[key];
        const pickedCity = pickedPlace.get(key);
        const st = Geo.streetLookup(query, settings.depot);
        let place = '';
        const learnedOk = learned && (!pl.length || pl.some(p => Geo.norm(p.place) === Geo.norm(learned)) || choices.some(x => Geo.norm(x.place) === Geo.norm(learned)));
        if (pickedCity) place = pickedCity;
        else if (learnedOk) place = learned;                       // einmal selbst zugeordnet → gilt für immer
        else if (configured.length === 1) place = configured[0].place;
        else if (configured.length > 1) ask = configured.slice(0, 6);
        else if (choices.length) ask = choices.slice(0, 6).map(x => ({ place: x.place, inArea: !settings.area?.length || settings.area.some(a => Geo.norm(a) === Geo.norm(x.place)) }));
        else if (narrowed.length === 1) place = narrowed[0].place;
        else if (learned && home.some(p => Geo.norm(p.place) === Geo.norm(learned))) place = learned;
        else if (home.length === 1) place = home[0].place;
        else if (home.length > 1) ask = home.slice(0, 6); // nie stillschweigend die falsche gleichnamige Straße nehmen
        else if (learned && pl.some(p => Geo.norm(p.place) === Geo.norm(learned))) place = learned;
        else if (st && st.sure) place = st.p;
        else if (narrowed.length > 1) ask = narrowed.slice(0, 6);
        if (place) query += ', ' + place;
      }
      const ex = known.get(query.toLowerCase());
      if (ex) { if (pk) ex.pk = (ex.pk || 0) + pk; if (sz.length) ex.sz = (ex.sz || []).concat(sz); continue; }      // gleiche Adresse: Pakete zusammenzählen
      const s = { id: uid(), query, pk, status: ask ? 'ask' : 'pending' };
      if (sz.length) { s.sz = sz; if (!pk && sz.length > 1) s.pk = sz.length; }
      if (ask) s.ask = ask;
      if (fixedFrom) s.fixedFrom = fixedFrom;
      const hit = picked.get(query);
      if (hit) { Object.assign(s, { status: 'ok', label: hit.label, lat: hit.lat, lon: hit.lon, approx: false }); Geo.remember(query, settings.depot, hit); }
      known.set(query.toLowerCase(), s);
      stops.push(s); added++;
    }
    persist(); renderStops(); Map_.render(); jumpAfter = added > 0; runGeocoding();
    return added;
  }

  /** Straßenliste vorhanden, aber diese Straße steht nicht drin? */
  function notInList(s) {
    if (!s || s.poi || !Geo.hasList()) return false;
    const st = Geo.parseQuery(s.query).street; return !!st && !Geo.inStreetList(st);
  }
  /** Merken, in welchem Ort eine Straße gemeint ist (bei gleichnamigen Straßen) */
  /** Verhörer/Tippfehler einmal korrigiert → beim nächsten Mal gleich richtig (nur, wenn die alte Straße unbekannt war) */
  function rememberFix(oldQuery, newQuery, wasBad) {
    const a = Geo.parseQuery(oldQuery).street, b = Geo.parseQuery(newQuery).street;
    if (!a || !b || Geo.norm(a) === Geo.norm(b)) return;
    if (!wasBad && Geo.streetPlaces(oldQuery, settings.depot).length) return;
    settings.fix = Object.assign({}, settings.fix, { [Geo.norm(a)]: b }); persist();
  }
  function applyFix(query) {
    const p = Geo.parseQuery(query), to = p.street && (settings.fix || {})[Geo.norm(p.street)];
    return to ? query.replace(p.street, to) : null;
  }
  function learnPlace(query) {
    const p = Geo.parseQuery(query); if (!p.city || !p.street) return;
    const want = p.city.replace(/^\d{5}\s*/, '').trim(); if (!want) return;
    const places = Geo.streetPlaces(query, settings.depot).map(x => x.place);
    const city = places.find(x => Geo.norm(x) === Geo.norm(want)) || (!places.length ? want : null);
    if (city) { settings.learn = Object.assign({}, settings.learn, { [Geo.norm(p.street)]: city }); persist(); }
  }

  /** Adresse suchen. Das Straßenverzeichnis prüft den Treffer, springt ein, wenn der Dienst nichts findet,
      und liefert Korrekturvorschläge bei Verhörern. → { r, alts } */
  async function locate(query) {
    const depot = settings.depot;
    const off = Geo.addrLookup(query, depot);            // Hausnummer im heruntergeladenen Gebiet → sofort und exakt
    if (off) return { r: off, alts: [] };
    let r = null;
    try { r = await Geo.geocode(query, depot); } catch (_) {}
    const st = Geo.streetLookup(query, depot);
    const near = x => Geo.haversine(x.lat, x.lon, st.lat, st.lon) < 3000;
    if (r && st && st.sure && !near(r)) r = null;                    // Treffer liegt nicht bei der gesuchten Straße
    if (!r && st) {
      const bare = query.split(',')[0].trim();
      let r2 = null;
      if (bare !== query) { try { r2 = await Geo.geocode(bare, { lat: st.lat, lon: st.lon, city: st.p }); } catch (_) {} }
      r = r2 && near(r2) ? r2 : { lat: st.lat, lon: st.lon, label: st.label, approx: true };   // notfalls Straßenmitte
    }
    let alts = Geo.streetFix(query, depot);
    if (!alts.length && !st && Geo.streetCount()) alts = Geo.similarStreets(query, depot, 4).filter(x => !x.exact).map(x => x.line);   // auch weiter weg Klingendes anbieten
    if (alts.length) {
      const want = Geo.norm(Geo.parseQuery(query).street), got = r ? Geo.norm(r.label.split(',')[0].replace(/\s*\d+\s?[a-z]?$/i, '')) : '';
      if (!r || got !== want) return { r: null, alts };               // unbekannte Straße: lieber nachfragen als raten
    }
    return { r, alts: [] };
  }

  /** Bis zu 4 Adressen gleichzeitig suchen. */
  /** Liegt der Punkt außerhalb des Zustellgebiets? → Ortsname, sonst '' */
  const outsideOf = p => Geo.isOutside(p.lat, p.lon) ? Geo.placeAt(p.lat, p.lon) : '';
  const refreshOutside = () => stops.forEach(s => { if (s.status === 'ok') s.outside = outsideOf(s); });

  function runGeocoding() {
    const next = () => stops.find(s => s.status === 'pending' && !s.busy);
    const worker = async () => {
      geoWorkers++;
      try {
        let s;
        while ((s = next())) {
          s.busy = true;
          const q = s.query;
          const { r, alts } = await locate(q);
          delete s.busy;
          if (!stopById(s.id) || s.status !== 'pending' || s.query !== q) continue;   // zwischendurch gelöscht/geändert
          if (r) Object.assign(s, { status: 'ok', label: r.label, lat: r.lat, lon: r.lon, approx: r.approx, alts: null, outside: outsideOf(r) });
          else Object.assign(s, { status: 'err', alts: alts.length ? alts : null });
          persist(); renderStops(); if (!route) Map_.render();
        }
      } finally {
        geoWorkers--;
        if (!geoWorkers) geocodingDone();
      }
    };
    for (let i = geoWorkers; i < 4 && next(); i++) worker();
    if (!geoWorkers) geocodingDone();
  }
  function geocodingDone() {
    renderStops();
    if (jumpAfter) { jumpAfter = false; problemIdx = 0; const l = route ? stops.filter(x => !route.order.includes(x.id)) : stops; if (problemsOf(l).length) setTimeout(jumpToProblem, 250); }
    if (planAfterGeo && /^preview/.test(planAfterGeo) && !stops.some(s => s.status === 'pending')) { const k = planAfterGeo; planAfterGeo = null; showLinkPreview(k === 'preview-keep'); return; }
    if (planAfterGeo && !stops.some(s => s.status === 'pending')) { const k = planAfterGeo; planAfterGeo = null; if (stops.some(s => s.status === 'ok')) plan(k === 'opt'); return; }
    // läuft schon eine Tour, kommen neue Adressen automatisch an die beste Stelle
    if (route && stops.some(s => s.status === 'ok' && !route.order.includes(s.id))) plan('insert');
  }

  /** Vorschau einer Tour aus dem Claude-Connector: welche Straßen erkannt, korrigiert oder nicht gefunden wurden – die Punkte liegen schon auf der Karte */
  function showLinkPreview(keep) {
    const ok = stops.filter(s => s.status === 'ok'), bad = stops.filter(s => s.status !== 'ok');
    const off = ok.filter(notInList), fixed = stops.filter(s => s.fixedFrom), outside = ok.filter(s => s.outside);
    const pk = pkCount(stops);
    const row = s => {
      const st = s.status !== 'ok' ? 'bad' : notInList(s) || s.outside ? 'warn' : s.fixedFrom ? 'fix' : 'ok';
      const why = s.status === 'ask' ? 'Straße gibt es mehrmals – Ort wählen' : s.status === 'err' ? [s.alts ? 'Straße unbekannt – Vorschlag wählen' : 'nicht gefunden', s.fixedFrom ? `korrigiert aus „${esc(s.fixedFrom)}“` : '', notInList(s) ? 'nicht in deiner Straßenliste' : ''].filter(Boolean).join(' · ')
        : [s.fixedFrom ? `korrigiert aus „${esc(s.fixedFrom)}“` : '', notInList(s) ? 'nicht in deiner Straßenliste' : '', s.outside ? 'außerhalb (' + esc(s.outside) + ')' : '', s.approx ? 'Hausnr. ungefähr' : ''].filter(Boolean).join(' · ');
      return `<li class="lp-row ${st}" data-lp="${s.id}"><span class="lp-ic">${st === 'ok' ? ICON.check : st === 'fix' ? ICON.edit : ICON.warn}</span>
        <span class="lp-txt"><b>${esc(s.query.split(',')[0])}</b>${szHtml(s)}<small>${why || esc((s.label || '').split(',').slice(1, 3).join(',').trim())}</small></span>${pkPill(s)}</li>`;
    };
    const order = [...bad, ...off.filter(s => !bad.includes(s)), ...stops.filter(s => !bad.includes(s) && !off.includes(s))];
    openSheet('Vorschau der Tour', `<div class="lp">
      <div class="lp-sum"><span class="ok"><b>${ok.length - off.length}</b> erkannt</span>${fixed.length ? `<span class="fix"><b>${fixed.length}</b> korrigiert</span>` : ''}${off.length + outside.length ? `<span class="warn"><b>${off.length + outside.length}</b> prüfen</span>` : ''}${bad.length ? `<span class="bad"><b>${bad.length}</b> nicht gefunden</span>` : ''}<span><b>${pk}</b> Pakete</span></div>
      ${bad.length || off.length ? '<p class="sheet-note">Rot und Gelb bitte prüfen – antippen zum Korrigieren. Alle Punkte siehst du auf der Karte.</p>' : '<p class="sheet-note">Alle Straßen erkannt. Die Punkte liegen schon auf der Karte.</p>'}
      <ul class="lp-list">${order.map(row).join('')}</ul>
      <div class="lp-acts">
        <button class="btn primary wide big" data-lp-go="${keep ? 'keep' : 'opt'}" ${ok.length ? '' : 'disabled'}>${ICON.route} ${keep ? 'Tour starten (Reihenfolge bleibt)' : 'Route optimieren & starten'}${bad.length ? ` – ohne ${bad.length}` : ''}</button>
        <button class="btn ghost wide" data-lp-go="map">${PIN_ICON} Auf der Karte ansehen</button>
      </div></div>`);
    $('#sheet-body .lp').onclick = e => {
      const go = e.target.closest('[data-lp-go]');
      if (go) {
        closeSheet();
        if (go.dataset.lpGo === 'map') { if (!wide()) Map_.setFull(true); setTimeout(() => { Map_.lastFit = ''; Map_.render(true); }, 300); toast('Tour starten: unten „Route optimieren“', 3500); return; }
        return plan(go.dataset.lpGo === 'keep' ? 'keep' : true);
      }
      const r = e.target.closest('[data-lp]'); if (!r) return;
      const s = stopById(r.dataset.lp); if (!s) return;
      closeSheet();
      if (s.status === 'ok' && !notInList(s)) { if (!wide()) Map_.setFull(true); setTimeout(() => Map_.flyTo(s, 17.5, .8), 300); return; }
      editingId = s.id; renderStops();
      setTimeout(() => { const li = document.querySelector(`#stop-list [data-id="${s.id}"]`); if (li) li.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 80);
    };
  }

  const ICON = {
    ok: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    warn: '<svg viewBox="0 0 24 24"><path d="M12 8v5M12 16.5v.5"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    del: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>',
    nav: '<svg viewBox="0 0 24 24"><path d="M4 11l16-7-7 16-2-7z"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    box: '<svg viewBox="0 0 24 24"><path d="M3.5 8 12 4l8.5 4v8L12 20l-8.5-4zM3.5 8 12 12l8.5-4M12 12v8"/></svg>',
    route: '<svg viewBox="0 0 24 24"><path d="M4 19c4-10 12-4 16-14"/><circle cx="4" cy="19" r="2"/><circle cx="20" cy="5" r="2"/></svg>',
    flag: '<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/></svg>',
    skip: '<svg viewBox="0 0 24 24"><path d="M5 5.5v13l9.5-6.5zM19 5.5v13"/></svg>',
    undo: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
    list: '<svg viewBox="0 0 24 24"><path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.5" cy="6.5" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="17.5" r="1.2"/></svg>',
    road: '<svg viewBox="0 0 24 24"><path d="M8 3 4 21M16 3l4 18M12 4v3M12 11v3M12 18v2"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    home: '<svg viewBox="0 0 24 24"><path d="M3 10.5 12 4l9 6.5V20H3z"/><path d="M9.5 20v-5h5v5"/></svg>',
    spark: '<svg viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/></svg>',
  };
  /* Dein Tempo: gelernt aus den Abständen zwischen dem Abhaken (abzüglich Fahrzeit) */
  const paceOk = () => settings.autoPace !== false && settings.pace && settings.pace.n >= 3;
  const serviceSec = () => paceOk() ? settings.pace.sec : (settings.stopMin || 0) * 60;
  function learnPace(id) {
    if (settings.autoPace === false || !route || !route.doneAt) return;
    const i = route.order.indexOf(id), prevId = route.order[i - 1], now = route.doneAt[id];
    const prevT = i > 0 ? route.doneAt[prevId] : null;        // nur wenn der Stopp direkt davor auch gerade abgehakt wurde
    if (!prevT || !route.legs[i]) return;
    const sample = (now - prevT) / 1000 - route.legs[i].dur;
    if (sample < 10 || sample > 900) return;                   // Pausen, Nachträge und Vertipper zählen nicht
    const p = settings.pace || { sec: sample, n: 0 };
    p.sec = Math.round(p.n ? p.sec * .8 + sample * .2 : sample); p.n = Math.min(999, p.n + 1);
    settings.pace = p;
  }
  /** Pakete pro Stunde in dieser Tour (ab dem ersten Abhaken) */
  function pkPerHour() {
    if (!route || !route.doneAt) return null;
    const ts = Object.entries(route.doneAt).filter(([id]) => route.done[id]).sort((a, b) => a[1] - b[1]);
    if (ts.length < 3) return null;
    const span = (ts[ts.length - 1][1] - ts[0][1]) / 3600000; if (span < .05) return null;
    const pk = ts.slice(1).reduce((a, [id]) => { const st = stopById(id); return a + (st ? st.pk || 1 : 0); }, 0);
    return Math.round(pk / span);
  }
  const pkCount = list => list.reduce((a, s) => a + (s.pk || 1), 0);
  const pkPill = s => s.pk ? `<span class="pk" title="${pkLabel(s.pk)}">${ICON.box}${s.pk}<i>${s.pk === 1 ? 'Paket' : 'Pakete'}</i></span>` : '';
  const newCls = id => { if (seenIds.has(id)) return ''; seenIds.add(id); return ' new'; };

  let editingId = null, openId = null;

  /** Bearbeitungszeile mit Vorschlägen und Paketzähler (für beide Listen) */
  /** Liste der ähnlichsten Straßen im Gebiet – für falsch erkannte Namen */
  function similarHtml(s) {
    const base = s.fixedFrom || s.query;
    const list = Geo.similarStreets(base, settings.depot, 6);
    if (!list.length) return '';
    const cur = Geo.norm(Geo.parseQuery(s.query).street);
    return `<div class="similar"><small>Ähnliche Straßen${settings.area && settings.area.length ? ' in deinem Gebiet' : ''} – antippen zum Übernehmen</small>
      <div class="sim-list">${list.map(x => `<button type="button" data-sim="${esc(x.line)}" class="${Geo.norm(x.street) === cur ? 'on' : ''}"><b>${esc(x.street)}</b><span>${esc(x.place)}${x.outside ? ' · außerhalb' : ''}</span></button>`).join('')}</div></div>`;
  }
  function editorHtml(s) {
    return `<div class="editor" data-editor="${s.id}">
      <input class="ed-q" value="${esc(s.query)}" autocomplete="off" aria-label="Adresse">
      <div class="suggest" hidden></div>
      ${similarHtml(s)}
      <div class="ed-row">
        <div class="stepper"><button type="button" data-step="-1" aria-label="Weniger">−</button><span><b class="ed-pk">${s.pk || 0}</b> Pakete</span><button type="button" data-step="1" aria-label="Mehr">+</button></div>
        <button class="btn ghost" data-ed="cancel">Abbrechen</button>
        <button class="btn primary" data-ed="save">Speichern</button>
      </div>
    </div>`;
  }
  function wireEditor(root) {
    const ed = root.querySelector('[data-editor]'); if (!ed) return;
    const s = stopById(ed.dataset.editor), inp = ed.querySelector('.ed-q');
    let pk = s.pk || 0, hit = null;
    attachSuggest(inp, ed.querySelector('.suggest'), () => settings.depot, r => { hit = r.exact ? r : null; });
    inp.addEventListener('input', () => { hit = null; });
    if (matchMedia('(pointer:fine)').matches) { inp.focus(); inp.select(); }
    ed.onclick = e => {
      const sim = e.target.closest('[data-sim]');
      if (sim) {                                   // ähnliche Straße gewählt → Hausnummer behalten, gleich speichern
        inp.value = sim.dataset.sim; hit = null;
        ed.querySelectorAll('[data-sim]').forEach(b => b.classList.toggle('on', b === sim));
        if (!Geo.parseQuery(sim.dataset.sim).housenumber) { inp.focus(); const p = sim.dataset.sim.indexOf(','); inp.setSelectionRange(p, p); return; }
        delete s.fixedFrom;
        ed.querySelector('[data-ed="save"]').click(); return;
      }
      const st = e.target.closest('[data-step]');
      if (st) { pk = Math.max(0, Math.min(999, pk + +st.dataset.step)); ed.querySelector('.ed-pk').textContent = pk; return; }
      const b = e.target.closest('[data-ed]'); if (!b) return;
      editingId = null;
      if (b.dataset.ed === 'save') {
        const parsed = Speech.parseLine(inp.value);
        const q = parsed.query || s.query;
        s.pk = parsed.pk || pk || null;
        if (q !== s.query || hit) {
          rememberFix(s.fixedFrom || s.query, q, s.status === 'err' || !!s.fixedFrom);
          s.query = q; delete s.ask; learnPlace(q);
          if (hit) { Object.assign(s, { status: 'ok', label: hit.label, lat: hit.lat, lon: hit.lon, approx: false }); Geo.remember(q, settings.depot, hit); }
          else Object.assign(s, { status: 'pending', label: '', approx: false });
          persist();
          if (route && s.status === 'ok') plan(false); else if (route) { renderResult(); renderStops(); runGeocoding(); } else { renderStops(); Map_.render(); runGeocoding(); }
          return;
        }
        persist();
      }
      renderStops(); if (route) renderResult();
    };
    inp.onkeydown = ev => { if (ev.key === 'Enter') ed.querySelector('[data-ed="save"]').click(); if (ev.key === 'Escape') ed.querySelector('[data-ed="cancel"]').click(); };
  }

  function renderStops() {
    // Mit laufender Tour zeigt die Liste nur, was noch nicht in der Route ist (z. B. nicht gefundene Adressen)
    const list = route ? stops.filter(s => !route.order.includes(s.id)) : stops;
    $('#stops-card').hidden = !list.length;
    $('#stop-count').textContent = list.length;
    const pkn = pkCount(list);
    $('#stop-pk').textContent = list.length ? `· ${pkn} Paket${pkn === 1 ? '' : 'e'}` : '';
    $('#stops-card h2').firstChild.textContent = route ? 'Noch offen ' : 'Stopps ';
    $('#stop-list').innerHTML = list.map((s, idx) => {
      const cls = s.status === 'ok' ? 'ok' : s.status;
      const state = s.status === 'ok' ? ICON.ok : s.status === 'err' ? ICON.warn : '';
      const sub = s.status === 'ok' ? esc(s.label) + (s.approx ? ' · Hausnr. ungefähr' : '') + (s.outside ? ` <span class="tag-out">außerhalb</span>` : '') + (s.fixedFrom ? `<br><span class="fixed-note">korrigiert aus „${esc(s.fixedFrom)}“</span>` : '') + (notInList(s) ? ` <span class="tag-out">nicht in deiner Liste</span>` : '')
        : s.status === 'ask' ? 'Diese Straße gibt es mehrmals – welcher Ort?'
        : s.status === 'err' ? (s.alts ? 'Straße unbekannt – meintest du:' : 'Nicht gefunden – antippen und Ort ergänzen') : 'Suche …';
      if (editingId === s.id) return `<li class="stop editing" data-id="${s.id}">${editorHtml(s)}</li>`;
      return `<li class="stop swipe ${cls}${newCls(s.id)}" data-id="${s.id}">
        <div class="swipe-bg"><span></span><span class="r">${ICON.del} Löschen</span></div>
        <div class="row-main">
          ${route ? '' : `<span class="n">${idx + 1}</span>`}<span class="state">${state}</span>
          <div class="txt"><div class="q">${esc(s.query)}</div>${szHtml(s)}<div class="r">${sub}</div></div>
          ${pkPill(s)}
          <div class="acts"><button data-act="edit" aria-label="Bearbeiten">${ICON.edit}</button><button data-act="del" aria-label="Löschen">${ICON.del}</button></div>
        </div>
        ${s.status === 'ask' ? `<div class="alts ask">${s.ask.map(a => `<button data-ask="${esc(a.place)}">${esc(a.place)}${a.inArea ? '' : ' <small>außerhalb</small>'}</button>`).join('')}</div>` : ''}
        ${s.status === 'ok' && s.outside ? `<div class="alts"><button data-area-add="${esc(s.outside)}">${esc(s.outside)} gehört zu meinem Gebiet</button></div>` : ''}
        ${s.status === 'err' && s.alts ? `<div class="alts">${s.alts.map((a, i) => `<button data-alt="${i}">${esc(a)}</button>`).join('')}</div>` : ''}
      </li>`;
    }).join('');
    wireEditor($('#stop-list'));
    renderProblem(list);
    const pending = stops.some(s => s.status === 'pending');
    const okCount = stops.filter(s => s.status === 'ok').length;
    const btn = $('#optimize-btn');
    btn.hidden = !!route;
    btn.disabled = pending || okCount === 0;
    btn.lastChild.textContent = pending ? ' Adressen werden gesucht …' : ` Route optimieren (${okCount})`;
    const kb = $('#keep-order-btn'); kb.hidden = !!route; kb.disabled = pending || okCount === 0;
    renderGreeting();
    renderDock();
  }

  /* Großer Hinweis oben in der Liste: nicht gefundene oder mehrdeutige Adressen */
  let problemIdx = 0, jumpAfter = false;
  const problemsOf = list => list.filter(s => s.status === 'err' || s.status === 'ask');
  function renderProblem(list) {
    const box = $('#problem'), bad = problemsOf(list);
    box.hidden = !bad.length;
    if (!bad.length) return;
    box.innerHTML = `<div class="pb-ico">!</div><div class="pb-txt"><b>${bad.length} Adresse${bad.length > 1 ? 'n' : ''} bitte korrigieren</b><span>Straße nicht gefunden oder mehrmals vorhanden</span></div><button class="btn primary" data-jump>Jetzt korrigieren</button>`;
    box.querySelector('[data-jump]').onclick = () => jumpToProblem();
  }
  function jumpToProblem() {
    const list = route ? stops.filter(s => !route.order.includes(s.id)) : stops, bad = problemsOf(list);
    if (!bad.length) return;
    const s = bad[problemIdx++ % bad.length];
    if (s.status === 'err') editingId = s.id;               // Bearbeiten mit ähnlichen Straßen öffnet sich gleich
    renderStops();
    const li = document.querySelector(`#stop-list [data-id="${s.id}"]`);
    if (li) { li.scrollIntoView({ behavior: 'smooth', block: 'center' }); li.classList.add('flash'); setTimeout(() => li.classList.remove('flash'), 1800); }
  }

  function removeStop(id) {
    const s = stopById(id); if (!s) return;
    const idx = stops.indexOf(s);
    const backup = route ? { order: route.order.slice(), done: Object.assign({}, route.done) } : null;
    stops.splice(idx, 1);
    Sfx.remove();
    const after = () => { persist(); if (route) return plan(false); renderStops(); Map_.render(); };
    if (route) { route.order = route.order.filter(x => x !== id); delete route.done[id]; }
    after();
    toast('', 5000, { label: '↶ Rückgängig', run() {
      stops.splice(Math.min(idx, stops.length), 0, s);
      if (route && backup) { route.order = backup.order.filter(x => stopById(x)); route.done = backup.done; }
      after();
    } });
  }

  $('#stop-list').addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    const li = e.target.closest('.stop'); if (!li || li.classList.contains('editing')) return;
    const ak = e.target.closest('[data-ask]');
    if (ak) {                                         // Ort gewählt → übernehmen und für diese Straße merken
      const s = stopById(li.dataset.id), key = Geo.norm(Geo.parseQuery(s.query).street);
      settings.learn = Object.assign({}, settings.learn, { [key]: ak.dataset.ask });
      // gleiche Straße in anderen offenen Fragen gleich mit beantworten
      stops.forEach(x => { if (x.status === 'ask' && Geo.norm(Geo.parseQuery(x.query).street) === key) { x.query += ', ' + ak.dataset.ask; x.status = 'pending'; delete x.ask; } });
      persist(); renderStops(); runGeocoding();
      toast(`Gemerkt: ${Geo.parseQuery(s.query).street} → ${ak.dataset.ask}`);
      return;
    }
    const aa = e.target.closest('[data-area-add]');
    if (aa) { addToArea(aa.dataset.areaAdd); return; }
    const alt = e.target.closest('[data-alt]');
    if (alt) {                                        // Korrekturvorschlag übernehmen
      const s = stopById(li.dataset.id);
      rememberFix(s.query, s.alts[+alt.dataset.alt], true);
      Object.assign(s, { query: s.alts[+alt.dataset.alt], status: 'pending', alts: null }); learnPlace(s.query);
      persist(); renderStops(); runGeocoding(); return;
    }
    if (b && b.dataset.act === 'del') return removeStop(li.dataset.id);
    editingId = li.dataset.id; renderStops();        // Zeile oder Stift antippen = bearbeiten
  });

  $('#clear-btn').onclick = () => {
    if (!confirm('Alle Stopps entfernen?')) return;
    stops = []; route = null; persist(); renderStops(); renderResult();
  };

  /* ---------- Wischen: rechts = erledigt, links = löschen ---------- */
  function enableSwipe(listEl, { onRight, onLeft }) {
    let st = null;
    listEl.addEventListener('pointerdown', e => {
      const main = e.target.closest('.row-main'); if (!main || e.target.closest('button, a, input')) return;
      st = { main, li: main.closest('li'), x: e.clientX, y: e.clientY, dx: 0, on: false };
    });
    listEl.addEventListener('pointermove', e => {
      if (!st) return;
      const dx = e.clientX - st.x, dy = e.clientY - st.y;
      if (!st.on) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { st = null; return; }
        if (Math.abs(dx) < 14) return;
        st.on = true; st.li.classList.add('swiping'); try { st.main.setPointerCapture(e.pointerId); } catch (_) {}
      }
      st.dx = onRight ? dx : Math.min(0, dx);
      st.main.style.transform = `translateX(${st.dx}px)`;
      st.li.classList.toggle('to-right', st.dx > 0); st.li.classList.toggle('to-left', st.dx < 0);
      st.li.classList.toggle('armed', Math.abs(st.dx) > 96);
    });
    const end = () => {
      if (!st) return;
      const { main, li, dx, on } = st; st = null;
      if (!on) return;
      li.dataset.swiped = '1'; setTimeout(() => delete li.dataset.swiped, 80);     // Klick nach dem Wischen unterdrücken
      const id = li.dataset.id;
      if (dx > 96 && onRight) { main.style.transform = ''; li.classList.remove('swiping', 'armed'); onRight(id); }
      else if (dx < -96) { main.style.transition = 'transform .18s ease-in'; main.style.transform = 'translateX(-110%)'; setTimeout(() => onLeft(id), 170); }
      else { main.style.transition = 'transform .28s cubic-bezier(.3,1.4,.5,1)'; main.style.transform = ''; setTimeout(() => { main.style.transition = ''; li.classList.remove('swiping', 'armed', 'to-left', 'to-right'); }, 280); }
    };
    listEl.addEventListener('pointerup', end);
    listEl.addEventListener('pointercancel', end);
  }
  enableSwipe($('#stop-list'), { onLeft: removeStop });
  enableSwipe($('#route-list'), { onLeft: removeStop, onRight: id => toggleDone(id) });

  /* ---------- Eingabe & Diktat ---------- */
  /** Text → Adresszeilen: lange Sätze per KI, sonst (oder bei Fehler) mit der eigenen Erkennung */
  let aiBusy = false;
  const wantsAI = raw => !!raw.trim() && !!window.AI && navigator.onLine && raw.trim().split(/\s+/).length > 6;
  async function toLines(raw, busyEl) {
    // Kurzes („Lindenweg 3“) versteht die eigene Erkennung sofort – die gemeinsame KI nur für lange Sätze
    if (!wantsAI(raw)) return parseText(raw);
    aiBusy = true; if (busyEl) busyEl.classList.add('loading');
    try {
      const lines = await AI.parse(raw, Geo.streetNames());
      if (lines.length) return lines;
    } catch (e) { toast('KI gerade nicht erreichbar – normale Erkennung', 3000); }
    finally { aiBusy = false; if (busyEl) busyEl.classList.remove('loading'); }
    return parseText(raw);
  }
  async function submitInput() {
    if (aiBusy) return;
    const raw = $('#addr-input').value;
    const lines = await toLines(raw, $('#add-btn'));
    if (!lines.length) return toast('Bitte mindestens eine Adresse eingeben');
    const n = addAddresses(lines);
    $('#addr-input').value = ''; $('#addr-suggest').hidden = true;
    toast(n ? `${n} Adresse${n > 1 ? 'n' : ''} hinzugefügt` : 'Schon in der Liste – Pakete ergänzt');
  }
  $('#add-btn').onclick = submitInput;
  $('#addr-input').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submitInput(); });

  // Vorschläge für die Zeile, in der gerade getippt wird
  function lineSuggest(ta, box) {
    let t;
    const current = () => {
      const pos = ta.selectionStart, v = ta.value;
      const a = v.lastIndexOf('\n', pos - 1) + 1; let b = v.indexOf('\n', pos); if (b === -1) b = v.length;
      return { a, b, text: v.slice(a, b) };
    };
    ta.addEventListener('input', () => {
      clearTimeout(t);
      const line = current(), p = Speech.parseLine(line.text);
      if (p.query.length < 2 || picked.has(p.query) || /\d\s*$/.test(p.query) && pickedPlace.has(Geo.norm(Geo.parseQuery(p.query).street))) { box.hidden = true; return; }
      t = setTimeout(async () => {
        try {
          const list = await suggestFor(p.query, settings.depot);
          const now = current();
          if (document.activeElement !== ta || now.text !== line.text) return;
          showSuggestions(box, list, r => {
            const c = current(), pk = Speech.parseLine(c.text).pk;
            if (r.local && !r.hasNumber) {            // nur die Straße gewählt: Hausnummer direkt weitertippen
              pickedPlace.set(Geo.norm(r.street), r.place);
              const text = r.street + ' ';
              ta.value = ta.value.slice(0, c.a) + text + ta.value.slice(c.b);
              const caret = c.a + text.length; ta.setSelectionRange(caret, caret); ta.focus();
              return;
            }
            const text = r.label + (pk ? ', ' + pkLabel(pk) : '');
            if (r.exact) picked.set(r.label, r);
            const tail = ta.value.slice(c.b);
            ta.value = ta.value.slice(0, c.a) + text + (tail.startsWith('\n') ? tail : '\n' + tail);
            const caret = c.a + text.length + 1; ta.setSelectionRange(caret, caret); ta.focus();
          });
        } catch (_) {}
      }, 120);
    });
    ta.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 150));
  }
  lineSuggest($('#addr-input'), $('#addr-suggest'));
  lineSuggest($('#q-input'), $('#q-suggest'));

  /* Diktat: alles Gesagte sammeln und als Ganzes aufteilen – so wird ein langer Satz mit mehreren
     Adressen sauber in Straße, Hausnummer, Ort und Pakete zerlegt, auch über Sprechpausen hinweg. */
  const placeNames = () => Geo.places(settings.depot).map(p => p.name);
  const parseText = raw => Speech.smartParse(raw, settings.smart, placeNames());
  let dictTarget = null, dictBase = '', dictHeard = '', dictOnEnd = null;
  const dict = new Speech.Dictation({
    onFinal(text) {
      if (!dictTarget) return;
      dictHeard = (dictHeard + ' ' + text).trim();
      const parsed = parseText(dictHeard).join('\n');
      dictTarget.value = (dictBase.trim() ? dictBase.replace(/\s*$/, '\n') : '') + parsed + (parsed ? '\n' : '');
      dictTarget.scrollTop = dictTarget.scrollHeight;
    },
    /** Unter mehreren erkannten Deutungen die nehmen, deren Straßen am besten zu deiner Liste / deinem Gebiet passen */
    pick(alts) {
      const score = t => parseText(t).reduce((a, line) => {
        const q = Speech.parseLine(line).query, st = Geo.parseQuery(q).street; if (!st) return a;
        if (Geo.hasList()) return a + (Geo.inStreetList(st) ? 3 : Geo.listFix(q) ? 1 : -1);
        return a + (Geo.streetLookup(q, settings.depot) ? 2 : 0);
      }, 0);
      let best = alts[0], bs = score(best);
      alts.slice(1).forEach(t => { const sc = score(t); if (sc > bs) { bs = sc; best = t; } });
      return best;
    },
    onInterim(t) { $('#interim').textContent = t; $('#q-interim').textContent = t; },
    onState(on) {
      $('#mic-btn').classList.toggle('live', on && dictTarget === $('#addr-input'));
      $('#q-mic').classList.toggle('live', on && dictTarget === $('#q-input'));
      document.body.classList.toggle('listening', on);
      $('#mic-btn .mic-label').textContent = on && dictTarget === $('#addr-input') ? 'Ich höre zu …' : 'Halten & sprechen';
      $('#q-state').textContent = on ? 'Ich höre zu … zum Beenden antippen' : 'Antippen und sprechen';
    },
    onError(err) {
      if (err === 'unsupported') toast('Diktat geht in diesem Browser nicht – nutze das Mikrofon deiner Tastatur', 4000);
      else if (err === 'not-allowed' || err === 'service-not-allowed') toast('Mikrofon nicht freigegeben', 3500);
      else toast('Diktat-Fehler: ' + err);
    },
    onEnd() { const f = dictOnEnd; dictOnEnd = null; if (f) setTimeout(f, 150); },
  });
  function startDict(ta, onEnd) {
    if (dict.active) dict.stop();
    dictTarget = ta; dictBase = ta.value; dictHeard = ''; dictOnEnd = onEnd;
    dict.start(); if (navigator.vibrate) navigator.vibrate(10);
  }
  (function () {
    // Gedrückt halten = sprechen, loslassen = fertig. Kurz antippen = an/aus.
    const mic = $('#mic-btn');
    let downAt = 0, wasActive = false, down = false;
    mic.addEventListener('pointerdown', e => {
      e.preventDefault(); down = true; downAt = Date.now(); wasActive = dict.active;
      try { mic.setPointerCapture(e.pointerId); } catch (_) {}
      if (!dict.active) startDict($('#addr-input'), () => { if ($('#addr-input').value.trim()) submitInput(); });
    });
    const up = () => {
      if (!down) return; down = false;
      const held = Date.now() - downAt;
      if (wasActive || held > 450) setTimeout(() => dict.stop(), 250);   // kurz nachlaufen, damit das letzte Wort ankommt
    };
    mic.addEventListener('pointerup', up);
    mic.addEventListener('pointercancel', up);
    mic.addEventListener('contextmenu', e => e.preventDefault());
    mic.addEventListener('click', e => e.preventDefault());
  })();

  /* ---------- Schnell-Eingabe über das Mikrofon oben ---------- */
  async function quickSubmit() {
    if (aiBusy) return;
    const ta = $('#q-input');
    if (wantsAI(ta.value)) $('#q-state').textContent = 'KI sortiert die Adressen …';
    const lines = await toLines(ta.value, $('#q-add'));
    $('#q-state').textContent = dict.active ? 'Ich höre zu … zum Beenden antippen' : 'Antippen und sprechen';
    if (!lines.length) return;
    const before = new Set(stops.map(s => s.id));
    addAddresses(lines);
    ta.value = ''; $('#q-suggest').hidden = true;
    const added = stops.filter(s => !before.has(s.id));
    $('#q-added').insertAdjacentHTML('afterbegin', added.map(s => {
      if (s.status === 'ask') return `<li data-qid="${s.id}">${ICON.warn}<span>${esc(s.query)}<small>gibt es mehrmals – welcher Ort?</small></span>${pkPill(s)}
        <div class="sim-list q">${s.ask.map(a => `<button type="button" data-qask="${esc(a.place)}"><b>${esc(a.place)}</b><span>${a.inArea ? 'dein Gebiet' : 'außerhalb'}</span></button>`).join('')}</div></li>`;
      const off = notInList(s);
      const known = !off && (Geo.hasList() || Geo.streetLookup(s.query, settings.depot) || Geo.addrLookup(s.query, settings.depot));
      const sim = known ? [] : off ? Geo.listSimilar(s.fixedFrom || s.query, 4) : Geo.similarStreets(s.fixedFrom || s.query, settings.depot, 4).filter(x => !x.exact);
      return `<li data-qid="${s.id}">${known ? ICON.check : ICON.warn}<span>${esc(s.query)}${s.fixedFrom ? `<small class="fixed-note">korrigiert aus „${esc(s.fixedFrom)}“</small>` : ''}${off ? '<small class="warn-note">Nicht in deiner Straßenliste – meintest du:</small>' : ''}</span>${pkPill(s)}
        ${sim.length ? `<div class="sim-list q">${sim.map(x => `<button type="button" data-qsim="${esc(x.line)}"><b>${esc(x.street)}</b><span>${esc(x.place)}</span></button>`).join('')}</div>` : ''}</li>`;
    }).join(''));
    if (navigator.vibrate) navigator.vibrate(15);
  }
  function openQuick() {
    $('#q-added').innerHTML = ''; $('#q-input').value = ''; $('#q-interim').textContent = '';
    $('#quick').hidden = false;
    if (Speech.supported) startDict($('#q-input'), quickSubmit);
    else $('#q-input').focus();
  }
  function closeQuick() {
    if (dict.active) { dictOnEnd = null; dict.stop(); }
    if ($('#q-input').value.trim()) quickSubmit();
    $('#quick').hidden = true;
    const n = $('#q-added').children.length;
    if (n) toast(`${n} Adresse${n > 1 ? 'n' : ''} hinzugefügt`);
  }
  $('#top-mic').onclick = openQuick;
  $('#q-added').addEventListener('click', e => {
    const qa = e.target.closest('[data-qask]');
    if (qa) {
      const li = qa.closest('li'), s = stopById(li.dataset.qid); if (!s) return;
      const key = Geo.norm(Geo.parseQuery(s.query).street);
      settings.learn = Object.assign({}, settings.learn, { [key]: qa.dataset.qask });
      stops.forEach(x => { if (x.status === 'ask' && Geo.norm(Geo.parseQuery(x.query).street) === key) { x.query += ', ' + qa.dataset.qask; x.status = 'pending'; delete x.ask; } });
      persist(); renderStops(); runGeocoding();
      li.querySelector('span').textContent = s.query; li.querySelector('.sim-list').remove(); li.firstElementChild.outerHTML = ICON.check;
      return;
    }
    const b = e.target.closest('[data-qsim]'); if (!b) return;
    const li = b.closest('li'), s = stopById(li.dataset.qid); if (!s) return;
    const line = b.dataset.qsim;
    rememberFix(s.fixedFrom || s.query, line, s.status === 'err');
    Object.assign(s, { query: line, status: 'pending', alts: null, label: '' }); delete s.fixedFrom; delete s.ask; learnPlace(line);
    persist(); renderStops(); runGeocoding();
    li.querySelector('span').textContent = line; li.querySelector('.sim-list').remove();
    li.firstElementChild.outerHTML = ICON.check;
  });
  $('#quick-close').onclick = closeQuick;
  $('#quick').addEventListener('click', e => { if (e.target.id === 'quick') closeQuick(); });

  /* ---------- Adressen aus einem Video vom Zustellgerät ----------
     Kamera in der App (scancam.js) oder fertige Videos → Bilder → in Teilen zu je ~20 Bildern an die KI → Adressen mit Paketzahl.
     Jeder Teil wird einzeln gelesen (bei der Kamera schon während des Filmens). Geht einer schief, wird nur er wiederholt; Fehlendes lässt sich nachfilmen. */
  const Vid = {
    run: 0, parts: [], PART: 10, OVER: 0,
    open() {
      if (!$('#quick').hidden) closeQuick();
      if (this.parts.length) this.refresh(); else this.show('start');       // angefangene Aufnahme bleibt erhalten
      $('#vid').hidden = false;
    },
    close() { this.camStop(); if (this.cutting) { this.run++; this.cutting = false; } $('#vid').hidden = true; },
    clear() { this.run++; this.checked = false; this.again = null; this.readT = 0; this.parts = []; this.lines = []; this.groups = new Map(); this.cutting = false; $('#vid-lines').value = ''; },
    show(w) {
      ['start', 'work', 'result'].forEach(k => { $('#vid-' + k).hidden = k !== w; });
      clearInterval(this.tick); this.tick = null;
      if (w === 'work') { this.tick = setInterval(() => this.draw(), 400); this.draw(); } else this.pct = 0;
    },
    /* ----- Fortschritt: Bilder holen 0–30 %, lesen 30–92 %, nachprüfen 92–99 % ----- */
    WAVE: 17,                         // Sekunden, bis drei Teile gleichzeitig gelesen sind (Erfahrungswert, wird unterwegs angepasst)
    progress() {
      const now = Date.now(), wave = this.wave || this.WAVE;
      if (this.cutting) {
        const f = this.cutF || 0, el = (now - this.cutT) / 1000, rest = f > .05 ? el / f * (1 - f) : null;
        return { step: 0, f: .3 * f, left: rest == null ? null : rest + Math.ceil((this.dur || 30) / this.PART / 3) * wave, msg: this.cutMsg || '' };
      }
      const P = this.parts, n = P.length || 1, done = P.filter(p => p.st === 'ok' || p.st === 'err').length, el = (now - (this.readT || now)) / 1000;
      const all = Math.ceil((n - (this.readDone || 0)) / 3) * wave, busy = P.filter(p => p.st === 'read').length;
      const f = Math.min(.98, Math.max(done / n, Math.min((this.readDone || 0) / n + (1 - (this.readDone || 0) / n) * el / all, (done + busy * .9) / n)));
      const w = P.find(p => p.msg && p.st === 'read');
      return { step: this.again ? 2 : 1, f: this.again ? .92 + .07 * f : .3 + .62 * f, left: all - el, msg: w ? w.msg : this.again ? 'Die Zahl passt noch nicht zum Scanner – ich lese die Bilder nochmal' : '' };
    },
    draw() {
      const p = this.progress(), v = this.pct = Math.max(this.pct || 0, Math.min(99, Math.round(p.f * 100)));      // läuft nie zurück
      $('#vid-pct').textContent = v + ' %'; $('#vid-fill').style.width = v + '%'; $('#vid-bar').setAttribute('aria-valuenow', v);
      $('#vid-left').textContent = p.left == null ? '' : p.left < 5 ? 'gleich fertig' : p.left > 90 ? `noch etwa ${Math.ceil(p.left / 60)} Minuten` : `noch etwa ${Math.ceil(p.left / 5) * 5} Sekunden`;
      if ($('#vid-state').textContent !== p.msg) $('#vid-state').textContent = p.msg;
      [...$('#vid-steps').children].forEach((li, i) => { li.className = i < p.step ? 'ok' : i === p.step ? 'on' : ''; });
    },
    /** Video-Datei → JPEG-Bilder (Daten-URLs) */
    async frames(file, run) {
      const url = URL.createObjectURL(file);
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
      try {
        await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('Das Video lässt sich hier nicht öffnen')); setTimeout(() => rej(new Error('Das Video lädt nicht')), 20000); });
        let dur = v.duration;
        if (!isFinite(dur)) { v.currentTime = 1e7; await new Promise(r => { v.onseeked = r; setTimeout(r, 3000); }); dur = v.duration; }
        if (!isFinite(dur) || dur <= 0) throw new Error('Videolänge unbekannt');
        this.dur = dur;
        const W = Math.min(720, v.videoWidth || 720), H = Math.round((v.videoHeight || 1280) * W / (v.videoWidth || 720));
        const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', { willReadFrequently: true })]; };
        const [ca, xa] = mk(W, H), [cb, xb] = mk(W, H);
        const sw = 160, sh = Math.round(H * sw / W), [cs, xs] = mk(sw, sh);
        const step = Math.max(0.25, Math.min(0.5, dur / 240));          // höchstens ~240 Stellen ansehen
        const seek = t => new Promise(r => { const done = () => { v.removeEventListener('seeked', done); r(); }; v.addEventListener('seeked', done); v.currentTime = t; setTimeout(done, 1500); });
        const gray = ctx => { xs.drawImage(ctx.canvas, 0, 0, sw, sh); const d = xs.getImageData(0, 0, sw, sh).data, g = new Float32Array(sw * sh); for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11; return g; };
        const sharp = g => { let s = 0, s2 = 0, n = 0; for (let y = 1; y < sh - 1; y++) for (let x = 1; x < sw - 1; x++) { const i = y * sw + x, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - sw] - g[i + sw]; s += l; s2 += l * l; n++; } return s2 / n - (s / n) ** 2; };
        const diff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length; };
        const out = []; let best = null, lastG = null, flip = false, winEnd = 1.0;
        const keep = () => {
          if (!best) return;
          if (lastG && diff(best.g, lastG) < 2.2) { best = null; return; }          // Bild hat sich nicht bewegt
          out.push(best.c.toDataURL('image/jpeg', .74)); lastG = best.g; $('#vid-img').src = out[out.length - 1]; best = null;
        };
        for (let t = Math.min(.1, dur / 2); t < dur; t += step) {
          if (this.run !== run) throw new Error('abbruch');
          await seek(t);
          const [c, x] = flip ? [cb, xb] : [ca, xa];
          x.drawImage(v, 0, 0, W, H);
          const g = gray(x), sc = sharp(g);
          if (t > winEnd) { keep(); winEnd += 1.0; }
          if (!best || sc > best.sc) { best = { c, g, sc }; flip = !flip; }
          this.cutF = (this.cutI + t / dur) / this.cutN;
        }
        keep();
        return out;
      } finally { URL.revokeObjectURL(url); v.removeAttribute('src'); v.load(); }
    },
    /** Fertige Videos (auch mehrere) der Reihe nach */
    async go(files) {
      files = [...(files || [])]; if (!files.length) return;
      const run = this.run; let bad = '';
      this.cutting = true; this.cutT = Date.now(); this.cutF = 0; this.cutN = files.length; this.cutMsg = ''; this.pct = 0; $('#vid-img').removeAttribute('src'); this.show('work');
      for (let i = 0; i < files.length; i++) {
        try {
          this.cutI = i; this.cutMsg = files.length > 1 ? `Video ${i + 1} von ${files.length}` : '';
          const fr = await this.frames(files[i], run);
          if (this.run !== run) return;
          if (!fr.length) throw new Error('Keine Bilder im Video gefunden');
          this.split(fr);
        } catch (e) { if (this.run !== run || e.message === 'abbruch') return; bad = e.message || 'Video konnte nicht gelesen werden'; }
      }
      this.cutting = false;
      if (bad) toast(bad, 4500);
      if (this.parts.length) this.refresh(); else this.show('start');
    },
    /** Bilder in Teile schneiden; die Bilder selbst überlappen schon */
    split(fr) { for (let i = 0; i < fr.length; i += this.PART - this.OVER) { this.addPart(fr.slice(i, i + this.PART)); if (i + this.PART >= fr.length) break; } },
    addPart(frames) { if (frames.length) { this.checked = false; this.parts.push({ frames, st: 'wait', msg: '' }); this.pump(); } },
    /** Teile lesen, bis zu drei gleichzeitig */
    pump() {
      const max = 3, run = this.run;
      while (this.parts.filter(p => p.st === 'read').length < max) {
        const p = this.parts.find(x => x.st === 'wait'); if (!p) break;
        p.st = 'read'; p.msg = ''; const t0 = Date.now();
        AI.video(p.frames, Geo.streetNames(), (d, n, msg) => { if (this.run === run) { p.msg = msg || ''; this.refresh(); } })
          .then(r => { p.st = 'ok'; p.res = r; const w = (Date.now() - t0) / 1000; this.wave = this.wave ? this.wave * .6 + w * .4 : w; },
            e => { p.msg = e.message || 'nicht gelesen'; if (!e.daily && !p.twice) { p.twice = true; p.st = 'wait'; } else p.st = 'err'; })      // ein zweiter Versuch von selbst
          .then(() => { if (this.run === run) { this.pump(); this.refresh(); } });
      }
      this.refresh();
    },
    retry() { this.parts.forEach(p => { if (p.st === 'err') p.st = 'wait'; }); this.readT = 0; this.pump(); },
    /* ----- Kamera (Rahmen, roter Knopf, Zeitgrenze) ----- */
    async camStart() {
      this.buf = []; this.fresh = 0; this.base = this.parts.length;
      const box = $('#cam'); box.hidden = false; box.classList.remove('rec', 'fast'); this.camClock(0); $('#cam-tip').textContent = 'Ganze Liste in den Rahmen halten';
      const cam = this.cam = new ScanCam({ video: $('#cam-video'), frame: $('#cam-frame'), width: 1000,
        onFrame: f => {
          this.buf.push(f); this.fresh++;
          if (this.buf.length >= this.PART) { this.addPart(this.buf); this.buf = this.OVER ? this.buf.slice(-this.OVER) : []; this.fresh = 0; }      // Teil voll → im Hintergrund schon lesen
        },
        onFast: on => { if (box.classList.contains('fast') !== on) { box.classList.toggle('fast', on); $('#cam-tip').textContent = on ? 'Langsamer' : 'Langsam nach unten scrollen'; } } });
      try { await cam.start(); if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { if (this.cam === cam) this.camLock = l; else l.release(); }).catch(() => {}); }
      catch (e) {
        if (this.cam !== cam) return;
        this.camStop();
        toast(/NotAllowed|Permission/i.test(e.name + e.message) ? 'Kamera nicht erlaubt – in den Browser-Einstellungen freigeben oder „Video aus der Galerie“ nehmen' : 'Kamera lässt sich nicht starten – bitte „Video aus der Galerie“ nehmen', 5000);
      }
    },
    LIMIT: 180,                       // Sekunden je Video
    camClock(sec) {
      const mmss = x => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
      $('#cam-time').textContent = `${mmss(sec)} / ${mmss(this.LIMIT)}`;
      $('#cam-ring').style.strokeDashoffset = 100 - Math.min(100, sec / this.LIMIT * 100);
      $('#cam').classList.toggle('late', sec > this.LIMIT - 20);
    },
    /** Roter Knopf: Aufnahme starten, nochmal: beenden */
    camRec() {
      const cam = this.cam; if (!cam || !cam.on) return;
      if (cam.rec) return this.camDone();
      cam.begin(); const t0 = Date.now();
      $('#cam').classList.add('rec'); $('#cam-tip').textContent = 'Langsam nach unten scrollen'; $('#cam-rec').setAttribute('aria-label', 'Aufnahme beenden');
      this.camTimer = setInterval(() => {
        const sec = (Date.now() - t0) / 1000; this.camClock(sec);
        if (sec >= this.LIMIT) { this.camDone(); toast(`Video ist voll (${this.LIMIT / 60} Minuten) – fehlt noch etwas, einfach den Rest filmen`, 4500); }
      }, 250);
    },
    camCancel() { this.buf = []; this.fresh = 0; const p = this.parts.slice(0, this.base); this.camStop(); this.parts = p; if (p.length) this.refresh(); else this.show('start'); },
    camStop() {
      if (this.cam) this.cam.stop(); this.cam = null;
      if (this.camLock) this.camLock.release().catch(() => {}); this.camLock = null;
      clearInterval(this.camTimer); $('#cam-rec').setAttribute('aria-label', 'Aufnahme starten');
      $('#cam').hidden = true;
      if (this.buf && this.fresh) this.addPart(this.buf);
      this.buf = []; this.fresh = 0;
    },
    camDone() { if (this.cam) this.cam.last(); this.camStop(); if (this.parts.length) this.refresh(); else { this.show('start'); toast('Video war zu kurz – bitte nochmal', 3000); } },
    /* ----- Ergebnis ----- */
    merged() {
      const ok = this.parts.filter(p => p.st === 'ok'), full = ok.length === this.parts.length;
      const total = ok.reduce((a, p) => Math.max(a, p.res.total || 0), 0) || null, rows = ok.reduce((a, p) => AI.join(a, p.res.rows), []);
      return { rows: AI.settle(full ? AI.trim(rows, total) : rows, Geo.streetNames().map(s => s.n)), total, model: [...new Set(ok.map(p => p.res.model).filter(Boolean))].join(', ') };
    },
    refresh() {
      if (this.cam) return;
      if (this.cutting || !this.parts.length) return;
      const P = this.parts, done = P.filter(p => p.st === 'ok' || p.st === 'err').length;
      if (done < P.length) {                      // erst zeigen, wenn alles gelesen ist
        if (!this.readT) { this.readT = Date.now(); this.readDone = done; }
        if (!$('#vid-img').getAttribute('src')) $('#vid-img').src = P[0].frames[0];
        if ($('#vid-work').hidden) this.show('work'); return;
      }
      this.readT = 0;
      let res = this.merged();
      const off = r => r.total ? Math.abs(r.total - r.rows.length) : 0;
      if (this.again) {                           // zweite Lesung fertig: die bessere behalten
        const first = this.again; this.again = null;
        if (P.some(p => p.st === 'err') || !res.total || off(res) >= off(first.res)) { this.parts = first.parts; res = first.res; }
      } else if (!this.checked && off(res) && !P.some(p => p.st === 'err')) {
        this.checked = true;
        const fr = P.flatMap(p => p.frames);
        if (fr.length <= 150) {                   // andere Aufteilung → die KI sieht die Bilder in anderer Gruppe
          this.again = { parts: P, res }; this.parts = [fr.slice(0, 7)]; for (let i = 7; i < fr.length; i += this.PART) this.parts.push(fr.slice(i, i + this.PART));
          this.parts = this.parts.map(frames => ({ frames, st: 'wait', msg: '' })); this.pump(); return;
        }
      }
      this.result(res);
    },
    result(res) {
      const fix = t => String(t || '').replace(/\bStr\.?(?=\s|$)/g, 'Straße').replace(/([a-zäöü])str\.?(?=\s|$)/gi, '$1straße').replace(/\s+/g, ' ').trim();
      const groups = new Map();
      for (const r of res.rows) {
        const street = fix(r.street), num = String(r.number).replace(/\s+/g, '').toLowerCase();
        const k = street.toLowerCase() + '|' + num;
        const g = groups.get(k) || { street, num, pk: 0, sz: [] }; g.pk++; g.sz.push(...Speech.sizeCodes(r.kind)); groups.set(k, g);
      }
      groups.forEach(g => { g.line = `${g.street} ${g.num}${g.pk > 1 ? ' - ' + g.pk : ''}${szText(g)}`; });
      const lines = [...groups.values()].map(g => g.line), box = $('#vid-lines');
      if (box.value === (this.lines || []).join('\n')) box.value = lines.join('\n');
      else {                                       // du hast schon etwas verbessert → nur Neues ergänzen
        const cur = box.value.split('\n');
        groups.forEach((g, k) => { const old = this.groups && this.groups.get(k); if (old && old.line === g.line) return; const i = old ? cur.indexOf(old.line) : -1; if (i >= 0) cur[i] = g.line; else if (!old) cur.push(g.line); });
        box.value = cur.filter((x, i) => x || i < cur.length - 1).join('\n');
      }
      this.lines = lines; this.groups = groups;
      const pk = res.rows.length, P = this.parts, bad = P.filter(p => p.st === 'err');
      const ok = bad.length ? null : res.total ? res.total === pk : null;
      $('#vid-sum').innerHTML = `<div class="vs-nums"><span><b>${pk}</b> Pakete${res.total ? ` von ${res.total}` : ''}</span><span><b>${lines.length}</b> Stopps</span></div>
        ${bad.length ? `<p class="vs-warn">${ICON.warn}<span>${bad.length === 1 ? 'Ein Teil wurde' : bad.length + ' Teile wurden'} nicht gelesen: ${esc(bad[0].msg)} <button type="button" class="linkish" data-vid-retry>Nochmal lesen</button></span></p>` : ''}
        ${ok === true ? `<p class="vs-ok">${ICON.check}<span>Stimmt mit dem Scanner überein (${res.total} Pakete)</span></p>`
          : ok === false ? `<p class="vs-warn">${ICON.warn}<span>${pk < res.total ? `Es fehlen <b>${res.total - pk}</b> Pakete. Nur den fehlenden Teil nachfilmen, die App fügt ihn ein.` : `Scanner zeigt <b>${res.total}</b> Pakete, gefunden ${pk} – bitte kurz prüfen.`}</span></p>`
          : bad.length || res.total ? '' : `<p class="vs-note"><span>Gesamtzahl war nicht zu sehen – bitte mit dem Scanner vergleichen</span></p>`}
        ${res.model ? `<p class="tiny">Gelesen mit: ${esc(res.model)} · ${P.reduce((a, p) => a + p.frames.length, 0)} Bilder</p>` : ''}`;
      $('#vid-more').hidden = ok === true;
      $('#vid-add').disabled = !lines.length;
      $('#vid-add').textContent = bad.length ? 'Schon übernehmen' : 'Übernehmen';
      this.show('result');
    },
    add() {
      const lines = $('#vid-lines').value.split('\n').map(x => x.trim()).filter(Boolean);
      if (!lines.length) return toast('Keine Adressen');
      const n = addAddresses(lines);
      this.clear(); this.close();
      toast(n ? `${n} Adresse${n > 1 ? 'n' : ''} aus dem Video übernommen` : 'Schon in der Liste – Pakete ergänzt', 3500);
    },
  };
  document.querySelectorAll('.vid-open').forEach(b => b.onclick = () => Vid.open());
  $('#vid-pick').onchange = e => { const f = [...(e.target.files || [])]; e.target.value = ''; Vid.go(f); };
  ['#vid-rec', '#vid-more'].forEach(id => $(id).onclick = () => Vid.camStart());
  $('#cam-rec').onclick = () => Vid.camRec();
  $('#cam-x').onclick = () => Vid.camCancel();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && Vid.cam) { if (Vid.cam.rec) Vid.camDone(); else Vid.camCancel(); } });     // App gewechselt: Kamera aus, Bilder behalten
  $('#vid-sum').addEventListener('click', e => { if (e.target.closest('[data-vid-retry]')) Vid.retry(); });
  $('#vid-close').onclick = () => Vid.close();
  $('#vid').addEventListener('click', e => { if (e.target.id === 'vid' && !Vid.parts.length && !Vid.cutting) Vid.close(); });
  $('#vid-cancel').onclick = $('#vid-again').onclick = () => { Vid.clear(); Vid.show('start'); };
  $('#vid-add').onclick = () => Vid.add();
  $('#q-add').onclick = () => { if (dict.active && dictTarget === $('#q-input')) { dict.stop(); } else quickSubmit(); };
  (function () {
    // Großes Mikrofon: antippen = an/aus, gedrückt halten = sprechen solange gehalten
    const mic = $('#q-mic'); let downAt = 0, wasActive = false;
    mic.addEventListener('pointerdown', e => {
      e.preventDefault(); downAt = Date.now(); wasActive = dict.active && dictTarget === $('#q-input');
      if (!wasActive) startDict($('#q-input'), quickSubmit);
    });
    mic.addEventListener('pointerup', () => {
      const held = Date.now() - downAt;
      if (wasActive || held > 600) setTimeout(() => dict.stop(), 250);
    });
    mic.addEventListener('contextmenu', e => e.preventDefault());
  })();

  /* ---------- Tour beenden oder abbrechen (Knopf oben) ---------- */
  $('#tour-stop').onclick = () => {
    if (!route) return;
    const open = route.order.filter(id => !route.done[id]).length;
    openSheet('Tour beenden', `<div class="menu">
      <button class="menu-item" data-menu="finish">${ICON.flag}<span><b>Beenden &amp; speichern</b><small>${open ? `${open} Stopp${open === 1 ? '' : 's'} noch offen – ` : ''}kommt mit Datum in den Verlauf</small></span></button>
      <button class="menu-item danger" data-menu="end">${ICON.del}<span><b>Tour abbrechen</b><small>Alle Stopps löschen, nichts speichern</small></span></button>
    </div>`);
  };

  /* iPhone/iPad (Safari) ignoriert „user-scalable=no“ → Zoom-Gesten außerhalb der Karte selbst abfangen */
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => { if (!e.target.closest || !e.target.closest('.map, .region-map')) e.preventDefault(); }, { passive: false }));
  document.addEventListener('touchmove', e => { if (e.touches.length > 1 && !e.target.closest('.map, .region-map')) e.preventDefault(); }, { passive: false });
  // Doppeltippen-Zoom verhindert „touch-action: manipulation“ (CSS) – schnelles Tippen auf Knöpfe bleibt möglich
  document.addEventListener('focusin', e => { if (e.target.matches('input, textarea')) document.body.classList.add('typing'); });
  document.addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement.matches('input, textarea')) document.body.classList.remove('typing'); }, 50));

  /* ---------- Planung ----------
     reopt = true: offene Stopps neu sortieren (erledigte bleiben vorn stehen)
     reopt = false: Reihenfolge behalten, nur Strecke neu berechnen (nach Löschen/Bearbeiten)
     reopt = 'keep': offene Stopps in der eingegebenen Reihenfolge (z. B. DHL-Sortierfolge), ohne Optimierung */
  let planning = false, planAgain = null, gpsNote = '';
  /** Straße und Ort je Punkt (für Haltepunkt-Gruppen, Straßen-Zusammenhalt und Vorrang) */
  function stopInfo(points) {
    const preferred = new Set((settings.deliveryStreets || []).map(x => Geo.norm(x.street) + '|' + Geo.norm(x.place)));
    return points.map(s => {
      if (!s || !s.query) return null;
      const p = Geo.parseQuery(s.query);
      const street = Geo.norm(p.street), city = Geo.norm(s.city || p.city.replace(/^\d{5}\s*/, '').split(/[0-9,]/)[0].trim());
      return { street, city, preferred: preferred.has(street + '|' + city) };
    });
  }
  /** Vorrang je Punkt: -1 = zuerst, 1 = zuletzt (selbst gewählte Straßen, bleibt gespeichert) */
  const streetPrio = s => (s && s.query && (settings.streetPrio || {})[Geo.norm(Geo.parseQuery(s.query).street)]) || null;
  const prioRank = points => points.map(s => { const p = streetPrio(s); return p === 'first' ? -1 : p === 'last' ? 1 : 0; });
  function stopAffinity(points) {
    const A = Array.from({ length: points.length }, () => new Array(points.length).fill(0));
    const info = stopInfo(points);
    for (let i = 1; i < points.length; i++) for (let j = 1; j < points.length; j++) {
      if (i === j || !info[i] || !info[j]) continue;
      if (info[i].city && info[j].city && info[i].city !== info[j].city) continue;
      const d = Geo.haversine(points[i].lat, points[i].lon, points[j].lat, points[j].lon);
      // Close stops form a walkable parking group, even when a road barrier makes the car route long.
      if (d < 300) A[i][j] = Math.round(175 * (1 - d / 300));
      if (info[i].street && info[i].street === info[j].street) {
        // Sweep a street or cul-de-sac once; an explicitly selected delivery street gets more weight.
        const radius = info[i].preferred && info[j].preferred ? 1000 : 800;
        if (d < radius) A[i][j] = Math.max(A[i][j], Math.round((info[i].preferred && info[j].preferred ? 360 : 300) * (1 - d / radius)));
      }
    }
    return A;
  }
  function whereAmI(timeout = 6000) {                          // aktuelle Position (frisch genug oder kurz nachfragen)
    if (Me.pos && Date.now() - (Me.pos.t || 0) < 90000) return Promise.resolve(Me.pos);
    if (!navigator.geolocation) return Promise.resolve(null);
    return new Promise(res => navigator.geolocation.getCurrentPosition(
      p => res({ lat: p.coords.latitude, lon: p.coords.longitude, t: Date.now() }), () => res(null),
      { enableHighAccuracy: true, maximumAge: 30000, timeout }));
  }
  async function plan(reopt) {
    if (planning) { planAgain = planAgain || reopt; return; }
    const depot = settings.depot;
    const ok = stops.filter(s => s.status === 'ok');
    if (!ok.length) { route = null; persist(); renderStops(); renderResult(); return; }
    if (ok.length > 300) return toast('Maximal 300 Stopps pro Tour');
    planning = true; setBusy(true);
    const prev = route, first = !prev;
    try {
      const inPrev = prev ? prev.order.map(stopById).filter(s => s && s.status === 'ok') : [];
      const doneStops = inPrev.filter(s => prev.done[s.id]);
      let rest = inPrev.filter(s => !prev.done[s.id]).concat(ok.filter(s => !inPrev.includes(s)));
      let saving = prev ? prev.saving : 0, source = 'osrm';
      const fresh = prev ? ok.filter(s => !inPrev.includes(s)) : [];
      if (reopt === 'keep') {
        const pos = new Map(stops.map((s, i) => [s.id, i]));
        rest.sort((a, b) => pos.get(a.id) - pos.get(b.id));
        saving = 0;
      } else if (reopt === 'insert' && fresh.length && rest.length > fresh.length) {
        // Neue Adressen an der günstigsten Stelle einfügen – die übrige Reihenfolge bleibt genau so, wie sie war
        const base = rest.slice(0, rest.length - fresh.length);
        const start = doneStops.length ? doneStops[doneStops.length - 1] : depot;
        const nodes = [start, ...base, ...fresh], dIdx = nodes.length;
        const M = await Geo.matrix([...nodes, depot]);
        const affinity = stopAffinity([...nodes, depot]);
        source = M.source;
        const d = (a, b) => M.dur[a][b];
        const seq = base.map((_, i) => i + 1);
        const rk = prioRank([...nodes, depot]); rk[0] = -1; rk[dIdx] = 1;
        fresh.forEach((_, k) => {
          const f = base.length + 1 + k; let bestP = seq.length, bestC = Infinity;
          for (let q = 0; q <= seq.length; q++) {
            const a = q === 0 ? 0 : seq[q - 1], nx = q === seq.length ? (settings.roundtrip ? dIdx : -1) : seq[q];
            const c = d(a, f) + (nx === -1 ? 0 : d(f, nx) - d(a, nx))
              - affinity[a][f] - (nx === -1 ? 0 : affinity[f][nx]) + (nx === -1 ? 0 : affinity[a][nx])
              + (rk[a] > rk[f] || (nx !== -1 && rk[f] > rk[nx]) ? 1e6 : 0);        // Vorrang-Straßen einhalten
            if (c < bestC - 1e-6) { bestC = c; bestP = q; }
          }
          seq.splice(bestP, 0, f);
        });
        rest = seq.map(i => nodes[i]);
      } else if (reopt && rest.length > 1) {
        let start = doneStops.length ? doneStops[doneStops.length - 1] : depot, fromMe = false;
        if (!first) {                                        // laufende Tour: ab dem Punkt, an dem du gerade bist
          const me = await whereAmI();
          if (me) { start = { lat: me.lat, lon: me.lon, label: 'Dein Standort' }; fromMe = true; }
        }
        gpsNote = fromMe ? 'Neu sortiert – ab deinem Standort' : (first ? '' : 'Standort nicht verfügbar – sortiert ab dem letzten erledigten Stopp');
        const pts = [start, ...rest];
        const backIdx = settings.roundtrip && start !== depot ? pts.push(depot) - 1 : 0;
        const M = await Geo.matrix(pts);
        const n = rest.length;
        const D = Array.from({ length: n + 1 }, (_, i) => M.dur[i].slice(0, n + 1));
        const affinity = stopAffinity(pts);
        if (backIdx) for (let i = 1; i <= n; i++) D[i][0] = M.dur[i][backIdx];
        const naive = Optimize.tourCost(rest.map((_, i) => i + 1), D, settings.roundtrip);
        const pts0 = pts.slice(0, n + 1);
        const { order, cost } = Optimize.solve(D, settings.roundtrip, n > 150 ? 6000 : n > 80 ? 4000 : 2500, affinity,
          { points: pts0.map(p => ({ lat: p.lat, lon: p.lon })), info: stopInfo(pts0), rank: prioRank(pts0) });
        rest = order.map(i => rest[i - 1]);
        source = M.source;
        if (first) saving = Math.max(0, naive - cost);
      }
      const ordered = [...doneStops, ...rest];
      const R = await Geo.route([depot, ...ordered, ...(settings.roundtrip ? [depot] : [])]);
      const done = {}; doneStops.forEach(s => { done[s.id] = prev.done[s.id] || true; });
      route = {
        order: ordered.map(s => s.id), legs: R.legs, geometry: R.geometry,
        source: R.source === 'osrm' && source === 'osrm' ? 'osrm' : 'luftlinie',
        saving, done, created: prev ? prev.created : Date.now(), roundtrip: settings.roundtrip,
        doneAt: prev && prev.doneAt ? prev.doneAt : {},
        manual: reopt === 'keep' ? true : reopt === true ? false : !!(prev && prev.manual),
      };
      persist(); renderStops(); renderResult();
      if (gpsNote) { toast(gpsNote, 3200); gpsNote = ''; }
      if (first) {
        const bad = stops.filter(s => s.status === 'err').length;
        if (bad) toast(`${bad} Adresse${bad > 1 ? 'n' : ''} nicht gefunden – steht unter „Noch offen“`, 3500);
        scrollTo({ top: 0, behavior: 'smooth' });
      }
      Pois.refresh();
    } catch (e) {
      toast('Route konnte nicht berechnet werden: ' + e.message, 4000);
    } finally {
      planning = false; setBusy(false);
      if (planAgain !== null) { const r = planAgain; planAgain = null; plan(r); }
    }
  }
  function setBusy(on) {
    document.body.classList.toggle('planning', on);
    const btn = $('#optimize-btn'); btn.classList.toggle('loading', on); if (on) btn.disabled = true;
    const db = $('#dock-opt'); if (db) { db.classList.toggle('loading', on); db.disabled = on; }
    const kb = $('#keep-order-btn'); if (on) kb.disabled = true;
    const dk = $('#dock-keep'); if (dk) dk.disabled = on;
  }
  $('#optimize-btn').onclick = () => plan(true);
  $('#keep-order-btn').onclick = () => plan('keep');
  document.addEventListener('click', async e => {              // MAPS.ME: Route ab deinem Standort, direkt in der App (kein leerer Tab)
    const a = e.target.closest('a[href^="#nav-mapsme:"]'); if (!a) return;
    e.preventDefault();
    const [, dll, name] = a.getAttribute('href').split(':');
    const hadPos = Me.pos && Date.now() - (Me.pos.t || 0) < 90000;
    if (!hadPos) toast('Standort wird bestimmt …', 3000);
    const me = await whereAmI(3500);
    location.href = mapsmeUrl(dll, decodeURIComponent(name), me);
  });
  function goDepot() {                                     // Navigation zum Depot starten
    const d = settings.depot; if (!d) return;
    closeSheet();
    toast(`Navigation zum Depot (${NAV[navKey()].name})`, 1800);
    const u = navUrl(d);
    if (u.startsWith('#nav-mapsme:')) { const a = document.createElement('a'); a.href = u; document.body.appendChild(a); a.click(); a.remove(); }
    else window.open(u, '_blank', 'noopener');
  }
  $('#top-depot').onclick = () => {                        // erst nachfragen, damit es nicht aus Versehen passiert
    const d = settings.depot; if (!d) return;
    const open = route ? route.order.filter(id => !route.done[id]).length : 0;
    openSheet('Zum Depot fahren?', `<div class="dlg">
      <div class="dlg-ico">${ICON.home}</div>
      <p class="dlg-name">${esc(d.name || 'Depot')}</p>
      <p class="dlg-sub">${esc((d.label || '').split(',').slice(0, 2).join(','))}</p>
      ${open ? `<p class="dlg-warn">Es sind noch <b>${open} Stopp${open === 1 ? '' : 's'}</b> offen.</p>` : ''}
      <p class="dlg-sub">Die Navigation startet mit ${esc(NAV[navKey()].name)}.</p>
      <div class="dlg-act"><button type="button" class="btn ghost" id="dep-no">Abbrechen</button><button type="button" class="btn primary" id="dep-yes">${ICON.nav} Ja, zum Depot</button></div></div>`);
    $('#dep-no').onclick = closeSheet; $('#dep-yes').onclick = goDepot;
  };

  /* ---------- Ergebnis ---------- */
  const currentIndex = () => route ? route.order.findIndex(id => !route.done[id]) : -1;
  let justDone = null;

  function toggleDone(id) {
    if (!route || !stopById(id)) return;
    if (route.done[id]) { delete route.done[id]; if (route.doneAt) delete route.doneAt[id]; Sfx.uncheck(); }
    else {
      route.done[id] = true; justDone = id; Map_.fx = { id, at: Date.now() };
      (route.doneAt = route.doneAt || {})[id] = Date.now(); learnPace(id);
      if (route.order.every(x => route.done[x])) Sfx.done(); else Sfx.check();
    }
    if (openId === id) openId = null;
    persist(); renderResult(); justDone = null;
    const cur = currentIndex();
    if (route.done[id] && cur !== -1 && Map_.visible() && (Map_.zoomOn() || Me.following())) setTimeout(() => Map_.peek(stopById(route.order[cur])), 650);   // erst die Animation, dann weiter
    if (route.done[id] && cur === -1) setTimeout(showDone, 500);
  }

  /** Stopp überspringen: Pakete werden nicht zugestellt und fahren am Ende zurück zum Depot (erneut tippen = wieder offen) */
  function skipStop(id) {
    if (!route || !stopById(id) || route.done[id] === true) return;
    if (route.done[id] === 'skip') { delete route.done[id]; toast('Wieder offen', 1800); }
    else {
      route.done[id] = 'skip'; justDone = null; Map_.fx = { id, at: Date.now() }; Sfx.uncheck();
      toast('Übersprungen – die Pakete fahren zurück', 4500, { label: 'Rückgängig', run: () => skipStop(id) });
    }
    if (openId === id) openId = null;
    persist(); renderResult();
    const cur = currentIndex();
    if (route.done[id] === 'skip' && cur !== -1 && Map_.visible() && (Map_.zoomOn() || Me.following())) setTimeout(() => Map_.peek(stopById(route.order[cur])), 350);
    if (route.done[id] === 'skip' && cur === -1) setTimeout(showDone, 500);
  }
  document.addEventListener('click', e => { const b = e.target.closest('[data-skip]'); if (b && route) skipStop(b.dataset.skip); });

  /* ---------- Geschafft! ---------- */
  function showDone() {
    if (!route || document.querySelector('.done-ov')) return;
    const ordered = route.order.map(stopById).filter(Boolean), d = settings.depot;
    const sk = ordered.filter(s => route.done[s.id] === 'skip'), dl = ordered.filter(s => route.done[s.id] === true);
    const pk = pkCount(dl), pkBack = pkCount(sk), km = route.legs.reduce((a, l) => a + l.dist, 0);
    const mins = Math.round((Date.now() - route.created) / 60000);
    const colors = ['#33CCFF', '#0A84D6', '#FFCC00', '#2FD08E', '#FF6B57', '#ffffff'];
    const conf = Array.from({ length: 36 }, (_, i) => `<i style="left:${Math.random() * 100}%;background:${colors[i % colors.length]};animation-delay:${(Math.random() * .6).toFixed(2)}s;animation-duration:${(1.8 + Math.random() * 1.4).toFixed(2)}s;transform:rotate(${Math.round(Math.random() * 360)}deg)"></i>`).join('');
    const el = document.createElement('div');
    el.className = 'done-ov';
    el.innerHTML = `<div class="confetti">${conf}</div>
      <div class="done-card">
        <div class="done-badge"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
        <h2>Geschafft${settings.name ? ', ' + esc(settings.name) : ''}!</h2>
        <p>${sk.length ? `${sk.length} Stopp${sk.length === 1 ? '' : 's'} übersprungen: <b>${pkBack} Paket${pkBack === 1 ? '' : 'e'}</b> fahren zurück zum Depot.` : 'Alle Stopps sind erledigt. Stark gemacht.'}</p>
        <div class="done-stats"><div><b>${dl.length}</b><span>Stopps</span></div><div><b>${pk}</b><span>Pakete</span></div><div><b>${fmtKm(km)}</b><span>Strecke</span></div>${mins > 0 && mins < 1440 ? `<div><b>${fmtDur(mins * 60)}</b><span>unterwegs</span></div>` : ''}</div>
        ${route.roundtrip ? `<a class="btn primary wide big" href="${navUrl(d)}" target="_blank" rel="noopener">${ICON.nav} Zurück zum Depot</a>` : ''}
        <button class="btn ${route.roundtrip ? 'ghost' : 'primary'} wide" data-done-act="save">${ICON.flag} Tour beenden &amp; speichern</button>
        <button class="link" data-done-act="close">Später</button>
      </div>`;
    document.body.appendChild(el);
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-done-act]');
      if (e.target === el || b || e.target.closest('a')) el.remove();
      if (b && b.dataset.doneAct === 'save') finishTour();
    });
  }

  /** Abschnitte für Google Maps: jeweils höchstens 10 Ziele, ab dem nächsten offenen Stopp */
  function googleSections() {
    const d = settings.depot;
    const idx = route.order.map((id, i) => ({ s: stopById(id), i })).filter(x => !route.done[x.s.id]);
    const out = []; let origin = null;
    for (let k = 0; k < idx.length; k += 10) {
      const chunk = idx.slice(k, k + 10), last = k + 10 >= idx.length;
      const toDepot = last && route.roundtrip && chunk.length < 10;
      const pts = chunk.map(x => x.s);
      out.push({
        url: toDepot ? googleMultiUrl(origin, pts, d) : googleMultiUrl(origin, pts.slice(0, -1), pts[pts.length - 1]),
        title: `Stopp ${chunk[0].i + 1}–${chunk[chunk.length - 1].i + 1}`, count: chunk.length,
        from: pts[0].label.split(',')[0], to: toDepot ? d.name : pts[pts.length - 1].label.split(',')[0],
      });
      origin = pts[pts.length - 1];
    }
    if (route.roundtrip && (idx.length % 10 === 0)) out.push({ url: googleMultiUrl(origin, [], d), title: 'Zurück zum Depot', count: 0, from: origin ? origin.label.split(',')[0] : 'Standort', to: d.name });
    return out;
  }

  function renderResult() {
    if (route && !route.order.every(id => { const s = stopById(id); return s && s.status === 'ok'; })) {
      route.order = route.order.filter(id => { const s = stopById(id); return s && s.status === 'ok'; });
      if (!route.order.length) route = null;
      persist();
    }
    document.body.classList.toggle('has-route', !!route);
    if (!route) { $('#result').hidden = true; Pois.list = []; Map_.render(); renderDock(); return; }
    $('#result').hidden = false;

    const n = route.order.length;
    const ordered = route.order.map(stopById);
    const doneCount = ordered.filter(s => route.done[s.id] === true).length;        // zugestellt
    const skipped = ordered.filter(s => route.done[s.id] === 'skip'), skipCount = skipped.length, pkSkip = skipped.reduce((a, s) => a + (s.pk || 1), 0);
    const totalDist = route.legs.reduce((a, l) => a + l.dist, 0);
    const totalDur = route.legs.reduce((a, l) => a + l.dur, 0);
    const service = serviceSec();
    const anyPk = ordered.some(s => s.pk);
    const pkTotal = ordered.reduce((a, s) => a + (s.pk || 1), 0);
    const pkDone = ordered.filter(s => route.done[s.id] === true).reduce((a, s) => a + (s.pk || 1), 0);

    // Ankunftszeiten ab jetzt hochrechnen; legs[i] führt zu Stopp i, legs[n] (nur Rundtour) zurück zum Depot
    const cur = currentIndex();
    const etas = []; let t = Date.now();
    if (cur !== -1) {
      for (let i = cur; i < n; i++) {
        if (route.done[route.order[i]]) continue;
        t += route.legs[i].dur * 1000; etas[i] = new Date(t); t += service * 1000;
      }
    }
    if (route.roundtrip && route.legs[n]) t += route.legs[n].dur * 1000;
    const endAt = new Date(t);
    const d = settings.depot;

    // Nächster Stopp
    const app = NAV[navKey()];
    const nc = $('#next-card');
    if (cur !== -1) {
      const s = ordered[cur], leg = route.legs[cur];
      nc.innerHTML = `
        <div class="eyebrow">Nächster Stopp · ${cur + 1} von ${n}</div>
        <h3>${esc(s.label.split(',')[0])}</h3>${szHtml(s, 'lg')}
        <div class="sub">${esc(s.label.split(',').slice(1).join(',').trim())} · ${fmtDur(leg.dur)} · ${fmtKm(leg.dist)}${s.pk ? ' · ' + pkLabel(s.pk) : ''}</div>
        <div class="next-actions">
          <a class="btn" href="${navUrl(s)}" target="_blank" rel="noopener">${ICON.nav} Mit ${app.name} starten</a>
          <button class="btn secondary" data-done="${s.id}">${ICON.check} Erledigt</button>
        </div>
        <button class="skipbtn" data-skip="${s.id}">${ICON.skip} Überspringen – Pakete nehme ich zurück mit</button>
        <div class="progress"><span style="width:${(doneCount + skipCount) / n * 100}%"></span></div>`;
    } else {
      nc.innerHTML = `
        <div class="eyebrow">${skipCount ? `${doneCount} zugestellt · ${skipCount} übersprungen` : `Alle ${n} Stopps erledigt`}</div>
        <h3>${route.roundtrip ? 'Zurück zum Depot' : 'Tour geschafft'}</h3>
        <div class="sub">${route.roundtrip && route.legs[n] ? esc(d.name) + ' · ' + fmtDur(route.legs[n].dur) : 'Starke Arbeit heute.'}</div>
        <div class="next-actions">${route.roundtrip ? `<a class="btn" href="${navUrl(d)}" target="_blank" rel="noopener">${ICON.nav} Zum Depot</a>` : ''}<button class="btn${route.roundtrip ? ' secondary' : ''}" data-finish>${ICON.check} Tour beenden</button></div>
        <div class="progress"><span style="width:100%"></span></div>`;
    }

    // Übersicht: Kacheln mit Symbol, Wert und Beschriftung
    const open = n - doneCount - skipCount, pkLeft = pkTotal - pkDone - pkSkip;
    const tile = (ic, val, label, extra = '', cls = '') => `<div class="${cls}"><span class="ic">${ic}</span><dd>${val}</dd><dt>${label}</dt>${extra}</div>`;
    const bar = f => `<div class="bar"><span style="width:${Math.round(f * 100)}%"></span></div>`;
    $('#stats').innerHTML = `
      <div class="ov-head"><h2>Tour-Überblick</h2><span>${open ? `noch ${open} von ${n} Stopps` : (skipCount ? 'fertig – Pakete zurück' : 'alles erledigt')}</span></div>
      <dl class="ov tiles">
        ${tile(ICON.flag, `${doneCount} / ${n}`, 'Stopps zugestellt', bar((doneCount + skipCount) / n))}
        ${skipCount ? tile(ICON.skip, `${pkSkip} Paket${pkSkip === 1 ? '' : 'e'}`, `zurück zum Depot · ${skipCount} Stopp${skipCount === 1 ? '' : 's'} übersprungen`, '', 'wide skiptile') : ''}
        ${tile(ICON.box, pkLeft, `Paket${pkLeft === 1 ? '' : 'e'} übrig${anyPk ? ` von ${pkTotal}` : ''}`, bar(pkTotal ? pkDone / pkTotal : 0))}
        ${tile(ICON.road, fmtKm(totalDist), 'Strecke gesamt')}
        ${tile(ICON.clock, fmtDur(totalDur), 'Reine Fahrzeit')}
        ${(() => { const h = pkPerHour(); return paceOk() || h ? tile(ICON.spark, h ? `${h} Pakete/Std` : `${fmtNum1(settings.pace.sec / 60)} Min`, paceOk() ? `Dein Tempo · ${fmtNum1(settings.pace.sec / 60)} Min pro Stopp` : 'Dein Tempo in dieser Tour', '', 'wide') : ''; })()}
        ${tile(ICON.home, `ca. ${fmtTime(endAt)} Uhr`, route.roundtrip ? 'Zurück am Depot' : 'Tour zu Ende', '', 'wide')}
      </dl>
      ${route.manual ? '<div class="saving">Reihenfolge wie eingegeben – ohne Optimierung.</div>' : ''}
      ${route.saving > 90 ? `<div class="saving">Die optimierte Reihenfolge spart ${fmtDur(route.saving)} Fahrzeit.</div>` : ''}
      ${route.source !== 'osrm' ? '<div class="saving" style="color:var(--warn)">Routing-Dienst nicht erreichbar – Werte geschätzt (Luftlinie)</div>' : ''}`;
    // nur für die Anzeige oben – nicht mitspeichern (sonst wird das Datum beim Neuladen zu Text)
    Object.defineProperty(route, '_sum', { value: { n, doneCount, skipCount, pkSkip, pkTotal, pkDone, endAt, totalDist }, enumerable: false, configurable: true, writable: true });

    // Liste
    const rows = [`<li class="depot"><div class="row-main"><span class="num">${HOME_ICON}</span><div class="txt"><div class="q">${esc(d.name)}</div><div class="meta">Start · ${esc(d.label)}</div></div></div></li>`];
    ordered.forEach((s, i) => {
      const done = !!route.done[s.id], skip = route.done[s.id] === 'skip', eta = etas[i];
      if (editingId === s.id) { rows.push(`<li class="editing" data-id="${s.id}">${editorHtml(s)}</li>`); return; }
      const [l1, ...l2] = s.label.split(',');
      const meta = [l2.join(',').trim(), skip ? 'übersprungen – fährt zurück' : done ? 'erledigt' : (eta ? 'Ankunft ca. ' + fmtTime(eta) + ' Uhr' : ''), s.approx ? 'Hausnr. ungefähr' : '', s.outside ? 'außerhalb (' + s.outside + ')' : ''].filter(Boolean).join(' · ');
      rows.push(`<li data-id="${s.id}" class="swipe${done ? ' done' : ''}${skip ? ' skipped' : ''}${i === cur ? ' current' : ''}${openId === s.id ? ' open' : ''}${justDone === s.id ? ' just-done' : ''}${newCls(s.id)}">
        <div class="swipe-bg"><span class="l">${ICON.check} ${done ? 'Wieder offen' : 'Erledigt'}</span><span class="r">${ICON.del} Löschen</span></div>
        <div class="row-main">
          <span class="num">${i + 1}</span>${zoneChip(s.id)}
          <div class="txt"><div class="q"><span>${esc(l1)}</span></div>${szHtml(s)}<div class="meta">${esc(meta)}</div></div>
          ${pkPill(s)}
          <button class="check" data-done="${s.id}" aria-pressed="${done}" aria-label="Erledigt">${ICON.check}</button>
        </div>
        ${openId === s.id ? `<div class="tray">
          <a class="btn primary" href="${navUrl(s)}" target="_blank" rel="noopener">${ICON.nav} ${app.name}</a>
          <button class="btn ghost" data-skip="${s.id}">${ICON.skip} ${skip ? 'Wieder offen' : 'Überspringen'}</button>
          <button class="btn ghost" data-row="map">${PIN_ICON} Karte</button>
          <button class="btn ghost" data-row="prio">${ICON.road} ${({ first: 'Straße: zuerst', last: 'Straße: zuletzt' })[streetPrio(s)] || 'Vorrang'}</button>
          <button class="btn ghost" data-row="edit">${ICON.edit} Bearbeiten</button>
          <button class="btn ghost danger" data-row="del">${ICON.del} Löschen</button>
        </div>` : ''}
      </li>`);
    });
    if (route.roundtrip && route.legs[n]) {
      rows.push(`<li class="depot"><div class="row-main"><span class="num">${HOME_ICON}</span><div class="txt"><div class="q">${esc(d.name)}</div><div class="meta">Ende · Ankunft ca. ${fmtTime(endAt)} Uhr</div></div></div></li>`);
    }
    $('#route-list').innerHTML = rows.join('');
    wireEditor($('#route-list'));
    Map_.render();
    renderDock();
  }

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-done]'); if (!b || !route) return;
    toggleDone(b.dataset.done);
  });
  $('#route-list').addEventListener('click', e => {
    const li = e.target.closest('li[data-id]'); if (!li || li.dataset.swiped || li.classList.contains('editing')) return;
    const id = li.dataset.id, act = e.target.closest('[data-row]');
    if (act) {
      if (act.dataset.row === 'del') return removeStop(id);
      if (act.dataset.row === 'edit') { editingId = id; openId = null; return renderResult(); }
      if (act.dataset.row === 'prio') return openPrioSheet(Geo.norm(Geo.parseQuery(stopById(id).query).street));
      if (act.dataset.row === 'map') { const s = stopById(id); if (!wide()) Map_.setFull(true); setTimeout(() => Map_.flyTo(s), 250); return; }
    }
    if (e.target.closest('a,button')) return;
    openId = openId === id ? null : id;
    renderResult();
  });
  function focusRouteItem(id) {
    if (Map_.full && !wide()) Map_.setFull(false);
    openId = id; renderResult();
    setTimeout(() => { const li = document.querySelector(`#route-list li[data-id="${id}"]`); if (li) li.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 120);
  }


  /* ---------- Laderaum (Probefunktion): Fahrzeug wählen, Laderaum in Bereiche teilen, Pakete nach Straßen zuordnen ---------- */
  // Richtwerte aus Herstellerangaben und Presseberichten (Innenmaße ungefähr, bitte bei Bedarf unter „Eigene Maße“ anpassen)
  const VEHICLES = {
    etransit: { name: 'Ford E-Transit', info: 'Paketzustellung, Hochdach · ca. 18 m³', l: 4.8, w: 1.78 },
    ecustom:  { name: 'Ford E-Transit Custom', info: 'kleiner Transporter · ca. 6,7 m³', l: 2.9, w: 1.65 },
    workxl:   { name: 'StreetScooter Work XL', info: 'auf Ford-Transit-Basis · ca. 20 m³', l: 4.8, w: 2.0 },
    workl:    { name: 'StreetScooter Work L', info: 'ca. 8 m³', l: 3.3, w: 1.75 },
    work:     { name: 'StreetScooter Work', info: 'ca. 4,3 m³', l: 2.4, w: 1.6 },
    sprinter: { name: 'Mercedes Sprinter', info: 'Kastenwagen mittel · ca. 10,5 m³', l: 3.3, w: 1.78 },
    vito:     { name: 'Mercedes Vito / VW Transporter', info: 'ca. 6 m³', l: 2.7, w: 1.69 },
    custom:   { name: 'Eigene Maße', info: 'Länge und Breite selbst eingeben', l: 3, w: 1.7 },
  };
  // Beispielfotos von Wikimedia Commons (freie Lizenzen, Namensnennung siehe „Bildnachweise“ im Laderaum-Fenster)
  const VEHICLE_PHOTO_CREDITS = {"workxl": {"artist": "Geoprofi Lars", "license": "CC BY-SA 4.0", "page": "https://commons.wikimedia.org/wiki/File:DHL_Roelckestra%C3%9Fe_Berlin.jpg"}, "etransit": {"artist": "JustAnotherCarDesigner", "license": "CC0", "page": "https://commons.wikimedia.org/wiki/File:Ford_E-Transit_003.jpg"}, "ecustom": {"artist": "Alexander Migl", "license": "CC BY-SA 4.0", "page": "https://commons.wikimedia.org/wiki/File:Ford_E-Transit_Custom_MS-RT_IMG_5323.jpg"}, "work": {"artist": "ManuelB701", "license": "CC0", "page": "https://commons.wikimedia.org/wiki/File:Nieder-Olm_-_Pariser_Stra%C3%9Fe,_DHL-Streetscooter.jpg"}, "workl": {"artist": "Superbass", "license": "CC BY-SA 4.0", "page": "https://commons.wikimedia.org/wiki/File:2016-12-10-Post_Streetscooter-9409.jpg"}, "sprinter": {"artist": "Herranderssvensson", "license": "CC BY-SA 3.0", "page": "https://commons.wikimedia.org/wiki/File:2018_MB_Sprinter_3.jpg"}, "vito": {"artist": "Thomas doerfer", "license": "CC BY-SA 3.0", "page": "https://commons.wikimedia.org/wiki/File:Mercedes-Benz_Vito_Kastenwagen_(447).JPG"}};
  const ZONE_COLORS = ['#3B82F6', '#22A06B', '#E8890C', '#9B5DE5'];
  const ZONE_LETTERS = ['A', 'B', 'C', 'D'];
  const vehicleOf = () => {
    const k = VEHICLES[settings.vehicle] ? settings.vehicle : null; if (!k) return null;
    const v = Object.assign({ id: k }, VEHICLES[k]);
    if (k === 'custom' && settings.vehCustom) Object.assign(v, { l: +settings.vehCustom.l || v.l, w: +settings.vehCustom.w || v.w });
    return v;
  };
  const streetOf = s => s.label.split(',')[0].replace(/\s+\d+\s?[a-zA-Z]?(\s*[-–/]\s*\d+\s?[a-zA-Z]?)?$/, '').trim();
  /** Stopps (offene, in Fahrtreihenfolge) in n zusammenhängende Bereiche teilen: automatisch nach Paketzahl oder mit eigenen Grenzen */
  function loadZones(n) {
    const seq = (route ? route.order.filter(id => !route.done[id]) : stops.filter(s => s.status === 'ok').map(s => s.id)).map(stopById).filter(Boolean);
    const total = seq.reduce((a, s) => a + (s.pk || 1), 0);
    const mine = settings.zoneCuts && settings.zoneCuts[n];
    const manual = Array.isArray(mine) && mine.length === n - 1 && seq.length >= n && mine.every((c, k) => c > (k ? mine[k - 1] : 0) && c < seq.length);
    const zones = Array.from({ length: n }, () => ({ stops: [], pk: 0 }));
    let cum = 0;
    seq.forEach((s, idx) => {
      const w = s.pk || 1;
      const z = manual ? mine.filter(c => c <= idx).length : Math.min(n - 1, Math.floor(((cum + w / 2) / Math.max(1, total)) * n));
      zones[z].stops.push(s); zones[z].pk += w; cum += w;
    });
    const zoneOf = {}; zones.forEach((z, i) => z.stops.forEach(s => { zoneOf[s.id] = i; }));
    const numOf = {}; if (route) route.order.forEach((id, i) => { numOf[id] = i + 1; }); else seq.forEach((s, i) => { numOf[s.id] = i + 1; });
    zones.forEach(z => {
      z.nums = {}; z.stops.forEach(st => { z.nums[st.id] = numOf[st.id]; });
      z.streets = [...new Set(z.stops.map(streetOf))];
      z.from = z.stops.length ? numOf[z.stops[0].id] : null; z.to = z.stops.length ? numOf[z.stops[z.stops.length - 1].id] : null;
    });
    const cuts = []; let acc = 0; zones.slice(0, -1).forEach(z => { acc += z.stops.length; cuts.push(acc); });
    return { zones, total, count: seq.length, zoneOf, cuts, manual };
  }
  /** Ladebereich (0 = A …) eines Stopps, wenn ein Fahrzeug gewählt ist */
  const zoneIdx = id => (settings.vehicle && route ? loadZones(settings.zoneN || 3).zoneOf[id] : null);
  /** Ladebereich (A, B, C …) an den Blasen und in der Leiste zeigen? (Einstellungen → Darstellung & Karte) */
  function zonesOnMap() { return settings.zonesOnMap === true; }   // Ladebereiche standardmäßig aus
  const zoneChip = id => {
    if (!settings.vehicle || settings.zonesInList !== true || !route) return '';
    const z = loadZones(settings.zoneN || 3).zoneOf[id]; if (z == null) return '';
    return `<span class="zc" style="--zc:${ZONE_COLORS[z]}" title="Ladebereich ${ZONE_LETTERS[z]}">${ZONE_LETTERS[z]}</span>`;
  };
  const fmtM = x => (Math.round(x * 100) / 100).toLocaleString('de-DE');
  /* Zugang je Bereich: 'R' = von hinten (Hecktür), 'S' = von der Seite (Schiebetür). Bei „Beides“ liegen die ersten Bereiche hinten (Hecktür), die späteren vorne (Seitentür) – frei änderbar. */
  const accMode = () => settings.vehAccess === 'rear' || settings.vehAccess === 'side' ? settings.vehAccess : 'both';
  function zoneAccess(n) {
    const m = accMode();
    if (m === 'rear') return Array(n).fill('R');
    if (m === 'side') return Array(n).fill('S');
    const mine = settings.zoneAcc && settings.zoneAcc[n];
    return Array.from({ length: n }, (_, i) => (Array.isArray(mine) && mine[i]) || (i < Math.ceil(n / 2) ? 'R' : 'S'));
  }
  const rearLayout = () => accMode() !== 'side';             // Bereich A (erste Stopps) liegt bei Hecktür-Zugang hinten, bei reiner Seitentür vorne
  /* Unterteilung eines Bereichs: 'none' = ganz, 'lr' = rechts/links geteilt, 'lr2' = rechts/links und vorn/hinten (4 Felder).
     Bei Seitentür-Bereichen ist Standard „rechts/links“: Was zuerst drankommt, liegt rechts (an der Schiebetür), das Spätere links. */
  function zoneSplit(n) {
    const acc = zoneAccess(n), mine = settings.zoneSplit && settings.zoneSplit[n];
    return Array.from({ length: n }, (_, i) => (Array.isArray(mine) && mine[i]) || (acc[i] === 'S' ? 'lr' : 'none'));
  }
  const SPLIT_CELLS = { none: [{ side: '', row: 0 }], lr: [{ side: 'R', row: 0 }, { side: 'L', row: 0 }], lr2: [{ side: 'R', row: 0 }, { side: 'R', row: 1 }, { side: 'L', row: 0 }, { side: 'L', row: 1 }] };
  /** Stopps eines Bereichs auf seine Felder verteilen (nach Paketzahl, in Fahrtreihenfolge) */
  function zoneCells(z, split) {
    const tpl = SPLIT_CELLS[split] || SPLIT_CELLS.none, m = tpl.length;
    const cells = tpl.map(c => Object.assign({ stops: [], pk: 0 }, c)); let cum = 0;
    z.stops.forEach(s => { const w = s.pk || 1, k = Math.min(m - 1, Math.floor(((cum + w / 2) / Math.max(1, z.pk)) * m)); cells[k].stops.push(s); cells[k].pk += w; cum += w; });
    return cells;
  }
  const cellName = (c, split) => c.side === '' ? '' : (c.side === 'R' ? 'rechts' : 'links') + (split === 'lr2' ? (c.row === 0 ? ', vorn' : ', hinten') : '');
  function cargoSvg(v, L, acc) {
    // Grundriss nur vom Laderaum. Antippen eines Bereichs öffnet die Stopp-Liste.
    const rear = rearLayout(), W = 290, k = W / v.w, H = Math.min(v.l * k, 400), padX = 38, top = 26;
    const n = L.zones.length, tot = Math.max(1, L.total), splits = zoneSplit(n);
    const raw = L.zones.map(z => .3 / n + .7 * (z.pk / tot)), sum = raw.reduce((a, b) => a + b, 0);
    const hs = L.zones.map((z, i) => Math.max(H * raw[i] / sum, splits[i] === 'lr2' ? 130 : 88));
    const total = hs.reduce((a, b) => a + b, 0), bottom = top + total;
    const order = L.zones.map((_, i) => i); if (rear) order.reverse();       // von vorn (oben) nach hinten (unten)
    let y = top; const parts = [];
    order.forEach((zi, row) => {
      const z = L.zones[zi], h = hs[zi], c = ZONE_COLORS[zi], cy = y + h / 2, sp = splits[zi], cells = zoneCells(z, sp), m = cells.length;
      let g = `<g class="zone" data-zone="${zi}" role="button" tabindex="0" aria-label="Bereich ${ZONE_LETTERS[zi]}: ${z.pk} Pakete, Liste öffnen">`;
      if (m === 1) {
        g += `<rect x="${padX}" y="${y.toFixed(1)}" width="${W}" height="${h.toFixed(1)}" fill="${c}" fill-opacity=".88"/>
        <text x="${padX + W / 2}" y="${(cy - 12).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-size="34" font-weight="800" fill="#fff">${ZONE_LETTERS[zi]}</text>
        <text x="${padX + W / 2}" y="${(cy + 15).toFixed(1)}" text-anchor="middle" font-size="14" font-weight="700" fill="#fff">${z.pk} Paket${z.pk === 1 ? '' : 'e'}${z.from ? ` · Nr. ${z.from}${z.to !== z.from ? '–' + z.to : ''}` : ''}</text>`;
      } else {
        cells.forEach((cl, ci) => {
          const cw = W / 2, ch = sp === 'lr2' ? h / 2 : h, cx = padX + (cl.side === 'R' ? cw : 0), cyy = y + (sp === 'lr2' ? cl.row * ch : 0);
          const nums = cl.stops.map(s => z.nums[s.id]).filter(Boolean), a = nums[0], b = nums[nums.length - 1];
          g += `<rect x="${cx.toFixed(1)}" y="${cyy.toFixed(1)}" width="${cw}" height="${ch.toFixed(1)}" fill="${c}" fill-opacity="${ci % 2 ? .7 : .9}" stroke="#fff" stroke-opacity=".55" stroke-width="1.5"/>
          <text x="${(cx + cw / 2).toFixed(1)}" y="${(cyy + ch / 2 - 10).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-size="${sp === 'lr2' ? 22 : 26}" font-weight="800" fill="#fff">${ZONE_LETTERS[zi]}${ci + 1}</text>
          <text x="${(cx + cw / 2).toFixed(1)}" y="${(cyy + ch / 2 + 10).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#fff">${cl.pk} Paket${cl.pk === 1 ? '' : 'e'}</text>
          <text x="${(cx + cw / 2).toFixed(1)}" y="${(cyy + ch / 2 + 25).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="#fff" fill-opacity=".92">${a ? `Nr. ${a}${b !== a ? '–' + b : ''} · ` : ''}${cl.side === 'R' ? 'rechts' : 'links'}</text>`;
        });
      }
      g += `<g transform="translate(${padX + W / 2},${(y + h - 13).toFixed(1)})"><rect x="-44" y="-9" width="88" height="18" rx="9" fill="#000" fill-opacity=".42"/><text text-anchor="middle" dominant-baseline="middle" y=".5" font-size="10" font-weight="800" fill="#fff">${acc[zi] === 'R' ? 'HECKTÜR' : 'SEITENTÜR'}</text></g></g>`;
      parts.push(g);
      if (row > 0) parts.push(`<line x1="${padX}" x2="${padX + W}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#fff" stroke-width="2.5" stroke-dasharray="6 5" pointer-events="none"/>`);
      y += h;
    });
    const anyR = acc.includes('R'), anyS = acc.includes('S');
    const sideY = (() => { let yy = top, found = null; order.forEach(zi => { if (found == null && acc[zi] === 'S') found = yy; yy += hs[zi]; }); return (found ?? top) + 8; })();
    const side = anyS ? `<line x1="${padX + W + 1.5}" x2="${padX + W + 1.5}" y1="${sideY.toFixed(1)}" y2="${(sideY + .95 * k).toFixed(1)}" stroke="var(--accent)" stroke-width="7" stroke-linecap="round"/>
      <text transform="translate(${padX + W + 20},${(sideY + .47 * k).toFixed(1)}) rotate(90)" text-anchor="middle" font-size="10" font-weight="700" fill="var(--accent)">SCHIEBETÜR</text>` : '';
    const door = anyR ? `<line x1="${padX + 4}" x2="${padX + W - 4}" y1="${(bottom + 6).toFixed(1)}" y2="${(bottom + 6).toFixed(1)}" stroke="var(--accent)" stroke-width="7" stroke-linecap="round"/>
      <text x="${padX + W / 2}" y="${(bottom + 24).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--accent)">HECKTÜREN</text>`
      : `<line x1="${padX + 6}" x2="${padX + W - 6}" y1="${(bottom + 6).toFixed(1)}" y2="${(bottom + 6).toFixed(1)}" stroke="var(--muted)" stroke-width="4" stroke-dasharray="3 6" stroke-linecap="round"/>
      <text x="${padX + W / 2}" y="${(bottom + 22).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--muted)">HECKTÜREN</text>`;
    const archY = top + total * .62;
    return `<svg viewBox="0 0 ${(W + padX * 2).toFixed(0)} ${(bottom + 46).toFixed(0)}" class="cargo" role="group" aria-label="Laderaum von oben mit ${n} Bereichen">
      <text x="${padX + W / 2}" y="${top - 9}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--muted)">VORNE</text>
      <clipPath id="ldclip"><rect x="${padX}" y="${top}" width="${W}" height="${total.toFixed(1)}" rx="10"/></clipPath>
      <g clip-path="url(#ldclip)">${parts.join('')}
        <rect x="${padX}" y="${archY.toFixed(1)}" width="11" height="70" rx="3" fill="#000" fill-opacity=".28" pointer-events="none"/><rect x="${padX + W - 11}" y="${archY.toFixed(1)}" width="11" height="70" rx="3" fill="#000" fill-opacity=".28" pointer-events="none"/></g>
      <rect x="${padX}" y="${top}" width="${W}" height="${total.toFixed(1)}" rx="10" fill="none" stroke="var(--text)" stroke-width="3" pointer-events="none"/>
      ${side}${door}
      <text x="${padX + W / 2}" y="${(bottom + 40).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--muted)">Laderaum ca. ${fmtM(v.l)} × ${fmtM(v.w)} m</text></svg>`;
  }
  /* Eigene Fotos der Fahrzeuge (nur auf diesem Gerät gespeichert, auf ca. 480 px verkleinert) */
  const vPhotos = () => { try { return JSON.parse(localStorage.getItem('tp.vphotos')) || {}; } catch (_) { return {}; } };
  function saveVPhoto(id, file) {
    return new Promise(res => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const sc = Math.min(1, 480 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        const ph = vPhotos(); ph[id] = c.toDataURL('image/jpeg', .72);
        try { localStorage.setItem('tp.vphotos', JSON.stringify(ph)); res(true); } catch (_) { res(false); }
      };
      img.onerror = () => res(false); img.src = url;
    });
  }
  const VAN_ICON = '<svg viewBox="0 0 120 70" class="vanico"><path d="M8 18h66v34H8zM74 26h22l16 14v12H74z" fill="currentColor" opacity=".16" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M82 30h12l9 9H82z" fill="currentColor" opacity=".4"/><circle cx="30" cy="54" r="8" fill="var(--surface)" stroke="currentColor" stroke-width="4"/><circle cx="92" cy="54" r="8" fill="var(--surface)" stroke="currentColor" stroke-width="4"/></svg>';
  const photoOf = k => vPhotos()[k] || (VEHICLE_PHOTO_CREDITS[k] ? `img/vehicles/${k}.jpg` : null);
  /** Kleines Fenster, das über allem erscheint (für Fahrzeugwahl und Bereichsliste) */
  function popup(html, onClick, onChange) {
    const el = document.createElement('div'); el.className = 'zmodal';
    el.innerHTML = `<div class="zcard">${html}</div>`; document.body.appendChild(el);
    const close = () => el.remove();
    el.addEventListener('click', e => { if (e.target === el || e.target.closest('[data-zclose]')) return close(); onClick && onClick(e, el, close); });
    if (onChange) el.addEventListener('change', e => onChange(e, el, close));
    return { el, close };
  }
  const CLOSE_ICO = `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
  function openVehiclePop() {
    const draw = () => {
      const v = vehicleOf(), own = vPhotos();
      const cards = Object.entries(VEHICLES).map(([k, x]) => {
        const ph = photoOf(k);
        return `<div class="vcard${k === v.id ? ' on' : ''}" data-veh="${k}" role="button" tabindex="0" aria-pressed="${k === v.id}">
        <div class="vph">${ph ? `<img src="${ph}" alt="" loading="lazy">` : VAN_ICON}</div><b>${esc(x.name)}</b><small>${esc(x.info)}</small>
        ${k === v.id ? `<div class="vact"><label class="vbtn">${own[k] ? 'Foto ändern' : 'Eigenes Foto'}<input type="file" accept="image/*" data-vfile="${k}" hidden></label>${own[k] ? `<button type="button" class="vbtn" data-vdel="${k}">Entfernen</button>` : ''}</div>` : ''}</div>`;
      }).join('');
      const credits = Object.entries(VEHICLE_PHOTO_CREDITS).map(([k, c]) => `<li>${esc(VEHICLES[k].name)}: <a href="${esc(c.page)}" target="_blank" rel="noopener">Foto von ${esc(c.artist)}</a>, ${esc(c.license)}</li>`).join('');
      return `<div class="zhead"><div><h2>Fahrzeug wählen</h2><p>Maße sind Richtwerte, bitte prüfen.</p></div><button type="button" class="circle" data-zclose aria-label="Schließen">${CLOSE_ICO}</button></div>
        <div class="vgrid">${cards}</div>
        ${v.id === 'custom' ? `<div class="ld-custom"><label class="field"><span>Länge (m)</span><input id="ld-l" type="number" step="0.1" min="1" max="8" inputmode="decimal" value="${fmtM(v.l).replace(',', '.')}"></label><label class="field"><span>Breite (m)</span><input id="ld-w" type="number" step="0.05" min="1" max="2.5" inputmode="decimal" value="${fmtM(v.w).replace(',', '.')}"></label></div>` : ''}
        <details class="credits"><summary>Bildnachweise</summary><p>Beispielfotos von Wikimedia Commons (freie Lizenzen). Eigene Fotos bleiben nur auf deinem Gerät.</p><ul>${credits}</ul></details>`;
    };
    const pop = popup(draw(), async (e, el, close) => {
      if (e.target.closest('label.vbtn') || e.target.closest('.credits')) return;
      const del = e.target.closest('[data-vdel]');
      if (del) { const ph = vPhotos(); delete ph[del.dataset.vdel]; try { localStorage.setItem('tp.vphotos', JSON.stringify(ph)); } catch (_) {} el.querySelector('.zcard').innerHTML = draw(); return; }
      const veh = e.target.closest('[data-veh]');
      if (veh && !e.target.closest('.vact')) {
        settings.vehicle = veh.dataset.veh; persist();
        if (settings.vehicle === 'custom') { el.querySelector('.zcard').innerHTML = draw(); } else { close(); }
        refreshLoad();
      }
    }, async (e, el) => {
      const t = e.target;
      if (t.dataset.vfile) { const ok = await saveVPhoto(t.dataset.vfile, t.files[0]); if (!ok) toast('Foto konnte nicht gespeichert werden'); el.querySelector('.zcard').innerHTML = draw(); refreshLoad(); }
      else if (t.id === 'ld-l' || t.id === 'ld-w') { settings.vehCustom = { l: +el.querySelector('#ld-l').value || 3, w: +el.querySelector('#ld-w').value || 1.7 }; persist(); refreshLoad(); }
    });
  }
  function openLoadSheet() {
    if (!settings.vehicle) { settings.vehicle = 'etransit'; persist(); }
    const v = vehicleOf(), n = settings.zoneN || 3, L = loadZones(n), acc = zoneAccess(n), mode = accMode(), ph = photoOf(v.id);
    const empty = !L.count;
    const order = L.zones.map((_, i) => ZONE_LETTERS[i]).reverse().join(' → ');
    const hasSplit = zoneSplit(n).some(x => x !== 'none');
    const tip = mode === 'side'
      ? `<b>So laden:</b> von hinten nach vorn – ${esc(order)}. Bereich A kommt zuletzt, vorne an die Schiebetür.`
      : `<b>So laden (von hinten):</b> von vorn nach hinten – ${esc(order)}. Bereich A kommt zuletzt, direkt an die Hecktüren.`;
    const tip2 = hasSplit ? '<br>Bereiche mit Seitentür sind rechts/links geteilt: <b>rechts</b> (an der Schiebetür) liegt, was zuerst drankommt, <b>links</b> das Spätere.' : '';
    const steppers = L.zones.slice(1).map((z, i) => `<div class="cutrow"><span class="zc" style="--zc:${ZONE_COLORS[i + 1]}">${ZONE_LETTERS[i + 1]}</span><span class="cuttxt">beginnt bei Stopp Nr. <b>${z.from ?? '–'}</b></span>
      <span class="cutbtns"><button type="button" data-cut="${i}" data-d="-1" aria-label="Eine Stelle früher">−</button><button type="button" data-cut="${i}" data-d="1" aria-label="Eine Stelle später">+</button></span></div>`).join('');
    openSheet('Laderaum', `<div class="ld">
      <button type="button" class="vrow" data-vpick><span class="vthumb">${ph ? `<img src="${ph}" alt="">` : VAN_ICON}</span><span class="vtxt"><small>Fahrzeug</small><b>${esc(v.name)}</b></span><span class="vchg">Ändern</span></button>
      <div class="segmented" id="ld-acc">${[['both', 'Hinten und Seite'], ['rear', 'Von hinten'], ['side', 'Seitentür']].map(([k, t]) => `<button type="button" data-acc="${k}" aria-pressed="${mode === k}">${t}</button>`).join('')}</div>
      <div class="segmented ld-n" id="ld-n">${[2, 3, 4].map(k => `<button type="button" data-zn="${k}" aria-pressed="${k === n}">${k} Bereiche</button>`).join('')}</div>
      ${empty ? '<p class="ld-empty">Noch keine Stopps. Füge Adressen hinzu und optimiere die Route – dann erscheint hier die Aufteilung.</p>' : `
      <div class="ld-draw">${cargoSvg(v, L, acc)}</div>
      <p class="ld-hint">Bereich antippen: Stopps und Straßen ansehen, Unterteilung ändern</p>
      <div class="ld-tip">${tip}${tip2}</div>
      <h3 class="mini">Grenzen anpassen ${L.manual ? '<button type="button" class="link" data-cutreset>Automatisch</button>' : '<small class="muted">(automatisch nach Paketzahl)</small>'}</h3>
      <div class="cuts">${steppers}</div>
      ${route ? '' : '<p class="ld-empty">Noch ohne Optimierung – die Reihenfolge entspricht deiner Liste.</p>'}
      <label class="switch"><input type="checkbox" id="ld-chips" ${settings.zonesInList === true ? 'checked' : ''}><span class="track"><span class="thumb"></span></span><span>Bereich (A, B, C …) in der Route anzeigen</span></label>`}
    </div>`);
  }
  /** Fenster mit allen Stopps eines Bereichs, nach Feldern gegliedert – von hinten nach vorn */
  function openZonePop(zi) {
    const draw = () => {
      const n = settings.zoneN || 3, L = loadZones(n), z = L.zones[zi]; if (!z) return '';
      const acc = zoneAccess(n), mode = accMode(), sp = zoneSplit(n)[zi], cells = zoneCells(z, sp);
      const numOf = {}; if (route) route.order.forEach((id, i) => { numOf[id] = i + 1; });
      const lists = cells.map((cl, ci) => {
        const seq = rearLayout() ? cl.stops : cl.stops.slice().reverse();                   // Reihenfolge im Laderaum: hinten → vorne
        const rows = seq.map(s => `<li class="zp-row"><span class="zp-n">${numOf[s.id] || '–'}</span><div class="zp-t"><b>${esc(s.label.split(',')[0])}</b><small>${esc(s.label.split(',').slice(1, 2).join('').trim())}</small></div><span class="pk">${ICON.box}${s.pk || 1}</span></li>`).join('');
        const head = cells.length > 1 ? `<h3 class="zp-cell"><span class="zc" style="--zc:${ZONE_COLORS[zi]}">${ZONE_LETTERS[zi]}${ci + 1}</span> ${cellName(cl, sp)} <small>${cl.pk} Paket${cl.pk === 1 ? '' : 'e'}</small></h3>` : '';
        return `${head}<ol class="zp-list">${rows || '<li class="zp-row">Keine Stopps</li>'}</ol>`;
      }).join('');
      return `<div class="zhead"><span class="zc big" style="--zc:${ZONE_COLORS[zi]}">${ZONE_LETTERS[zi]}</span><div><h2>Bereich ${ZONE_LETTERS[zi]}</h2><p>${z.pk} Paket${z.pk === 1 ? '' : 'e'} · ${z.stops.length} Stopp${z.stops.length === 1 ? '' : 's'}${z.from ? ` · Nr. ${z.from}${z.to !== z.from ? '–' + z.to : ''}` : ''}</p></div><button type="button" class="circle" data-zclose aria-label="Schließen">${CLOSE_ICO}</button></div>
        ${mode === 'both' ? `<h3 class="mini">Zugang</h3><div class="segmented zacc">${[['R', 'Hecktür'], ['S', 'Seitentür']].map(([k, t]) => `<button type="button" data-zacc="${k}" aria-pressed="${acc[zi] === k}">${t}</button>`).join('')}</div>` : `<p class="zp-acc">Zugang: ${mode === 'rear' ? 'Hecktür' : 'Seitentür'}</p>`}
        <h3 class="mini">Bereich unterteilen</h3>
        <div class="segmented zsplit">${[['none', 'Ganz'], ['lr', 'Rechts / Links'], ['lr2', '4 Felder']].map(([k, t]) => `<button type="button" data-zsplit="${k}" aria-pressed="${sp === k}">${t}</button>`).join('')}</div>
        <p class="zp-dir">${rearLayout() ? 'Von hinten (Tür) nach vorn' : 'Von hinten nach vorn (Schiebetür vorne)'}</p>${lists}`;
    };
    popup(draw(), (e, el) => {
      const n = settings.zoneN || 3, set = (key, val) => { const cur = (key === 'zoneAcc' ? zoneAccess(n) : zoneSplit(n)).slice(); cur[zi] = val; settings[key] = Object.assign({}, settings[key], { [n]: cur }); persist(); };
      const za = e.target.closest('[data-zacc]'), zs = e.target.closest('[data-zsplit]');
      if (za) { set('zoneAcc', za.dataset.zacc); if (!(settings.zoneSplit && settings.zoneSplit[n] && settings.zoneSplit[n][zi])) { /* Standard-Unterteilung folgt dem Zugang */ } }
      else if (zs) set('zoneSplit', zs.dataset.zsplit);
      else return;
      el.querySelector('.zcard').innerHTML = draw(); openLoadSheet();
    });
  }
  $('#top-load').onclick = openLoadSheet;
  const refreshLoad = () => { openLoadSheet(); if (route) renderResult(); };
  $('#sheet-body').addEventListener('change', e => { if (e.target.id === 'ld-chips') { settings.zonesInList = e.target.checked; persist(); if (route) renderResult(); } });
  $('#sheet-body').addEventListener('click', e => {
    if (e.target.closest('[data-vpick]')) { openVehiclePop(); return; }
    const zone = e.target.closest('[data-zone]'); if (zone) { openZonePop(+zone.dataset.zone); return; }
    const acc = e.target.closest('[data-acc]'); if (acc) { settings.vehAccess = acc.dataset.acc; persist(); refreshLoad(); return; }
    const zn = e.target.closest('[data-zn]'); if (zn) { settings.zoneN = +zn.dataset.zn; persist(); refreshLoad(); return; }
    if (e.target.closest('[data-cutreset]')) { if (settings.zoneCuts) delete settings.zoneCuts[settings.zoneN || 3]; persist(); refreshLoad(); return; }
    const cb = e.target.closest('[data-cut]');
    if (cb) {                                                                              // Bereichsgrenze um einen Stopp verschieben
      const n = settings.zoneN || 3, L = loadZones(n), i = +cb.dataset.cut, d = +cb.dataset.d, cuts = L.cuts.slice();
      const lo = (i ? cuts[i - 1] : 0) + 1, hi = (i < cuts.length - 1 ? cuts[i + 1] : L.count) - 1;
      cuts[i] = Math.max(lo, Math.min(hi, cuts[i] + d));
      settings.zoneCuts = Object.assign({}, settings.zoneCuts, { [n]: cuts }); persist(); refreshLoad();
    }
  });
  addEventListener('keydown', e => { const c = e.target.closest && e.target.closest('.vcard,[data-zone]'); if (c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (c.dataset.zone != null) openZonePop(+c.dataset.zone); else c.click(); } });

  /* ---------- Blatt: Menü, Google-Abschnitte, Paketstellen ---------- */
  function openSheet(title, html) {
    $('#sheet-title').textContent = title; $('#sheet-body').innerHTML = html; $('#sheet').hidden = false;
  }
  const closeSheet = () => { $('#sheet').hidden = true; };
  $('#sheet-close').onclick = closeSheet;
  $('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

  const CHEV = '<svg viewBox="0 0 24 24" class="chev"><path d="M9 6l6 6-6 6"/></svg>';
  function openMenu() {
    if (!route) return;
    const sec = googleSections();
    const open = route.order.filter(id => !route.done[id]).length;
    openSheet('Tour', `<div class="menu">
      ${sec.length === 1 ? `<a class="menu-item" href="${sec[0].url}" target="_blank" rel="noopener">${NAV.google.icon}<span><b>Restliche Route in Google Maps</b><small>${open} Stopp${open === 1 ? '' : 's'} ab deinem Standort</small></span>${CHEV}</a>`
        : sec.length ? `<button class="menu-item" data-menu="google">${NAV.google.icon}<span><b>Route in Google Maps</b><small>${open} Stopps in ${sec.length} Abschnitten</small></span>${CHEV}</button>` : ''}
      <button class="menu-item${route.manual ? '' : ' now'}" data-menu="reopt" ${open < 2 ? 'disabled' : ''}>${ICON.route}<span><b>${route.manual ? 'Offene Stopps optimieren' : 'Offene Stopps neu optimieren'}</b><small>Kürzeste Strecke · erledigte bleiben stehen</small></span>${route.manual ? '' : ICON.check}</button>
      <button class="menu-item${route.manual ? ' now' : ''}" data-menu="keep" ${open < 2 ? 'disabled' : ''}>${ICON.list}<span><b>Reihenfolge wie eingegeben</b><small>Ohne Optimierung, z. B. DHL-Sortierfolge</small></span>${route.manual ? ICON.check : ''}</button>
      <button class="menu-item" data-menu="depot">${ICON.home}<span><b>Zum Depot fahren</b><small>${esc(settings.depot ? settings.depot.name : '')}</small></span>${CHEV}</button>
      <button class="menu-item${Map_.zoomOn() ? ' now' : ''}" data-menu="zoom">${PIN_ICON}<span><b>Nach dem Abhaken zum nächsten Stopp</b><small>${Map_.zoomOn() ? 'An' : 'Aus'} – wenn „Standort folgen“ aus ist</small></span>${Map_.zoomOn() ? ICON.check : ''}</button>
      <button class="menu-item" data-menu="prio">${ICON.road}<span><b>Straßen-Reihenfolge</b><small>Straßen zuerst oder zuletzt fahren</small></span>${CHEV}</button>
      <button class="menu-item" data-menu="share"><svg viewBox="0 0 24 24"><path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6"/></svg><span><b>Liste teilen oder kopieren</b><small>Reihenfolge als Text</small></span></button>
      <button class="menu-item" data-menu="reset"><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4h4"/></svg><span><b>Alle Haken zurücksetzen</b></span></button>
      <button class="menu-item" data-menu="finish"><svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/></svg><span><b>Tour beenden &amp; speichern</b><small>Kommt mit Datum in den Verlauf</small></span></button>
      <button class="menu-item danger" data-menu="end">${ICON.del}<span><b>Tour verwerfen</b><small>Alle Stopps löschen, nichts speichern</small></span></button>
    </div>`);
  }
  /* ---------- Stopp-Liste im Vollbild: alles von der Karte aus bedienen, auch erledigte Stopps wieder öffnen ---------- */
  let stopListFilter = 'all';
  function renderStopList() {
    const box = $('#stoplist-body'); if (!route) { $('#stoplist').hidden = true; return; }
    const cur = currentIndex(), ids = route.order;
    const nDone = ids.filter(id => route.done[id]).length;
    $('#stoplist-tabs').innerHTML = [['all', `Alle ${ids.length}`], ['open', `Offen ${ids.length - nDone}`], ['done', `Erledigt ${nDone}`]]
      .map(([k, t]) => `<button data-slf="${k}" aria-pressed="${stopListFilter === k}">${t}</button>`).join('');
    box.innerHTML = ids.map((id, i) => {
      const s = stopById(id); if (!s) return '';
      const st = route.done[id] === 'skip' ? 'skip' : route.done[id] ? 'done' : 'open';
      if (stopListFilter === 'open' && st !== 'open') return '';
      if (stopListFilter === 'done' && st === 'open') return '';
      const pq = s.poi ? null : Geo.parseQuery(s.query);
      const street = s.poi ? s.label.split(',')[0] : (pq.street || s.label.split(',')[0]);
      const parts = (s.label || '').split(',').map(t => t.trim());
      const town = (parts.find(t => /\b\d{5}\b/.test(t)) || (parts.length > 1 ? parts[parts.length - 1] : '')).replace(/\b\d{5}\b\s*/, '').trim();
      const pk = s.pk || 1;
      return `<li class="sl-row ${st}${i === cur ? ' current' : ''}" data-sl="${id}">
        <span class="sl-num">${i + 1}</span>
        <span class="sl-txt"><b>${esc(street)}${pq && pq.housenumber ? ` <em>${esc(pq.housenumber)}</em>` : ''}</b>${szHtml(s)}<small>${[town, pk + (pk === 1 ? ' Paket' : ' Pakete'), st === 'done' ? 'erledigt' : st === 'skip' ? 'übersprungen' : ''].filter(Boolean).join(' · ')}</small></span>
        ${st === 'open' ? `<button class="sl-b ok" data-done="${id}" aria-label="Erledigt">${ICON.check}</button>`
          : `<button class="sl-b undo" data-${st === 'skip' ? 'skip' : 'done'}="${id}" aria-label="Wieder offen">${ICON.undo}<span>Wieder offen</span></button>`}
        <a class="sl-b go" href="${navUrl(s)}" target="_blank" rel="noopener" aria-label="Navigieren">${ICON.nav}</a>
      </li>`;
    }).join('') || '<li class="sl-empty">Keine Stopps in dieser Ansicht</li>';
  }
  function openStopList() {
    if (!route) return;
    stopListFilter = 'all'; renderStopList(); $('#stoplist').hidden = false;
    const cur = $('#stoplist-body .current'); if (cur) cur.scrollIntoView({ block: 'center' });
  }
  $('#map-list').onclick = openStopList;
  $('#map-mic').onclick = openQuick;
  $('#stoplist-close').onclick = () => { $('#stoplist').hidden = true; };
  $('#stoplist').addEventListener('click', e => {
    if (e.target.id === 'stoplist') { $('#stoplist').hidden = true; return; }
    const f = e.target.closest('[data-slf]'); if (f) { stopListFilter = f.dataset.slf; renderStopList(); return; }
    if (e.target.closest('a,button')) return;
    const row = e.target.closest('[data-sl]'); if (!row) return;
    const s = stopById(row.dataset.sl); if (!s) return;
    $('#stoplist').hidden = true;
    Map_.flyTo(s, 17.5, .8); Map_.popId = s.id; setTimeout(() => Map_.render(), 900);
  });

  /* Straßen-Vorrang: Straßen immer zuerst oder zuletzt fahren (bleibt gespeichert, gilt für jede Tour) */
  const PRIO_LABEL = { first: 'Zuerst', '': 'Normal', last: 'Zuletzt' };
  function tourStreets() {
    const m = new Map();
    const list = route ? route.order.map(stopById).filter(s => s && !route.done[s.id]) : stops.filter(s => s.status === 'ok' || s.status === 'pending');
    list.forEach(s => {
      const st = Geo.parseQuery(s.query).street; if (!st) return;
      const k = Geo.norm(st), e = m.get(k);
      if (e) { e.n++; e.pk += s.pk || 1; } else m.set(k, { k, name: st, n: 1, pk: s.pk || 1 });
    });
    return [...m.values()];
  }
  function prioRow(k, name, sub, focus) {
    const cur = (settings.streetPrio || {})[k] || '';
    return `<div class="prio-row${focus ? ' focus' : ''}" data-prio-row="${esc(k)}"><div class="prio-name"><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>
      <div class="segmented sm">${Object.entries(PRIO_LABEL).map(([v, l]) => `<button type="button" data-prio="${v}" aria-pressed="${cur === v}">${l}</button>`).join('')}</div></div>`;
  }
  function openPrioSheet(focusKey) {
    const names = settings.streetPrioNames || {};
    const inTour = tourStreets();
    const keys = new Set(inTour.map(x => x.k));
    const saved = Object.keys(settings.streetPrio || {}).filter(k => !keys.has(k));
    const rows = inTour.sort((a, b) => ((settings.streetPrio || {})[b.k] ? 1 : 0) - ((settings.streetPrio || {})[a.k] ? 1 : 0) || a.name.localeCompare(b.name, 'de'))
      .map(x => prioRow(x.k, x.name, `${x.n} Stopp${x.n === 1 ? '' : 's'} · ${pkLabel(x.pk)}`, x.k === focusKey));
    openSheet('Straßen-Reihenfolge', `<p class="sheet-note">„Zuerst“-Straßen fährst du am Anfang, „Zuletzt“-Straßen am Ende – dazwischen sortiert die App wie immer. Die Wahl bleibt für alle Touren gespeichert.</p>
      <div class="prio-list">${rows.join('') || '<small class="muted">Noch keine Stopps.</small>'}</div>
      ${saved.length ? `<h3 class="mini">Weitere gespeicherte Straßen</h3><div class="prio-list">${saved.map(k => prioRow(k, names[k] || k, '', false)).join('')}</div>` : ''}
      ${route || stops.some(s => s.status === 'ok') ? '<button class="btn primary wide" data-prio-apply style="margin-top:14px">Jetzt neu sortieren</button>' : ''}`);
    setTimeout(() => { const f = document.querySelector('.prio-row.focus'); if (f) f.scrollIntoView({ block: 'center' }); }, 60);
  }
  function setPrio(k, v, name) {
    const p = Object.assign({}, settings.streetPrio), nm = Object.assign({}, settings.streetPrioNames);
    if (v) { p[k] = v; if (name) nm[k] = name; } else { delete p[k]; delete nm[k]; }
    settings.streetPrio = p; settings.streetPrioNames = nm; persist();
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-prio]'); if (!b) return;
    const row = b.closest('[data-prio-row]'); if (!row) return;
    setPrio(row.dataset.prioRow, b.dataset.prio, row.querySelector('.prio-name b').textContent);
    row.querySelectorAll('[data-prio]').forEach(x => x.setAttribute('aria-pressed', x === b));
    if (!$('#settings').hidden) renderPrioSettings();
  });
  $('#sheet-body').addEventListener('click', e => {
    if (!e.target.closest('[data-prio-apply]')) return;
    closeSheet();
    if (route) { plan(true); toast('Wird mit deiner Straßen-Reihenfolge neu sortiert …'); } else plan(true);
  });
  $('#prio-btn').onclick = () => openPrioSheet();
  function renderPrioSettings() {
    const el = $('#s-prio'), p = settings.streetPrio || {}, nm = settings.streetPrioNames || {};
    const ks = Object.keys(p);
    el.innerHTML = ks.length ? ks.map(k => prioRow(k, nm[k] || k, '', false)).join('') : '<small class="muted">Noch keine Straße festgelegt.</small>';
  }

  function openGoogleSheet() {
    const sec = googleSections();
    openSheet('Route in Google Maps', `<p class="sheet-note">Google Maps nimmt höchstens 10 Ziele auf einmal. Öffne die Abschnitte der Reihe nach – der erste startet an deinem Standort.</p>
      <div class="menu">${sec.map((p, k) => `<a class="menu-item${k === 0 ? ' now' : ''}" href="${p.url}" target="_blank" rel="noopener">
        <span class="sec-num">${k + 1}</span><span><b>${p.title}${k === 0 ? ' · jetzt' : ''}</b><small>${esc(p.from)} → ${esc(p.to)}</small></span>${CHEV}</a>`).join('')}</div>`);
  }
  $('#more-btn').onclick = openMenu;
  $('#map-menu').onclick = openMenu;
  $('#sheet-body').addEventListener('click', async e => {
    const m = e.target.closest('[data-menu]');
    if (m) {
      const a = m.dataset.menu;
      if (a === 'google') return openGoogleSheet();
      if (a === 'prio') return openPrioSheet();
      if (a === 'depot') { closeSheet(); return $('#top-depot').onclick(); }
      if (a === 'zoom') { closeSheet(); return Map_.toggleZoom(); }
      closeSheet();
      if (a === 'reopt') { plan(true); toast('Offene Stopps werden neu sortiert …'); }
      if (a === 'keep') { plan('keep'); toast('Reihenfolge wie eingegeben – ohne Optimierung'); }
      if (a === 'reset') { route.done = {}; persist(); renderResult(); }
      if (a === 'finish') return finishTour();
      if (a === 'end') { if (confirm('Tour verwerfen? Sie wird nicht im Verlauf gespeichert.')) { stops = []; route = null; persist(); renderStops(); renderResult(); } }
      if (a === 'share') {
        const d = settings.depot;
        const txt = [`Start: ${d.name} – ${d.label}`, ...route.order.map(stopById).map((s, i) => `${i + 1}. ${s.label}${s.pk ? ' (' + pkLabel(s.pk) + ')' : ''}${szText(s)}`), route.roundtrip ? `Ende: ${d.name}` : ''].filter(Boolean).join('\n');
        try {
          if (navigator.share && matchMedia('(pointer:coarse)').matches) await navigator.share({ title: 'Tour', text: txt });
          else { await navigator.clipboard.writeText(txt); toast('Reihenfolge kopiert'); }
        } catch (_) {}
      }
      return;
    }
    const p = e.target.closest('[data-poi]');
    if (p) {
      const poi = Pois.list.find(x => x.id === p.dataset.poi); if (!poi) return;
      if (p.dataset.act === 'show') { closeSheet(); if (!wide()) Map_.setFull(true); setTimeout(() => Map_.flyTo(poi), 250); return; }
      closeSheet();
      stops.push({ id: uid(), query: poi.name, label: poi.name + (poi.addr ? ', ' + poi.addr : ''), lat: poi.lat, lon: poi.lon, status: 'ok', poi: poi.id, pk: null });
      Pois.list = Pois.list.filter(x => x !== poi);
      persist(); plan(route && route.manual ? 'insert' : true);
      toast(`${poi.name} als Stopp eingefügt`);
    }
  });

  function poiStatus(p) {
    const st = Pois.state(p), at = fmtTime(Pois.passTime(p));
    if (st.open === true) return { cls: 'open', text: p.hours === '24/7' ? 'rund um die Uhr' : `offen, wenn du vorbeikommst (ca. ${at})${st.until ? ' · bis ' + st.until : ''}` };
    if (st.open === false) return { cls: 'closed', text: `ca. ${at} geschlossen${st.from ? ' · öffnet ' + st.from : ''}` };
    return { cls: 'unknown', text: 'Öffnungszeiten nicht hinterlegt' };
  }
  function openPoiSheet(focusId) {
    const near = new Set(Pois.near().map(p => p.id)), dm = p => { const d = Pois.dist(p); return d ? d.m : Infinity; };
    // angetippte zuerst, dann die in der Nähe (nächste zuerst), dann in Fahrtrichtung
    const rank = p => p.id === focusId ? 0 : near.has(p.id) ? 1 : 2;
    const list = settings.pois ? Pois.list.slice().sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? dm(a) - dm(b) : 0)) : [];
    const nearTag = p => { if (!near.has(p.id)) return ''; const d = Pois.dist(p); return `<small class="poi-near">In der Nähe · ${Math.max(10, Math.round(d.m / 10) * 10)} m ${d.me ? 'von dir' : 'vom nächsten Stopp'}</small>`; };
    const empty = !settings.pois ? 'Ausgeschaltet – keine Hinweise und keine Punkte auf der Karte.' : Pois.loading ? 'Paketstellen werden gesucht …' : Pois.failed ? 'Paketstellen ließen sich gerade nicht laden. Bitte später nochmal versuchen.' : 'Keine Paketstelle an deiner Route gefunden.';
    openSheet('Paketstellen an der Route', `<label class="switch poi-switch"><input type="checkbox" id="poi-on" ${settings.pois ? 'checked' : ''}><span class="track"><span class="thumb"></span></span><span>Auf der Karte zeigen und Hinweis geben</span></label>
      ${list.length ? '' : `<p class="sheet-note">${empty}</p>`}
      <p class="sheet-note" ${list.length ? '' : 'hidden'}>Packstationen und Postfilialen bis etwa 700 m neben deiner Strecke, die nächsten zuerst. Daten aus OpenStreetMap.</p>
      <div class="poi-list">${list.map(p => { const st = poiStatus(p); return `<div class="poi ${st.cls}">
        <span class="poi-pin ${p.kind}">${p.kind === 'locker' ? 'P' : MAIL_ICON}</span>
        <div class="txt"><b>${esc(p.name)}</b>${nearTag(p)}<small>${esc(p.addr || 'ohne Adresse')} · ${p.off < 50 ? 'direkt an der Route' : p.off + ' m abseits'}</small><small class="st">${st.text}</small></div>
        <div class="poi-acts"><button class="btn ghost" data-poi="${p.id}" data-act="show">Karte</button><button class="btn primary" data-poi="${p.id}" data-act="add">+ Stopp</button></div>
      </div>`; }).join('')}</div>`);
  }
  $('#poi-btn').onclick = () => { if (settings.pois && !Pois.list.length) refreshPoiSheet(); else openPoiSheet(); };
  function refreshPoiSheet() {
    const p = Pois.refresh();
    openPoiSheet();
    p.then(() => { if (!$('#sheet').hidden && $('#poi-on')) openPoiSheet(); });
  }
  $('#sheet').addEventListener('change', e => {
    if (e.target.id !== 'poi-on') return;
    settings.pois = e.target.checked; persist(); Map_.renderPois(); refreshPoiSheet();
  });


  /* ---------- Tour beenden & Verlauf ---------- */
  const dayKey = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const fmtDay = d => new Date(d).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });

  function finishTour() {
    if (!route) return;
    const ordered = route.order.map(stopById).filter(Boolean);
    const open = ordered.filter(s => !route.done[s.id]).length, skippedL = ordered.filter(s => route.done[s.id] === 'skip');
    if (open && !confirm(`Noch ${open} Stopp${open === 1 ? '' : 's'} offen. Tour trotzdem beenden und speichern?`)) return;
    closeSheet();
    history_.unshift({
      id: uid(), start: route.created, end: Date.now(), depot: settings.depot.name,
      stops: ordered.length, done: ordered.length - open - skippedL.length, skip: skippedL.length, pkSkip: skippedL.reduce((a, s) => a + (s.pk || 1), 0),
      pk: ordered.some(s => s.pk) ? ordered.reduce((a, s) => a + (s.pk || 1), 0) : null,
      pkDone: ordered.filter(s => route.done[s.id] === true).reduce((a, s) => a + (s.pk || 1), 0),
      dist: Math.round(route.legs.reduce((a, l) => a + l.dist, 0)), dur: Math.round(route.legs.reduce((a, l) => a + l.dur, 0)),
      list: ordered.map(s => ({ q: s.label, query: s.query, lat: s.lat, lon: s.lon, pk: s.pk || null, sz: s.sz && s.sz.length ? s.sz : undefined, done: route.done[s.id] === true, skip: route.done[s.id] === 'skip' })),
    });
    history_ = history_.slice(0, 300);
    save('tp.history', history_);
    stops = []; route = null; openId = editingId = null;
    persist(); renderStops(); renderResult();
    Sfx.done();
    scrollTo({ top: 0, behavior: 'smooth' });
    toast('Tour gespeichert', 6000, { label: 'Verlauf ansehen', run: () => openHistory() });
  }
  document.addEventListener('click', e => { if (e.target.closest('[data-finish]')) finishTour(); });
  $('#finish-btn').onclick = finishTour;

  let histMonth = null, histDay = null;
  function openHistory(month) {
    const now = new Date();
    histMonth = month || histMonth || new Date(now.getFullYear(), now.getMonth(), 1);
    const y = histMonth.getFullYear(), m = histMonth.getMonth();
    const byDay = {};
    history_.forEach(t => { (byDay[dayKey(t.end)] = byDay[dayKey(t.end)] || []).push(t); });
    const first = (new Date(y, m, 1).getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push('<span></span>');
    for (let d = 1; d <= days; d++) {
      const k = dayKey(new Date(y, m, d)), has = byDay[k];
      cells.push(`<button class="cal-day${has ? ' has' : ''}${k === dayKey(now) ? ' today' : ''}${k === histDay ? ' sel' : ''}" ${has ? `data-day="${k}"` : 'disabled'}>${d}${has ? `<i>${has.reduce((a, t) => a + t.stops, 0)}</i>` : ''}</button>`);
    }
    const inMonth = history_.filter(t => { const e = new Date(t.end); return e.getFullYear() === y && e.getMonth() === m; });
    const shown = histDay && byDay[histDay] ? byDay[histDay] : inMonth;
    const sum = inMonth.reduce((a, t) => ({ stops: a.stops + t.stops, km: a.km + t.dist / 1000 }), { stops: 0, km: 0 });
    openSheet('Verlauf', `
      <div class="cal-head"><button class="btn ghost icon" data-cal="-1" aria-label="Vorheriger Monat"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>
        <b>${histMonth.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</b>
        <button class="btn ghost icon" data-cal="1" aria-label="Nächster Monat"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button></div>
      <div class="cal"><em>Mo</em><em>Di</em><em>Mi</em><em>Do</em><em>Fr</em><em>Sa</em><em>So</em>${cells.join('')}</div>
      <p class="sheet-note" style="margin:14px 0 10px">${inMonth.length ? `${inMonth.length} Tour${inMonth.length === 1 ? '' : 'en'} in diesem Monat · ${sum.stops} Stopps · ${Math.round(sum.km)} km${histDay && byDay[histDay] ? ` · gezeigt: ${fmtDay(histDay)} <button class="link" data-day="">alle zeigen</button>` : ''}` : (history_.length ? 'In diesem Monat keine Touren.' : 'Noch keine Touren gespeichert. Beende eine Tour mit „Tour beenden &amp; speichern“, dann erscheint sie hier.')}</p>
      <div class="menu">${shown.map(t => `<button class="menu-item" data-tour="${t.id}"><span class="sec-num">${new Date(t.end).getDate()}</span>
        <span><b>${fmtDay(t.end)}</b><small>${t.done} von ${t.stops} Stopps${t.pk ? ` · ${t.pkDone} von ${t.pk} Paketen` : ''} · ${fmtKm(t.dist)} · beendet ${fmtTime(new Date(t.end))} Uhr</small></span>${CHEV}</button>`).join('')}</div>`);
  }
  function openTour(id) {
    const t = history_.find(x => x.id === id); if (!t) return;
    openSheet(fmtDay(t.end), `
      <dl class="ov">
        <div><dt>Stopps erledigt</dt><dd>${t.done} von ${t.stops}</dd></div>
        ${t.pk ? `<div><dt>Pakete zugestellt</dt><dd>${t.pkDone} von ${t.pk}</dd></div>` : ''}
        ${t.skip ? `<div><dt>Zurück ins Depot</dt><dd>${t.pkSkip || 0} Paket${t.pkSkip === 1 ? '' : 'e'} · ${t.skip} Stopp${t.skip === 1 ? '' : 's'}</dd></div>` : ''}
        <div><dt>Strecke</dt><dd>${fmtKm(t.dist)}</dd></div>
        <div><dt>Reine Fahrzeit</dt><dd>${fmtDur(t.dur)}</dd></div>
        <div><dt>Zeitraum</dt><dd>${fmtTime(new Date(t.start))}–${fmtTime(new Date(t.end))} Uhr</dd></div>
      </dl>
      <ol class="hist-list">${t.list.map(x => `<li class="${x.done ? '' : 'open'}">${esc(x.q)}${x.pk ? ` <i>${pkLabel(x.pk)}</i>` : ''}${x.done ? '' : (x.skip ? ' <em>zurück ins Depot</em>' : ' <em>nicht erledigt</em>')}</li>`).join('')}</ol>
      <div class="row-actions"><button class="btn ghost danger" data-tour-del="${t.id}">Löschen</button><button class="btn ghost" data-hist-back>Zurück</button><button class="btn primary" data-tour-load="${t.id}">Tour neu starten</button></div>`);
  }
  $('#history-open').onclick = () => { histDay = null; histMonth = null; openHistory(); };
  $('#sheet-body').addEventListener('click', e => {
    const cal = e.target.closest('[data-cal]');
    if (cal) return openHistory(new Date(histMonth.getFullYear(), histMonth.getMonth() + +cal.dataset.cal, 1));
    const day = e.target.closest('[data-day]');
    if (day) { histDay = day.dataset.day || null; return openHistory(); }
    const tour = e.target.closest('[data-tour]');
    if (tour) return openTour(tour.dataset.tour);
    if (e.target.closest('[data-hist-back]')) return openHistory();
    const del = e.target.closest('[data-tour-del]');
    if (del) { if (!confirm('Diese Tour aus dem Verlauf löschen?')) return; history_ = history_.filter(x => x.id !== del.dataset.tourDel); save('tp.history', history_); return openHistory(); }
    const ld = e.target.closest('[data-tour-load]');
    if (ld) {
      const t = history_.find(x => x.id === ld.dataset.tourLoad);
      if ((stops.length || route) && !confirm(`Diese Tour mit ${t.list.length} Stopps neu starten? Deine aktuelle Liste wird ersetzt.`)) return;
      closeSheet();
      // Gleiche Stopps, gleiche Paketzahlen, gleiche Reihenfolge – als neue Tour
      stops = []; route = null; openId = editingId = null;
      if (t.list.every(x => typeof x.lat === 'number')) {
        stops = t.list.map(x => ({ id: uid(), query: x.query || x.q, label: x.q, lat: x.lat, lon: x.lon, pk: x.pk || null, sz: x.sz, status: 'ok' }));
        persist(); renderStops(); renderResult(); plan(false);
      } else {                                      // ältere Touren ohne gespeicherte Koordinaten: Adressen neu suchen, dann starten
        addAddresses(t.list.map(x => (x.query || x.q) + (x.pk ? ', ' + pkLabel(x.pk) : '') + szText(x)));
        planAfterGeo = 'keep'; persist(); renderStops(); renderResult(); runGeocoding();
      }
      scrollTo({ top: 0, behavior: 'smooth' });
      toast(`Tour mit ${t.list.length} Stopps neu gestartet`, 3500);
    }
  });

  /* ---------- Daumen-Leiste (Handy) ---------- */
  /* Kopf: Fortschritt der ganzen Tour, Mikrofon, Tour beenden */
  function renderTop() {
    $('#tour-stop').hidden = true; $('#topstrip').hidden = true;
    const bar = $('#tour-bar');
    document.body.classList.toggle('touring', !!route);
    if (!route || !route._sum) { bar.innerHTML = ''; return; }
    const { n, doneCount, skipCount = 0, pkSkip = 0, pkTotal, pkDone, endAt } = route._sum;
    const closed = doneCount + skipCount, f = n ? closed / n : 0, C = 2 * Math.PI * 22;
    bar.innerHTML = `<div class="tb-ring"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="22" class="bg"/><circle cx="26" cy="26" r="22" class="fg" style="stroke-dasharray:${C};stroke-dashoffset:${C * (1 - f)}"/></svg><b><span>${doneCount}</span><small>/${n}</small></b></div>
      <div class="tb-txt"><b>${closed === n ? 'Alle Stopps erledigt' : `Noch ${n - closed} Stopp${n - closed === 1 ? '' : 's'}`}</b>
        <span>${ICON.box}${pkTotal - pkDone - pkSkip} Paket${pkTotal - pkDone - pkSkip === 1 ? '' : 'e'} übrig</span>${skipCount ? `<span class="tb-skip">${ICON.skip}${pkSkip} Paket${pkSkip === 1 ? '' : 'e'} zurück</span>` : ''}<span>${ICON.home}zurück ca. ${fmtTime(new Date(endAt))} Uhr</span></div>
      <button class="tb-end" id="tb-end" aria-label="Tour beenden">${ICON.flag}<span>Beenden</span></button>`;
    $('#tb-end').onclick = () => $('#tour-stop').onclick();
  }

  /* Leiste im Kartenvollbild: nur nächster Stopp, Haken und Navigation */
  function renderMapBar() {
    const bar = $('#map-bar');
    const progress = $('#map-progress');
    $('#map-depot').hidden = !Map_.full || !settings.depot;
    $('#map-menu').hidden = !Map_.full || !route;
    $('#map-mic').hidden = !Map_.full || !settings.depot;
    $('#map-list').hidden = !Map_.full || !route;
    if (!$('#stoplist').hidden) renderStopList();
    if (!route || !Map_.full) { bar.hidden = true; progress.hidden = true; return; }
    const cur = currentIndex(), n = route.order.length;
    const s = cur !== -1 ? stopById(route.order[cur]) : settings.depot;
    const open = route.order.map(stopById).filter(x => x && !route.done[x.id]);
    const pkLeft = open.reduce((a, x) => a + (x.pk || 1), 0);
    const pkTotal = route.order.reduce((a, id) => { const x = stopById(id); return a + (x ? x.pk || 1 : 0); }, 0);
    const pkDone = Math.max(0, pkTotal - pkLeft);
    const closed = n - open.length;
    progress.hidden = true; progress.innerHTML = '';
    // Stopp-Nummer wie die Blase auf der Karte; Fortschritt als kleine Ringe direkt bei „Pakete“ und „Stopps übrig“
    const mini = (f, cls) => { const C = 2 * Math.PI * 7; return `<svg class="mini-ring ${cls}" viewBox="0 0 18 18" aria-hidden="true"><circle class="bg" cx="9" cy="9" r="7"/><circle class="fg" cx="9" cy="9" r="7" style="stroke-dasharray:${C};stroke-dashoffset:${C * (1 - Math.min(1, Math.max(0, f)))}"/></svg>`; };
    const ringHtml = `<span class="mb-pin${cur === -1 ? ' home' : ''}" aria-label="Stopp ${cur + 1}">${cur !== -1 ? cur + 1 : HOME_ICON}</span>`;
    const legend = `<span class="mb-legend"><span class="lg lg-pk">${mini(pkTotal ? pkDone / pkTotal : 1, 'mr-pk')}<b>${pkLeft}</b> Paket${pkLeft === 1 ? '' : 'e'}</span><span class="lg lg-st">${mini(n ? closed / n : 1, 'mr-st')}<b>${open.length}</b> Stopp${open.length === 1 ? '' : 's'} übrig</span></span>`;
    // Straße + Hausnummer aus der Eingabe (das Label beginnt manchmal mit einem Geschäftsnamen)
    const parsed = cur !== -1 && !s.poi ? Geo.parseQuery(s.query) : null;
    const street = cur !== -1 ? (s.poi ? s.label.split(',')[0] : parsed.street) : (route.roundtrip ? 'Zurück zum Depot' : 'Tour geschafft');
    const house = parsed && parsed.housenumber ? parsed.housenumber : '';
    const parts = (s.label || '').split(',').map(t => t.trim());
    const town = cur !== -1 ? (parts.find(t => /\b\d{5}\b/.test(t)) || (parts.length > 1 ? parts[parts.length - 1] : '')).replace(/\b\d{5}\b\s*/, '').trim() : '';
    const sub = cur !== -1 ? [town, fmtDur(route.legs[cur].dur), s.pk ? pkLabel(s.pk) : ''].filter(Boolean).join(' · ') : `Alle ${n} Stopps erledigt`;
    const previous = cur > 0 ? stopById(route.order[cur - 1]) : null;
    const walkM = previous && s && Number.isFinite(s.lat) && Number.isFinite(s.lon) ? Math.round(Geo.haversine(previous.lat, previous.lon, s.lat, s.lon)) : Infinity;
    const walkMax = settings.walkM == null ? 100 : +settings.walkM;
    const walkHint = previous && walkMax > 0 && walkM <= walkMax ? `<span class="mb-walk"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13" cy="4.5" r="1.8"/><path d="M10 21l2-6 3 3v3M8 12l2.5-4 3 1.5 2 3.5M12.5 15l-1-4"/></svg>Nur ${walkM} m – zu Fuß gehen</span>` : '';
    const zi = cur !== -1 && zonesOnMap() ? zoneIdx(s.id) : null;
    bar.innerHTML = `
      <div class="mb-top">${ringHtml}
      <button class="mb-info" id="mb-info"><span class="mb-street"><b>${esc(street)}</b>${house ? `<em class="mb-hn">${esc(house)}</em>` : ''}${zi != null ? `<span class="mb-zone" style="--zc:${ZONE_COLORS[zi]}" title="Ladebereich ${ZONE_LETTERS[zi]}">${ZONE_LETTERS[zi]}</span>` : ''}</span>${cur !== -1 ? pkHtml(s, 'mb') : ''}<span class="mb-sub">${esc(sub)}</span>${legend}${walkHint}</button></div>
      <div class="mb-acts">${cur !== -1 ? `<button class="dock-btn ghost mb-skip" data-skip="${s.id}" aria-label="Überspringen" title="Überspringen">${ICON.skip}</button>
        <button class="dock-btn ok" data-done="${s.id}" aria-label="Erledigt">${ICON.check}<span>Erledigt</span></button>` : `<button class="dock-btn ok" data-finish aria-label="Tour beenden">${ICON.flag}<span>Beenden</span></button>`}
      ${cur !== -1 || route.roundtrip ? `<a class="dock-btn primary" href="${navUrl(s)}" target="_blank" rel="noopener" aria-label="Navigieren">${ICON.nav}<span>Los</span></a>` : ''}</div>`;
    bar.hidden = false;
    fitStreet();
    $('#mb-info').onclick = () => cur !== -1 ? Map_.peek(s) : Map_.flyTo(s, 17, .8);
  }
  /** Straße, Hausnummer und Bereich immer in einer Zeile: Schrift so weit verkleinern, bis alles passt */
  function fitStreet() {
    const row = document.querySelector('#map-bar .mb-street'), b = row && row.querySelector('b'); if (!b) return;
    let size = 22; b.style.fontSize = size + 'px';
    const over = () => b.scrollWidth > b.clientWidth + 1 || row.scrollWidth > row.clientWidth + 1;
    while (over() && size > 14) { size -= 1; b.style.fontSize = size + 'px'; }
    if (over()) b.textContent = b.textContent.replace(/(s|S)traße\b/g, '$1tr.').replace(/(w|W)eg\b/g, '$1eg');   // sehr lang: „Straße“ → „Str.“
    while (over() && size > 12) { size -= 1; b.style.fontSize = size + 'px'; }
  }
  addEventListener('resize', () => { if (Map_.full) fitStreet(); });
  $('#map-depot').onclick = () => $('#top-depot').onclick();

  function renderDock() {
    renderTop(); renderMapBar();
    const dock = $('#dock');
    const okCount = stops.filter(s => s.status === 'ok').length;
    const pending = stops.some(s => s.status === 'pending');
    if (route) {
      const cur = currentIndex(), n = route.order.length;
      const s = cur !== -1 ? stopById(route.order[cur]) : settings.depot;
      const title = cur !== -1 ? s.label.split(',')[0] : (route.roundtrip ? 'Zurück zum Depot' : 'Tour geschafft');
      const sub = cur !== -1 ? `Stopp ${cur + 1} von ${n} · ${fmtDur(route.legs[cur].dur)}${s.pk ? ' · ' + pkLabel(s.pk) : ''}` : `Alle ${n} Stopps erledigt`;
      const canNav = cur !== -1 || route.roundtrip;
      dock.innerHTML = `
        <button class="dock-info" id="dock-info"><b>${esc(title)}</b><span>${sub}</span></button>
        ${cur !== -1 ? `<button class="dock-btn ghost" data-done="${s.id}" aria-label="Erledigt">${ICON.check}</button>` : ''}
        ${canNav ? `<a class="dock-btn primary" href="${navUrl(s)}" target="_blank" rel="noopener" aria-label="Navigieren">${ICON.nav}<span>Los</span></a>` : ''}`;
      $('#dock-info').onclick = () => { if (Map_.full) Map_.setFull(false); scrollTo({ top: 0, behavior: 'smooth' }); };
      dock.hidden = false;
    } else if (stops.length) {
      dock.innerHTML = `<button class="dock-wide${planning ? ' loading' : ''}" id="dock-opt" ${pending || !okCount || planning ? 'disabled' : ''}>
          ${ICON.route}
          ${pending ? 'Adressen werden gesucht …' : `Route optimieren (${okCount})`}</button>
        <button class="dock-btn ghost dock-keep" id="dock-keep" ${pending || !okCount || planning ? 'disabled' : ''} aria-label="Ohne Optimierung starten" title="Reihenfolge wie eingegeben">${ICON.list}<span>Wie<br>eingegeben</span></button>`;
      $('#dock-opt').onclick = () => plan(true);
      $('#dock-keep').onclick = () => plan('keep');
      dock.hidden = false;
    } else dock.hidden = true;
    document.body.classList.toggle('has-dock', !dock.hidden);
  }

  /* ---------- Kopf ---------- */
  function renderGreeting() {
    const h = new Date().getHours();
    const g = h < 11 ? 'Guten Morgen' : h < 17 ? 'Hallo' : 'Guten Abend';
    const ok = stops.filter(s => s.status === 'ok').length;
    const today = new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
    const last = history_[0];
    const lastTxt = last ? ` · letzte Tour ${new Date(last.end).toDateString() === new Date(Date.now() - 864e5).toDateString() ? 'gestern' : new Date(last.end).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })}: ${last.stops} Stopps` : '';
    $('#greeting').innerHTML = `<span class="g-date">${today}${lastTxt}</span>${g}${settings.name ? ', ' + esc(settings.name) : ''}.<small>${ok ? `${ok} Stopp${ok > 1 ? 's' : ''} ab ` : 'Start und Ziel: '}<button class="depot-link" id="depot-link">${esc(settings.depot?.name || 'Depot')}</button></small>`;
    $('#depot-link').onclick = openSettings;
    const c = Geo.streetCount();
    const a = Geo.addrCount();
    $('#area-hint').textContent = indexState === 'loading' || indexState === 'addr' ? 'Gebiet wird gespeichert …' : c ? `${c.streets} Straßen${a ? ', ' + a.n.toLocaleString('de-DE') + ' Hausnummern' : ''} gespeichert` : 'eine pro Zeile';
  }

  /* ---------- Straßenverzeichnis laden ---------- */
  var indexState = '';
  async function loadIndex(force) {
    if (!settings.depot || indexState === 'loading' || indexState === 'addr') return;
    indexState = 'loading'; renderIndexInfo(); renderGreeting();
    const C = regionCenter(), R = regionR();
    // Straßen und Hausnummern gleichzeitig laden (halbiert die Wartezeit)
    const addrJob = Geo.loadAddresses(C, force, R).then(() => null, e => e || new Error('addr'));
    try { await Geo.loadStreets(C, force, R); indexState = ''; }
    catch (_) { indexState = 'error'; }
    applyArea(); renderAreaCard(); renderStops();
    const streetsFailed = indexState === 'error';
    indexState = 'addr'; renderIndexInfo(); renderGreeting();
    const addrErr = await addrJob;
    indexState = streetsFailed ? 'error' : addrErr ? 'addr-error' : '';
    if (!addrErr) {
      // schon eingetragene, nur ungefähr gefundene Adressen jetzt exakt setzen
      let better = 0;
      stops.forEach(s => { if (s.status !== 'ok' || !s.approx) return; const r = Geo.addrLookup(s.query, settings.depot); if (r) { Object.assign(s, { lat: r.lat, lon: r.lon, label: r.label, approx: false }); better++; } });
      if (better) { persist(); if (route) plan(false); else { renderStops(); Map_.render(); } }
    }
    renderIndexInfo(); renderGreeting();
  }
  function renderIndexInfo() {
    const c = Geo.streetCount(), a = Geo.addrCount(), el = $('#s-index');
    const st = indexState === 'loading' ? 'Straßen werden geladen …' : indexState === 'addr' ? 'Hausnummern werden geladen … (kann eine Minute dauern)'
      : c ? `${c.streets} Straßen in ${c.places} Orten${a ? ` · ${a.n.toLocaleString('de-DE')} Hausnummern` : ''} · Stand ${new Date(c.ts).toLocaleDateString('de-DE')}${indexState === 'addr-error' ? ' · Hausnummern gerade nicht erreichbar' : ''}`
      : indexState === 'error' ? 'gerade nicht erreichbar – später noch mal versuchen' : 'noch nicht geladen';
    el.innerHTML = `<span><b>Gebiet offline gespeichert</b><small>${st}</small><small>12 km um dein Depot aus OpenStreetMap: Straßen und Hausnummern. Danach findet die App Adressen sofort, auch ohne Netz.</small></span>
      <button class="btn ${c && a ? 'ghost' : 'primary'}" id="s-index-load" ${indexState === 'loading' || indexState === 'addr' ? 'disabled' : ''}>${c && a ? 'Aktualisieren' : 'Herunterladen'}</button>`;
    $('#s-index-load').onclick = () => loadIndex(true);
  }


  const regionCenter = () => settings.region ? { lat: settings.region.lat, lon: settings.region.lon } : settings.depot;
  const regionR = () => settings.region ? settings.region.r : 12000;

  /* ---------- Gebiet auf der Karte wählen (Mittelpunkt + Radius) ---------- */
  const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
  const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
  const x2lon = (x, z) => x / 2 ** z * 360 - 180;
  const y2lat = (y, z) => { const n = Math.PI - 2 * Math.PI * y / 2 ** z; return 180 / Math.PI * Math.atan(.5 * (Math.exp(n) - Math.exp(-n))); };
  function tilesFor(lat, lon, rM, z) {
    const dLat = rM / 111320, dLon = rM / (111320 * Math.cos(lat * Math.PI / 180)), out = [];
    const x0 = lon2x(lon - dLon, z), x1 = lon2x(lon + dLon, z), y0 = lat2y(lat + dLat, z), y1 = lat2y(lat - dLat, z);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const cLat = y2lat(y + .5, z), cLon = x2lon(x + .5, z);
      const half = Geo.haversine(y2lat(y, z), x2lon(x, z), cLat, cLon);
      if (Geo.haversine(lat, lon, cLat, cLon) <= rM + half) out.push([z, x, y]);
    }
    return out;
  }
  /* Offline-Karte: Vektorkacheln von OpenFreeMap (Zoom 0–14, höhere Stufen werden daraus gezoomt). Erlaubt bis 3000 Kacheln je Download, 4 gleichzeitig. */
  function vecPlan(lat, lon, rM) {
    let list = [];
    for (let z = 0; z <= 14; z++) list = list.concat(tilesFor(lat, lon, rM, z));
    return list;
  }
  async function vecDownload(lat, lon, rM, onProgress) {
    if (!window.caches) throw new Error('kein Speicher');
    const cache = await caches.open('tourplan-offline');
    const put = async url => { const r = await fetch(url); if (r.ok) { await cache.put(url, r.clone()); return r; } if (r.status === 404 || r.status === 204) return null; throw new Error(String(r.status)); };
    const tj = await (await put(`${OFM}/planet`)).json();
    const fonts = new Set(), sprites = new Set();
    for (const st of ['liberty']) {
      const r = await put(`${OFM}/styles/${st}`); const d = await r.json();
      d.layers.forEach(l => { const f = (l.layout || {})['text-font']; if (Array.isArray(f)) fonts.add(f.filter(x => typeof x === 'string').join(',')); });
      if (d.sprite) sprites.add(d.sprite);
    }
    fonts.add('Noto Sans Bold');
    const extra = [];
    sprites.forEach(sp => ['.json', '.png', '@2x.json', '@2x.png'].forEach(x => extra.push(sp + x)));
    fonts.forEach(f => ['0-255', '256-511'].forEach(r => extra.push(encodeURI(`${OFM}/fonts/${f}/${r}.pbf`))));
    const list = vecPlan(lat, lon, rM), total = list.length + extra.length;
    let done = 0, fail = 0, i = 0, j = 0;
    const tick = () => { done++; onProgress(done, total, fail); };
    const work = async () => {
      while (j < extra.length) { const u = extra[j++]; try { await put(u); } catch (_) { fail++; } tick(); }
      while (i < list.length) {
        const [z, x, y] = list[i++];
        try { await put(tj.tiles[0].replace('{z}', z).replace('{x}', x).replace('{y}', y)); } catch (_) { fail++; }
        tick();
      }
    };
    await Promise.all([work(), work(), work(), work()]);
    return { total, fail, tiles: list.length };
  }

  const Region = {
    map: null, circle: null, pin: null, center: null, r: 8,
    open() {
      if (!window.L) return;
      $('#region').hidden = false; document.body.classList.add('map-full');
      const c = settings.region || settings.depot;
      this.center = L.latLng(c.lat, c.lon);
      this.r = settings.region ? Math.round(settings.region.r / 1000) : 8;
      $('#rg-range').value = this.r;
      if (!this.map) {
        this.map = L.map($('#region-map'), { zoomControl: false, zoomSnap: .25 });
        this.map.on('click', e => this.setCenter(e.latlng, true));
      }
      const st = MAP_STYLES[mapStyle()];
      attachBase(this, this.map, st, mapDark());
      $('#region-map').classList.toggle('no-filter', !st.filter); $('#region-map').classList.toggle('map-dark', mapDark() && !!st.filter);
      setTimeout(() => { this.map.invalidateSize(); this.map.setView(this.center, this.zoomFor()); this.setCenter(this.center); this.fit(); }, 30);
      $('#rg-status').textContent = ''; $('#rg-progress').hidden = true; $('#rg-save').disabled = false;
    },
    close() { $('#region').hidden = true; document.body.classList.remove('map-full'); },
    fit() {                         // Kreis immer ganz im sichtbaren Teil der Karte (über dem Bedienfeld)
      if (!this.circle) return;
      const side = innerWidth >= 960, ph = $('.region-panel').offsetHeight;
      this.map.fitBounds(this.circle.getBounds(), { animate: false, paddingTopLeft: [28, 76], paddingBottomRight: side ? [440, 28] : [28, ph + 24] });
    },
    placeHandle() {                 // Griff am rechten Kreisrand
      if (!this.handle || !this.center) return;
      const c = this.center, dLon = this.r * 1000 / (111320 * Math.cos(c.lat * Math.PI / 180));
      this.handle.setLatLng([c.lat, c.lng + dLon]);
    },
    setCenter(ll, fromTap) {
      this.center = ll;
      const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      if (!this.pin) {
        this.pin = L.marker(ll, { draggable: true, icon: L.divIcon({ className: '', html: '<div class="rg-pin"></div>', iconSize: [34, 34], iconAnchor: [17, 17] }) }).addTo(this.map);
        this.pin.on('drag', e => { this.center = e.target.getLatLng(); this.update(); });
        this.pin.on('dragend', () => { this.update(true); this.fit(); });
      } else this.pin.setLatLng(ll);
      if (!this.circle) this.circle = L.circle(ll, { radius: this.r * 1000, color, weight: 3, fillColor: color, fillOpacity: .12, interactive: false }).addTo(this.map);
      this.circle.setLatLng(ll);
      if (!this.handle) {            // Rand anfassen und ziehen = Umkreis größer oder kleiner
        this.handle = L.marker(ll, { draggable: true, zIndexOffset: 500, icon: L.divIcon({ className: '', html: '<div class="rg-handle"><svg viewBox="0 0 24 24"><path d="M8 7 3 12l5 5M16 7l5 5-5 5M3 12h18"/></svg></div>', iconSize: [44, 44], iconAnchor: [22, 22] }) }).addTo(this.map);
        this.handle.on('drag', e => {
          this.r = Math.max(1, Math.min(20, Math.round(this.map.distance(this.center, e.target.getLatLng()) / 1000)));
          $('#rg-range').value = this.r; this.circle.setRadius(this.r * 1000); $('#rg-r').textContent = this.r + ' km';
        });
        this.handle.on('dragend', () => { this.update(true); this.fit(); });
      }
      if (fromTap) { this.circle.setRadius(1); this.grow(); if (navigator.vibrate) navigator.vibrate(10); }   // Kreis „zieht sich auf“
      else this.update(true);
    },
    grow() {
      const target = this.r * 1000, t0 = performance.now();
      const step = now => {
        const f = Math.min(1, (now - t0) / 450), e = 1 - Math.pow(1 - f, 3);
        this.circle.setRadius(Math.max(1, target * e));
        if (f < 1) requestAnimationFrame(step); else { this.update(true); this.fit(); }
      };
      requestAnimationFrame(step);
    },
    zoomFor() { return Math.max(8, Math.min(14, Math.round(Math.log2(40000 / this.r)) + 3)); },
    update(full) {
      if (!this.map || !this.center) return;
      const c = this.center, rM = this.r * 1000;
      this.circle.setLatLng(c).setRadius(rM);
      $('#rg-r').textContent = this.r + ' km';
      this.placeHandle();
      if (!full) return;
      const covered = Geo.streetsCover(c.lat, c.lng, rM);
      const pl = covered ? Geo.placesInCircle(c.lat, c.lng, rM) : [];
      const sel = new Set(settings.area || []);
      $('#rg-places').innerHTML = covered
        ? (pl.length ? `<details class="rg-det"><summary>${pl.length} Orte im Kreis <small>antippen: einzelne abwählen</small></summary><div class="area-chips">${pl.map(p => `<button type="button" data-place="${esc(p.name)}" aria-pressed="${!settings.area || sel.has(p.name) || !settings.region ? 'true' : 'false'}">${esc(p.name)}<small>${p.count} Str.</small></button>`).join('')}</div></details>` : '<small>Keine Orte im Kreis.</small>')
        : '<small>Die Orte in diesem Kreis werden beim Speichern geladen.</small>';
      const n = vecPlan(c.lat, c.lng, rM).length;
      $('#rg-tiles').disabled = false;
      $('#rg-tiles-info').textContent = `${n} Kartenteile, ca. ${Math.max(7, Math.round(n * 22 / 1024 + 6))} MB · Straßennamen, Hausnummern und Gebäude`;
    },
    async save() {
      const c = this.center, rM = this.r * 1000;
      const chips = [...$('#rg-places').querySelectorAll('[data-place]')];
      const chosen = chips.length ? chips.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.place) : null;
      settings.region = { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), r: rM };
      persist();
      $('#rg-save').disabled = true; $('#rg-progress').hidden = false;
      const bar = f => { $('#rg-bar').style.width = Math.round(f * 100) + '%'; };
      let idxDone = false, tDone = 0, tAll = 0, tFail = 0, tErr = '';
      const show = () => {
        bar(Math.max(.05, (idxDone ? .35 : .1) + (tAll ? .65 * tDone / tAll : (idxDone ? .65 : 0))));
        $('#rg-status').textContent = (tAll && tDone < tAll ? `Karte wird gespeichert … ${tDone} von ${tAll}` : tAll ? 'Karte gespeichert' : '') + (idxDone ? '' : (tAll ? ' · ' : '') + 'Straßen und Hausnummern werden geladen … (bis zu 2 Minuten)');
      };
      show();
      // Karte und Straßenverzeichnis gleichzeitig laden – spart Wartezeit
      const tilesJob = (async () => {
        if (!$('#rg-tiles').checked) return;
        try { await caches.delete('tourplan-offline'); } catch (_) {}
        try {
          const r = await vecDownload(c.lat, c.lng, rM, (d, t, f) => { tDone = d; tAll = t; tFail = f; show(); });
          tAll = r.total; tFail = r.fail;
          if (r.fail < r.total / 4) { settings.region.vec = Date.now(); persist(); } else tErr = 'viele Kartenteile fehlen';
        } catch (e) { tErr = e.message || 'Fehler'; tFail = tAll = tAll || 1; }
      })();
      await loadIndex(true); idxDone = true; show();
      // Gebiet = gewählte Orte, sonst alle Orte im Kreis
      const inCircle = Geo.placesInCircle(c.lat, c.lng, rM).map(p => p.name);
      settings.area = chosen && chosen.length ? chosen : inCircle; settings.areaAuto = false; settings.areaOk = true;
      applyArea(); renderAreaCard(); renderStops();
      await tilesJob;
      Map_.setTiles();
      bar(1);
      const a = Geo.addrCount(), sc = Geo.streetCount();
      const failed = indexState === 'error' || indexState === 'addr-error';
      $('#rg-status').textContent =
        tErr ? `Die Karte konnte nicht vollständig gespeichert werden (${tErr}). Bitte mit gutem Netz noch einmal versuchen.` : failed ? `Der Kartendienst für Straßen ist gerade überlastet – bisherige Daten bleiben (${sc ? sc.streets : 0} Straßen). Später in den Einstellungen „Aktualisieren“ tippen.${settings.region.z ? ' Karte ist gespeichert.' : ''}`
        : `Fertig: ${sc ? sc.streets : 0} Straßen, ${a ? a.n.toLocaleString('de-DE') : 0} Hausnummern${settings.region.vec ? ', Karte offline' : ''} gespeichert.`;
      $('#rg-save').disabled = false;
      toast(failed ? 'Gebiet gespeichert – Straßen später aktualisieren' : 'Gebiet gespeichert');
      setTimeout(() => this.close(), failed ? 5000 : 1600);
    },
  };
  $('#rg-range').addEventListener('input', e => { Region.r = +e.target.value; Region.update(); clearTimeout(Region.t); Region.t = setTimeout(() => { Region.update(true); Region.fit(); }, 350); });
  $('#rg-close').onclick = () => Region.close();
  $('#rg-save').onclick = () => Region.save();
  $('#rg-places').addEventListener('click', e => { const b = e.target.closest('[data-place]'); if (b) b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); });

  /* ---------- Zustellgebiet ---------- */
  function defaultArea() {                    // Ort des Depots plus Orte, die sehr nah dran liegen
    const list = Geo.places(settings.depot);
    if (!list.length) return null;
    return list.filter((p, i) => i === 0 || p.km < 2.5).map(p => p.name);
  }
  function applyArea() {
    if (!settings.area && Geo.streetCount()) { settings.area = defaultArea(); settings.areaAuto = true; persist(); }
    Geo.setArea(settings.area || []);
    Geo.setStreetList(settings.deliveryStreets || []);
    refreshOutside(); persist();
  }
  function addToArea(name) {
    settings.area = Array.from(new Set([...(settings.area || []), name])); settings.areaAuto = false;
    applyArea(); renderStops(); renderResult(); renderAreaCard();
    toast(`${name} gehört jetzt zu deinem Zustellgebiet`);
  }
  function renderAreaChips(el) {
    const list = Geo.places(settings.depot).slice(0, 40), sel = new Set(settings.area || []);
    if (!list.length) { el.innerHTML = '<small class="muted">Erscheint, sobald das Straßenverzeichnis geladen ist.</small>'; return; }
    el.innerHTML = list.map(p => `<button type="button" data-place="${esc(p.name)}" aria-pressed="${sel.has(p.name)}">${esc(p.name)}<small>${p.km < 1 ? '' : Math.round(p.km) + ' km'}</small></button>`).join('');
    el.onclick = e => {
      const b = e.target.closest('[data-place]'); if (!b) return;
      b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true');
    };
  }
  const readAreaChips = el => [...el.querySelectorAll('[data-place][aria-pressed="true"]')].map(b => b.dataset.place);
  let editingDeliveryStreets = [];
  const deliveryStreetKey = x => Geo.norm(x.street) + '|' + Geo.norm(x.place);
  function renderDeliveryStreets() {
    const selected = $('#s-streets-selected'), suggest = $('#s-street-suggest');
    const sorted = editingDeliveryStreets.slice().sort((a, b) => a.street.localeCompare(b.street, 'de'));
    $('#s-streets-count').textContent = editingDeliveryStreets.length ? `(${editingDeliveryStreets.length})` : '';
    const learned = Object.entries(settings.learn || {}), fixes = Object.entries(settings.fix || {});
    selected.innerHTML = (sorted.length ? sorted.map(x => `<button type="button" aria-label="Zustellstraße ${esc(x.street)}, ${esc(x.place)} entfernen" data-street-remove="${esc(deliveryStreetKey(x))}"><span>${esc(x.street)}</span><small>${esc(x.place || 'Ort offen')}</small></button>`).join('') : '<small class="muted">Noch keine Straßen gespeichert.</small>')
      + (sorted.length > 1 ? '<button type="button" class="link danger" data-street-clear>Alle Straßen entfernen</button>' : '')
      + (learned.length || fixes.length ? `<h3 class="mini" style="flex-basis:100%">Gemerkt (gilt für immer)</h3>${learned.map(([k, v]) => `<button type="button" data-learn-remove="${esc(k)}"><span>${esc(k)}</span><small>→ ${esc(v)}</small></button>`).join('')}${fixes.map(([k, v]) => `<button type="button" data-fix-remove="${esc(k)}"><span>„${esc(k)}“</span><small>→ ${esc(v)}</small></button>`).join('')}` : '');
    const q = $('#s-street-search').value.trim();
    if (q.length < 2) { suggest.hidden = true; suggest.innerHTML = ''; return; }
    const chosen = new Set(editingDeliveryStreets.map(deliveryStreetKey));
    const results = Geo.streetSuggest(q, settings.depot, 12).filter(x => !chosen.has(Geo.norm(x.street) + '|' + Geo.norm(x.place)));
    suggest.innerHTML = results.length ? results.map(x => `<button type="button" data-street-add="${esc(x.street)}" data-street-place="${esc(x.place)}"><span>${esc(x.street)}</span><small>${esc(x.place)}${settings.area?.length && !settings.area.some(a => Geo.norm(a) === Geo.norm(x.place)) ? ' · außerhalb' : ''}</small></button>`).join('') : '<small class="muted">Keine passende Straße im gespeicherten Verzeichnis.</small>';
    suggest.hidden = false;
  }
  $('#s-street-search').addEventListener('input', renderDeliveryStreets);
  $('#s-street-bulk-go').onclick = () => {
    const lines = $('#s-street-bulk').value.split(/\n|;/).map(x => x.trim()).filter(x => x.length > 2);
    if (!lines.length) return;
    const have = new Set(editingDeliveryStreets.map(deliveryStreetKey));
    let added = 0, unknown = 0;
    const push = x => { const k = deliveryStreetKey(x); if (!have.has(k)) { have.add(k); editingDeliveryStreets.push(x); added++; } };
    Geo.matchStreetNames(lines).forEach(r => {
      const inA = r.hits.filter(h => h.inArea);
      const use = r.place ? r.hits : inA.length ? inA : r.hits.length <= 2 ? r.hits : [];
      if (use.length) use.forEach(h => push({ street: h.street, place: h.place }));
      else { push({ street: r.name, place: r.place }); unknown++; }
    });
    $('#s-street-bulk').value = '';
    $('#s-street-bulk-note').textContent = `${added} Straße${added === 1 ? '' : 'n'} übernommen${unknown ? ` · ${unknown} nicht im Straßenverzeichnis (trotzdem gespeichert)` : ''}${!Geo.streetCount() ? ' · Tipp: erst das Gebiet laden, dann werden Orte ergänzt' : ''}. Mit „Speichern“ übernehmen.`;
    renderDeliveryStreets();
  };
  $('#s-street-suggest').addEventListener('click', e => {
    const b = e.target.closest('[data-street-add]'); if (!b) return;
    const x = { street: b.dataset.streetAdd, place: b.dataset.streetPlace };
    if (!editingDeliveryStreets.some(y => deliveryStreetKey(y) === deliveryStreetKey(x))) editingDeliveryStreets.push(x);
    $('#s-street-search').value = ''; renderDeliveryStreets();
  });
  $('#s-streets-selected').addEventListener('click', e => {
    if (e.target.closest('[data-street-clear]')) { if (confirm('Alle Zustellstraßen entfernen?')) { editingDeliveryStreets = []; renderDeliveryStreets(); } return; }
    const lr = e.target.closest('[data-learn-remove]');
    if (lr) { const l = Object.assign({}, settings.learn); delete l[lr.dataset.learnRemove]; settings.learn = l; persist(); renderDeliveryStreets(); return; }
    const fr = e.target.closest('[data-fix-remove]');
    if (fr) { const f = Object.assign({}, settings.fix); delete f[fr.dataset.fixRemove]; settings.fix = f; persist(); renderDeliveryStreets(); return; }
    const b = e.target.closest('[data-street-remove]'); if (!b) return;
    editingDeliveryStreets = editingDeliveryStreets.filter(x => deliveryStreetKey(x) !== b.dataset.streetRemove); renderDeliveryStreets();
  });
  function renderAreaCard() {
    const el = $('#area-card');
    if (!settings.areaAuto || settings.areaOk || !settings.area || !settings.area.length || route) { el.innerHTML = ''; return; }
    el.innerHTML = `<section class="card area-card"><span class="ic" style="color:var(--accent)">${PIN_ICON}</span>
      <div class="txt"><b>Dein Zustellgebiet: ${esc(settings.area.join(', '))}</b>Adressen außerhalb werden markiert. Stimmt das?</div>
      <button class="btn ghost" id="area-edit">Anpassen</button><button class="btn primary" id="area-ok">Passt</button></section>`;
    $('#area-ok').onclick = () => { settings.areaOk = true; persist(); renderAreaCard(); };
    $('#area-edit').onclick = () => { settings.areaOk = true; persist(); renderAreaCard(); openSettings(); sPage('area'); };
  }

  /* Einrichtung auf ein anderes Gerät übertragen: alles steckt im Link, nichts geht über einen Server */
  async function shareSetup() {
    const data = Object.assign({}, settings, { theme: settings.theme === 'auto' ? (isDark() ? 'dark' : 'light') : settings.theme });
    delete data.onboarded;
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(data)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const url = location.origin + location.pathname + '#setup=' + b64;
    try {
      if (navigator.share && matchMedia('(pointer:coarse)').matches) await navigator.share({ title: 'Tourplan einrichten', url });
      else { await navigator.clipboard.writeText(url); toast('Link kopiert – auf dem anderen Gerät öffnen', 4000); }
    } catch (_) {}
  }

  /* ---------- Einstellungen ---------- */
  function sPage(name) {
    let cur = null;
    document.querySelectorAll('#settings .s-page').forEach(p => { p.hidden = p.dataset.page !== name; if (!p.hidden) cur = p; });
    $('#settings-title').textContent = name === 'main' ? 'Einstellungen' : cur.dataset.title;
    $('#s-back').hidden = name === 'main';
    $('#settings .sheet').scrollTop = 0;
  }
  $('#settings').addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) sPage(g.dataset.go); });
  $('#s-back').onclick = () => sPage('main');
  let pendingDepot = null;
  function openSettings() {
    pendingDepot = null;
    $('#s-name').value = settings.name || '';
    $('#s-depot-name').value = settings.depot?.name || '';
    $('#s-depot-addr').value = settings.depot?.query || settings.depot?.label || '';
    $('#s-depot-result').hidden = true;
    $('#s-roundtrip').checked = settings.roundtrip;
    $('#s-ai').checked = settings.smart;
    $('#s-pois').checked = settings.pois;
    $('#s-sound').checked = settings.sound;
    $('#s-stopmin').value = settings.stopMin;
    $('#s-autopace').checked = settings.autoPace !== false;
    $('#s-pace-info').textContent = settings.pace && settings.pace.n ? `Gelernt: ${fmtNum1(settings.pace.sec / 60)} Min pro Stopp (aus ${settings.pace.n} Stopps)${settings.pace.n < 3 ? ' – gilt ab 3 Stopps' : ''}` : 'Noch nichts gelernt – nach den ersten Stopps rechnet die App mit deinem Tempo.';
    $('#s-pace-reset').hidden = !(settings.pace && settings.pace.n);
    $('#s-pace-reset').onclick = () => { delete settings.pace; persist(); $('#s-pace-info').textContent = 'Zurückgesetzt.'; $('#s-pace-reset').hidden = true; if (route) renderResult(); };
    renderNavChoices($('#s-nav'), true);
    renderThemeChoices($('#s-theme'));
    renderAccentChoices($('#s-accent'));
    renderMapStyleChoices($('#s-mapstyle'));
    $('#s-meicon').innerHTML = Object.entries(ME_ICONS).map(([k, v]) => `<button data-mi="${k}" aria-pressed="${(settings.meIcon || 'arrow') === k}">${v.name.replace('Gelber ', '')}</button>`).join('');
    $('#s-meicon').onclick = e => { const b = e.target.closest('[data-mi]'); if (!b) return; settings.meIcon = b.dataset.mi; persist(); Me.redraw(); $('#s-meicon').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); };
    const modelInfo = () => ModelStore.get().then(b => { $('#s-model-info').textContent = b ? `Eigenes Modell geladen (${Math.round(b.byteLength / 1024)} KB, nur auf diesem Gerät)` : 'Eingebauter gelber Bus'; $('#s-model-del').hidden = $('#s-model-rot').hidden = !b; }).catch(() => {});
    modelInfo();
    const applyModel = async () => { const b = await ModelStore.get().catch(() => null); if (Van.obj) await Van.obj.setModel(b, settings.vanRot || 0).catch(e => toast('Modell lässt sich nicht laden: ' + e.message, 4000)); };
    $('#s-model-load').onclick = () => $('#s-model-file').click();
    $('#s-model-file').onchange = async e => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      if (!/\.glb$/i.test(f.name)) return toast('Bitte eine .glb-Datei wählen', 3500);
      if (f.size > 30e6) return toast('Datei ist zu groß (max. 30 MB)', 3500);
      const buf = await f.arrayBuffer();
      if (new DataView(buf).getUint32(0, true) !== 0x46546C67) return toast('Das ist keine gültige GLB-Datei', 3500);
      await ModelStore.set(buf); settings.meIcon = 'van'; persist(); Me.redraw(); await applyModel(); modelInfo();
      $('#s-meicon').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.mi === 'van'));
      toast('3D-Modell gespeichert – erscheint als dein Standort', 3500);
    };
    $('#s-model-del').onclick = async () => { await ModelStore.del(); await applyModel(); modelInfo(); toast('Eigenes Modell entfernt'); };
    $('#s-model-rot').onclick = async () => { settings.vanRot = ((settings.vanRot || 0) + 90) % 360; persist(); await applyModel(); toast(`Modell um ${settings.vanRot}° gedreht`); };
    $('#s-zonesmap').checked = zonesOnMap();
    $('#s-zonesmap').onchange = e => { settings.zonesOnMap = e.target.checked; persist(); if (route) renderResult(); };
    const walkNow = settings.walkM == null ? 100 : +settings.walkM;
    $('#s-walk').innerHTML = [0, 30, 50, 100, 150, 200, 300].map(m => `<button data-walk="${m}" aria-pressed="${walkNow === m}">${m ? m + ' m' : 'Aus'}</button>`).join('');
    $('#s-walk').onclick = e => { const b = e.target.closest('[data-walk]'); if (!b) return; settings.walkM = +b.dataset.walk; persist(); renderMapBar(); $('#s-walk').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); };
    renderAreaChips($('#s-area'));
    renderPrioSettings();
    editingDeliveryStreets = (settings.deliveryStreets || []).map(x => ({ street: x.street, place: x.place }));
    $('#s-street-search').value = ''; renderDeliveryStreets();
    renderIndexInfo();
    const ar = settings.area || [];
    const ds = settings.deliveryStreets || [];
    $('#s-area-sum').textContent = `${ar.length ? ar.length + ' Orte' : 'Gebiet offen'}${ds.length ? ' · ' + ds.length + ' Straßen' : ''}`;
    $('#s-ki-sum').textContent = settings.smart ? 'Texterkennung an' : 'Texterkennung aus';
    sPage('main');
    $('#settings').hidden = false;
  }
  const closeSettings = () => { $('#settings').hidden = true; };
  $('#settings-open').onclick = openSettings;
  $('#settings-close').onclick = closeSettings;
  $('#settings').addEventListener('click', e => { if (e.target.id === 'settings') closeSettings(); });
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('#region').hidden) Region.close(); else if (!$('#quick').hidden) closeQuick(); else if (!$('#sheet').hidden) closeSheet(); else if (!$('#settings').hidden) closeSettings(); else if (Map_.full) Map_.setFull(false);
  });
  $('#s-depot-addr').addEventListener('input', () => { pendingDepot = null; $('#s-depot-result').hidden = true; });
  attachSuggest($('#s-depot-addr'), $('#s-suggest'), () => settings.depot, r => { if (!r.exact) return; pendingDepot = r; showDepotResult($('#s-depot-result'), r, 'Ausgewählt'); });
  $('#s-depot-check').onclick = async () => {
    const q = $('#s-depot-addr').value.trim(); if (!q) return;
    pendingDepot = await checkDepot(q, $('#s-depot-result')).catch(() => null);
  };
  $('#s-save').onclick = async () => {
    const q = $('#s-depot-addr').value.trim();
    const depotChanged = settings.depot && q !== (settings.depot.query || settings.depot.label);
    if (depotChanged && !pendingDepot) {
      pendingDepot = await checkDepot(q, $('#s-depot-result')).catch(() => null);
      if (!pendingDepot) return;
    }
    const before = JSON.stringify([settings.depot && [settings.depot.lat, settings.depot.lon], settings.roundtrip, settings.area || [], settings.deliveryStreets || []]);
    settings.name = $('#s-name').value.trim();
    if (pendingDepot) settings.depot = Object.assign({}, pendingDepot, { query: q });
    if (settings.depot) settings.depot.name = $('#s-depot-name').value.trim() || 'Depot';
    settings.nav = $('#s-nav').dataset.value;
    settings.roundtrip = $('#s-roundtrip').checked;
    settings.smart = $('#s-ai').checked;
    settings.pois = $('#s-pois').checked;
    settings.sound = $('#s-sound').checked;
    settings.stopMin = Math.max(0, Math.min(30, +$('#s-stopmin').value || 0));
    settings.autoPace = $('#s-autopace').checked;
    if ($('#s-area [data-place]')) { const a = readAreaChips($('#s-area')); settings.area = a; settings.areaAuto = false; settings.areaOk = true; }
    settings.deliveryStreets = editingDeliveryStreets.slice();
    let matchedAddress = false;
    stops.forEach(s => {
      if (s.status !== 'ask') return;
      const key = Geo.norm(Geo.parseQuery(s.query).street);
      const options = settings.deliveryStreets.filter(x => Geo.norm(x.street) === key && (!settings.area?.length || settings.area.some(a => Geo.norm(a) === Geo.norm(x.place))));
      if (options.length !== 1) return;
      s.query += ', ' + options[0].place; s.status = 'pending'; delete s.ask; matchedAddress = true;
    });
    applyArea(); Map_.setTiles(); renderAreaCard();
    persist(); closeSettings(); renderStops(); renderResult();
    loadIndex(false);
    if (matchedAddress) runGeocoding();
    if (JSON.stringify([settings.depot && [settings.depot.lat, settings.depot.lon], settings.roundtrip, settings.area || [], settings.deliveryStreets || []]) !== before && route) { toast('Gespeichert – Route wird neu berechnet'); plan(route.manual ? 'keep' : true); }
    else { toast('Gespeichert'); Pois.key = ''; Pois.refresh(); }
  };
  $('#s-transfer').onclick = shareSetup;
  /* Sichern & Wiederherstellen: alles Wichtige als JSON-Datei (Kartenkacheln und Straßenverzeichnis lädt die App selbst neu) */
  const BACKUP_KEYS = ['tp.settings', 'tp.stops', 'tp.route', 'tp.history', 'tp.vphotos'];
  $('#s-export').onclick = async () => {
    const data = { app: 'tourplan', version: 1, exported: new Date().toISOString(), data: {} };
    BACKUP_KEYS.forEach(k => { const v = localStorage.getItem(k); if (v != null) { try { data.data[k] = JSON.parse(v); } catch (_) {} } });
    const name = `tourplan-sicherung-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    try {
      const file = new File([blob], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(pointer:coarse)').matches) { await navigator.share({ files: [file], title: 'Tourplan-Sicherung' }); toast('Sicherung erstellt'); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast(`Gespeichert als ${name} (${history_.length} Touren im Verlauf)`, 3500);
  };
  $('#s-import').onclick = () => $('#s-import-file').click();
  $('#s-import-file').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let b; try { b = JSON.parse(await f.text()); } catch (_) { return toast('Datei ist keine Tourplan-Sicherung', 3500); }
    if (!b || b.app !== 'tourplan' || !b.data || !b.data['tp.settings']) return toast('Datei ist keine Tourplan-Sicherung', 3500);
    const hist = b.data['tp.history'] || [];
    const hasTour = stops.length > 0;
    if (!confirm(`Sicherung vom ${new Date(b.exported).toLocaleDateString('de-DE')} laden?\n\n• ${hist.length} Touren kommen in den Verlauf (vorhandene bleiben)\n• Einstellungen, Straßenliste und Gemerktes werden übernommen${hasTour ? '\n• Deine aktuelle Tour bleibt' : '\n• Die gesicherte offene Tour wird geladen'}`)) return;
    const byId = new Map(history_.map(t => [t.id, t])); hist.forEach(t => { if (t && t.id && !byId.has(t.id)) byId.set(t.id, t); });
    const merged = [...byId.values()].sort((x, y) => (y.start || 0) - (x.start || 0));
    save('tp.history', merged);
    save('tp.settings', Object.assign({}, b.data['tp.settings'], { onboarded: true }));
    if (!hasTour && b.data['tp.stops']) { save('tp.stops', b.data['tp.stops']); save('tp.route', b.data['tp.route'] || null); }
    if (b.data['tp.vphotos']) { try { localStorage.setItem('tp.vphotos', JSON.stringify(Object.assign({}, b.data['tp.vphotos'], vPhotos()))); } catch (_) {} }
    toast('Sicherung geladen – App startet neu', 2000);
    setTimeout(() => location.reload(), 900);
  };
  $('#s-region').onclick = () => { closeSettings(); Region.open(); };
  $('#s-reset').onclick = () => {
    if (!confirm('Alle Einstellungen, Stopps und den Verlauf löschen?')) return;
    ['tp.settings', 'tp.stops', 'tp.route', 'tp.history', 'tp.streets.v1'].forEach(k => localStorage.removeItem(k));
    location.reload();
  };

  /* ---------- Start ---------- */
  function startApp() {
    $('#app').hidden = false;
    Geo.setStreetList(settings.deliveryStreets || []);
    applyArea(); renderAreaCard();
    if (imported) setTimeout(() => toast('Einrichtung übernommen – gleiche Einstellungen wie auf dem anderen Gerät', 4500), 400);
    stops.forEach(s => { delete s.busy; seenIds.add(s.id); });
    applyTheme();
    renderStops();
    renderResult();
    Map_.syncTouch();
    runGeocoding();
    if (tourLink) {
      const t = tourLink; tourLink = null;
      if (!stops.length || confirm(`Neue Tour mit ${t.a.length} Adressen übernehmen? Die aktuelle Liste wird ersetzt.`)) {
        if (typeof t.r === 'boolean') settings.roundtrip = t.r;
        stops = []; route = null;
        const n = addAddresses(t.a.map(String));
        planAfterGeo = t.k ? 'preview-keep' : 'preview-opt';         // erst Vorschau zeigen, dann auf Knopfdruck losfahren
        persist(); renderStops(); renderResult(); runGeocoding();
        toast(`${n} Adressen übernommen – werden gesucht …`, 3500);
      }
    }
    Pois.refresh();
    loadIndex(false);
    setTimeout(() => Me.auto(), 900);             // Standort schon erlaubt → gleich auf der Startkarte zeigen
    $('#howto-btn').onclick = () => openSheet('So schreibst oder sagst du Adressen', `<div class="howto">${$('#howto-tpl').innerHTML}</div>`);
  }

  applyTheme();
  if (!settings.onboarded || !settings.depot) startOnboarding(); else startApp();
  setTimeout(() => { const sp = $('#splash'); if (sp) { sp.classList.add('hide'); setTimeout(() => sp.remove(), 450); } }, 700);

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    const hadCtl = !!navigator.serviceWorker.controller; let reloaded = false;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
    // Neue Version übernommen → einmal neu laden, damit das Update sofort sichtbar ist (die Tour bleibt gespeichert)
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadCtl && !reloaded) { reloaded = true; location.reload(); } });
  }
})();

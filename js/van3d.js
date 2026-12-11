/* Eigener Standort als gelber 3D-Bus (three.js als MapLibre-Ebene).
   Steht in 2D von oben sichtbar auf der Karte und kippt in der 3D-Ansicht mit; dreht sich in Fahrtrichtung. */
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/jsm/loaders/GLTFLoader.js';

const LEN = 4.6, WID = 1.8, HGT = 1.95, CLEAR = 0.34;   // Maße in Metern (Bus-Form, ungefähr)
const SCREEN_LEN = 46;                                    // gewünschte Länge auf dem Bildschirm in Pixeln

function buildVan() {
  const g = new THREE.Group();
  const yellow = new THREE.MeshStandardMaterial({ color: 0xFFC400, roughness: 0.42, metalness: 0.08 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xFFD84A, roughness: 0.5, metalness: 0.05 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x1B2533, roughness: 0.15, metalness: 0.5 });
  const black = new THREE.MeshStandardMaterial({ color: 0x1A1A1A, roughness: 0.8 });
  const grey = new THREE.MeshStandardMaterial({ color: 0xB8BEC8, roughness: 0.35, metalness: 0.6 });
  const white = new THREE.MeshStandardMaterial({ color: 0xFFFFF0, emissive: 0xFFF6CC, emissiveIntensity: 0.6 });
  const red = new THREE.MeshStandardMaterial({ color: 0xD0101A, emissive: 0x700008, emissiveIntensity: 0.5 });

  // Seitenprofil (x = nach vorn, y = nach oben), über die Breite gezogen, Kanten gerundet
  const hx = LEN / 2, r = 0.32;
  const s = new THREE.Shape();
  s.moveTo(-hx + r, CLEAR);
  s.lineTo(hx - 0.25, CLEAR);
  s.quadraticCurveTo(hx, CLEAR, hx, CLEAR + 0.3);           // Front unten rund
  s.lineTo(hx, 1.0);
  s.quadraticCurveTo(hx + 0.02, 1.25, hx - 0.18, 1.62);     // Bug, leicht gewölbt
  s.quadraticCurveTo(hx - 0.35, HGT, hx - 0.75, HGT);       // Übergang ins Dach
  s.lineTo(-hx + r, HGT);
  s.quadraticCurveTo(-hx, HGT, -hx, HGT - r);
  s.lineTo(-hx, CLEAR + r);
  s.quadraticCurveTo(-hx, CLEAR, -hx + r, CLEAR);
  const bevel = 0.07, depth = WID - 2 * bevel;
  const bodyGeo = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10 });
  bodyGeo.translate(0, 0, -depth / 2);
  g.add(new THREE.Mesh(bodyGeo, yellow));

  // Dach etwas heller (gut zu sehen von oben)
  const roof = new THREE.Mesh(new THREE.BoxGeometry(LEN - 1.25, 0.05, WID - 0.28), roofMat);
  roof.position.set(-0.32, HGT + 0.05, 0); g.add(roof);

  // Fenster: Seiten, Heck, Frontscheibe
  for (const z of [WID / 2 + 0.005, -WID / 2 - 0.005]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(LEN - 1.35, 0.5, 0.03), glass);
    side.position.set(-0.35, 1.48, z); g.add(side);
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.5, 0.03), glass);
    door.position.set(hx - 0.72, 1.46, z); g.add(door);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(LEN - 0.5, 0.06, 0.03), black);
    stripe.position.set(-0.1, 0.62, z); g.add(stripe);
  }
  const ws = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.55, WID - 0.3), glass);
  ws.position.set(hx - 0.13, 1.47, 0); ws.rotation.z = -0.5; g.add(ws);
  const rear = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.45, WID - 0.5), glass);
  rear.position.set(-hx - 0.075, 1.5, 0); g.add(rear);

  // Stoßfänger
  for (const [x, w] of [[hx + 0.06, 0.12], [-hx - 0.06, 0.12]]) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, WID + 0.04), black);
    b.position.set(x, CLEAR + 0.12, 0); g.add(b);
  }
  // Scheinwerfer vorn, Rückleuchten hinten
  for (const z of [0.6, -0.6]) {
    const hl = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.06, 16), white);
    hl.rotation.z = Math.PI / 2; hl.position.set(hx + 0.035, 0.88, z); g.add(hl);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.28, 0.14), red);
    tl.position.set(-hx - 0.075, 0.95, z * 1.25); g.add(tl);
  }
  // Außenspiegel
  for (const z of [WID / 2 + 0.16, -WID / 2 - 0.16]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.18, 0.12), black);
    m.position.set(hx - 0.55, 1.3, z); g.add(m);
  }
  // Räder
  const tyre = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 20), hub = new THREE.CylinderGeometry(0.17, 0.17, 0.26, 14);
  for (const x of [hx - 0.85, -hx + 0.85]) for (const z of [WID / 2 - 0.08, -WID / 2 + 0.08]) {
    const t = new THREE.Mesh(tyre, black); t.rotation.x = Math.PI / 2; t.position.set(x, 0.34, z); g.add(t);
    const h = new THREE.Mesh(hub, grey); h.rotation.x = Math.PI / 2; h.position.set(x, 0.34, z); g.add(h);
  }
  // weicher Schatten auf dem Boden
  const sh = new THREE.Mesh(new THREE.CircleGeometry(1, 32), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false }));
  sh.rotation.x = -Math.PI / 2; sh.scale.set(LEN * 0.54, WID * 0.62, 1); sh.position.y = 0.02; g.add(sh);
  return g;
}

/** Ebene für eine MapLibre-Karte anlegen → { add(), update(lat, lon, heading), hide() } */
export function createVan(gl) {
  let pos = null, heading = 0, visible = false, renderer = null;
  const scene = new THREE.Scene(), camera = new THREE.Camera();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-2, 6, 3); scene.add(sun);
  let van = buildVan(); scene.add(van);
  const layer = {
    id: 'tp-van3d', type: 'custom', renderingMode: '3d',
    onAdd(map, ctx) {
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: ctx, antialias: true });
      renderer.autoClear = false;
    },
    onRemove() { renderer = null; },
    render(ctx, matrix) {
      if (!visible || !pos || !renderer) return;
      const mc = maplibregl.MercatorCoordinate.fromLngLat([pos.lon, pos.lat], 0);
      const mpp = 40075016.686 * Math.cos(pos.lat * Math.PI / 180) / (512 * Math.pow(2, gl.getZoom()));
      const grow = Math.max(1, SCREEN_LEN * mpp / LEN);        // weit weg herausgezoomt: größer als echt, damit man ihn sieht
      const s = mc.meterInMercatorCoordinateUnits() * grow;
      const l = new THREE.Matrix4().makeTranslation(mc.x, mc.y, mc.z)
        .scale(new THREE.Vector3(s, -s, s))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2))
        .multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2 - heading * Math.PI / 180));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(matrix).multiply(l);
      renderer.resetState();
      renderer.render(scene, camera);
    },
  };
  return {
    add() {
      try { if (gl.getLayer(layer.id)) return; gl.addLayer(layer); } catch (e) { console.warn('3D-Bus:', e); }
    },
    update(lat, lon, h) { pos = { lat, lon }; if (h != null && !isNaN(h)) heading = h; visible = true; gl.triggerRepaint(); },
    hide() { visible = false; gl.triggerRepaint(); },
    /** Eigenes Modell (GLB, nur auf dem Gerät gespeichert) statt des eingebauten Busses. rot = Drehung in Grad, falls es falsch herum steht */
    async setModel(buf, rot = 0) {
      if (!buf) { scene.remove(van); van = buildVan(); scene.add(van); gl.triggerRepaint(); return; }
      const g = await new GLTFLoader().parseAsync(buf, '');
      const m = g.scene;
      m.rotation.y = rot * Math.PI / 180;
      m.updateMatrixWorld(true);
      let box = new THREE.Box3().setFromObject(m), size = box.getSize(new THREE.Vector3());
      if (size.z > size.x * 1.2) { m.rotation.y += Math.PI / 2; m.updateMatrixWorld(true); box = new THREE.Box3().setFromObject(m); size = box.getSize(new THREE.Vector3()); }  // Länge immer entlang x
      const k = LEN / size.x;                                    // auf die Länge des eingebauten Busses bringen
      const wrap = new THREE.Group(); wrap.add(m);
      wrap.scale.setScalar(k);
      const c = box.getCenter(new THREE.Vector3());
      m.position.set(-c.x, -box.min.y, -c.z);
      m.traverse(o => { if (o.isMesh && o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach(x => { if (x.map) x.map.colorSpace = THREE.SRGBColorSpace; if ('roughness' in x) x.roughness = Math.min(x.roughness, .6);
        if (x.transmission > 0) { x.transmission = 0; x.transparent = true; x.opacity = .55; x.color && x.color.set(0x22303f); }   /* Glas ohne Extra-Puffer (geht in der Karte nicht) */ }); } });
      const sh = new THREE.Mesh(new THREE.CircleGeometry(1, 32), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false }));
      sh.rotation.x = -Math.PI / 2; sh.scale.set(LEN * 0.54, (size.z * k) * 0.62, 1); sh.position.y = 0.02;
      const grp = new THREE.Group(); grp.add(sh, wrap);
      scene.remove(van); van = grp; scene.add(van); gl.triggerRepaint();
    },
  };
}

// kit.js — procedural construction equipment / asset factories (Three.js r160).
//
// EXPORTS (signatures are stable — other modules depend on them):
//   kitMaterials(THREE)                          -> shared material set { concrete, freshConcrete, steelYellow, steelDark, steelBlue,
//                                                   rubber, glass, asphalt, rebar, white, orange, plywood, hazard, lampGlow, beacon }
//   createBarricade(THREE, len)                  -> metal-sheet site barricade, runs along +X, len metres, 2.0 m high
//   createCone(THREE)                            -> traffic cone 0.75 m
//   createPilingRig(THREE)                       -> hydraulic bored-piling rig; kelly/auger axis at local x=+3.0, z=0
//                                                   userData.setDrill(depthM, angleRad) (auger bottom at y=-depth), userData.auger
//   createCrawlerCrane(THREE)                    -> crawler crane, lattice boom over +X; userData.tip (local Vector3 of boom tip),
//                                                   userData.setHook(dropM) (hook hangs dropM below the tip)
//   createLaunchingGantry(THREE, spanLen, width, legH=6)
//                                                -> overhead launching gantry, origin = leg base level (pier-cap top), straddles a deck of this width
//                                                   legs at x=±(spanLen/2+0.6); tail reaches x=-spanLen/2-13 (pick-up), nose +spanLen/2+6
//                                                   userData.setTrolley(x), userData.setHookY(yLocal = bottom of spreader), userData.topY
//   createSegmentTrailer(THREE, segLen, width)   -> tractor + low-bed trailer (tractor at +X); userData.deckY, userData.loadX
//   createCar(THREE, color)                      -> 4.3 m passenger car
//   createBus(THREE)                             -> 11.5 m city bus
//   createTruck(THREE)                           -> 8 m rigid truck
//   createStreetlight(THREE)                     -> 10 m pole, arm reaching over +X
//   boxSectionShape(THREE, width, depth)        -> { shape, webTop, webBottom } (cross-section THREE.Shape in (z,y))
//   createBoxSegment(THREE, len, width, depth)   -> hollow single-cell box-girder segment, length along X; userData.mesh
//   createRebarCage(THREE, r, h)                 -> circular cage (vertical bars + hoops), radius r, height h
//
// Conventions: each factory returns a THREE.Group, origin at ground / bottom-centre, +X forward, metres, Y up.
// Meshes cast + receive shadows. Materials are shared per THREE instance (clone before mutating).

const CACHE = new WeakMap();

function store(THREE) {
  let s = CACHE.get(THREE);
  if (!s) { s = { geo: new Map(), mat: null, carMats: new Map() }; CACHE.set(THREE, s); }
  return s;
}

function hazardTexture(THREE) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 16;
  const g = c.getContext('2d');
  g.fillStyle = '#F2B705'; g.fillRect(0, 0, 64, 16);
  g.fillStyle = '#1B1F24';
  for (let x = -16; x < 80; x += 16) { g.beginPath(); g.moveTo(x, 16); g.lineTo(x + 8, 16); g.lineTo(x + 16, 0); g.lineTo(x + 8, 0); g.closePath(); g.fill(); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function kitMaterials(THREE) {
  const s = store(THREE);
  if (s.mat) return s.mat;
  const std = (color, roughness = 0.85, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  s.mat = {
    concrete: std('#BDB8AE', 0.9),
    freshConcrete: std('#8D8B86', 0.95),
    steelYellow: std('#F2B705', 0.55, 0.25),
    steelDark: std('#3A3D42', 0.5, 0.6),
    steelBlue: std('#1F5FBF', 0.55, 0.2),
    rubber: std('#1E1F21', 0.95),
    glass: std('#2E3A46', 0.15, 0.4),
    asphalt: std('#3B3E43', 0.95),
    rebar: std('#7B4A2E', 0.6, 0.45),
    white: std('#F1F1EE', 0.7),
    orange: std('#F26722', 0.7),
    plywood: std('#B98A52', 0.9),
    hazard: std('#ffffff', 0.7, 0, { map: hazardTexture(THREE) }),
    lampGlow: std('#FFF4D6', 0.4, 0, { emissive: '#FFE6A8', emissiveIntensity: 1.2 }),
    beacon: std('#FFB000', 0.4, 0, { emissive: '#FF9800', emissiveIntensity: 1.0 }),
  };
  return s.mat;
}

// cached geometry helper
function G(THREE, key, make) {
  const s = store(THREE);
  let g = s.geo.get(key);
  if (!g) { g = make(); s.geo.set(key, g); }
  return g;
}
function mesh(THREE, geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
// box with its own (cached) geometry; (x,y,z) is the box centre
function box(THREE, w, h, d, mat, x = 0, y = 0, z = 0) {
  const geo = G(THREE, `box:${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}`, () => new THREE.BoxGeometry(w, h, d));
  return mesh(THREE, geo, mat, x, y, z);
}
// cylinder along Y, base at y
function cyl(THREE, r, h, mat, x = 0, y = 0, z = 0, seg = 16, r2 = r) {
  const geo = G(THREE, `cyl:${r}:${r2}:${h}:${seg}`, () => new THREE.CylinderGeometry(r2, r, h, seg).translate(0, h / 2, 0));
  return mesh(THREE, geo, mat, x, y, z);
}
// wheel: cylinder along Z centred at (x,y,z)
function wheel(THREE, r, w, x, y, z) {
  const M = kitMaterials(THREE);
  const geo = G(THREE, `wheel:${r}:${w}`, () => new THREE.CylinderGeometry(r, r, w, 14).rotateX(Math.PI / 2));
  return mesh(THREE, geo, M.rubber, x, y, z);
}
// slim member between two points (box section s×s)
function member(THREE, a, b, s, mat) {
  const len = a.distanceTo(b);
  const geo = G(THREE, `mem:${s}`, () => new THREE.BoxGeometry(s, 1, s));
  const m = mesh(THREE, geo, mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.scale.y = len;
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return m;
}
function tracks(THREE, g, len, gauge, h = 0.9, w = 0.8) {
  const M = kitMaterials(THREE);
  for (const z of [-gauge / 2, gauge / 2]) {
    g.add(box(THREE, len, h, w, M.rubber, 0, h / 2, z));
    g.add(box(THREE, len - 0.6, h * 0.4, w + 0.04, M.steelDark, 0, h * 0.5, z));
  }
}

// ------------------------------------------------------------------ site furniture
export function createBarricade(THREE, len = 10) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'barricade';
  const H = 2.0;
  g.add(box(THREE, len, H - 0.35, 0.05, M.white, 0, 0.35 + (H - 0.35) / 2, 0));
  // hazard band (UV stretched so stripes keep their aspect)
  const band = new THREE.BoxGeometry(len, 0.35, 0.06);
  const uv = band.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * len * 1.0);
  g.add(mesh(THREE, band, M.hazard, 0, 0.175, 0));
  g.add(box(THREE, len, 0.12, 0.08, M.steelYellow, 0, H - 0.06, 0));
  const n = Math.max(1, Math.round(len / 2.5));
  for (let i = 0; i <= n; i++) {
    const x = -len / 2 + (len * i) / n;
    g.add(box(THREE, 0.08, H + 0.1, 0.08, M.steelDark, x, (H + 0.1) / 2, -0.07));
    g.add(box(THREE, 0.5, 0.06, 0.6, M.steelDark, x, 0.03, -0.2)); // foot
  }
  return g;
}

export function createCone(THREE) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'cone';
  g.add(box(THREE, 0.4, 0.04, 0.4, M.rubber, 0, 0.02, 0));
  g.add(cyl(THREE, 0.16, 0.7, M.orange, 0, 0.04, 0, 12, 0.03));
  g.add(cyl(THREE, 0.115, 0.12, M.white, 0, 0.3, 0, 12, 0.08));
  return g;
}

// ------------------------------------------------------------------ heavy equipment
export function createPilingRig(THREE) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'piling-rig';
  tracks(THREE, g, 5.2, 3.0);
  const upper = new THREE.Group(); upper.position.y = 0.9; g.add(upper);
  upper.add(box(THREE, 1.2, 0.3, 1.2, M.steelDark, 0, 0.15, 0)); // slew ring
  upper.add(box(THREE, 4.6, 1.5, 2.8, M.steelYellow, -0.5, 1.05, 0));
  upper.add(box(THREE, 1.2, 1.4, 2.8, M.steelDark, -2.9, 1.0, 0)); // counterweight
  upper.add(box(THREE, 1.3, 1.6, 1.0, M.steelYellow, 1.1, 2.55, 0.9)); // cab
  upper.add(box(THREE, 1.32, 0.8, 1.02, M.glass, 1.1, 2.75, 0.9));
  // mast
  const mastX = 2.55, mastH = 22;
  upper.add(box(THREE, 0.7, mastH, 0.7, M.steelYellow, mastX, mastH / 2 + 0.3, 0));
  upper.add(box(THREE, 0.9, 0.6, 1.2, M.steelDark, mastX + 0.3, mastH + 0.3, 0)); // crown sheave
  upper.add(member(THREE, new THREE.Vector3(0.3, 1.8, 0.6), new THREE.Vector3(mastX, 9, 0.2), 0.22, M.steelDark));
  upper.add(member(THREE, new THREE.Vector3(0.3, 1.8, -0.6), new THREE.Vector3(mastX, 9, -0.2), 0.22, M.steelDark));
  upper.add(box(THREE, 0.9, 1.3, 1.3, M.steelYellow, 3.0, 3.2, 0)); // rotary drive head
  // kelly bar + auger (local axis x=3.0)
  const kelly = mesh(THREE, G(THREE, 'kelly', () => new THREE.CylinderGeometry(0.17, 0.17, 1, 10).translate(0, 0.5, 0)), M.steelDark, 3.0, 0, 0);
  g.add(kelly);
  const auger = new THREE.Group(); auger.position.set(3.0, 0, 0); g.add(auger);
  auger.add(cyl(THREE, 0.2, 2.0, M.steelDark, 0, 0, 0, 10));
  for (let i = 0; i < 4; i++) {
    const f = mesh(THREE, G(THREE, 'flight', () => new THREE.CylinderGeometry(0.55, 0.55, 0.06, 18)), M.steelYellow, 0, 0.3 + i * 0.45, 0);
    f.rotation.x = 0.18; f.rotation.y = i * 1.4;
    auger.add(f);
  }
  auger.add(cyl(THREE, 0.08, 0.3, M.steelDark, 0, -0.25, 0, 6, 0.01));
  const topY = 0.9 + mastH;
  g.userData.auger = auger;
  g.userData.kelly = kelly;
  g.userData.setDrill = (depth = 0, angle = 0) => {
    const ay = Math.min(1.0, -depth); // auger bottom
    auger.position.y = ay;
    auger.rotation.y = angle;
    kelly.position.y = ay + 2.0;
    kelly.scale.y = Math.max(0.1, topY - (ay + 2.0));
  };
  g.userData.setDrill(-1.0, 0);
  return g;
}

export function createCrawlerCrane(THREE) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'crawler-crane';
  tracks(THREE, g, 6.5, 4.2, 1.1, 1.0);
  const up = new THREE.Group(); up.position.y = 1.1; g.add(up);
  up.add(box(THREE, 5.4, 1.8, 3.4, M.steelYellow, -0.6, 1.2, 0));
  up.add(box(THREE, 1.6, 2.0, 3.4, M.steelDark, -3.6, 1.2, 0));
  up.add(box(THREE, 1.6, 1.8, 1.1, M.steelYellow, 1.6, 2.6, 1.3));
  up.add(box(THREE, 1.62, 0.9, 1.12, M.glass, 1.6, 2.85, 1.3));
  up.add(box(THREE, 0.5, 3.0, 2.2, M.steelDark, -2.4, 3.6, 0)); // A-frame mast
  const pivot = new THREE.Vector3(1.6, 2.0, 0), ang = THREE.MathUtils.degToRad(63), Lb = 30;
  const dir = new THREE.Vector3(Math.cos(ang), Math.sin(ang), 0);
  const tip = pivot.clone().addScaledVector(dir, Lb);
  const nrm = new THREE.Vector3(-Math.sin(ang), Math.cos(ang), 0);
  const s = 0.6;
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const off = nrm.clone().multiplyScalar(a * s).add(new THREE.Vector3(0, 0, b * s));
    up.add(member(THREE, pivot.clone().add(off), tip.clone().add(off.clone().multiplyScalar(0.5)), 0.12, M.steelYellow));
  }
  for (let i = 0; i < 14; i++) { // lacing
    const k0 = i / 14, k1 = (i + 1) / 14;
    const w0 = s * (1 - 0.5 * k0), w1 = s * (1 - 0.5 * k1);
    for (const b of [1, -1]) {
      const p0 = pivot.clone().addScaledVector(dir, Lb * k0).addScaledVector(nrm, w0).add(new THREE.Vector3(0, 0, b * w0));
      const p1 = pivot.clone().addScaledVector(dir, Lb * k1).addScaledVector(nrm, -w1).add(new THREE.Vector3(0, 0, b * w1));
      up.add(member(THREE, p0, p1, 0.06, M.steelYellow));
    }
  }
  up.add(member(THREE, new THREE.Vector3(-2.4, 5.1, 0), tip, 0.05, M.steelDark)); // pendant
  const tipL = tip.clone().add(new THREE.Vector3(0, 1.1, 0));
  const line = mesh(THREE, G(THREE, 'hookline', () => new THREE.CylinderGeometry(0.03, 0.03, 1, 5).translate(0, -0.5, 0)), M.steelDark, tipL.x, tipL.y, 0);
  g.add(line);
  const hook = new THREE.Group(); g.add(hook);
  hook.add(box(THREE, 0.5, 0.7, 0.35, M.steelYellow, 0, -0.35, 0));
  hook.add(cyl(THREE, 0.08, 0.4, M.steelDark, 0, -1.1, 0, 6));
  g.userData.tip = tipL.clone();
  g.userData.hook = hook;
  g.userData.setHook = (drop) => {
    line.scale.y = Math.max(0.1, drop);
    hook.position.set(tipL.x, tipL.y - drop, 0);
  };
  g.userData.setHook(10);
  return g;
}

export function createLaunchingGantry(THREE, spanLen = 30, width = 8.5, legH = 6) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'launching-gantry';
  const tH = 3.4, zT = width / 2 + 1.0;
  const x0 = -spanLen / 2 - 13, x1 = spanLen / 2 + 6; // rear tail (segment pick-up), front nose
  const nPan = Math.max(4, Math.round((x1 - x0) / 3.5));
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  for (const z of [-zT, zT]) {
    const yb = legH, yt = legH + tH;
    g.add(box(THREE, x1 - x0, 0.5, 0.6, M.steelYellow, (x0 + x1) / 2, yb + 0.25, z));
    g.add(box(THREE, x1 - x0, 0.5, 0.6, M.steelYellow, (x0 + x1) / 2, yt - 0.25, z));
    for (let i = 0; i <= nPan; i++) {
      const x = x0 + ((x1 - x0) * i) / nPan;
      g.add(member(THREE, V(x, yb + 0.5, z), V(x, yt - 0.5, z), 0.22, M.steelYellow));
      if (i < nPan) {
        const xn = x0 + ((x1 - x0) * (i + 1)) / nPan;
        g.add(member(THREE, i % 2 ? V(x, yb + 0.5, z) : V(x, yt - 0.5, z), i % 2 ? V(xn, yt - 0.5, z) : V(xn, yb + 0.5, z), 0.16, M.steelYellow));
      }
    }
    g.add(box(THREE, x1 - x0, 0.12, 0.25, M.steelDark, (x0 + x1) / 2, yt + 0.06, z)); // rail
  }
  // top cross bracing
  for (let i = 0; i <= 6; i++) {
    const x = x0 + ((x1 - x0) * i) / 6;
    g.add(box(THREE, 0.3, 0.3, 2 * zT, M.steelDark, x, legH + tH - 0.4, 0));
  }
  // support legs just beyond each deck end (they stand on pier-cap brackets); no low crossbeam so segments pass through
  for (const x of [-spanLen / 2 - 0.6, spanLen / 2 + 0.6]) {
    for (const z of [-zT, zT]) {
      g.add(box(THREE, 0.8, legH, 0.8, M.steelBlue, x, legH / 2, z));
      g.add(box(THREE, 1.2, 0.5, 1.2, M.steelDark, x, 0.25, z));
      g.add(member(THREE, new THREE.Vector3(x, legH * 0.55, z), new THREE.Vector3(x + (x < 0 ? -2.2 : 2.2), legH, z), 0.25, M.steelBlue));
    }
    g.add(box(THREE, 1.6, 0.4, 2 * zT + 1.2, M.steelDark, x, 0.2 - 0.6, 0)); // pier bracket beam (under cap top level)
  }
  // trolley + winch
  const topY = legH + tH + 0.12;
  const trolley = new THREE.Group(); trolley.position.y = topY; g.add(trolley);
  trolley.add(box(THREE, 2.6, 0.9, 2 * zT + 1.0, M.steelYellow, 0, 0.45, 0));
  trolley.add(box(THREE, 1.6, 1.1, 1.8, M.steelDark, -0.2, 1.45, 0));
  trolley.add(cyl(THREE, 0.45, 1.6, M.steelBlue, 0.5, 1.0, 0, 12).rotateX(Math.PI / 2));
  const cables = [];
  for (const z of [-1.2, 1.2]) {
    const c = mesh(THREE, G(THREE, 'gcable', () => new THREE.CylinderGeometry(0.035, 0.035, 1, 5).translate(0, -0.5, 0)), M.steelDark, 0, 0, z);
    trolley.add(c); cables.push(c);
  }
  const spreader = new THREE.Group(); trolley.add(spreader);
  spreader.add(box(THREE, 1.0, 0.5, 3.4, M.steelYellow, 0, 0.25, 0));
  spreader.add(box(THREE, 0.3, 0.6, 3.0, M.steelDark, 0, -0.3, 0));
  g.userData.trolley = trolley;
  g.userData.spreader = spreader;
  g.userData.topY = topY;
  g.userData.setTrolley = (x) => { trolley.position.x = THREE.MathUtils.clamp(x, x0 + 1.5, x1 - 1.5); };
  // hook (bottom of spreader) height in gantry-local coordinates
  g.userData.setHookY = (y) => {
    const rel = Math.min(-0.2, y + 0.6 - topY); // spreader top relative to trolley
    spreader.position.y = rel;
    for (const c of cables) c.scale.y = -rel;
  };
  g.userData.setHookY(legH);
  return g;
}

export function createSegmentTrailer(THREE, segLen = 3, width = 8.5) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'segment-trailer';
  const bedL = Math.max(6, segLen + 3), bedW = 2.6, deckY = 1.15;
  g.add(box(THREE, bedL, 0.35, bedW, M.steelDark, 0, deckY - 0.175, 0));
  g.add(box(THREE, bedL, 0.06, bedW, M.plywood, 0, deckY - 0.02, 0));
  for (let i = 0; i < 3; i++) for (const z of [-0.95, 0.95]) g.add(wheel(THREE, 0.45, 0.5, -bedL / 2 + 0.8 + i * 1.05, 0.45, z));
  g.add(box(THREE, 1.4, 0.4, 1.0, M.steelDark, bedL / 2 + 0.4, 1.2, 0)); // gooseneck
  const cabX = bedL / 2 + 2.0;
  g.add(box(THREE, 3.6, 0.6, 2.4, M.steelDark, cabX, 0.85, 0));
  g.add(box(THREE, 1.9, 2.0, 2.45, M.steelYellow, cabX + 0.9, 2.05, 0));
  g.add(box(THREE, 0.05, 0.8, 2.1, M.glass, cabX + 1.87, 2.45, 0));
  g.add(box(THREE, 1.92, 0.12, 2.47, M.white, cabX + 0.9, 3.06, 0));
  for (const x of [cabX - 1.1, cabX + 1.2]) for (const z of [-1.05, 1.05]) g.add(wheel(THREE, 0.5, 0.45, x, 0.5, z));
  // red/white overdimension flags at the bed corners (segment overhangs when width > bed)
  if (width > bedW + 0.5) for (const z of [-bedW / 2, bedW / 2]) g.add(box(THREE, 0.06, 0.5, 0.06, M.orange, -bedL / 2 + 0.1, deckY + 0.25, z));
  g.userData.deckY = deckY;
  g.userData.loadX = 0;
  return g;
}

// ------------------------------------------------------------------ vehicles
function carMat(THREE, color) {
  const s = store(THREE);
  let m = s.carMats.get(color);
  if (!m) { m = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.4 }); s.carMats.set(color, m); }
  return m;
}
export function createCar(THREE, color = '#C8CDD2') {
  const M = kitMaterials(THREE);
  const body = carMat(THREE, color);
  const g = new THREE.Group(); g.name = 'car';
  g.add(box(THREE, 4.3, 0.7, 1.78, body, 0, 0.62, 0));
  g.add(box(THREE, 2.3, 0.6, 1.6, body, -0.25, 1.24, 0));
  g.add(box(THREE, 2.32, 0.42, 1.62, M.glass, -0.25, 1.24, 0));
  g.add(box(THREE, 0.05, 0.16, 1.5, M.lampGlow, 2.15, 0.75, 0));
  for (const x of [-1.35, 1.35]) for (const z of [-0.8, 0.8]) g.add(wheel(THREE, 0.33, 0.24, x, 0.33, z));
  return g;
}
export function createBus(THREE) {
  const M = kitMaterials(THREE);
  const body = carMat(THREE, '#2F7D57');
  const g = new THREE.Group(); g.name = 'bus';
  g.add(box(THREE, 11.5, 2.4, 2.55, body, 0, 1.75, 0));
  g.add(box(THREE, 11.52, 0.9, 2.57, M.glass, 0.1, 2.2, 0));
  g.add(box(THREE, 11.54, 0.18, 2.59, M.white, 0, 1.45, 0));
  g.add(box(THREE, 11.3, 0.2, 2.4, M.white, 0, 3.05, 0));
  for (const x of [-3.6, 3.6]) for (const z of [-1.1, 1.1]) g.add(wheel(THREE, 0.5, 0.35, x, 0.5, z));
  return g;
}
export function createTruck(THREE) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'truck';
  g.add(box(THREE, 8.0, 0.4, 2.3, M.steelDark, 0, 0.95, 0));
  g.add(box(THREE, 2.0, 2.0, 2.4, carMat(THREE, '#D9601A'), 3.0, 2.1, 0));
  g.add(box(THREE, 0.05, 0.8, 2.1, M.glass, 4.01, 2.5, 0));
  g.add(box(THREE, 5.6, 2.2, 2.4, carMat(THREE, '#2C5E9E'), -1.0, 2.25, 0));
  for (const x of [-2.8, -1.7, 2.9]) for (const z of [-1.0, 1.0]) g.add(wheel(THREE, 0.5, 0.4, x, 0.5, z));
  return g;
}
export function createStreetlight(THREE) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'streetlight';
  g.add(cyl(THREE, 0.22, 0.5, M.concrete, 0, 0, 0, 10));
  g.add(cyl(THREE, 0.12, 10, carMat(THREE, '#8A9099'), 0, 0.5, 0, 10, 0.07));
  g.add(member(THREE, new THREE.Vector3(0, 10.2, 0), new THREE.Vector3(2.0, 10.6, 0), 0.08, carMat(THREE, '#8A9099')));
  g.add(box(THREE, 0.9, 0.18, 0.4, carMat(THREE, '#5C636B'), 2.2, 10.6, 0));
  g.add(box(THREE, 0.75, 0.04, 0.3, M.lampGlow, 2.2, 10.49, 0));
  return g;
}

// ------------------------------------------------------------------ structure
export function boxSectionShape(THREE, width = 8.5, depth = 2.2) {
  const W = width / 2, D = depth;
  const tw = width * 0.31, bb = width * 0.25; // web-top / bottom-flange half widths
  const s = new THREE.Shape();
  s.moveTo(-W, D); s.lineTo(W, D); s.lineTo(W, D - 0.22); s.lineTo(tw, D - 0.5); s.lineTo(bb, 0); s.lineTo(-bb, 0); s.lineTo(-tw, D - 0.5); s.lineTo(-W, D - 0.22); s.closePath();
  const h = new THREE.Path();
  const it = tw - 0.55, ib = bb - 0.42;
  h.moveTo(-it, D - 0.32); h.lineTo(-ib, 0.28); h.lineTo(ib, 0.28); h.lineTo(it, D - 0.32); h.closePath();
  s.holes.push(h);
  return { shape: s, webTop: tw, webBottom: bb };
}
export function createBoxSegment(THREE, len = 3, width = 8.5, depth = 2.2) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'box-segment';
  const geo = G(THREE, `seg:${len}:${width}:${depth}`, () => {
    const { shape } = boxSectionShape(THREE, width, depth);
    const e = new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: false });
    e.rotateY(Math.PI / 2).translate(-len / 2, 0, 0);
    e.computeVertexNormals();
    return e;
  });
  const m = mesh(THREE, geo, M.concrete);
  g.add(m);
  g.userData.mesh = m;
  return g;
}

export function createRebarCage(THREE, r = 0.85, h = 10) {
  const M = kitMaterials(THREE);
  const g = new THREE.Group(); g.name = 'rebar-cage';
  const nb = Math.max(10, Math.round((2 * Math.PI * r) / 0.22));
  const bar = new THREE.InstancedMesh(G(THREE, 'rebar-bar', () => new THREE.CylinderGeometry(0.035, 0.035, 1, 5).translate(0, 0.5, 0)), M.rebar, nb);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < nb; i++) {
    const a = (i / nb) * Math.PI * 2;
    m4.makeScale(1, h + 0.8, 1).setPosition(Math.cos(a) * r, 0, Math.sin(a) * r);
    bar.setMatrixAt(i, m4);
  }
  bar.castShadow = true;
  g.add(bar);
  const nh = Math.max(2, Math.floor(h / 0.35));
  const hoop = new THREE.InstancedMesh(G(THREE, `rebar-hoop:${r}`, () => new THREE.TorusGeometry(r + 0.02, 0.022, 4, 28).rotateX(Math.PI / 2)), M.rebar, nh);
  for (let i = 0; i < nh; i++) { m4.makeTranslation(0, 0.2 + (i * (h - 0.2)) / (nh - 1), 0); hoop.setMatrixAt(i, m4); }
  hoop.castShadow = true;
  g.add(hoop);
  return g;
}

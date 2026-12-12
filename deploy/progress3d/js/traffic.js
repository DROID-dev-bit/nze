// traffic.js — ambient traffic for the construction-progress dashboard (Three.js r160).
//
// Usage:
//   import { createTraffic } from './traffic.js';
//   const traffic = createTraffic({
//     THREE, scene,
//     lanes: [{ id: 'A-fwd', points: [Vector3...], speed: 11, dir: 1, slowZones: [{ s0: 120, s1: 180 }] }, ...],
//     deckLanes: { PM: [{ id: 'PM-up', points: [...], speed: 16 }], PDM: [...] },   // or an array of lanes carrying `structureId`
//     maxVehicles: 300,          // optional global cap (default 300)
//   });
//   traffic.setDeckOpen('PM', true);   // deck lanes only carry traffic once their structure is open
//   // render loop:  traffic.update(dt)   (dt in seconds; clamped internally)
//   traffic.setLanes(newLanes); traffic.setVisible(false); traffic.dispose();  traffic.group → THREE.Group added to scene
//
// Lane points are scene-space Vector3s (main.js mapping V(x,y,z) = (x, z, -y)) at road-surface height; vehicles drive
// on the polyline itself (offset lanes before passing them in). `dir: -1` drives the polyline backwards. `slowZones`
// are plan distances (m) along the lane as given (before any dir reversal); vehicles ease down to ~35 % speed there.
// Vehicles: cars (muted colours), autos (three-wheelers), buses, trucks — one InstancedMesh per type (≈4 draw calls),
// simple car-following (no overlap, min gap 2.5 m + 1.1 s headway), vehicles loop at the lane end (scale in/out).
// Models are local procedural meshes; when ./kit.js (createCar/createBus/createTruck) is available they are swapped in.

const TYPES = {
  car: { len: 4.3, share: 0.6, colors: ['#EDEDEA', '#C4C8CC', '#9A9FA4', '#5E646B', '#2E3238', '#2F3E5C', '#7A3236', '#CFC6B0', '#4A6152', '#F2F1EC', '#DCD7CB', '#6E7A88'] },
  auto: { len: 2.7, share: 0.17, colors: ['#FFFFFF'] },
  bus: { len: 11.5, share: 0.09, colors: ['#B23A3A', '#3F7D4E', '#2F5D8C', '#C7C2B6'] },
  truck: { len: 8.0, share: 0.14, colors: ['#E3E1DA', '#2F5D8C', '#A8442F', '#4C7A3A', '#D9A62E'] },
};
const ORDER = ['car', 'auto', 'bus', 'truck'];

// ---- tiny geometry kit: boxes/cylinders with baked vertex colours, merged non-indexed
function partsGeometry(THREE, parts) {
  const pos = [], nor = [], col = [];
  const m = new THREE.Matrix4(), c = new THREE.Color();
  for (const p of parts) {
    let g;
    if (p.cyl) {
      g = new THREE.CylinderGeometry(p.cyl[0], p.cyl[0], p.cyl[1], 10);
      g.rotateX(Math.PI / 2); // axis along Z (wheels)
    } else g = new THREE.BoxGeometry(p.s[0], p.s[1], p.s[2]);
    g = g.toNonIndexed();
    m.makeTranslation(p.at[0], p.at[1], p.at[2]);
    g.applyMatrix4(m);
    c.set(p.c);
    const P = g.attributes.position.array, N = g.attributes.normal.array;
    for (let i = 0; i < P.length; i += 3) { pos.push(P[i], P[i + 1], P[i + 2]); nor.push(N[i], N[i + 1], N[i + 2]); col.push(c.r, c.g, c.b); }
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geo;
}

const wheels = (xs, half, r, w = 0.25) => xs.flatMap((x) => [-1, 1].map((s) => ({ cyl: [r, w], at: [x, r, s * half], c: '#151617' })));

function localGeometry(THREE, type) {
  const B = '#FFFFFF', GL = '#2A3138', DK = '#3A3D42';
  switch (type) {
    case 'car': return partsGeometry(THREE, [
      { s: [4.3, 0.75, 1.78], at: [0, 0.68, 0], c: B },             // lower body (instance colour)
      { s: [2.3, 0.6, 1.6], at: [-0.25, 1.33, 0], c: B },           // cabin
      { s: [2.36, 0.5, 1.56], at: [-0.25, 1.3, 0], c: GL },         // glass band (slightly inset)
      { s: [0.08, 0.2, 1.5], at: [2.15, 0.72, 0], c: '#D8D8D0' },   // grille/lamps
      ...wheels([1.35, -1.35], 0.8, 0.33),
    ]);
    case 'auto': return partsGeometry(THREE, [
      { s: [2.6, 0.55, 1.35], at: [0, 0.55, 0], c: '#2E7D32' },     // green lower tub
      { s: [1.9, 0.85, 1.3], at: [-0.25, 1.25, 0], c: '#1B1D20' },  // black canopy
      { s: [0.5, 0.75, 1.2], at: [0.95, 1.1, 0], c: '#F2C200' },    // yellow front
      { s: [0.06, 0.45, 1.1], at: [1.22, 1.25, 0], c: GL },         // windscreen
      { cyl: [0.24, 0.16], at: [1.0, 0.24, 0], c: '#151617' },
      ...wheels([-0.75], 0.6, 0.24, 0.16),
    ]);
    case 'bus': return partsGeometry(THREE, [
      { s: [11.5, 2.5, 2.55], at: [0, 1.75, 0], c: B },
      { s: [11.3, 0.9, 2.6], at: [0, 2.0, 0], c: GL },              // window band
      { s: [0.06, 1.2, 2.3], at: [5.76, 2.0, 0], c: GL },           // windscreen
      { s: [11.5, 0.12, 2.58], at: [0, 0.95, 0], c: '#E9E6DF' },    // waist stripe
      { s: [10, 0.15, 2.2], at: [0, 3.05, 0], c: '#D9D6CF' },       // roof AC
      ...wheels([3.6, -3.4], 1.12, 0.5, 0.35),
    ]);
    case 'truck': return partsGeometry(THREE, [
      { s: [2.0, 2.2, 2.4], at: [3.0, 1.65, 0], c: B },             // cab (instance colour)
      { s: [0.06, 0.8, 2.1], at: [4.01, 2.15, 0], c: GL },
      { s: [5.6, 2.4, 2.5], at: [-0.9, 1.95, 0], c: '#C9C3B6' },     // cargo box / tarpaulin
      { s: [7.8, 0.3, 2.2], at: [-0.1, 0.7, 0], c: DK },            // chassis
      ...wheels([3.0, -1.8, -3.0], 1.08, 0.5, 0.35),
    ]);
  }
  return null;
}

// bake a kit Group (meshes with coloured materials) into one vertex-coloured geometry; `tintable` replaces the
// dominant body colour with white so instance colours tint it.
function groupGeometry(THREE, group, tintable) {
  group.updateMatrixWorld(true);
  const chunks = [];
  group.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    chunks.push({ g, color: (mat?.color ?? new THREE.Color('#888')).clone() });
  });
  if (!chunks.length) return null;
  if (tintable) {
    // dominant bright-ish colour by vertex count → white
    const tally = new Map();
    for (const ch of chunks) {
      const hsl = {}; ch.color.getHSL(hsl);
      if (hsl.l < 0.2) continue;
      const k = ch.color.getHex();
      tally.set(k, (tally.get(k) ?? 0) + ch.g.attributes.position.count);
    }
    const dom = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    for (const ch of chunks) if (ch.color.getHex() === dom) ch.color.set('#ffffff');
  }
  const pos = [], nor = [], col = [];
  for (const { g, color } of chunks) {
    const P = g.attributes.position.array, N = g.attributes.normal.array;
    for (let i = 0; i < P.length; i += 3) { pos.push(P[i], P[i + 1], P[i + 2]); nor.push(N[i], N[i + 1], N[i + 2]); col.push(color.r, color.g, color.b); }
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geo;
}

// deterministic PRNG so the traffic mix is stable between reloads
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

export function createTraffic({ THREE, scene, lanes = [], deckLanes = {}, maxVehicles = 300, spacing = 34 }) {
  const group = new THREE.Group();
  group.name = 'traffic';
  scene.add(group);

  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1 });
  const meshes = {};
  let capacity = 0;
  const rand = rng(1234567);

  // per-lane state
  let groundLanes = [];
  const deckBySid = new Map(); // sid -> [lane]
  const openDecks = new Set();
  const slotsUsed = Object.fromEntries(ORDER.map((t) => [t, 0]));

  function prepLane(src, kind, sid) {
    let pts = (src.points ?? []).map((p) => (p.isVector3 ? p.clone() : new THREE.Vector3(p[0], p[1], p[2])));
    if (pts.length < 2) return null;
    const rev = src.dir === -1 || src.dir === 'rev' || src.dir === 'backward';
    if (rev) pts.reverse();
    const n = pts.length;
    const X = new Float32Array(n), Y = new Float32Array(n), Z = new Float32Array(n), cum = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      X[i] = pts[i].x; Y[i] = pts[i].y; Z[i] = pts[i].z;
      if (i) cum[i] = cum[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]);
    }
    const L = cum[n - 1];
    if (L < 15) return null;
    const zones = (src.slowZones ?? []).map((z) => (rev ? { s0: L - z.s1, s1: L - z.s0 } : { s0: z.s0, s1: z.s1 })).filter((z) => z.s1 > z.s0);
    return { id: src.id, kind, sid, X, Y, Z, cum, L, n, vmax: src.speed ?? (kind === 'deck' ? 16 : 11), zones, spacing: src.spacing ?? spacing, open: kind !== 'deck' || openDecks.has(sid), vehicles: [] };
  }

  function pickType(kind) {
    let r = rand();
    for (const t of ORDER) {
      const share = kind === 'deck' && t === 'auto' ? TYPES[t].share * 0.5 : TYPES[t].share;
      if ((r -= share) <= 0) return t;
    }
    return 'car';
  }

  function populate(lane, count) {
    lane.vehicles = [];
    if (count <= 0) return;
    const step = lane.L / count;
    for (let i = 0; i < count; i++) {
      const type = pickType(lane.kind);
      const T = TYPES[type];
      const slot = slotsUsed[type]++;
      if (slot >= capacity) { slotsUsed[type]--; continue; }
      const vdes = lane.vmax * (type === 'bus' || type === 'truck' ? 0.8 : type === 'auto' ? 0.75 : 0.9 + rand() * 0.25);
      lane.vehicles.push({ type, len: T.len, s: i * step + rand() * step * 0.4, v: vdes * 0.8, vdes, slot, color: T.colors[Math.floor(rand() * T.colors.length)] });
    }
  }

  function rebuildMeshes(cap) {
    for (const t of ORDER) {
      if (meshes[t]) { group.remove(meshes[t]); meshes[t].dispose(); }
      const geo = meshes[t]?.geometry ?? localGeometry(THREE, t);
      const im = new THREE.InstancedMesh(geo, material, Math.max(1, cap));
      im.name = 'traffic:' + t;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.castShadow = true;
      im.count = 0;
      meshes[t] = im;
      group.add(im);
    }
  }

  function rebuildAll() {
    const all = [...groundLanes, ...[...deckBySid.values()].flat()];
    let want = 0;
    for (const l of all) want += Math.max(1, Math.round(l.L / l.spacing));
    const scale = want > maxVehicles ? maxVehicles / want : 1;
    capacity = Math.max(8, Math.ceil(maxVehicles * 0.75) + 4); // per-type slots (car share dominates)
    rebuildMeshes(capacity);
    for (const t of ORDER) slotsUsed[t] = 0;
    for (const l of all) populate(l, Math.max(1, Math.round((l.L / l.spacing) * scale)));
    const c = new THREE.Color();
    for (const t of ORDER) meshes[t].count = slotsUsed[t];
    for (const l of all) for (const v of l.vehicles) meshes[v.type].setColorAt(v.slot, c.set(v.color));
    for (const t of ORDER) {
      if (!meshes[t].instanceColor) meshes[t].setColorAt(0, c.set('#ffffff'));
      meshes[t].instanceColor.needsUpdate = true;
    }
    // hide everything until the first update writes matrices
    for (const t of ORDER) for (let i = 0; i < meshes[t].count; i++) meshes[t].setMatrixAt(i, ZERO);
  }

  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

  function setLanes(ls) {
    groundLanes = (ls ?? []).map((l) => prepLane(l, 'ground')).filter(Boolean);
    rebuildAll();
  }

  function setDeckLanes(dl) {
    deckBySid.clear();
    const add = (sid, l) => {
      const p = prepLane(l, 'deck', sid);
      if (!p) return;
      if (!deckBySid.has(sid)) deckBySid.set(sid, []);
      deckBySid.get(sid).push(p);
    };
    if (Array.isArray(dl)) for (const l of dl) add(l.structureId ?? l.structure ?? String(l.id).split(/[/:_-]/)[0], l);
    else for (const [sid, arr] of Object.entries(dl ?? {})) for (const l of [].concat(arr)) add(sid, l);
  }

  // ---- sampling
  function seek(l, s) { // index i with cum[i] <= s < cum[i+1]
    let lo = 0, hi = l.n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (l.cum[mid] <= s) lo = mid; else hi = mid; }
    return lo;
  }
  function sample(l, s, out) {
    s = Math.min(Math.max(s, 0), l.L);
    const i = seek(l, s);
    const d = l.cum[i + 1] - l.cum[i] || 1, t = (s - l.cum[i]) / d;
    return out.set(l.X[i] + (l.X[i + 1] - l.X[i]) * t, l.Y[i] + (l.Y[i + 1] - l.Y[i]) * t, l.Z[i] + (l.Z[i + 1] - l.Z[i]) * t);
  }
  function zoneLimit(l, s, vdes) {
    let lim = vdes;
    for (const z of l.zones) {
      const vz = vdes * 0.35;
      if (s >= z.s0 && s <= z.s1) lim = Math.min(lim, vz);
      else if (z.s0 > s && z.s0 - s < 60) lim = Math.min(lim, Math.sqrt(vz * vz + 2 * 2.5 * (z.s0 - s)));
    }
    return lim;
  }

  const P = new THREE.Vector3(), A = new THREE.Vector3(), Bv = new THREE.Vector3();
  const fx = new THREE.Vector3(), fy = new THREE.Vector3(), fz = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  const M = new THREE.Matrix4();
  const MIN_GAP = 2.5, HEADWAY = 1.1, ACC = 2.2, DEC = 7;

  function stepLane(l, dt) {
    const vs = l.vehicles, n = vs.length;
    for (let i = 0; i < n; i++) {
      const me = vs[i];
      let gap = l.L;
      if (n > 1) {
        const ld = vs[(i + 1) % n];
        let d = ld.s - me.s; if (d < 0) d += l.L;
        gap = d - (ld.len + me.len) / 2;
      }
      const free = gap - MIN_GAP;
      const target = Math.max(0, Math.min(zoneLimit(l, me.s, me.vdes), free / HEADWAY));
      me.v += Math.max(-DEC * dt, Math.min(ACC * dt, target - me.v));
      if (me.v < 0) me.v = 0;
      const move = Math.min(me.v * dt, Math.max(0, free * 0.9));
      me.s += move;
      if (me.s >= l.L) me.s -= l.L;
    }
  }

  function drawLane(l) {
    for (const me of l.vehicles) {
      const im = meshes[me.type];
      if (!l.open) { im.setMatrixAt(me.slot, ZERO); continue; }
      sample(l, me.s, P);
      sample(l, me.s - 2.2, A);
      sample(l, me.s + 2.2, Bv);
      fx.subVectors(Bv, A);
      if (fx.lengthSq() < 1e-6) fx.set(1, 0, 0);
      fx.normalize();
      fz.crossVectors(fx, UP).normalize();
      fy.crossVectors(fz, fx);
      const edge = Math.min(me.s, l.L - me.s);
      const k = edge < 6 ? Math.max(0.001, edge / 6) : 1; // scale in/out at lane ends (loop)
      fx.multiplyScalar(k); fy.multiplyScalar(k); fz.multiplyScalar(k);
      M.makeBasis(fx, fy, fz).setPosition(P);
      im.setMatrixAt(me.slot, M);
    }
  }

  function update(dt) {
    if (!group.visible) return;
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    for (const l of groundLanes) { stepLane(l, dt); drawLane(l); }
    for (const arr of deckBySid.values()) for (const l of arr) { if (l.open) stepLane(l, dt); drawLane(l); }
    for (const t of ORDER) meshes[t].instanceMatrix.needsUpdate = true;
  }

  function setDeckOpen(sid, open) {
    if (open) openDecks.add(sid); else openDecks.delete(sid);
    for (const l of deckBySid.get(sid) ?? []) l.open = !!open;
  }

  function setVisible(v) { group.visible = !!v; }

  function stats() {
    const out = { lanes: groundLanes.length, deckLanes: 0, vehicles: 0, active: 0, byType: {} };
    for (const arr of deckBySid.values()) out.deckLanes += arr.length;
    for (const l of [...groundLanes, ...[...deckBySid.values()].flat()]) {
      out.vehicles += l.vehicles.length;
      if (l.open) out.active += l.vehicles.length;
      for (const v of l.vehicles) out.byType[v.type] = (out.byType[v.type] ?? 0) + 1;
    }
    return out;
  }

  function dispose() {
    scene.remove(group);
    for (const t of ORDER) { meshes[t].geometry.dispose(); meshes[t].dispose(); }
    material.dispose();
  }

  setDeckLanes(deckLanes);
  setLanes(lanes);

  // swap in shared kit models when available (non-blocking; falls back silently)
  import('./kit.js').then((kit) => {
    const make = { car: kit.createCar, bus: kit.createBus, truck: kit.createTruck, auto: kit.createAuto };
    for (const t of ORDER) {
      if (typeof make[t] !== 'function') continue;
      try {
        const geo = groupGeometry(THREE, make[t](THREE), t !== 'auto');
        if (!geo) continue;
        const old = meshes[t].geometry;
        meshes[t].geometry = geo;
        old.dispose();
      } catch (e) { console.warn('traffic: kit model failed for', t, e); }
    }
  }).catch(() => { /* kit.js not present — keep local models */ });

  return { update, setDeckOpen, setLanes, setVisible, dispose, group, stats };
}

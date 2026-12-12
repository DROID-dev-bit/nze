// Agent 4 — 3D Dashboard & Visualisation.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SimulationFeed, LiveFeed, statusOf } from './feed.js';
import { SCurve, fmtDate } from './scurve.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STATE_LABEL = { completed: 'Completed', in_progress: 'In progress', not_started: 'Not started' };
const TYPE_LABEL = {
  foundation: 'Foundation', pier: 'Pier', pier_cap: 'Pier cap', abutment: 'Abutment', span: 'Deck span',
  deck_slab: 'Junction deck', approach: 'Approach / RE wall', service_road: 'Service road', footpath_drain: 'Drain-cum-footpath',
};
const GROW = new Set(['foundation', 'pier', 'pier_cap', 'abutment']);

// ------------------------------------------------------------------ load data
const [manifest, context, model, timeline] = await Promise.all(
  ['manifest', 'context', 'model', 'timeline'].map((n) => fetch(`data/${n}.json`).then((r) => r.json())),
);
// real 3D model (pipeline/mesh3d.py): chunk index + one binary (Float32 xyz, then Uint32 indices)
let mesh3d = null;
if (manifest.mesh3d) {
  try {
    const [meta, buf] = await Promise.all([
      fetch(manifest.mesh3d.file).then((r) => r.json()),
      fetch(manifest.mesh3d.bin).then((r) => r.arrayBuffer()),
    ]);
    mesh3d = { ...meta, V: new Float32Array(buf, 0, meta.vertex_bytes / 4), I: new Uint32Array(buf, meta.vertex_bytes, meta.index_bytes / 4) };
  } catch (err) { console.warn('3D model unavailable, using procedural geometry', err); }
}
// [ROADS] at-grade roads rebuilt from the 2D drawings (pipeline/roads2d.py): work-zone outlines + lane centrelines
let roads2d = null;
try { roads2d = await fetch('data/roads2d.json').then((r) => (r.ok ? r.json() : null)); } catch { roads2d = null; }
const CAT = manifest.categories;
const compById = new Map(model.components.map((c) => [c.id, c]));
const structById = new Map(model.structures.map((s) => [s.id, s]));
$('#proj-name').textContent = manifest.project.name;
$('#proj-sub').textContent = `${manifest.project.subtitle} · ${model.components.length} tracked components`;

// ------------------------------------------------------------------ renderer
const host = $('#canvas-host');
const renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05; // [SCENE] bright daylight look (reference renders)
host.appendChild(renderer.domElement);
const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none';
host.appendChild(labelRenderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#DCE7F1'); // [SCENE] hazy daylight horizon (env.js sky dome blends to it)
scene.fog = new THREE.Fog('#DCE7F1', 2600, 6000);
const camera = new THREE.PerspectiveCamera(42, 1, 1, 30000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = THREE.MathUtils.degToRad(88); // never below the horizon
controls.screenSpacePanning = false;                  // pan along the ground plane
controls.zoomToCursor = true;
controls.minDistance = 3;                             // close enough to inspect piers / bearings
controls.maxDistance = 8000;
// mouse/wheel/keyboard camera handling (rotate about cursor, grab-pan, smooth zoom-to-cursor) lives in nav.js

// soft sky/ground fill so shadowed faces keep their form, plus a shadow-casting sun
scene.add(new THREE.HemisphereLight('#EAF2FC', '#B4B29C', 1.15)); // [SCENE] cool sky / warm ground bounce
scene.add(new THREE.AmbientLight('#ffffff', 0.12));
const hemi = scene.children.find((o) => o.isHemisphereLight);
const SUN_DIR = new THREE.Vector3(0.5, 0.78, 0.38).normalize(); // from the south-east, high
const sun = new THREE.DirectionalLight('#FFF2DE', 2.6); // [SCENE] warmer sun
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.15;
Object.assign(sun.shadow.camera, { near: 10, far: 4000, left: -300, right: 300, top: 300, bottom: -300 });
sun.shadow.camera.updateProjectionMatrix();
scene.add(sun, sun.target);
// time of day (project1 twin): sun azimuth/elevation, warm low sun, darker sky at dusk
const SKY_DAY = new THREE.Color('#DCE7F1'), SKY_DUSK = new THREE.Color('#E8D2BC'), SKY_NIGHT = new THREE.Color('#2A3140');
function setTimeOfDay(h) {
  const t = (h - 6) / 12; // 0 sunrise .. 1 sunset
  const el = Math.sin(Math.PI * THREE.MathUtils.clamp(t, -0.08, 1.08));
  const az = Math.PI * (0.15 + 0.7 * t);
  SUN_DIR.set(Math.cos(az) * 0.8, Math.max(el, 0.04), -Math.sin(az) * 0.55 - 0.25).normalize();
  const night = THREE.MathUtils.smoothstep(-el, -0.02, 0.18) * (h > 12 || h < 6.5 ? 1 : 0);
  const dusk = Math.max(0, 1 - Math.abs(el) / 0.32);
  sun.intensity = 3.0 * THREE.MathUtils.clamp(el * 3.2, 0, 1) * (1 - night);
  sun.color.set('#FFF2DE').lerp(new THREE.Color('#ffa060'), dusk * 0.8);
  if (hemi) hemi.intensity = 1.15 * (0.35 + 0.65 * (1 - night));
  scene.background.copy(SKY_DAY).lerp(SKY_DUSK, dusk * 0.7).lerp(SKY_NIGHT, night);
  scene.fog.color.copy(scene.background);
}
// keep the shadow frustum centred on what the camera looks at and sized to the view, so shadows stay crisp when zoomed in
let sunFocus = null; // set from the render loop when a navigation mode drives the camera
function updateSun() {
  const focus = sunFocus ?? controls.target;
  const dist = camera.position.distanceTo(focus);
  const ext = THREE.MathUtils.clamp(dist * 0.7, 150, 900);
  const sc = sun.shadow.camera;
  if (Math.abs(sc.right - ext) > 0.5) {
    sc.left = sc.bottom = -ext;
    sc.right = sc.top = ext;
    sc.updateProjectionMatrix();
  }
  sun.target.position.copy(focus);
  sun.position.copy(focus).addScaledVector(SUN_DIR, 1500);
  scene.fog.near = Math.max(2600, dist * 1.4);
  scene.fog.far = Math.max(6000, dist * 3.2);
}

const V = (x, y, z = 0) => new THREE.Vector3(x, z, -y);

// ground
// tessellated (a single 60 km quad loses depth precision at street level and covers the road) and pushed back
const ground = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000, 120, 120),
  new THREE.MeshLambertMaterial({ color: '#D8D2C4', polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 4 }));
ground.receiveShadow = true;
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.12;
scene.add(ground);

function resize() {
  const w = host.clientWidth, h = host.clientHeight;
  renderer.setSize(w, h);
  labelRenderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);
resize();

// ------------------------------------------------------------------ context (2D drawing → ground)
const ctxGroups = new Map(); // category -> THREE.Group
const FILL_Y = { existing_road: 0.02, service_road: 0.04, footpath_drain: 0.06, median: 0.08, approach: 0.07, building: 0, boundary: 0.05 };
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) / 4294967295; };

function shapeOf(poly) {
  const pts = (a) => { const o = []; for (let i = 0; i < a.length; i += 2) o.push(new THREE.Vector2(a[i], a[i + 1])); return o; };
  const sh = new THREE.Shape(pts(poly.outer));
  for (const h of poly.holes) if (h.length >= 6) sh.holes.push(new THREE.Path(pts(h)));
  return sh;
}

function ctxGroup(cat) {
  if (!ctxGroups.has(cat)) {
    const g = new THREE.Group();
    g.name = cat;
    scene.add(g);
    ctxGroups.set(cat, g);
  }
  return ctxGroups.get(cat);
}

for (const g of context.groups) {
  const parent = ctxGroup(g.category);
  if (g.lines.length) {
    const pos = [];
    for (const l of g.lines) for (let i = 0; i + 3 < l.length; i += 2) pos.push(l[i], 0.12, -l[i + 1], l[i + 2], 0.12, -l[i + 3]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const dashed = g.category === 'prow' || g.category === 'erow';
    const mat = new THREE.LineBasicMaterial({ color: g.color, transparent: true, opacity: dashed ? 0.9 : 0.55 });
    parent.add(new THREE.LineSegments(geo, mat));
  }
  if (g.polys.length) {
    const geos = [];
    for (const p of g.polys) {
      if (p.outer.length < 6) continue;
      try {
        let geo;
        if (g.kind === 'building') {
          const h = 2.5 + Math.floor(hash(p.outer.slice(0, 4).join()) * 4) * 1.3;
          geo = new THREE.ExtrudeGeometry(shapeOf(p), { depth: h, bevelEnabled: false });
        } else if (g.kind === 'elevated') {
          geo = new THREE.ExtrudeGeometry(shapeOf(p), { depth: 1.4, bevelEnabled: false });
          geo.translate(0, 0, 5.6);
        } else {
          geo = new THREE.ShapeGeometry(shapeOf(p));
        }
        geo.rotateX(-Math.PI / 2);
        geos.push(geo.index ? geo.toNonIndexed() : geo);
      } catch { /* degenerate hatch */ }
    }
    if (!geos.length) continue;
    const merged = mergeGeometries(geos.map((x) => { x.deleteAttribute('uv'); return x; }));
    let mat;
    if (g.kind === 'building') mat = new THREE.MeshLambertMaterial({ color: '#EADCD3' });
    else if (g.kind === 'elevated') mat = new THREE.MeshLambertMaterial({ color: g.color });
    else mat = new THREE.MeshLambertMaterial({ color: g.color, transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.position.y = g.kind === 'fill' ? (FILL_Y[g.category] ?? 0.03) : 0;
    if (g.kind !== 'building') mesh.renderOrder = -1;
    mesh.receiveShadow = true;
    mesh.castShadow = g.kind === 'elevated';
    parent.add(mesh);
  }
}

// ------------------------------------------------------------------ component geometry
// Realistic as-built materials (default look for completed work).
const std = (color, roughness = 0.9) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, side: THREE.DoubleSide });
const REAL = {
  concreteDark: std('#8E8A84'),
  concrete: std('#C9C5BD'),
  barrier: std('#D5D1C9', 0.85),
  asphalt: std('#3A3D42', 0.95),
  marking: std('#F4F3EE', 0.6),
  panel: std('#D6CFC0'),
  paver: std('#C8BFB0'),
  kerb: std('#B3AEA5'),
};
const realCache = new Map();
const realMat = (keys) => {
  const k = keys.join('|');
  if (!realCache.has(k)) realCache.set(k, keys.length === 1 ? REAL[keys[0]] : keys.map((x) => REAL[x]));
  return realCache.get(k);
};

function sweepOne(path, part) {
  // path: [[x,y,z]]; part: {off, w, top, bot, ground} → flat-shaded closed box sweep
  const n = path.length;
  const frames = path.map((p, i) => {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], ty = b[1] - a[1];
    const L = Math.hypot(tx, ty) || 1;
    tx /= L; ty /= L;
    return { p, nx: -ty, ny: tx };
  });
  const ring = frames.map(({ p, nx, ny }) => {
    const z = p[2];
    const top = z + part.top, bot = part.ground ? 0 : z + part.bot;
    const l = part.off + part.w / 2, r = part.off - part.w / 2;
    return [V(p[0] + nx * l, p[1] + ny * l, top), V(p[0] + nx * r, p[1] + ny * r, top),
      V(p[0] + nx * r, p[1] + ny * r, bot), V(p[0] + nx * l, p[1] + ny * l, bot)];
  });
  const pos = [];
  const quad = (a, b, c, d) => pos.push(...a.toArray(), ...b.toArray(), ...c.toArray(), ...a.toArray(), ...c.toArray(), ...d.toArray());
  for (let i = 0; i < n - 1; i++) {
    const A = ring[i], B = ring[i + 1];
    for (let k = 0; k < 4; k++) quad(A[k], A[(k + 1) % 4], B[(k + 1) % 4], B[k]);
  }
  const s = ring[0], e = ring[n - 1];
  quad(s[0], s[3], s[2], s[1]);
  quad(e[0], e[1], e[2], e[3]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function dashPaths(path, dash, gap) {
  // split a polyline into dash sub-paths (plan length) for broken lane markings
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const L = cum[cum.length - 1];
  const at = (s) => {
    let i = 1;
    while (i < path.length - 1 && cum[i] < s) i++;
    const t = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), a = path[i - 1], b = path[i];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
  const out = [];
  for (let s = gap / 2; s + 0.5 < L; s += dash + gap) {
    const e = Math.min(L, s + dash);
    const seg = [at(s)];
    for (let i = 1; i < path.length - 1; i++) if (cum[i] > s && cum[i] < e) seg.push(path[i]);
    seg.push(at(e));
    out.push(seg);
  }
  return out;
}

// Sweep several parts along a path; parts sharing a material are merged, then the
// material bundles are merged with groups preserved (one group per material key).
function sweepParts(path, parts) {
  const byMat = new Map();
  for (const part of parts) {
    const k = part.mat ?? 'concrete';
    if (!byMat.has(k)) byMat.set(k, []);
    for (const p of part.dash ? dashPaths(path, ...part.dash) : [path]) if (p.length >= 2) byMat.get(k).push(sweepOne(p, part));
  }
  const keys = [...byMat.keys()].filter((k) => byMat.get(k).length);
  const bundles = keys.map((k) => (byMat.get(k).length === 1 ? byMat.get(k)[0] : mergeGeometries(byMat.get(k))));
  return { geo: bundles.length === 1 ? bundles[0] : mergeGeometries(bundles, true), mats: keys };
}

// carriageway furniture on a deck / ramp top (top of asphalt at path z)
function roadTopParts(w) {
  const aw = w - 1.3, ml = aw / 2 - 0.35;
  const parts = [
    { off: 0, w: aw, top: 0, bot: -0.08, mat: 'asphalt' },
    { off: ml, w: 0.15, top: 0.025, bot: -0.02, mat: 'marking' },
    { off: -ml, w: 0.15, top: 0.025, bot: -0.02, mat: 'marking' },
    { off: 0, w: 0.15, top: 0.025, bot: -0.02, mat: 'marking', dash: [3, 6] },
  ];
  for (const s of [1, -1]) {
    parts.push({ off: s * (w / 2 - 0.3), w: 0.6, top: 0.3, bot: -0.08, mat: 'barrier' }); // barrier base
    parts.push({ off: s * (w / 2 - 0.15), w: 0.3, top: 1.05, bot: 0.3, mat: 'barrier' }); // barrier wall
  }
  return parts;
}

// closed prism between two plan polylines (at-grade road / footpath slabs)
function prismBetween(L, R, top, bot) {
  const P = (p, z) => [p[0], z, -p[1]];
  const tp = [], sp = [];
  const q = (arr, a, b, c, d) => arr.push(...a, ...b, ...c, ...a, ...c, ...d);
  const n = Math.min(L.length, R.length);
  for (let i = 0; i < n - 1; i++) {
    q(tp, P(L[i], top), P(R[i], top), P(R[i + 1], top), P(L[i + 1], top));
    q(sp, P(L[i], bot), P(L[i + 1], bot), P(R[i + 1], bot), P(R[i], bot));
    q(sp, P(L[i], top), P(L[i + 1], top), P(L[i + 1], bot), P(L[i], bot));
    q(sp, P(R[i], top), P(R[i], bot), P(R[i + 1], bot), P(R[i + 1], top));
  }
  q(sp, P(L[0], top), P(L[0], bot), P(R[0], bot), P(R[0], top));
  q(sp, P(L[n - 1], top), P(R[n - 1], top), P(R[n - 1], bot), P(L[n - 1], bot));
  const mk = (arr) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    g.computeVertexNormals();
    return g;
  };
  return [mk(tp), mk(sp)];
}

function insetLine(L, R, d) {
  return L.map((p, i) => {
    const r = R[i], w = Math.hypot(r[0] - p[0], r[1] - p[1]) || 1, t = Math.min(0.45, d / w);
    return [p[0] + (r[0] - p[0]) * t, p[1] + (r[1] - p[1]) * t];
  });
}

function buildGeometry(c) {
  const g = c.geom;
  const concrete = c.type === 'foundation' ? 'concreteDark' : 'concrete';
  switch (g.kind) {
    case 'box': {
      const h = g.z1 - g.z0;
      const geo = new THREE.BoxGeometry(g.size[0], h, g.size[1]);
      geo.translate(0, h / 2, 0);
      return { geo, pos: V(g.c[0], g.c[1], g.z0), rot: g.a, mats: [concrete] };
    }
    case 'cyl': {
      const h = Math.max(0.2, g.z1 - g.z0);
      const geo = new THREE.CylinderGeometry(g.r, g.r * 1.08, h, 24);
      geo.translate(0, h / 2, 0);
      return { geo, pos: V(g.c[0], g.c[1], g.z0), rot: g.a, mats: [concrete] };
    }
    case 'deck': {
      const w = g.width, d = g.depth;
      const structural = [
        { off: 0, w, top: -0.08, bot: -0.35, mat: 'concrete' },          // deck slab
        { off: 0, w: w * 0.62, top: -0.35, bot: -d, mat: 'concrete' },   // box girder web
      ];
      const parts = [...structural, ...roadTopParts(w)];
      return { ...sweepParts(g.path, parts), edgeGeo: sweepParts(g.path, parts.filter((p) => p.mat !== 'marking')).geo };
    }
    case 'ramp': {
      const parts = [{ off: 0, w: g.width, top: -0.08, bot: 0, ground: true, mat: 'panel' }, ...roadTopParts(g.width)];
      return { ...sweepParts(g.path, parts), edgeGeo: sweepParts(g.path, parts.filter((p) => p.mat !== 'marking')).geo };
    }
    case 'slab': {
      const sh = new THREE.Shape(g.poly.map(([x, y]) => new THREE.Vector2(x, y)));
      const geo = new THREE.ExtrudeGeometry(sh, { depth: g.depth, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, g.top - g.depth, 0);
      return { geo, mats: ['asphalt', 'concrete'] }; // ExtrudeGeometry groups: 0 = caps, 1 = sides
    }
    case 'ribbon': {
      const road = c.type === 'service_road';
      const top = road ? 0.25 : 0.45, bot = -0.05;
      const [tg, sg] = prismBetween(g.l, g.r, top, bot);
      const geos = [tg, sg];
      const mats = road ? ['asphalt', 'kerb'] : ['paver', 'kerb'];
      if (road) {
        const [m1] = prismBetween(insetLine(g.l, g.r, 0.35), insetLine(g.l, g.r, 0.5), top + 0.02, top - 0.05);
        const [m2] = prismBetween(insetLine(g.r, g.l, 0.5), insetLine(g.r, g.l, 0.35), top + 0.02, top - 0.05);
        geos.push(mergeGeometries([m1, m2]));
        mats.push('marking');
      }
      return { geo: mergeGeometries(geos, true), mats, edgeGeo: mergeGeometries([tg, sg]) };
    }
  }
  return null;
}

// state materials (shared)
const MAT = {
  ghost: new THREE.MeshBasicMaterial({ color: '#8F9AA6', transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }),
  ghostEdge: new THREE.LineBasicMaterial({ color: '#7C8794', transparent: true, opacity: 0.5 }),
  active: new THREE.MeshStandardMaterial({ color: '#FFC400', emissive: '#FFA000', emissiveIntensity: 0.35, roughness: 0.55, side: THREE.DoubleSide }),
  select: new THREE.LineBasicMaterial({ color: '#111418', depthTest: false, transparent: true }),
  done: {},
};
const doneMat = (cat) => (MAT.done[cat] ??= new THREE.MeshStandardMaterial({
  color: CAT[cat]?.color ?? '#999999', roughness: 0.78, metalness: 0.04, side: THREE.DoubleSide,
  polygonOffset: cat === 'service_road' || cat === 'footpath_drain', polygonOffsetFactor: -2,
}));
let drawingColours = false; // Display → "Drawing-layer colours"
const completedMat = (o) => (drawingColours ? doneMat(o.comp.category) : o.real);

// ---- real 3D model materials (colours follow project1's twin)
const flat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.88, metalness: 0, flatShading: true, side: THREE.DoubleSide, ...o });
const off = (f) => ({ polygonOffset: true, polygonOffsetFactor: f, polygonOffsetUnits: f });
const MAT3D = {
  pier: flat('#9E998F'), concrete: flat('#CFC7B8', { roughness: 0.85 }), deck_top: flat('#2C2F33', { roughness: 0.9 }),
  parapet: flat('#E9E6DF', { roughness: 0.7 }), marking: flat('#F4F4F0', { roughness: 0.6, ...off(-4) }),
  road: flat('#3C3F44', { roughness: 0.92, ...off(-1) }), paver: flat('#B9A38F', { roughness: 0.95, ...off(-2) }),
  foot: flat('#BDB5A6', { roughness: 0.95 }), median: flat('#6F9A52', { roughness: 1 }), park: flat('#8FBF72', { roughness: 1 }),
  rail: flat('#8D8478', { roughness: 1 }), kerb: flat('#B3AEA5'), old_top: flat('#3C3F44', { roughness: 0.92 }),
  old_concrete: flat('#B3ADA2', { roughness: 0.9 }), wall: flat('#ECE6DA', { roughness: 0.85 }), roof: flat('#D8D2C6', { roughness: 0.85 }),
  concrete_dark: flat('#9E998F'), glass: flat('#9FC4D8', { roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.6 }),
};
// [ROADS] drawing-based at-grade roads (pipeline/roads2d.py) — DECK may reuse these names
Object.assign(MAT3D, {
  road_asphalt_existing: MAT3D.road_asphalt_existing ?? flat('#5A5D62', { roughness: 0.95, ...off(-1) }),
  road_asphalt_new: MAT3D.road_asphalt_new ?? flat('#8E9196', { roughness: 0.85, ...off(-1) }),
  mark_white: MAT3D.mark_white ?? flat('#F7F7F4', { roughness: 0.5, ...off(-4) }),
  mark_yellow: MAT3D.mark_yellow ?? flat('#F2C230', { roughness: 0.5, ...off(-4) }),
  zebra: MAT3D.zebra ?? flat('#F4F4F0', { roughness: 0.55, ...off(-5) }),
  footpath_paver: MAT3D.footpath_paver ?? flat('#C2B29E', { roughness: 0.95 }),
  median_green: MAT3D.median_green ?? flat('#6E9B4E', { roughness: 1 }),
});
// ---- existing road (before construction) vs new surface (completed at-grade works)
// Ground materials are clones of MAT3D that honour the excavation stencil (pits cut through the road).
const cutGround = (m) => Object.assign(m, { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc,
  stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp });
const GMAT = Object.fromEntries(Object.entries(MAT3D).map(([k, m]) => [k, cutGround(m.clone())]));
GMAT.road.color.set('#45484D');      // existing (weathered) asphalt
GMAT.marking.color.set('#E2E0D8');   // existing markings, slightly faded
const NEW3D = {                      // freshly laid surface for completed at-grade works
  road: flat('#24262A', { roughness: 0.8, ...off(-1) }), marking: flat('#FFFFFF', { roughness: 0.45, ...off(-4) }),
  kerb: flat('#D3CEC4'), foot: flat('#C9C0B0', { roughness: 0.9 }), paver: flat('#C4A88C', { roughness: 0.9, ...off(-2) }),
  median: flat('#5F9A43', { roughness: 1 }), rail: flat('#9A9184', { roughness: 0.9 }),
};
for (const m of Object.values(NEW3D)) cutGround(m);
const PROC_BASE = { asphalt: 'road', kerb: 'kerb', paver: 'foot', marking: 'marking' }; // procedural ribbon keys → ground mats
const unassignedMat = new THREE.MeshStandardMaterial({ color: '#C9C2B4', roughness: 0.9, flatShading: true, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide });

// merge mesh3d chunks into one indexed geometry, one draw group per chunk (material = MAT3D[chunk.mat])
function chunkGeometry(chunks) {
  let nv = 0, ni = 0;
  for (const c of chunks) { nv += c.v[1]; ni += c.i[1]; }
  const pos = new Float32Array(nv * 3), idx = new Uint32Array(ni);
  const geo = new THREE.BufferGeometry();
  let vo = 0, io = 0;
  for (const c of chunks) {
    pos.set(mesh3d.V.subarray(c.v[0] * 3, (c.v[0] + c.v[1]) * 3), vo * 3);
    const src = mesh3d.I.subarray(c.i[0], c.i[0] + c.i[1]);
    for (let k = 0; k < src.length; k++) idx[io + k] = src[k] + vo;
    geo.addGroup(io, c.i[1], geo.groups.length);
    vo += c.v[1];
    io += c.i[1];
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals(); // only used for shadow normal bias; shading is flat
  geo.computeBoundingSphere();
  return geo;
}
const realChunks = new Map(); // component id -> chunks
const ctxChunks = new Map(); // context layer -> chunks
const underChunks = new Map(); // [ROADS] at-grade component id -> existing-road chunks lying under it
const ROADS2D = !!mesh3d?.chunks?.some((c) => c.layer === 'ROADS2D');
for (const c of mesh3d?.chunks ?? []) {
  if (c.under) {
    if (!underChunks.has(c.under)) underChunks.set(c.under, []);
    underChunks.get(c.under).push(c);
    continue;
  }
  const m = c.id ? realChunks : ctxChunks;
  const k = c.id ?? c.ctx;
  if (!m.has(k)) m.set(k, []);
  m.get(k).push(c);
}
function buildReal(c) {
  const chunks = realChunks.get(c.id);
  if (!chunks) return null;
  const geo = chunkGeometry(chunks);
  const mats = chunks.map((k) => MAT3D[k.mat] ?? MAT3D.concrete);
  let pos = null;
  if (GROW.has(c.type)) { // grow from its own base when in progress
    geo.computeBoundingBox();
    const y0 = geo.boundingBox.min.y;
    geo.translate(0, -y0, 0);
    pos = new THREE.Vector3(0, y0, 0);
  }
  // ghost outline: structural faces only (no markings); at-grade uses the drawing ribbon outline
  let edgeGeo;
  if (c.group === 'at_grade') edgeGeo = buildGeometry(c)?.edgeGeo;
  else {
    const st = chunks.filter((k) => k.layer !== 'PROPOSED_FINISHING');
    edgeGeo = st.length && st.length < chunks.length ? chunkGeometry(st) : geo;
    if (pos && edgeGeo !== geo) edgeGeo.translate(0, -pos.y, 0);
  }
  return { geo, mats, matKeys: chunks.map((k) => k.mat), pos, edgeGeo, real3d: true };
}

// ------------------------------------------------------------------ existing road + work zones (ground layer)
// The existing road is always drawn: GROUND_ROADS context + the ground faces under every tracked at-grade
// component (shared geometry, existing materials). Tracked at-grade meshes only appear once completed
// (fresh surface on top); in progress they show a barricaded work zone over the existing road.
const existingRoad = new THREE.Group();
existingRoad.name = 'existing-road';
scene.add(existingRoad);
const workZones = new THREE.Group();
workZones.name = 'work-zones';
scene.add(workZones);
const ZONE_Y = 0.34; // above the tallest existing ground feature (medians, 0.3 m)

const stripeTex = (() => {
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = '#F4F4F0'; g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#FFC400'; g.fillRect(0, 8, 128, 30);
  g.fillStyle = '#1B1F24';
  for (let x = -64; x < 160; x += 32) { g.beginPath(); g.moveTo(x, 38); g.lineTo(x + 16, 38); g.lineTo(x + 32, 8); g.lineTo(x + 16, 8); g.fill(); }
  g.fillStyle = '#2F3740'; g.fillRect(0, 0, 128, 4); g.fillRect(0, 60, 128, 4); // top rail / foot
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
})();
const ZMAT = {
  surface: cutGround(new THREE.MeshBasicMaterial({ color: '#FFC400', transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 })),
  barricade: new THREE.MeshStandardMaterial({ map: stripeTex, roughness: 0.7, side: THREE.DoubleSide }),
  plan: new THREE.LineDashedMaterial({ color: '#F2F5F8', dashSize: 1.6, gapSize: 1.1, transparent: true, opacity: 0.75 }),
  mask: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false, stencilWrite: true, stencilRef: 1,
    stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp }),
  earth: new THREE.MeshStandardMaterial({ color: '#7A5E45', roughness: 1, side: THREE.BackSide }),
};
const UP = new THREE.Vector3(0, 1, 0);

// vertical striped barricade along a plan polyline ([[x,y]...] drawing coords)
function barricadeGeo(pts, closed = true, h = 1.1) {
  const P = pts.map((p) => [p[0], -p[1]]);
  if (closed) P.push(P[0]);
  const pos = [], uv = [], idx = [];
  let s = 0;
  P.forEach((p, i) => {
    if (i) s += Math.hypot(p[0] - P[i - 1][0], p[1] - P[i - 1][1]);
    pos.push(p[0], 0.02, p[1], p[0], h, p[1]);
    uv.push(s / 2.5, 0, s / 2.5, 1);
    if (i) { const a = 2 * (i - 1); idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
// ribbon (at-grade component) outline + work zone
const ribbonLoop = (g) => [...g.l.map((p) => [p[0], p[1]]), ...g.r.slice().reverse().map((p) => [p[0], p[1]])];
function planOutline(c) {
  const pos = [];
  for (const loop of zoneRings(c) ?? [ribbonLoop(c.geom)]) {
    loop.forEach((p, i) => { const q = loop[(i + 1) % loop.length]; pos.push(p[0], ZONE_Y, -p[1], q[0], ZONE_Y, -q[1]); });
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const line = new THREE.LineSegments(geo, ZMAT.plan);
  line.computeLineDistances();
  line.raycast = () => {};
  return line;
}
// [ROADS] footprint rings of the component's new road (roads2d.json) — fall back to the semantic ribbon
const zoneRings = (c) => roads2d?.zones?.[c.id]?.length ? roads2d.zones[c.id] : null;
function ribbonZone(c) {
  const g = c.geom;
  const z = new THREE.Group();
  z.name = 'zone:' + c.id;
  const rings = zoneRings(c);
  if (rings) {
    for (const ring of rings) {
      const sh = new THREE.Shape(ring.map((p) => new THREE.Vector2(p[0], p[1])));
      const top = new THREE.ShapeGeometry(sh).rotateX(-Math.PI / 2).translate(0, ZONE_Y, 0);
      const surf = new THREE.Mesh(top, ZMAT.surface);
      surf.renderOrder = 2;
      const bar = new THREE.Mesh(barricadeGeo(ring), ZMAT.barricade);
      bar.castShadow = true;
      bar.receiveShadow = true;
      z.add(surf, bar);
    }
    z.visible = false;
    workZones.add(z);
    return z;
  }
  const [top] = prismBetween(g.l, g.r, ZONE_Y, ZONE_Y - 0.01);
  const surf = new THREE.Mesh(top, ZMAT.surface);
  surf.renderOrder = 2;
  const bar = new THREE.Mesh(barricadeGeo(ribbonLoop(g)), ZMAT.barricade);
  bar.castShadow = true;
  bar.receiveShadow = true;
  z.add(surf, bar);
  z.visible = false;
  workZones.add(z);
  return z;
}
// pier sites: barricaded median work zone around each pier while its foundation / pier / cap are being built,
// with an excavation pit (stencil cut through the existing road) while the foundation is in progress
const pierSites = new Map(); // `${structure}/${pier}` -> {ids, f, zone, pit}
for (const c of model.components) {
  if (!c.pier || !['foundation', 'pier', 'pier_cap', 'abutment'].includes(c.type)) continue;
  const k = `${c.structure}/${c.pier}`;
  if (!pierSites.has(k)) pierSites.set(k, { key: k, ids: [], f: null, p: null });
  const s = pierSites.get(k);
  s.ids.push(c.id);
  if (c.type === 'foundation') s.f = c;
  else if (c.type === 'pier' || c.type === 'abutment') s.p = c;
}
function pierZone(s) {
  const fg = s.f?.geom, pg = s.p?.geom;
  const c = fg?.c ?? pg?.c;
  if (!c) return null;
  const a = fg?.a ?? pg?.a ?? 0;
  const [fw, fd] = fg?.size ?? [6, 6];
  const m = 2.6, w = fw + 2 * m, d = fd + 2 * m;
  const corner = (x, z) => new THREE.Vector3(x, 0, z).applyAxisAngle(UP, a).add(V(c[0], c[1], 0));
  const loop = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([x, z]) => { const p = corner(x, z); return [p.x, -p.z]; });
  const zone = new THREE.Group();
  zone.name = 'zone:' + s.key;
  const surf = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), ZMAT.surface);
  surf.position.copy(V(c[0], c[1], ZONE_Y));
  surf.rotation.y = a;
  surf.renderOrder = 2;
  const bar = new THREE.Mesh(barricadeGeo(loop), ZMAT.barricade);
  bar.castShadow = true;
  zone.add(surf, bar);
  // excavation pit
  const pw = fw + 0.8, pd = fd + 0.8, py = ZONE_Y + 0.02, depth = 2.4;
  const pit = new THREE.Group();
  pit.position.copy(V(c[0], c[1], 0));
  pit.rotation.y = a;
  const mask = new THREE.Mesh(new THREE.PlaneGeometry(pw, pd).rotateX(-Math.PI / 2), ZMAT.mask);
  mask.position.y = py;
  mask.renderOrder = -100;
  mask.raycast = () => {};
  const hole = new THREE.Mesh(new THREE.BoxGeometry(pw, depth, pd).translate(0, py - depth / 2, 0), ZMAT.earth);
  hole.receiveShadow = true;
  hole.raycast = () => {};
  pit.add(mask, hole);
  pit.visible = false;
  zone.add(pit);
  zone.visible = false;
  workZones.add(zone);
  return { zone, pit };
}
for (const s of pierSites.values()) Object.assign(s, pierZone(s) ?? {});

const MAT_NONE = new THREE.MeshBasicMaterial({ visible: false }); // pickable but not drawn (existing road shows instead)
const compRoot = new THREE.Group();
scene.add(compRoot);
const objs = new Map(); // id -> {mesh, edges, comp, real}
const pickables = [];
let nReal = 0;
for (const c of model.components) {
  const realB = buildReal(c);
  // with the real model, a procedural pier/cap whose top is < 4 m would sit on the road
  // under a ramp touchdown (no clearance) — the 3D model has no such support, so don't draw one
  if (!realB && mesh3d && (c.type === 'pier' || c.type === 'pier_cap') && (c.deck_level ?? 99) - 1.8 < 4.0) continue;
  const built = realB ?? buildGeometry(c);
  if (!built) continue;
  if (realB) nReal++;
  const mesh = new THREE.Mesh(built.geo, MAT.ghost);
  if (built.pos) mesh.position.copy(built.pos);
  if (built.rot) mesh.rotation.y = built.rot;
  mesh.userData.id = c.id;
  mesh.receiveShadow = true;
  if (c.group === 'at_grade') {
    // existing road under this component (same faces, existing materials), new surface on completion
    const keys = built.real3d ? built.matKeys : built.mats.map((k) => PROC_BASE[k] ?? 'road');
    let base;
    if (ROADS2D) { // [ROADS] existing road (survey drawing) under this component; empty group if none
      const uc = underChunks.get(c.id);
      base = uc ? new THREE.Mesh(chunkGeometry(uc), uc.map((k) => GMAT[k.mat] ?? GMAT.road)) : new THREE.Group();
    } else base = new THREE.Mesh(built.geo, keys.map((k) => GMAT[k] ?? GMAT.road));
    base.receiveShadow = true;
    base.raycast = () => {};
    existingRoad.add(base);
    const edges = c.geom.kind === 'ribbon' ? planOutline(c) : new THREE.LineSegments(new THREE.EdgesGeometry(built.edgeGeo ?? built.geo, 25), ZMAT.plan);
    mesh.add(edges);
    mesh.material = MAT_NONE;
    compRoot.add(mesh);
    const real = built.real3d ? keys.map((k) => NEW3D[k] ?? GMAT[k] ?? GMAT.road) : realMat(built.mats);
    objs.set(c.id, { mesh, edges, base, zone: null, comp: c, real, real3d: !!built.real3d, status: null, progress: -1 });
    pickables.push(mesh);
    continue;
  }
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(built.edgeGeo ?? built.geo, 25), MAT.ghostEdge);
  edges.raycast = () => {};
  mesh.add(edges);
  compRoot.add(mesh);
  objs.set(c.id, { mesh, edges, comp: c, real: built.real3d ? built.mats : realMat(built.mats), real3d: !!built.real3d, status: null, progress: -1 });
  pickables.push(mesh);
}

// ---- untracked 3D context: existing flyover, skywalk, buildings, ground roads, unassigned proposed
const CTX3D = {
  existing: { label: 'Existing structures', layers: ['EXISTING_FLYOVER', 'SKYWALK'], cast: true },
  buildings: { label: 'Buildings', layers: ['BUILDINGS'], cast: true },
  ground: { label: 'Ground & roads', layers: ['GROUND_ROADS'], cast: false },
  existingCtx: { label: 'Existing road (untracked)', layers: ['EXISTING_ROAD'], cast: false },
  proposedRoad: { label: 'Proposed at-grade road (untracked)', layers: ['PROPOSED_ROAD'], cast: false },
  unassigned: { label: 'Proposed · untracked', layers: ['PROPOSED_UNASSIGNED'], cast: false },
};
const ctx3d = {};
for (const [k, d] of Object.entries(CTX3D)) {
  const chunks = d.layers.flatMap((l) => ctxChunks.get(l) ?? []);
  if (!chunks.length) continue;
  const g = new THREE.Group();
  g.name = '3d:' + k;
  const geo = chunkGeometry(chunks);
  const GROUNDISH = k === 'ground' || k === 'existingCtx' || k === 'proposedRoad';
  const lib = GROUNDISH ? GMAT : MAT3D;
  const mesh = new THREE.Mesh(geo, k === 'unassigned' ? unassignedMat : chunks.map((c) => lib[c.mat] ?? lib.concrete));
  mesh.castShadow = d.cast;
  mesh.receiveShadow = true;
  g.add(mesh);
  (k === 'ground' || k === 'existingCtx' ? existingRoad : scene).add(g);
  ctx3d[k] = g;
}
cutGround(ground.material);
if (mesh3d) {
  // the real model replaces the extruded 2D context; drawing layers stay available as toggles
  for (const g of ctxGroups.values()) g.visible = false;
  ground.material.color.set('#D9D5CB');
}
// survey underlay: existing carriageway polygons from the 2D survey (Plan atgrade) as an asphalt base just below
// the 3D ground faces, so stretches the 3D ground model lacks still read as a continuous existing road
// [ROADS] not needed when the drawing-based roads (roads2d) are present — they are the exact survey carriageway
if (!ROADS2D) {
  const geos = [];
  for (const g of context.groups) {
    if (g.category !== 'existing_road' || g.kind !== 'fill') continue;
    for (const p of g.polys) {
      if (p.outer.length < 6) continue;
      try { const geo = new THREE.ShapeGeometry(shapeOf(p)).rotateX(-Math.PI / 2); geo.deleteAttribute('uv'); geos.push(geo.index ? geo.toNonIndexed() : geo); } catch { /* degenerate */ }
    }
  }
  if (geos.length) {
    const mat = cutGround(GMAT.road.clone());
    Object.assign(mat, { polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 3 });
    mat.color.set('#4A4D52');
    const under = new THREE.Mesh(mergeGeometries(geos), mat);
    under.position.y = -0.03;
    under.receiveShadow = true;
    under.name = 'survey-underlay';
    existingRoad.add(under);
  }
}

// ---- road-surface sampler (asphalt triangles of the 3D ground) → is a plan point on the carriageway?
const roadAt = (() => {
  const CELL = 12, grid = new Map(), tris = [];
  const chunks = [...(ctxChunks.get('GROUND_ROADS') ?? []), ...(ctxChunks.get('EXISTING_ROAD') ?? [])];
  for (const cs of underChunks.values()) chunks.push(...cs);
  if (!ROADS2D) for (const [id, cs] of realChunks) if (id.startsWith('AG/')) chunks.push(...cs);
  for (const ch of chunks) {
    if (ch.mat !== 'road' && ch.mat !== 'road_asphalt_existing') continue;
    for (let k = ch.i[0]; k < ch.i[0] + ch.i[1]; k += 3) {
      const t = [0, 1, 2].map((j) => (ch.v[0] + mesh3d.I[k + j]) * 3);
      const ys = t.map((o) => mesh3d.V[o + 1]);
      if (Math.max(...ys) > 0.2) continue; // flat carriageway only
      const n = tris.length;
      tris.push(t.map((o) => [mesh3d.V[o], mesh3d.V[o + 2], mesh3d.V[o + 1]]));
      const xs = tris[n].map((p) => p[0]), zs = tris[n].map((p) => p[1]);
      for (let ix = Math.floor(Math.min(...xs) / CELL); ix <= Math.floor(Math.max(...xs) / CELL); ix++)
        for (let iz = Math.floor(Math.min(...zs) / CELL); iz <= Math.floor(Math.max(...zs) / CELL); iz++) {
          const key = ix * 100003 + iz;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(n);
        }
    }
  }
  return (x, z) => { // world x/z → road-surface y, or null
    for (const n of grid.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? []) {
      const [a, b, c] = tris[n];
      const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (z - c[1])) / d;
      const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (z - c[1])) / d;
      if (u >= -1e-3 && v >= -1e-3 && u + v <= 1.001) return u * a[2] + v * b[2] + (1 - u - v) * c[2];
    }
    return null;
  };
})();
// per arm side: inner edge of the service-road ribbons (= outer edge of the main carriageway) + inward unit normal
function armEdges() {
  const out = [];
  for (const st of model.structures) {
    if (st.kind !== 'at_grade_arm') continue;
    for (const side of ['L', 'R']) {
      const segs = model.components.filter((c) => c.structure === st.id && c.type === 'service_road' && c.geom.kind === 'ribbon' && c.id.includes(`/SR-${side}-`))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const pts = [];
      for (const c of segs) c.geom.l.forEach((p, i) => {
        const r = c.geom.r[i] ?? c.geom.r[c.geom.r.length - 1];
        const L = Math.hypot(p[0] - r[0], p[1] - r[1]) || 1;
        const q = { p: [p[0], p[1]], n: [(p[0] - r[0]) / L, (p[1] - r[1]) / L], w: L };
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(last.p[0] - q.p[0], last.p[1] - q.p[1]) > 0.5) pts.push(q);
      });
      if (pts.length >= 2) out.push({ arm: st.id, side, pts });
    }
  }
  return out;
}
const ARM_EDGES = mesh3d ? armEdges() : [];
const offsetPath = (e, d, z = 0) => e.pts.map((q) => [q.p[0] + q.n[0] * d, q.p[1] + q.n[1] * d, z]);
// dashed lane line 3.5 m inside each carriageway edge, only where the 3D ground actually has asphalt
// [ROADS] roads2d already carries exact lane markings computed from the drawing
if (ARM_EDGES.length && !ROADS2D) {
  const pos = [];
  for (const e of ARM_EDGES) {
    for (const d of dashPaths(offsetPath(e, 3.5), 3, 5)) {
      const a = d[0], b = d[d.length - 1];
      const ya = roadAt(a[0], -a[1]), yb = roadAt(b[0], -b[1]);
      if (ya == null || yb == null) continue;
      let tx = b[0] - a[0], ty = b[1] - a[1];
      const L = Math.hypot(tx, ty) || 1;
      const nx = (-ty / L) * 0.075, ny = (tx / L) * 0.075;
      const P = (p, s, y) => [p[0] + nx * s, y + 0.012, -(p[1] + ny * s)];
      const A1 = P(a, 1, ya), A2 = P(a, -1, ya), B1 = P(b, 1, yb), B2 = P(b, -1, yb);
      pos.push(...A1, ...A2, ...B2, ...A1, ...B2, ...B1);
    }
  }
  if (pos.length) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const lanes = new THREE.Mesh(geo, GMAT.marking);
    lanes.name = 'existing-lane-markings';
    lanes.receiveShadow = true;
    existingRoad.add(lanes);
  }
}

// optional 2D drawing overlay from the 3D DXF (2D_* layers)
const OVERLAY_COL = { '2D_ROAD_EDGE': '#4A4F57', '2D_FOOTPATH_ROW': '#1E88E5', '2D_PROPOSED': '#E53935', '2D_BUILDING': '#8D6E63',
  '2D_METRO_FLYOVER': '#8E24AA', '2D_ALIGNMENT': '#F9A825', '2D_CHAINAGE': '#F9A825' };
const overlay2d = new THREE.Group();
overlay2d.visible = false;
for (const [layer, lines] of Object.entries(mesh3d?.overlay?.lines ?? {})) {
  const pos = [];
  for (const l of lines) for (let i = 0; i + 3 < l.length; i += 2) pos.push(l[i], 0.4, -l[i + 1], l[i + 2], 0.4, -l[i + 3]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  overlay2d.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: OVERLAY_COL[layer] ?? '#333', depthTest: false, transparent: true, opacity: 0.9 })));
}
overlay2d.renderOrder = 5;
scene.add(overlay2d);

// labels
const labelObjs = [];
for (const l of model.labels) {
  const div = document.createElement('div');
  div.className = 'label3d' + (l.kind === 'arm' ? ' arm' : '');
  div.textContent = l.text;
  div.title = l.sub;
  div.addEventListener('click', () => focusStructure(l.ref));
  const o = new CSS2DObject(div);
  o.position.copy(V(l.x, l.y, l.z));
  scene.add(o);
  labelObjs.push(o);
}

// optional GLB overlays from the pipeline (--glb)
for (const a of manifest.assets ?? []) {
  new GLTFLoader().load(a.file, (gltf) => {
    gltf.scene.position.set(...a.offset);
    gltf.scene.visible = a.visible;
    gltf.scene.name = 'glb:' + a.id;
    scene.add(gltf.scene);
    ctxGroups.set('glb:' + a.id, gltf.scene);
    buildContextToggles();
  });
}

// ------------------------------------------------------------------ camera helpers
const box = new THREE.Box3();
// distance along `dir` (unit, target→camera) at which every corner of `b` fits in the view
function fitDistance(b, dir, margin = 1.08) {
  const c = b.getCenter(new THREE.Vector3());
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();
  const tV = Math.tan((camera.fov * Math.PI) / 360), tH = tV * camera.aspect;
  const q = new THREE.Vector3();
  let d = 0;
  for (let i = 0; i < 8; i++) {
    q.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).sub(c);
    const z = q.dot(dir);
    d = Math.max(d, z + Math.abs(q.dot(right)) / tH, z + Math.abs(q.dot(up)) / tV);
  }
  return d * margin;
}
const obliqueDir = (h, el) => new THREE.Vector3(h.x * Math.cos(el), Math.sin(el), h.z * Math.cos(el));
function focusBox(b) {
  // oblique ~38° view keeping the current compass heading (south-west if looking straight down)
  const bb = b.clone();
  const c = bb.getCenter(new THREE.Vector3());
  const sz = bb.getSize(new THREE.Vector3());
  const m = 50; // minimum footprint so single components keep some context
  bb.expandByVector(new THREE.Vector3(Math.max(0, (m - sz.x) / 2), 0, Math.max(0, (m - sz.z) / 2)));
  const h = camera.position.clone().sub(controls.target);
  h.y = 0;
  if (h.lengthSq() < 1) h.set(-1, 0, 1);
  h.normalize();
  const dir = obliqueDir(h, 0.66);
  animateCam(c, c.clone().addScaledVector(dir, Math.max(60, fitDistance(bb, dir, 1.12))));
}
let camAnim = null;
function animateCam(target, pos) {
  camAnim = { t0: performance.now(), ft: controls.target.clone(), fp: camera.position.clone(), tt: target, tp: pos };
}
function focusStructure(sid) {
  box.makeEmpty();
  for (const o of objs.values()) if (o.comp.structure === sid) box.expandByObject(o.mesh);
  if (!box.isEmpty()) focusBox(box);
}
function fitAll(animate) {
  // oblique 3D overview from the south-west, ~32° elevation, framed on the actual
  // component footprints (not the bounding-box corners, which are mostly empty for a V-shaped corridor)
  const dir = obliqueDir(new THREE.Vector3(-Math.SQRT1_2, 0, Math.SQRT1_2), 0.56);
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();
  const pts = [];
  const b = new THREE.Box3();
  for (const o of objs.values()) {
    b.setFromObject(o.mesh);
    pts.push(b.min.clone(), b.max.clone());
  }
  // centre the target on the projected extent
  let r0 = Infinity, r1 = -Infinity, u0 = Infinity, u1 = -Infinity;
  for (const p of pts) {
    const r = p.dot(right), u = p.dot(up);
    r0 = Math.min(r0, r); r1 = Math.max(r1, r); u0 = Math.min(u0, u); u1 = Math.max(u1, u);
  }
  const c = new THREE.Vector3();
  for (const p of pts) c.add(p);
  c.divideScalar(pts.length).setY(0);
  c.addScaledVector(right, (r0 + r1) / 2 - c.dot(right));
  // move along the ground-forward axis so the vertical (screen-up) extent is centred too
  const fwd = new THREE.Vector3(dir.x, 0, dir.z).normalize();
  c.addScaledVector(fwd, ((u0 + u1) / 2 - c.dot(up)) / fwd.dot(up));
  const tV = Math.tan((camera.fov * Math.PI) / 360), tH = tV * camera.aspect;
  let d = 0;
  for (const p of pts) {
    const q = p.clone().sub(c);
    const z = q.dot(dir);
    d = Math.max(d, z + Math.abs(q.dot(right)) / tH, z + Math.abs(q.dot(up)) / tV);
  }
  const pos = c.clone().addScaledVector(dir, d * 1.06);
  if (animate) animateCam(c, pos);
  else { controls.target.copy(c); camera.position.copy(pos); }
}
fitAll(false);
// deep link: #view=JN|PM|PDM|PL|<component id>
const hashView = new URLSearchParams(location.hash.slice(1)).get('view');
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.view === 'overview') {
    fitAll(true);
  } else focusStructure(b.dataset.view);
}));

// ------------------------------------------------------------------ state → visuals
let current = null;
let selected = null;
let selEdges = null;
const filters = { flyover: true, at_grade: true, ghost: true };

function applyState(state) {
  current = state;
  for (const [id, o] of objs) {
    const s = state.components[id] ?? { progress: 0, status: 'not_started' };
    const status = s.status ?? statusOf(s.progress);
    if (status !== o.status || s.progress !== o.progress) {
      o.status = status;
      o.progress = s.progress;
      if (o.base) { // at-grade: existing road → work zone on top → new surface
        o.mesh.material = status === 'completed' ? completedMat(o) : MAT_NONE;
        o.edges.visible = status === 'not_started';
        if (status === 'in_progress' && !o.zone) o.zone = ribbonZone(o.comp);
        if (o.zone) o.zone.userData.on = status === 'in_progress';
      } else {
        o.mesh.material = status === 'completed' ? completedMat(o) : status === 'in_progress' ? MAT.active : MAT.ghost;
        o.mesh.castShadow = status !== 'not_started';
        o.edges.visible = status === 'not_started';
        if (GROW.has(o.comp.type)) o.mesh.scale.y = status === 'in_progress' ? Math.max(0.12, s.progress / 100) : 1;
      }
    }
    applyVisibility(o);
  }
  // pier sites: barricade from the first works until the cap (or abutment) is complete; pit while the foundation is dug/cast
  for (const ps of pierSites.values()) {
    if (!ps.zone) continue;
    const st = ps.ids.map((id) => { const x = state.components[id]; return x ? (x.status ?? statusOf(x.progress)) : 'not_started'; });
    const anyActive = st.includes('in_progress');
    const started = st.some((x) => x !== 'not_started'), finished = st.every((x) => x === 'completed');
    const top = ps.ids.find((id) => /\/(C|A)$/.test(id));
    const topDone = top && (state.components[top]?.status ?? statusOf(state.components[top]?.progress ?? 0)) === 'completed';
    ps.zone.userData.on = anyActive || (started && !finished && !topDone);
    const fs = ps.f ? state.components[ps.f.id] : null;
    ps.pit.visible = !!fs && (fs.status ?? statusOf(fs.progress)) === 'in_progress';
  }
  // [ROADS] untracked proposed at-grade road replaces the untracked existing road once every at-grade item is done
  if (ctx3d.proposedRoad) {
    const ag = [...objs.values()].filter((o) => o.comp.group === 'at_grade');
    const done = ag.length > 0 && ag.every((o) => o.status === 'completed');
    ctx3d.proposedRoad.visible = done && filters.at_grade && compRoot.visible;
    if (ctx3d.existingCtx) ctx3d.existingCtx.visible = !ctx3d.proposedRoad.visible;
  }
  syncZones();
  applyModules(state);
  renderAnalytics(state);
  if (selected) renderInspector(selected);
  if ($('#drawer').dataset.kind === 'json' && !$('#drawer').hidden) showJson();
}

function applyVisibility(o) {
  const groupOn = o.comp.group === 'flyover' ? filters.flyover : filters.at_grade;
  o.mesh.visible = groupOn && (filters.ghost || o.status !== 'not_started') && !o.simHidden;
  // the existing road stays under an at-grade component until its new surface is actually shown
  if (o.base) o.base.visible = o.status !== 'completed' || !o.mesh.visible || !compRoot.visible;
}

function weightedSummary(state, pred) {
  let t = 0, d = 0;
  for (const c of model.components) {
    if (!pred(c)) continue;
    t += c.weight;
    d += c.weight * ((state.components[c.id]?.progress ?? 0) / 100);
  }
  return t ? (100 * d) / t : 0;
}

function renderAnalytics(state) {
  const sum = state.summary ?? {
    overall: weightedSummary(state, () => true),
    flyover: weightedSummary(state, (c) => c.group === 'flyover'),
    at_grade: weightedSummary(state, (c) => c.group === 'at_grade'),
  };
  const plan = state.planned_summary;
  const pct = (v) => `${v.toFixed(1)}%`;
  $('#kpi-overall').textContent = pct(sum.overall);
  $('#kpi-fly').textContent = pct(sum.flyover);
  $('#kpi-ag').textContent = pct(sum.at_grade);
  $('#bar-overall').style.width = sum.overall + '%';
  $('#bar-fly').style.width = sum.flyover + '%';
  $('#bar-ag').style.width = sum.at_grade + '%';
  for (const [k, id] of [['overall', 'bar-overall-plan'], ['flyover', 'bar-fly-plan'], ['at_grade', 'bar-ag-plan']]) {
    const el = document.getElementById(id);
    el.style.display = plan ? 'block' : 'none';
    if (plan) { el.style.left = `calc(${plan[k]}% - 1px)`; el.title = `Planned ${plan[k].toFixed(1)}%`; }
  }
  $('#kpi-asof').textContent = `as of ${fmtDate(state.as_of)}`;
  const v = $('#kpi-var');
  if (plan) {
    const d = sum.overall - plan.overall;
    v.className = 'var ' + (d >= -0.05 ? 'ahead' : 'behind');
    v.textContent = `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} pts vs plan (${plan.overall.toFixed(1)}%)`;
  } else {
    v.className = 'var';
    v.textContent = state.source === 'camera_cv' ? 'Live camera observation' : '';
  }
  // counts
  const cnt = { flyover: { completed: 0, in_progress: 0, not_started: 0 }, at_grade: { completed: 0, in_progress: 0, not_started: 0 } };
  for (const o of objs.values()) cnt[o.comp.group][o.status ?? 'not_started']++;
  const tot = (k) => cnt.flyover[k] + cnt.at_grade[k];
  $('#status-grid').innerHTML = ['completed', 'in_progress', 'not_started'].map((k) => `
    <div class="st"><div class="n">${tot(k)}</div><div class="l"><span class="sw-state ${k}"></span>${STATE_LABEL[k]}</div></div>`).join('');
  $('#kpi-fly-sub').textContent = `${cnt.flyover.completed}/${cnt.flyover.completed + cnt.flyover.in_progress + cnt.flyover.not_started} items done`;
  $('#kpi-ag-sub').textContent = `${cnt.at_grade.completed}/${cnt.at_grade.completed + cnt.at_grade.in_progress + cnt.at_grade.not_started} items done`;
  // per-structure
  const rows = (grp) => model.structures.filter((s) => s.group === grp).map((s) => {
    const p = weightedSummary(state, (c) => c.structure === s.id);
    return `<div class="srow" data-sid="${s.id}" title="${esc(s.name)}"><div class="nm">${esc(s.name)}</div><div class="pc">${p.toFixed(0)}%</div><div class="bar"><i style="width:${p}%"></i></div></div>`;
  }).join('');
  $('#struct-list').innerHTML = `<div class="sgroup">Flyover</div>${rows('flyover')}<div class="sgroup">At-grade arms</div>${rows('at_grade')}`;
  $('#struct-list').querySelectorAll('.srow').forEach((r) => r.addEventListener('click', () => focusStructure(r.dataset.sid)));
}

// ------------------------------------------------------------------ inspector
function select(id) {
  if (selEdges) { selEdges.parent?.remove(selEdges); selEdges.geometry.dispose(); selEdges = null; }
  selected = id;
  const o = objs.get(id);
  if (!o) { renderInspector(null); return; }
  selEdges = new THREE.LineSegments(new THREE.EdgesGeometry(o.mesh.geometry, 25), MAT.select);
  selEdges.renderOrder = 10;
  selEdges.raycast = () => {};
  o.mesh.add(selEdges);
  renderInspector(id);
}

function connChip(id) {
  if (compById.has(id)) return `<button data-goto="${esc(id)}">${esc(compById.get(id).name)}</button>`;
  if (id.startsWith('STRUCT:')) { const s = structById.get(id.slice(7)); return `<button data-focus="${esc(id.slice(7))}">Under ${esc(s?.name ?? id)}</button>`; }
  if (id.startsWith('ROAD:')) return `<span>Side road · ${esc(id.slice(5))}</span>`;
  return `<span>${esc(id)}</span>`;
}

function renderInspector(id) {
  const el = $('#inspector');
  if (!id) {
    el.innerHTML = `<div class="card-h">Inspector</div><div class="empty">Click any pier, span, approach or road segment in the 3D view to inspect its name, connectivity, drawing layer and completion date.</div>`;
    return;
  }
  const c = compById.get(id);
  const s = current?.components[id] ?? { progress: 0 };
  const status = s.status ?? statusOf(s.progress);
  const st = structById.get(c.structure);
  const cat = CAT[c.category] ?? {};
  const sch = c.schedule ?? {};
  const asOf = current?.as_of ?? '';
  const done = status === 'completed';
  const started = status !== 'not_started';
  const compDate = s.completed_on ?? (done ? (s.evidence?.observed_at?.slice(0, 10) ?? sch.actual_finish) : null);
  const edges = model.connectivity.filter((e) => e.source === c.structure || e.target === c.structure);
  const v = sch.variance_days ?? 0;
  el.innerHTML = `
    <div class="card-h">Inspector <button class="btn ghost" id="ins-close" style="padding:3px 8px">Clear</button></div>
    <div class="ins-title">${esc(c.name)}</div>
    <div class="ins-id">${esc(c.id)}</div>
    <span class="pill ${status}"><span class="sw-state ${status}"></span>${STATE_LABEL[status]} · ${Math.round(s.progress)}%</span>
    ${s.confidence != null ? `<span class="pill" style="margin-left:6px">CV confidence ${(s.confidence * 100).toFixed(0)}%</span>` : ''}
    <dl class="kv">
      <dt>Type</dt><dd>${TYPE_LABEL[c.type] ?? c.type}</dd>
      <dt>Structure</dt><dd>${esc(st?.name ?? c.structure)}</dd>
      ${c.chainage ? `<dt>Chainage</dt><dd>CH ${c.chainage[0].toFixed(0)} – ${c.chainage[1].toFixed(0)} m · ${esc(c.side)}</dd>` : ''}
      ${c.length ? `<dt>Length</dt><dd>${c.length.toFixed(1)} m</dd>` : ''}
      ${c.deck_level != null ? `<dt>Deck level</dt><dd>+${c.deck_level.toFixed(1)} m above ground</dd>` : ''}
      ${c.geom.width ? `<dt>Deck width</dt><dd>${c.geom.width.toFixed(1)} m</dd>` : ''}
      ${SITE ? siteRows(c, s) : `<dt>Completed on</dt><dd>${compDate ? fmtDate(compDate) : `<span class="muted">Forecast ${fmtDate(sch.actual_finish)}</span>`}</dd>
      <dt>${started ? 'Started' : 'Forecast start'}</dt><dd>${fmtDate(sch.actual_start)}</dd>
      <dt>Planned</dt><dd>${fmtDate(sch.planned_start)} → ${fmtDate(sch.planned_finish)}</dd>
      <dt>Variance</dt><dd style="color:${v > 3 ? 'var(--bad)' : 'var(--good)'}">${v > 0 ? '+' : ''}${v} days</dd>`}
    </dl>
    <div class="sec-h">Drawing layer / colour category</div>
    <div class="layer-box"><span class="lg-sw" style="background:${cat.color}"></span>
      <div><b>${esc(cat.label)}</b>${cat.inferred ? ' <span class="inf" title="Meaning inferred from layer name, colour and position — confirm with design team">inferred</span>' : ''}
      <div class="src">${esc(cat.source)}</div><div class="src">${esc(cat.meaning)}</div></div></div>
    <div class="sec-h">Connects to</div>
    <div class="conn">${(c.connects ?? []).map(connChip).join('') || '<span>—</span>'}</div>
    ${edges.length ? `<div class="sec-h">Structure connectivity</div><ul class="edge-list">${edges.map((e) => `<li><b>${esc(e.type.replace('_', ' '))}</b> · ${esc(e.note)}</li>`).join('')}</ul>` : ''}
    ${st?.annotations?.length ? `<div class="sec-h">Drawing annotations nearby</div><div class="conn">${st.annotations.map((a) => `<span>${esc(a)}</span>`).join('')}</div>` : ''}
    <div class="sec-h">Provenance</div>
    <div class="prov">${esc(c.source)}${c.inferred ? ' · <b>inferred</b>' : ''}</div>
    ${constructMod?.createConstructionSim && spanFor(id) ? `<button class="btn ins-sim" id="ins-sim" data-span="${esc(spanFor(id))}">Simulate construction of this span</button>` : ''}`;
  el.querySelector('#ins-sim')?.addEventListener('click', (e) => openSim(e.currentTarget.dataset.span));
  el.querySelector('#ins-close').onclick = () => select(null);
  el.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => {
    select(b.dataset.goto);
    box.makeEmpty().expandByObject(objs.get(b.dataset.goto).mesh);
    focusBox(box);
  }));
  el.querySelectorAll('[data-focus]').forEach((b) => b.addEventListener('click', () => focusStructure(b.dataset.focus)));
}

// ------------------------------------------------------------------ picking
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(pickables.filter((m) => m.visible), false)[0];
  return hit?.object.userData.id ?? null;
}
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  select(pick(e));
});
const tip = $('#hover-tip');
let hoverT = 0;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (performance.now() - hoverT < 50) return;
  hoverT = performance.now();
  const id = pick(e);
  if (!id) { tip.style.display = 'none'; renderer.domElement.style.cursor = ''; return; }
  const o = objs.get(id);
  renderer.domElement.style.cursor = 'pointer';
  const r = host.getBoundingClientRect();
  tip.innerHTML = `${esc(o.comp.name)}<b>${STATE_LABEL[o.status]} · ${Math.round(o.progress)}%</b>`;
  tip.style.display = 'block';
  tip.style.left = e.clientX - r.left + 14 + 'px';
  tip.style.top = e.clientY - r.top + 14 + 'px';
});
renderer.domElement.addEventListener('pointerleave', () => { tip.style.display = 'none'; });

// ------------------------------------------------------------------ legend + toggles
function renderLegend() {
  const used = new Set(model.components.map((c) => c.category));
  const sw = (color) => `<span class="lg-sw" style="background:${color}"></span>`;
  $('#legend').innerHTML = `<button class="lg-toggle" id="lg-toggle">Hide</button>
    <div class="lg-h">Construction state</div>
    <div class="lg-row"><span class="lg-sw" style="border:1px dashed #7C8794;background:rgba(143,154,166,.12)"></span>Planned / not started (ghost)</div>
    <div class="lg-row"><span class="lg-sw" style="background:#45484D;outline:1px dashed #F2F5F8;outline-offset:-3px"></span>At-grade not started: existing road + planned outline</div>
    <div class="lg-row">${sw('#FFC400')}In progress (current interval)</div>
    <div class="lg-row"><span class="lg-sw" style="background:repeating-linear-gradient(135deg,#FFC400 0 4px,#1B1F24 4px 8px)"></span>Work zone (barricaded, on the existing road)</div>
    <div class="lg-row" id="lg-done"></div>
    <div class="lg-h lg-sec" id="lg-cat-h"></div>
    ${[...used].map((k) => `<div class="lg-row" title="${esc(CAT[k].source)} — ${esc(CAT[k].meaning)}">${sw(CAT[k].color)}${esc(CAT[k].label)}${CAT[k].inferred ? '<span class="inf">inferred</span>' : ''}</div>`).join('')}`;
}
renderLegend();
function updateDoneLegend() {
  $('#lg-done').innerHTML = drawingColours
    ? '<span class="lg-sw" style="background:linear-gradient(90deg,#F26722 50%,#00A5A5 50%)"></span>Completed · drawing colour'
    : '<span class="lg-sw" style="background:linear-gradient(90deg,#C9C5BD 50%,#3A3D42 50%)"></span>Completed · solid 3D (as-built materials)';
  $('#lg-cat-h').textContent = drawingColours ? 'Drawing legend (completed colour)' : 'Drawing legend (layer colours)';
}
updateDoneLegend();
$('#f-drawcol').addEventListener('change', (e) => {
  drawingColours = e.target.checked;
  for (const o of objs.values()) if (o.status === 'completed') o.mesh.material = completedMat(o);
  updateDoneLegend();
});
$('#lg-toggle').onclick = () => {
  const l = $('#legend');
  l.classList.toggle('collapsed');
  $('#lg-toggle').textContent = l.classList.contains('collapsed') ? 'Show' : 'Hide';
};

function buildContextToggles() {
  const host2 = $('#ctx-toggles');
  host2.innerHTML = [...ctxGroups.keys()].map((k) => {
    const meta = CAT[k] ?? { label: k.replace('glb:', 'GLB model · '), color: '#999' };
    const on = ctxGroups.get(k).visible;
    return `<label class="tog" title="${esc(meta.source ?? '')}"><input type="checkbox" data-ctx="${esc(k)}" ${on ? 'checked' : ''}/><span class="lg-sw" style="background:${meta.color}"></span>${esc(meta.label)}</label>`;
  }).join('');
  host2.querySelectorAll('[data-ctx]').forEach((i) => i.addEventListener('change', () => { ctxGroups.get(i.dataset.ctx).visible = i.checked; }));
}
buildContextToggles();

const bindFilter = (sel, key) => $(sel).addEventListener('change', (e) => { filters[key] = e.target.checked; for (const o of objs.values()) applyVisibility(o); });
bindFilter('#f-fly', 'flyover');
bindFilter('#f-ag', 'at_grade');
bindFilter('#f-ghost', 'ghost');
const setLabels = (on) => { labelObjs.forEach((l) => { l.visible = on; }); };
$('#f-labels').addEventListener('change', (e) => setLabels(e.target.checked));

// ------------------------------------------------------------------ optional modules (guarded: the page works without them)
async function tryImport(path) {
  try { return await import(path); } catch (err) { console.warn(`${path} unavailable`, err?.message ?? err); return null; }
}
const statusOfComp = (st, id) => { const x = st?.components?.[id]; return x ? (x.status ?? statusOf(x.progress)) : 'not_started'; };

// --- traffic on the existing road (ground lanes) and on opened flyover decks
function trafficLanes() {
  const lanes = [];
  if (ROADS2D && roads2d?.lanes?.existing?.length) { // [ROADS] lane centrelines computed from the drawing
    for (const l of roads2d.lanes.existing) {
      const pts = l.pts.map((p) => { const y = roadAt(p[0], -p[1]); return V(p[0], p[1], (y ?? 0.03) + 0.02); });
      let L = 0;
      for (let i = 1; i < pts.length; i++) L += pts[i].distanceTo(pts[i - 1]);
      if (L > 60) lanes.push({ id: l.id, points: pts, speed: 11 + (l.id.length % 3), dir: l.dir });
    }
    return lanes;
  }
  // split a plan polyline into runs that stay on the asphalt (roadAt), so vehicles never cross empty ground
  const runs = (path) => {
    const out = [];
    let cur = [];
    for (const p of path) {
      const y = roadAt(p[0], -p[1]);
      if (y == null) { if (cur.length >= 2) out.push(cur); cur = []; continue; }
      cur.push(V(p[0], p[1], y + 0.02));
    }
    if (cur.length >= 2) out.push(cur);
    return out.filter((r) => { let L = 0; for (let i = 1; i < r.length; i++) L += r[i].distanceTo(r[i - 1]); return L > 60; });
  };
  for (const e of ARM_EDGES) {
    const dir = e.side === 'L' ? 1 : -1; // keep-left: LHS ribbons carry traffic in increasing chainage
    // two main-carriageway lanes inside the service-road edge, one service-road lane
    for (const [k, d, speed] of [['mc1', 1.75, 12], ['mc2', 5.25, 13], ['sr', -1.75, 8]]) {
      runs(offsetPath(e, d)).forEach((points, i) => lanes.push({ id: `${e.arm}-${e.side}-${k}-${i}`, points, speed, dir }));
    }
  }
  return lanes;
}
function deckLanesFor() {
  const out = {};
  for (const r of navRoutes()) {
    const st = structById.get(r.id);
    const off = Math.max(1.2, (st?.width ?? 7.5) / 4);
    const side = (s) => r.points.map((p, i) => {
      const a = r.points[Math.max(0, i - 1)], b = r.points[Math.min(r.points.length - 1, i + 1)];
      const t = new THREE.Vector3().subVectors(b, a).setY(0).normalize();
      return new THREE.Vector3(p.x - t.z * off * s, p.y + 0.5, p.z + t.x * off * s);
    });
    out[r.id] = [{ id: `${r.id}-fwd`, points: side(-1), speed: 16, dir: 1 }, { id: `${r.id}-rev`, points: side(1), speed: 16, dir: -1 }];
  }
  return out;
}
const deckParts = new Map(); // flyover structure → span/approach ids (deck open once all are completed)
for (const c of model.components) if (c.group === 'flyover' && (c.type === 'span' || c.type === 'approach')) {
  if (!deckParts.has(c.structure)) deckParts.set(c.structure, []);
  deckParts.get(c.structure).push(c.id);
}
let traffic = null, activity = null;
const SHOW_TRAFFIC = false; // no road vehicles anywhere in the progress monitor (also hides the Show > Traffic toggle)
const trafficMod = SHOW_TRAFFIC ? await tryImport('./traffic.js') : null;
if (trafficMod?.createTraffic) {
  try { traffic = trafficMod.createTraffic({ THREE, scene, lanes: trafficLanes(), deckLanes: deckLanesFor() }); } catch (err) { console.warn('traffic disabled', err); }
}
const activityMod = await tryImport('./activity.js');
if (activityMod?.createSiteActivity) {
  try { activity = activityMod.createSiteActivity({ THREE, scene, structures: model.structures, barricades: false }); } catch (err) { console.warn('site activity disabled', err); }
}
function applyModules(state) {
  try { activity?.apply(state.components, model.components); } catch (err) { console.warn('activity.apply', err); }
  if (traffic) for (const [sid, ids] of deckParts) traffic.setDeckOpen(sid, ids.every((id) => statusOfComp(state, id) === 'completed'));
}

// --- construction-sequence simulator for one span (construct.js)
let csim = null, csimSpan = null;
const constructMod = await tryImport('./construct.js');
function spanFor(id) { // a span id from a span / pier / cap / foundation id
  const c = compById.get(id);
  if (!c) return null;
  if (c.type === 'span') return c.id;
  if (!['pier', 'pier_cap', 'foundation'].includes(c.type)) return null;
  const cap = `${c.structure}/${c.pier}/C`;
  return model.components.find((s) => s.type === 'span' && (s.supports ?? []).includes(cap))?.id ?? null;
}
function simSite(spanId) {
  const s = compById.get(spanId);
  if (!s || s.geom.kind !== 'deck') return null;
  const drop = mesh3d ? 0.5 : 0; // the 3D deck top sits ~0.5 m below the 2D deck level
  const deckPath = s.geom.path.map((p) => V(p[0], p[1], p[2] - drop));
  const deckTop = deckPath.reduce((a, p) => a + p.y, 0) / deckPath.length;
  const piers = (s.supports ?? []).map((capId) => {
    const base = capId.replace(/\/C$/, '');
    const pc = compById.get(base + '/P') ?? compById.get(base + '/A') ?? compById.get(capId);
    const cap = compById.get(capId);
    if (!pc) return null;
    const capTop = Math.min(cap?.geom?.z1 ?? Infinity, deckTop - s.geom.depth);
    return { id: base, name: pc.pier ?? base, pos: V(pc.geom.c[0], pc.geom.c[1], 0), heading: pc.geom.a ?? 0, capTop };
  }).filter(Boolean);
  if (piers.length < 2) return null;
  const dir = new THREE.Vector3().subVectors(piers[1].pos, piers[0].pos).setY(0).normalize();
  return { spanId, name: s.name, piers, deckPath, width: s.geom.width, depth: s.geom.depth, groundY: 0,
    roadAxis: { origin: piers[0].pos.clone().lerp(piers[1].pos, 0.5), dir } };
}
function hideForSim(spanId, on) {
  const s = compById.get(spanId);
  if (!s) return;
  const piers = (s.supports ?? []).map((id) => id.replace(/\/C$/, ''));
  const ids = new Set([spanId, ...piers.flatMap((p) => [p + '/P', p + '/C', p + '/F', p + '/A'])]);
  for (const id of ids) { const o = objs.get(id); if (o) { o.simHidden = on; applyVisibility(o); } }
  for (const p of piers) { const ps = pierSites.get(p); if (ps?.zone) ps.zone.userData.simHidden = on; }
  for (const o of objs.values()) if (o.base && (o.comp.above_spans ?? []).includes(spanId) && o.zone) o.zone.userData.simHidden = on;
  if (activity) activity.setVisible(!on && showEquipment);
  syncZones();
}
function syncZones() { // zone visibility = state-driven flag && not hidden by the construction simulator
  for (const z of workZones.children) z.visible = !!z.userData.on && !z.userData.simHidden;
}
let showEquipment = true;
function openSim(spanId, stage) {
  if (!constructMod?.createConstructionSim) return false;
  const site = simSite(spanId);
  if (!site) { console.warn('no construction site for', spanId); return false; }
  closeSim();
  stop();
  csimSpan = spanId;
  try {
    csim = constructMod.createConstructionSim({ THREE, scene, camera, controls, renderer, host: $('#viewport'), site,
      hideReal: (on) => hideForSim(spanId, on), onExit: () => closeSim(), onXray: (on) => groundXray(on) });
    csim.open?.();
    if (stage != null && stage !== '' && !Number.isNaN(+stage)) csim.setStage?.(+stage, { instant: true, t: 0.55, play: false }); // deep link: show the stage mid-way
    $('#btn-csim')?.classList.add('on');
    return true;
  } catch (err) {
    console.warn('construction sim failed', err);
    closeSim();
    return false;
  }
}
// X-ray / cutaway: make the ground plane and road surfaces see-through so the sim's
// underground piles, pile caps and soil layers are visible. Original material state is restored on exit.
const xraySaved = new Map();
function groundXray(on) {
  const mats = new Set();
  const collect = (o) => o?.traverse?.((m) => {
    if (!m.isMesh) return;
    for (const mt of Array.isArray(m.material) ? m.material : [m.material]) if (mt) mats.add(mt);
  });
  collect(ground);
  collect(existingRoad);
  for (const o of objs.values()) if (o.comp.group === 'at_grade') collect(o.mesh);
  if (on) {
    for (const mt of mats) {
      if (!xraySaved.has(mt)) xraySaved.set(mt, { transparent: mt.transparent, opacity: mt.opacity, depthWrite: mt.depthWrite });
      mt.transparent = true;
      mt.opacity = Math.min(mt.opacity, 0.15);
      mt.depthWrite = false;
      mt.needsUpdate = true;
    }
  } else {
    for (const [mt, s] of xraySaved) { Object.assign(mt, s); mt.needsUpdate = true; }
    xraySaved.clear();
  }
}
function closeSim() {
  if (xraySaved.size) groundXray(false);
  if (!csim && !csimSpan) return;
  const c = csim, sp = csimSpan;
  csim = null; csimSpan = null;
  try { if (c && (typeof c.isOpen === 'function' ? c.isOpen() : c.isOpen)) c.close?.(); c?.dispose?.(); } catch (err) { console.warn(err); }
  if (sp) hideForSim(sp, false);
  $('#btn-csim')?.classList.remove('on');
}
const DEFAULT_SIM_SPAN = compById.has('PM/S-PM-20~PM-21') ? 'PM/S-PM-20~PM-21' : model.components.find((c) => c.type === 'span')?.id;
if (constructMod?.createConstructionSim) {
  const b = document.createElement('button');
  b.className = 'chip csim-chip';
  b.id = 'btn-csim';
  b.textContent = 'Construction sequence';
  b.title = 'Step through how one span is built (foundation → pier → cap → girder erection → deck finishing)';
  b.addEventListener('click', () => (csim ? closeSim() : openSim(spanFor(selected) ?? DEFAULT_SIM_SPAN)));
  document.querySelector('.view-tools')?.appendChild(b);
}

// ------------------------------------------------------------------ Show panel (view layers, shadows, time of day)
function renderShowPanel() {
  let host3 = document.getElementById('show-panel');
  if (!host3) { // older layout: append to the Display card
    host3 = document.createElement('div');
    $('#ctx-toggles')?.parentElement?.insertBefore(host3, $('#ctx-toggles').previousElementSibling);
  }
  const tog = (id, label, on, title = '') => `<label class="tog" title="${esc(title)}"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}/> ${esc(label)}</label>`;
  host3.innerHTML = `<div class="card-h sub">Show</div>
    ${tog('sp-prop', 'Proposed corridor', true, 'Tracked flyover and at-grade components plus untracked proposed geometry')}
    ${ctx3d.existing ? tog('sp-existing', 'Existing structures', true, 'Existing flyover and skywalk (3D model)') : ''}
    ${ctx3d.buildings ? tog('sp-buildings', 'Buildings', true) : ''}
    ${tog('sp-road', 'Existing road (before)', true, ROADS2D ? 'Existing carriageways, medians, kerbs, footpaths and markings rebuilt from the Plan atgrade survey drawing; stays visible under at-grade works until their new surface (Concept & Alignment Plan at-grade design) is complete' : 'Existing carriageways, medians, kerbs and footpaths (GROUND_ROADS 3D faces + survey carriageway underlay); stays visible under at-grade works until their new surface is complete')}
    ${tog('sp-zones', 'Work zones', true, 'Barricaded work zones on top of the existing road: at-grade works in progress and pier sites (excavation pit while the foundation is in progress)')}
    ${traffic ? tog('sp-traffic', 'Traffic', true, 'Vehicles on the existing road; flyover decks open to traffic once all their spans are complete') : ''}
    ${activity ? tog('sp-equip', 'Site equipment', true, 'Piling rigs, cranes, launching gantries and rollers where work is in progress') : ''}
    ${overlay2d.children.length ? tog('sp-overlay', '2D drawing overlay', false, '2D_* linework from the 3D DXF') : ''}
    ${tog('sp-shadows', 'Shadows', true)}
    <div class="tod"><span>Time of day</span><input type="range" id="sp-time" min="5.5" max="19" step="0.05" value="10.5" aria-label="Time of day"/><b id="sp-clock">10:30</b></div>`;
  const bind = (id, fn) => document.getElementById(id)?.addEventListener('change', (e) => fn(e.target.checked));
  bind('sp-prop', (on) => { compRoot.visible = on; if (ctx3d.unassigned) ctx3d.unassigned.visible = on; for (const o of objs.values()) applyVisibility(o); });
  bind('sp-existing', (on) => { ctx3d.existing.visible = on; });
  bind('sp-buildings', (on) => { ctx3d.buildings.visible = on; });
  bind('sp-road', (on) => { existingRoad.visible = on; });
  bind('sp-zones', (on) => { workZones.visible = on; });
  bind('sp-traffic', (on) => { traffic?.setVisible(on); });
  bind('sp-equip', (on) => { showEquipment = on; activity?.setVisible(on && !csim); });
  bind('sp-overlay', (on) => { overlay2d.visible = on; });
  bind('sp-shadows', (on) => { renderer.shadowMap.enabled = on; sun.castShadow = on; scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; }); });
  const tm = document.getElementById('sp-time');
  tm.addEventListener('input', () => {
    const h = +tm.value;
    $('#sp-clock').textContent = `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60) % 60).padStart(2, '0')}`;
    setTimeOfDay(h);
  });
  const tod = +new URLSearchParams(location.hash.slice(1)).get('tod'); // deep link: #tod=16.5
  if (tod >= 5.5 && tod <= 19) tm.value = tod;
  tm.dispatchEvent(new Event('input'));
}
renderShowPanel();

// ------------------------------------------------------------------ timeline / feeds
const sim = new SimulationFeed(timeline, manifest.project.id);
let live = null;
let mode = 'simulation';
const scrub = $('#scrub');
const scurve = new SCurve($('#scurve'), timeline, { onSeek: (i) => { stop(); sim.seek(i); } });

sim.addEventListener('state', (e) => {
  if (mode !== 'simulation') return;
  applyState(e.detail);
  const f = sim.frames;
  scrub.value = sim.index;
  $('#tl-date').textContent = fmtDate(f[sim.index].date);
  $('#tl-frame').textContent = `Report ${sim.index + 1} of ${f.length} · ${timeline.intervals[sim.interval].label} interval`;
  scurve.setIndex(sim.index);
  renderMilestones();
});

function setupInterval() {
  scrub.max = sim.frames.length - 1;
  scurve.setFrames(sim.frames, sim.index);
}

function renderMilestones() {
  const row = $('#ms-row');
  const d0 = Date.parse(timeline.project_start), d1 = Date.parse(timeline.project_finish);
  const asOf = sim.frames[sim.index].date;
  // merge same-date milestones; annotate cumulative actual % at that date
  const byDate = new Map();
  for (const m of timeline.milestones) byDate.set(m.date, [...(byDate.get(m.date) ?? []), m.label]);
  const frames = timeline.intervals['15d'].frames;
  const pctAt = (iso) => {
    let p = 0;
    for (const f of frames) if (f.date <= iso) p = f.summary.overall;
    return p;
  };
  let k = 0;
  row.innerHTML = [...byDate.entries()].sort().map(([d, labels]) => {
    const x = ((Date.parse(d) - d0) / (d1 - d0)) * 100;
    const row3 = ' r' + (k++ % 3);
    const edge = x > 88 ? ' end' : x < 6 ? ' start' : '';
    const txt = `${labels.join(' · ')} · ${pctAt(d).toFixed(0)}%`;
    return `<div class="ms${row3}${edge}${d <= asOf ? ' done' : ''}" style="left:${x}%" data-date="${d}" title="${esc(txt)} — ${fmtDate(d)}"><span class="ms-t">${esc(txt)}</span><span class="ms-d"></span></div>`;
  }).join('');
  row.querySelectorAll('.ms').forEach((m) => m.addEventListener('click', () => {
    stop();
    let best = 0;
    sim.frames.forEach((f, i) => { if (f.date <= m.dataset.date) best = i; });
    if (sim.frames[best].date < m.dataset.date && best < sim.frames.length - 1) best++;
    sim.seek(best);
  }));
}

let timer = null;
const PLAY = '<path d="M7 5v14l12-7z"/>';
const PAUSE = '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>';
function play() {
  if (sim.index >= sim.frames.length - 1) sim.seek(0);
  $('#play-ico').innerHTML = PAUSE;
  $('#b-play').setAttribute('aria-label', 'Pause');
  const tick = () => {
    if (sim.index >= sim.frames.length - 1 || csim) { stop(); return; } // paused while the construction sequence is open
    sim.seek(sim.index + 1);
    timer = setTimeout(tick, +$('#speed').value);
  };
  timer = setTimeout(tick, 150);
}
function stop() {
  clearTimeout(timer);
  timer = null;
  $('#play-ico').innerHTML = PLAY;
  $('#b-play').setAttribute('aria-label', 'Play');
}
$('#b-play').onclick = () => (timer ? stop() : play());
$('#b-prev').onclick = () => { stop(); sim.seek(sim.index - 1); };
$('#b-next').onclick = () => { stop(); sim.seek(sim.index + 1); };
$('#b-first').onclick = () => { stop(); sim.seek(0); };
$('#b-last').onclick = () => { stop(); sim.seek(sim.frames.length - 1); };
scrub.addEventListener('input', () => { stop(); sim.seek(+scrub.value); });
document.querySelectorAll('#interval-seg button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#interval-seg button').forEach((x) => x.classList.toggle('on', x === b));
  sim.setInterval(b.dataset.int);
  setupInterval();
  sim.seek(sim.index);
}));
window.addEventListener('keydown', (e) => {
  // timeline shortcuts: Space play/pause, ',' / '.' step (arrow keys drive the camera, see nav.js)
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space') { e.preventDefault(); timer ? stop() : play(); }
  if (e.code === 'Period') { stop(); sim.seek(sim.index + 1); }
  if (e.code === 'Comma') { stop(); sim.seek(sim.index - 1); }
});

// mode toggle: Demo (simulation) ↔ Live (camera CV over WebSocket)
function setBadge(kind, text) {
  const b = $('#feed-badge');
  b.className = 'feed-badge' + (kind ? ' ' + kind : '');
  $('#feed-text').textContent = text;
}
document.querySelectorAll('#mode-seg button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#mode-seg button').forEach((x) => x.classList.toggle('on', x === b));
  mode = b.dataset.mode;
  if (mode === 'simulation') {
    live?.close();
    live = null;
    $('#timeline').classList.remove('disabled');
    setBadge('', 'Demo Mode: Timeline Simulation');
    sim.seek(sim.index);
  } else {
    stop();
    $('#timeline').classList.add('disabled');
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${manifest.feed.ws}`;
    live = new LiveFeed(url);
    live.addEventListener('status', (e) => {
      const s = e.detail;
      if (s === 'live') setBadge('live', 'Live: Camera CV feed');
      else if (s === 'waiting' || s === 'connecting') setBadge('wait', 'Live: connected · waiting for camera CV updates');
      else if (s === 'unavailable') setBadge('wait', 'Live feed unavailable · start server.py');
    });
    live.addEventListener('state', (e) => { if (mode === 'live') { applyState(e.detail); $('#tl-date').textContent = fmtDate(e.detail.as_of); $('#tl-frame').textContent = 'Live camera-CV state'; } });
    live.connect();
  }
}));

// drawer: state JSON + sources
function openDrawer(kind, title, html) {
  const d = $('#drawer');
  d.hidden = false;
  d.dataset.kind = kind;
  $('#drawer-title').textContent = title;
  $('#drawer-body').innerHTML = html;
}
function showJson() {
  const ids = Object.keys(current.components);
  const sample = Object.fromEntries(ids.filter((id) => current.components[id].status === 'in_progress').slice(0, 6).map((id) => [id, current.components[id]]));
  const preview = { ...current, components: sample, '…': `${ids.length} components in full state` };
  openDrawer('json', 'ProgressState (current)', `
    <p>The dashboard renders <b>only</b> this message shape. Demo Mode generates it from the simulated schedule; a camera-CV pipeline
    publishes the same shape to <code>POST ${manifest.feed.ingest}</code> and it is pushed to browsers over <code>WS ${manifest.feed.ws}</code>.
    REST snapshot: <code>GET ${manifest.feed.rest}?interval=15d&amp;date=YYYY-MM-DD</code>. Schema: <code>schema/progress_state.schema.json</code>.</p>
    <pre>${esc(JSON.stringify(preview, null, 2))}</pre>`);
}
$('#btn-json').onclick = () => { const d = $('#drawer'); if (!d.hidden && d.dataset.kind === 'json') { d.hidden = true; return; } showJson(); };
$('#btn-sources').onclick = () => {
  const d = $('#drawer');
  if (!d.hidden && d.dataset.kind === 'src') { d.hidden = true; return; }
  const edges = model.connectivity;
  openDrawer('src', 'Sources, layers & connectivity', `
    <h4>Source drawings</h4>
    ${manifest.sources.map((s) => `<p><b>${esc(s.file)}</b><br><span class="muted">${esc(s.role)}</span></p>
      <table><tr><th>Layer</th><th>Colour</th><th>Entities</th></tr>${s.layers.slice(0, 40).map((l) => `<tr><td>${esc(l.name)}</td><td><span class="lg-sw" style="display:inline-block;background:${l.color};border:1px solid #ccc"></span> ACI ${l.aci}</td><td>${l.entities}</td></tr>`).join('')}</table>`).join('')}
    <h4>Pipeline log</h4><pre>${esc(manifest.stats.log.join('\n'))}</pre>
    <h4>Road &amp; structure connectivity (${edges.length})</h4>
    <table><tr><th>From</th><th>To</th><th>Relation</th></tr>${edges.map((e) => `<tr><td>${esc(e.source)}</td><td>${esc(e.target.replace('ROAD:', ''))}</td><td>${esc(e.note)}</td></tr>`).join('')}</table>`);
};
$('#drawer-close').onclick = () => { $('#drawer').hidden = true; };

// start at the first report (0% progress); press Play to watch the build-up. #frame=N deep link still jumps elsewhere
setupInterval();
let start = 0;
const hashFrame = new URLSearchParams(location.hash.slice(1)).get('frame'); // deep link: #frame=0 (first report)
if (hashFrame != null && hashFrame !== '') start = THREE.MathUtils.clamp(+hashFrame < 0 ? sim.frames.length + +hashFrame : +hashFrame, 0, sim.frames.length - 1);
sim.seek(start);
$('#loading').remove();
if (new URLSearchParams(location.hash.slice(1)).get('interval') === '1m') document.querySelector('#interval-seg [data-int="1m"]').click();
if (new URLSearchParams(location.hash.slice(1)).get('mode') === 'live') document.querySelector('#mode-seg [data-mode=live]').click();
if (hashView) {
  if (objs.has(hashView)) { select(hashView); box.makeEmpty().expandByObject(objs.get(hashView).mesh); focusBox(box); }
  else focusStructure(hashView);
  if (camAnim) { controls.target.copy(camAnim.tt); camera.position.copy(camAnim.tp); camAnim = null; } // deep link: no tween
}

// ------------------------------------------------------------------ navigation modes (nav.js: orbit / walk / drone / tour / ride)
// ride/tour routes: each flyover's deck path (spans + approaches in order), at the real deck-top level
function navRoutes() {
  const out = [];
  for (const st of model.structures) {
    if (st.group !== 'flyover' || st.kind === 'junction') continue;
    const parts = model.components.filter((c) => c.structure === st.id && (c.type === 'span' || c.type === 'approach'))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const pts = [];
    for (const c of parts) for (const p of c.geom.path) {
      const v = V(p[0], p[1], Math.max(0.3, p[2] - (mesh3d ? 0.5 : 0)));
      if (!pts.length || pts[pts.length - 1].distanceToSquared(v) > 1) pts.push(v);
    }
    if (pts.length >= 2) out.push({ id: st.id, name: st.name, points: pts });
  }
  return out.sort((a, b) => b.points.length - a.points.length);
}
let nav = null;
try {
  const { createNavigator } = await import('./nav.js');
  nav = createNavigator({ THREE, camera, controls, renderer, scene, host, toolbar: document.getElementById('nav-modes'),
    help: document.getElementById('help-overlay'), routes: navRoutes, groundHeight: () => 0,
    pickables: () => pickables, fitAll, animateCam });
  nav.refreshRoutes?.();
  nav.addEventListener?.('mode', () => { camAnim = null; tip.style.display = 'none'; });
  nav.addEventListener?.('input', () => { camAnim = null; }); // user took the camera: cancel focus tweens
  const navHash = new URLSearchParams(location.hash.slice(1)).get('nav');
  if (navHash) nav.setMode(navHash === 'drone' ? 'fly' : navHash);
} catch (err) { console.warn('navigation modes unavailable', err); }

// deep link: #sim=<spanId>&stage=0..4 (construction sequence of one span)
{
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get('sim')) openSim(compById.has(hp.get('sim')) ? (spanFor(hp.get('sim')) ?? hp.get('sim')) : DEFAULT_SIM_SPAN, hp.get('stage'));
}

// [SCENE] begin — environment (sky dome + clouds, land-use ground, trees, landmark props + callout tags, railway + trains,
// street furniture, direction signs) from data/landmarks.json; optional module, the page works without it
let env = null;
{
  const envMod = await tryImport('./env.js');
  if (envMod?.createEnvironment) {
    try {
      env = await envMod.createEnvironment({ THREE, scene, renderer, camera, controls, ground, sun, model,
        roadAt: mesh3d ? roadAt : null, panel: document.getElementById('show-panel') });
    } catch (err) { console.warn('environment disabled', err); env = null; }
  }
}
// [SCENE] end

// ------------------------------------------------------------------ render loop
const clock = new THREE.Clock();
const _fwd = new THREE.Vector3();
renderer.setAnimationLoop((t) => {
  const dt = Math.min(0.1, clock.getDelta());
  const navDriving = nav ? nav.update(dt) : false;
  if (nav && nav.mode !== 'orbit') camAnim = null;
  if (camAnim) {
    const k = Math.min(1, (performance.now() - camAnim.t0) / 700);
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    controls.target.lerpVectors(camAnim.ft, camAnim.tt, e);
    camera.position.lerpVectors(camAnim.fp, camAnim.tp, e);
    if (k >= 1) camAnim = null;
  }
  MAT.active.emissiveIntensity = 0.25 + 0.25 * (0.5 + 0.5 * Math.sin(t / 260));
  if (traffic) try { traffic.update(dt); } catch (err) { console.warn('traffic.update', err); traffic = null; }
  if (activity) try { activity.update(dt); } catch (err) { console.warn('activity.update', err); activity = null; }
  if (env) try { env.update(dt); } catch (err) { console.warn('env.update', err); env = null; } // [SCENE]
  if (csim) try { csim.update?.(dt); } catch (err) { console.warn('construct.update', err); }
  ZMAT.surface.opacity = 0.3 + 0.14 * (0.5 + 0.5 * Math.sin(t / 260));
  if (!navDriving) { controls.update(); sunFocus = null; }
  else { // shadow focus: where the camera looks at the ground (capped), so first-person views keep crisp shadows
    camera.getWorldDirection(_fwd);
    const d = _fwd.y < -0.05 ? Math.min(400, camera.position.y / -_fwd.y) : 120;
    sunFocus = camera.position.clone().addScaledVector(_fwd, d).setY(0);
  }
  updateSun();
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
});

// ------------------------------------------------------------------ website
// #site=<url of /api/drawings/site-state>: today's state as recorded on the website. Each pier's foundation is drawn
//   from its piles in the latest daily drawing (finished / cannot be done); everything else from the verified schedule.
//   Nothing simulated is shown: the timeline, demo / live switch and the simulated dates are hidden.
// #demo: the build-up played as an illustration of the order of work (no dates), for "how construction is done".
const WEB = new URLSearchParams(location.hash.slice(1));
const SITE = WEB.get('site'), DEMO = WEB.has('demo');
let SITE_S = null;
/** dd-mm-yyyy (the DPR's own date style) */
const dmy = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : String(iso || ''); };
const pierKey = (n) => String(n || '').toUpperCase().replace(/^([A-Z]+)-?(\d+)$/, '$1-$2');
function siteRows(c, s) {
  const ev = s.evidence?.piles;
  if (c.type === 'foundation') {
    const d = SITE_S?.drawingDate ? 'drawing ' + fmtDate(SITE_S.drawingDate) : SITE_S?.dprDate ? 'DPR ' + dmy(SITE_S.dprDate) : 'drawing —';
    return ev
      ? `<dt>Piles (${d})</dt><dd>${ev.finished} finished of ${ev.total}${ev.blocked ? ` · <b style="color:var(--bad)">${ev.blocked} cannot be done</b>` : ''}${ev.darkGreen ? ` · ${ev.darkGreen} filled dark green (tree colour, not pile progress)` : ''}</dd>
         <dt>Shown as</dt><dd>${Math.round(s.progress)}% (share of piles finished; complete once the pile cap is recorded)</dd>`
      : `<dt>Piles (${d})</dt><dd><span class="muted">This pier is not in the ${SITE_S?.drawingDate ? 'drawing' : 'DPR'}</span></dd>`;
  }
  return `<dt>Recorded</dt><dd>${Math.round(s.progress)}% <span class="muted">(website, verified entries)</span></dd>`;
}
if (SITE || DEMO) {
  document.body.classList.add(SITE ? 'web-site' : 'web-demo');
  const st = document.createElement('style');
  st.textContent = `#mode-seg,#btn-json,.dev-credit{display:none!important}
    body.web-site #timeline{display:none!important} body.web-site{grid-template-rows:48px minmax(0,1fr)!important} body.web-demo{grid-template-rows:48px minmax(0,1fr) 64px!important}
    body.web-demo .rail.card,body.web-demo #scurve,body.web-demo #ms-row,body.web-demo #interval-seg,body.web-demo .tl-legend{display:none!important}
    body.web-demo #tl-date,body.web-demo #tl-frame,body.web-demo #kpi-asof,body.web-demo #kpi-var,body.web-demo .plan-mark,body.web-demo .tl-legend .planned{display:none!important}
    #webnote{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);z-index:6;max-width:min(680px,calc(100% - 24px));padding:9px 14px;border-radius:10px;background:rgba(17,20,26,.86);color:#eef2f6;font:12.5px/1.45 system-ui,'Segoe UI',sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25)}
    #webnote b{color:#FFC400}`;
  document.head.appendChild(st);
  setTimeout(() => dispatchEvent(new Event('resize')), 0);
  const note = document.createElement('div'); note.id = 'webnote'; $('#viewport').appendChild(note);
  if (WEB.has('top')) setTimeout(topView, 150); // after the timeline is hidden and the view has its final size
  if (DEMO) {
    setBadge('', 'Construction sequence · illustration');
    note.innerHTML = '<b>Construction sequence</b> · an illustration of the order of work (foundations, piers, caps, spans, approaches, roads), not a record of work done.';
    sim.seek(0); play();
  } else siteStart(note);
}
// #top: straight down on the whole corridor, north up (the 2D view of today's state)
function topView() {
  const b = new THREE.Box3(); for (const o of objs.values()) b.expandByObject(o.mesh);
  if (b.isEmpty()) return;
  const c = b.getCenter(new THREE.Vector3()).setY(0), s = b.getSize(new THREE.Vector3());
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const h = Math.max(s.z / 2 / t, s.x / 2 / (t * camera.aspect)) * 1.06;
  camAnim = null; controls.target.copy(c); camera.position.set(c.x, h, c.z + h * 0.002); controls.update();
}
async function siteStart(note) {
  stop();
  setBadge('wait', 'Loading the recorded progress…');
  try { SITE_S = await fetch(SITE, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)); } catch { SITE_S = null; }
  const S = SITE_S || {}, piers = {};
  for (const [k, v] of Object.entries(S.piers || {})) piers[pierKey(k)] = v;
  const comps = {}; const shown = new Set();
  for (const c of model.components) {
    let p = 0, ev;
    if (c.type === 'foundation' && piers[c.pier]) {
      const v = piers[c.pier]; ev = v; shown.add(c.pier);
      if (v.total) p = v.finished >= v.total ? 95 : Math.round(100 * v.finished / v.total);
    }
    comps[c.id] = { progress: p, status: statusOf(p), ...(ev ? { evidence: { piles: ev } } : {}) };
  }
  // overall = the construction phase as recorded on the website (by contract value), the same figure as every page
  const it = S.items || {};
  const state = { source: 'website', as_of: S.asOf || new Date().toISOString().slice(0, 10), components: comps };
  state.summary = {
    overall: 100 * (it['8'] ?? 0),
    flyover: weightedSummary(state, (c) => c.group === 'flyover'),
    at_grade: weightedSummary(state, (c) => c.group === 'at_grade'),
  };
  // the parts of the drawing that are not ghosts any more: blocked piles get a red ring at their pier
  const blocked = model.components.filter((c) => c.type === 'foundation' && piers[c.pier]?.blocked > 0);
  if (blocked.length) {
    const ring = new THREE.InstancedMesh(new THREE.RingGeometry(4.2, 5.4, 36).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#DC2626', side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false }), blocked.length);
    const m = new THREE.Object3D();
    blocked.forEach((c, i) => { m.position.copy(V(c.geom.c[0], c.geom.c[1], 0.25)); m.updateMatrix(); ring.setMatrixAt(i, m.matrix); });
    ring.renderOrder = 5; scene.add(ring);
  }
  applyState(state);
  const p = S.piles, d = S.drawingDate ? fmtDate(S.drawingDate) : null, dd = !d && S.dprDate ? dmy(S.dprDate) : null;
  const missing = Object.keys(piers).filter((k) => !shown.has(k) && piers[k].total);
  setBadge(d || dd ? 'live' : 'wait', d ? `Recorded progress · drawing of ${d}` : dd ? `Recorded progress · from DPR dated ${dd}` : 'Recorded progress · no drawing uploaded yet');
  note.innerHTML = dd && p
    ? `<b>Today</b> · from DPR dated ${dd}: <b>${p.finished}</b> of ${p.total} piles finished${p.blocked ? `, <b>${p.blocked}</b> cannot be done (red rings)` : ''}. `
      + `Each pier's foundation grows with its share of finished piles. Piers, caps and spans: as recorded on the website.`
      + (missing.length ? ` <span style="opacity:.75">${missing.length} DPR piers are not in this 3D model (${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '…' : ''}).</span>` : '')
    : d
    ? `<b>Today</b> · piles from the drawing of ${d}: <b>${p.finished}</b> finished, <b>${p.blocked}</b> cannot be done (red rings), ${p.noStatus + p.darkGreen} not started. `
      + `Each pier's foundation grows with its share of finished piles. Piers, caps and spans: as recorded on the website.`
      + (missing.length ? ` <span style="opacity:.75">${missing.length} drawing piers are not in this 3D model (${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '…' : ''}).</span>` : '')
    : 'No daily drawing has been uploaded yet: every part shows as planned (ghost).';
}

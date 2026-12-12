// activity.js — construction equipment that appears where work is in progress (Three.js r160).
//
// Usage:
//   import { createSiteActivity } from './activity.js';
//   const site = createSiteActivity({ THREE, scene });           // optional: structures (model.structures → ramp detection),
//                                                                 //   maxSites (default 140), barricades (default true; false = no work-zone barricades)
//   site.apply(state.components, model.components);              // call whenever the ProgressState changes (cheap: diffed)
//   // render loop:  site.update(dt)                              // idle animations (crane slew, auger, gantry trolley, beacons)
//   site.setVisible(false); site.dispose();  site.group → THREE.Group added to scene
//
// What appears per in-progress component (status 'in_progress', or 0 < progress < 100 when status is absent):
//   foundation      → bored-piling rig (kit) drilling at a pile position + rebar cage lying ready + spoil heap + barricade ring
//   pier            → crawler crane beside the pier + rebar cage at the current pour height + scaffold tower
//   pier_cap / abutment → crawler crane + staging (falsework scaffold) under the cap
//   span            → launching gantry (kit) on the pier caps, trolley lowering a box segment + segment trailer beside (viaducts);
//                     crawler crane beside the span for ramp structures / short spans
//   deck_slab       → crawler crane at the slab edge
//   approach        → excavator beside the ramp + roller working along the ramp top
//   service_road    → barricade line along both edges + roller working along the ribbon
//   footpath_drain  → barricade line along both edges + mini excavator digging the drain
// Equipment objects are pooled and reused; apply() only touches components whose in-progress status changed
// (plus a cheap progress update for pier rebar/scaffold height). Barricades are kit metal-sheet panels,
// instanced (one InstancedMesh per material). Kit models' static parts are baked into one mesh per material.
// Requires ./kit.js (static import). Geometry follows main.js: V(x,y,z) = (x, z, -y); plan angle `a` → rotation.y = a. Colours: site yellow #FFC400.

import * as KIT from './kit.js';

export function createSiteActivity({ THREE, scene, structures = null, maxSites = 140, barricades = true, groundAt = null }) {
  // Corridor Twin Studio: heights in the component geometry are ABOVE THE LOCAL GROUND; groundAt(x, y) lifts every
  // piece of equipment onto the twin's terrain (0 on a flat site)
  const GZ = (x, y) => (groundAt ? groundAt(x, y) || 0 : 0);
  const group = new THREE.Group();
  group.name = 'site-activity';
  scene.add(group);

  // ------------------------------------------------------------ materials
  const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.15, ...o });
  const MAT = {
    yellow: std('#FFC400', { roughness: 0.5 }),
    dark: std('#2B2E33', { roughness: 0.8 }),
    steel: std('#7A8088', { metalness: 0.4, roughness: 0.45 }),
    glass: std('#34404B', { roughness: 0.15, metalness: 0.3 }),
    rebar: std('#8A5A3C', { roughness: 0.8, metalness: 0.3 }),
    scaffold: std('#A7AFB8', { metalness: 0.4, roughness: 0.5 }),
    concrete: std('#C9C5BD', { roughness: 0.9, metalness: 0 }),
    soil: std('#8B6B4A', { roughness: 1, metalness: 0, flatShading: true }),
    red: std('#C62828'),
    beaconA: std('#FF8F00', { emissive: '#FF6F00', emissiveIntensity: 2 }),
    beaconB: std('#FF8F00', { emissive: '#FF6F00', emissiveIntensity: 0.1 }),
  };

  // ------------------------------------------------------------ geometry builder (merged per material)
  const Q = new THREE.Quaternion(), S = new THREE.Vector3(), Pm = new THREE.Vector3(), Mx = new THREE.Matrix4();
  const UPY = new THREE.Vector3(0, 1, 0);
  class Builder {
    constructor() { this.by = new Map(); }
    push(mat, geo, m) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      g.applyMatrix4(m);
      if (!this.by.has(mat)) this.by.set(mat, []);
      this.by.get(mat).push(g);
      if (g !== geo) geo.dispose();
      return this;
    }
    box(mat, sx, sy, sz, x, y, z, ry = 0, rz = 0) {
      Q.setFromEuler(new THREE.Euler(0, ry, rz));
      return this.push(mat, new THREE.BoxGeometry(sx, sy, sz), Mx.compose(Pm.set(x, y, z), Q, S.set(1, 1, 1)));
    }
    cyl(mat, r, h, x, y, z, axis = 'y', seg = 12, r2 = r) {
      const e = axis === 'z' ? new THREE.Euler(Math.PI / 2, 0, 0) : axis === 'x' ? new THREE.Euler(0, 0, Math.PI / 2) : new THREE.Euler();
      Q.setFromEuler(e);
      return this.push(mat, new THREE.CylinderGeometry(r2, r, h, seg), Mx.compose(Pm.set(x, y, z), Q, S.set(1, 1, 1)));
    }
    beam(mat, a, b, t = 0.12) { // square member from a to b
      const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const L = d.length();
      if (L < 1e-4) return this;
      Q.setFromUnitVectors(UPY, d.normalize());
      return this.push(mat, new THREE.BoxGeometry(t, L, t), Mx.compose(Pm.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), Q, S.set(1, 1, 1)));
    }
    cone(mat, r, h, x, y, z, seg = 9) {
      return this.push(mat, new THREE.ConeGeometry(r, h, seg), Mx.compose(Pm.set(x, y + h / 2, z), Q.identity(), S.set(1, 1, 1)));
    }
    build(target = new THREE.Group()) {
      for (const [mat, geos] of this.by) {
        const mesh = new THREE.Mesh(mergeSimple(geos), MAT[mat] ?? mat);
        mesh.castShadow = true;
        mesh.receiveShadow = false;
        target.add(mesh);
      }
      return target;
    }
  }
  function mergeSimple(geos, withUv = false) {
    let n = 0;
    for (const g of geos) n += g.attributes.position.count;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = withUv ? new Float32Array(n * 2) : null;
    let o = 0;
    for (const g of geos) {
      pos.set(g.attributes.position.array, o);
      nor.set(g.attributes.normal.array, o);
      if (uv && g.attributes.uv) uv.set(g.attributes.uv.array, (o / 3) * 2);
      o += g.attributes.position.array.length;
      g.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.computeBoundingSphere();
    return geo;
  }
  const sub = (parent, x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };
  let beaconFlip = 0;
  const beacon = (b, x, y, z) => b.cyl(beaconFlip++ % 2 ? 'beaconA' : 'beaconB', 0.13, 0.22, x, y + 0.11, z, 'y', 8);
  const tracks = (b, len, half, h = 0.9, w = 0.75) => {
    for (const s of [-1, 1]) {
      b.box('dark', len, h, w, 0, h / 2, s * half);
      b.cyl('dark', h / 2, w, len / 2, h / 2, s * half, 'z', 10);
      b.cyl('dark', h / 2, w, -len / 2, h / 2, s * half, 'z', 10);
    }
  };

  // ------------------------------------------------------------ equipment factories (origin bottom-centre, +X forward, metres)
  function makeExcavator(scale = 1) {
    const outer = new THREE.Group();
    const root = sub(outer);
    root.scale.setScalar(scale);
    const lb = new Builder();
    tracks(lb, 3.9, 1.2, 0.8, 0.6);
    lb.cyl('dark', 0.8, 0.3, 0, 0.95, 0, 'y', 14).build(root);
    const slew = sub(root, 0, 1.05, 0);
    const ub = new Builder();
    ub.box('yellow', 2.9, 1.1, 2.4, -0.4, 0.55, 0).box('dark', 0.7, 1.0, 2.4, -2.1, 0.6, 0)
      .box('yellow', 1.0, 1.5, 0.9, 0.6, 1.3, 0.72).box('glass', 1.02, 0.8, 0.92, 0.62, 1.55, 0.72);
    beacon(ub, 0.6, 2.05, 0.72);
    ub.build(slew);
    const boom = sub(slew, 1.0, 1.0, -0.25);
    const bb = new Builder();
    bb.beam('yellow', [0, 0, 0], [2.4, 2.2, 0], 0.4).beam('yellow', [2.4, 2.2, 0], [3.4, 1.9, 0], 0.4);
    bb.build(boom);
    const stick = sub(boom, 3.4, 1.9, 0);
    const sb = new Builder();
    sb.beam('yellow', [0, 0, 0], [0.9, -2.3, 0], 0.3).box('dark', 0.8, 0.7, 0.9, 1.0, -2.6, 0, 0, 0.5);
    sb.build(stick);
    outer.userData.parts = { slew, boom, stick };
    outer.userData.anim = (o, t, ph) => {
      const p = o.userData.parts;
      p.slew.rotation.y = 0.7 * Math.sin(t * 0.3 + ph);
      p.boom.rotation.z = -0.25 + 0.22 * Math.sin(t * 0.6 + ph);
      p.stick.rotation.z = 0.3 * Math.sin(t * 0.6 + ph + 1.2);
    };
    return outer;
  }

  function makeRoller() {
    const root = new THREE.Group();
    const b = new Builder();
    b.cyl('steel', 0.75, 2.1, 1.5, 0.75, 0, 'z', 16)
      .box('yellow', 0.5, 0.9, 2.3, 1.5, 1.2, 0)
      .box('yellow', 2.4, 1.1, 1.8, -0.7, 1.15, 0)
      .cyl('dark', 0.62, 0.45, -1.2, 0.62, 0.75, 'z', 12).cyl('dark', 0.62, 0.45, -1.2, 0.62, -0.75, 'z', 12)
      .box('yellow', 0.9, 0.5, 1.3, 0.2, 1.95, 0);
    for (const [x, z] of [[-0.3, 0.6], [-0.3, -0.6], [0.6, 0.6], [0.6, -0.6]]) b.box('dark', 0.08, 1.6, 0.08, x, 2.9, z);
    b.box('dark', 1.2, 0.08, 1.5, 0.15, 3.7, 0);
    beacon(b, 0.15, 3.74, 0);
    b.build(root);
    return root;
  }

  function makeScaffold(w, d, h) {
    const root = new THREE.Group();
    const b = new Builder();
    const nx = Math.max(1, Math.round(w / 1.8)), nz = Math.max(1, Math.round(d / 1.8));
    const xs = Array.from({ length: nx + 1 }, (_, i) => -w / 2 + (w * i) / nx), zs = Array.from({ length: nz + 1 }, (_, i) => -d / 2 + (d * i) / nz);
    for (const x of xs) for (const z of zs) if (x === xs[0] || x === xs[nx] || z === zs[0] || z === zs[nz]) b.box('scaffold', 0.06, h, 0.06, x, h / 2, z);
    for (let y = 2; y <= h + 0.01; y += 2) {
      for (const z of [zs[0], zs[nz]]) b.box('scaffold', w, 0.05, 0.05, 0, y, z);
      for (const x of [xs[0], xs[nx]]) b.box('scaffold', 0.05, 0.05, d, x, y, 0);
    }
    for (let y = 0, k = 0; y + 2 <= h; y += 2, k++) { // façade bracing on the long sides
      const x0 = xs[0], x1 = xs[Math.min(nx, 1)];
      for (const z of [zs[0], zs[nz]]) b.beam('scaffold', [k % 2 ? x0 : x1, y, z], [k % 2 ? x1 : x0, y + 2, z], 0.05);
    }
    b.box('red', w, 0.04, d, 0, h, 0); // working platform
    b.build(root);
    return root;
  }

  function makeHeap(r = 2.2) {
    const root = new THREE.Group();
    new Builder().cone('soil', r, r * 0.55, 0, 0, 0).cone('soil', r * 0.6, r * 0.4, r * 0.8, 0, r * 0.3).build(root);
    return root;
  }

  // ------------------------------------------------------------ kit-based equipment (./kit.js), static parts baked per material
  // bake: merge every plain Mesh under `root` (skipping `exclude` subtrees) into one mesh per material, in root space
  function bake(root, exclude = []) {
    const ex = new Set(exclude);
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const byMat = new Map(), dead = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ex.has(ch)) continue;
        if (ch.isMesh && !ch.isInstancedMesh && ch.geometry?.attributes?.position) {
          let g = ch.geometry.index ? ch.geometry.toNonIndexed() : ch.geometry.clone();
          for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
          g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, ch.matrixWorld));
          const mat = Array.isArray(ch.material) ? ch.material[0] : ch.material;
          if (!byMat.has(mat)) byMat.set(mat, []);
          byMat.get(mat).push(g);
          dead.push(ch);
        }
        walk(ch);
      }
    };
    walk(root);
    for (const d of dead) if (!d.children.length) d.parent.remove(d);
    for (const [mat, geos] of byMat) {
      const m = new THREE.Mesh(mergeSimple(geos, !!mat.map), mat);
      m.castShadow = true;
      root.add(m);
    }
    return root;
  }
  const beaconMesh = (x, y, z) => {
    const m = new THREE.Mesh(BEACON_GEO, beaconFlip++ % 2 ? MAT.beaconA : MAT.beaconB);
    m.position.set(x, y + 0.11, z);
    return m;
  };
  const BEACON_GEO = new THREE.CylinderGeometry(0.13, 0.13, 0.22, 8);

  function makeCrane() {
    const g = KIT.createCrawlerCrane(THREE);
    const hook = g.userData.hook;
    const line = g.children.find((c) => c.isMesh && c.position.y > 5);
    const up = g.children.find((c) => c.isGroup && c !== hook);
    up.attach(hook); if (line) up.attach(line);
    up.add(beaconMesh(1.6, 3.5, 1.3));
    bake(up, [hook, line]);
    bake(g, [up]);
    const h0 = hook.position.y, s0 = line?.scale.y ?? 1;
    g.userData.anim = (o, t, ph) => {
      up.rotation.y = 0.55 * Math.sin(t * 0.11 + ph) + 0.15 * Math.sin(t * 0.37 + ph * 2);
      const d = 1.5 * Math.sin(t * 0.23 + ph);
      hook.position.y = h0 - d;
      if (line) line.scale.y = s0 + d;
    };
    return g;
  }

  function makePilingRig() {
    const g = KIT.createPilingRig(THREE);
    const { auger, kelly } = g.userData;
    g.add(beaconMesh(1.1, 4.25, 0.9));
    bake(g, [auger, kelly]);
    g.userData.anim = (o, t, ph) => {
      const depth = 2.5 * (0.5 + 0.5 * Math.sin(t * 0.18 + ph)) - 0.6; // auger drills in / lifts spoil out
      o.userData.setDrill(depth, t * 2.2 + ph);
    };
    return g;
  }

  function makeRebarCage(r, h) { return KIT.createRebarCage(THREE, r, h); }

  // launching gantry: origin at the pier-cap (leg base) level; segment hangs from the spreader and is lowered/raised
  function makeGantry(len, width, legH) {
    const g = KIT.createLaunchingGantry(THREE, len, width, legH);
    const { trolley, spreader } = g.userData;
    const cables = trolley.children.filter((c) => c.isMesh && c.geometry?.parameters?.radiusTop === 0.035);
    const segD = 2.0;
    const seg = KIT.createBoxSegment(THREE, 3, Math.max(3.5, width * 0.92), segD);
    seg.position.y = -0.6 - segD;
    spreader.add(seg);
    trolley.add(beaconMesh(-0.2, 2.0, 0.9));
    bake(trolley, [spreader, ...cables]);
    bake(g, [trolley]);
    const lo = legH + 0.6 + segD, hi = g.userData.topY - 1.5;
    g.userData.anim = (o, t, ph) => {
      const u = 0.5 + 0.5 * Math.sin(t * 0.05 + ph);
      o.userData.setTrolley(-len / 2 + 2.5 + u * (len - 5));
      o.userData.setHookY(hi + (lo - hi) * (0.5 + 0.5 * Math.sin(t * 0.13 + ph * 1.7)));
    };
    return g;
  }

  function makeTrailer(width) {
    const g = KIT.createSegmentTrailer(THREE, 3, width);
    const seg = KIT.createBoxSegment(THREE, 3, Math.min(width, 8), 2.0);
    seg.position.set(g.userData.loadX ?? 0, g.userData.deckY ?? 1.15, 0);
    seg.rotation.y = Math.PI / 2; // segment carried across the bed
    g.add(seg);
    g.add(beaconMesh(KIT_CAB_X(g), 3.12, 0));
    return bake(g);
  }
  const KIT_CAB_X = (g) => { const b = new THREE.Box3().setFromObject(g); return b.max.x - 1.2; };

  // ------------------------------------------------------------ barricades (kit metal-sheet panels, instanced per material)
  const BAR_LEN = 4;
  const barParts = (() => {
    const g = bake(KIT.createBarricade(THREE, BAR_LEN));
    return g.children.filter((m) => m.isMesh).map((m) => ({ geo: m.geometry, mat: m.material }));
  })();
  let barMeshes = [], barCap = 0;
  function ensureBarCapacity(n) {
    if (barMeshes.length && barCap >= n) return;
    barCap = Math.max(256, 2 ** Math.ceil(Math.log2(n || 1)));
    for (const m of barMeshes) { group.remove(m); m.dispose(); }
    barMeshes = barParts.map(({ geo, mat }) => {
      const im = new THREE.InstancedMesh(geo, mat, barCap);
      im.name = 'barricades';
      im.castShadow = true;
      im.frustumCulled = false;
      im.count = 0;
      group.add(im);
      return im;
    });
  }
  ensureBarCapacity(256);
  // barricade panel matrices along a plan polyline [[x,y]...] (panels BAR_LEN long, scene ground y = h)
  function barricadeLine(pts, h = 0, out = []) {
    let carry = BAR_LEN / 2;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const L = Math.hypot(bx - ax, by - ay);
      if (L < 1e-3) continue;
      const yaw = Math.atan2(by - ay, bx - ax);
      let s = carry;
      for (; s < L; s += BAR_LEN) {
        const t = s / L;
        out.push(new THREE.Matrix4().makeRotationY(yaw).setPosition(ax + (bx - ax) * t, h + GZ(ax + (bx - ax) * t, ay + (by - ay) * t), -(ay + (by - ay) * t)));
      }
      carry = s - L;
    }
    return out;
  }

  // ------------------------------------------------------------ pooling
  const pools = new Map(); // key -> [obj]
  const factories = new Map(); // key -> () => obj
  function acquire(key, factory) {
    const free = pools.get(key);
    let o = free && free.pop();
    if (!o) { o = factory(); o.userData.poolKey = key; }
    o.visible = true;
    o.position.set(0, 0, 0); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1);
    group.add(o);
    return o;
  }
  function release(o) {
    group.remove(o);
    o.visible = false;
    const k = o.userData.poolKey;
    if (!pools.has(k)) pools.set(k, []);
    pools.get(k).push(o);
  }
  const place = (o, x, y, z, yaw) => { o.position.set(x, z + GZ(x, y), -y); o.rotation.y = yaw; return o; };
  const rot = (a, lx, ly) => [lx * Math.cos(a) - ly * Math.sin(a), lx * Math.sin(a) + ly * Math.cos(a)];

  // ------------------------------------------------------------ per-component site builders
  const structKind = new Map((structures ?? []).map((s) => [s.id, s.kind]));
  let phaseSeed = 0;
  const footprint = (g) => (g.kind === 'cyl' ? [g.r, g.r] : g.size ? [g.size[0] / 2, g.size[1] / 2] : [2, 2]);

  function pathInfo(path) {
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    const L = cum[cum.length - 1];
    const at = (s) => {
      s = Math.min(Math.max(s, 0), L);
      let i = 1;
      while (i < path.length - 1 && cum[i] < s) i++;
      const d = cum[i] - cum[i - 1] || 1, t = (s - cum[i - 1]) / d, a = path[i - 1], b = path[i];
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, z: (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t, yaw: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    };
    return { L, at };
  }

  // movers: equipment travelling back and forth along a path segment
  function mover(o, info, s0, s1, speed, yOff = 0) {
    return { o, info, s0, s1, speed, yOff, u: Math.random() };
  }

  function buildSite(c, st) {
    const g = c.geom, e = { objs: [], bars: [], movers: [], ph: (phaseSeed++ * 2.39996) % (Math.PI * 2), comp: c };
    const add = (key, factory) => { const o = acquire(key, factory); e.objs.push(o); return o; };
    const prog = (st?.progress ?? 50) / 100;
    switch (c.type) {
      case 'foundation': {
        const [cx, cy] = g.c, a = g.a ?? 0, [hx, hy] = footprint(g);
        const [px, py] = rot(a, -hx * 0.5, -hy * 0.5);
        const rig = add('rig', () => makePilingRig());
        const [ox, oy] = rot(a, -3.25, 0);
        place(rig, cx + px + ox, cy + py + oy, 0, a);
        const cageL = add('cage:lying', () => { const o = new THREE.Group(); const c = makeRebarCage(0.55, 9); c.rotation.z = Math.PI / 2; c.position.set(4.5, 0.6, 0); o.add(c); return o; });
        const [lx, ly] = rot(a, 0, -(hy + 2.5));
        place(cageL, cx + lx, cy + ly, 0, a);
        const heap = add('heap', () => makeHeap());
        const [qx, qy] = rot(a, hx + 2.5, hy + 1.5);
        place(heap, cx + qx, cy + qy, 0, a);
        // barricade ring enclosing pile cap + rig
        const ex = hx + 9, ey = hy + 4.5;
        const ring = [[-ex, -ey], [ex * 0.55, -ey], [ex * 0.55, ey], [-ex, ey], [-ex, -ey]].map(([lx, ly]) => { const [rx, ry] = rot(a, lx, ly); return [cx + rx, cy + ry]; });
        barricadeLine(ring, 0, e.bars);
        break;
      }
      case 'pier': {
        const [cx, cy] = g.c, a = g.a ?? 0, [hx, hy] = footprint(g);
        const crane = add('crane', () => makeCrane());
        const [ox, oy] = rot(a, hx + 9, 0);
        place(crane, cx + ox, cy + oy, 0, a + Math.PI);
        const H = Math.max(1, g.z1 - g.z0);
        const cage = add(`cage:${hx.toFixed(1)}`, () => makeRebarCage(Math.max(0.4, hx * 0.82), 3.2));
        const scaf = add(`scaf:2:2:${Math.round(H + 2)}`, () => makeScaffold(1.8, 1.8, Math.round(H + 2)));
        const [sx, sy] = rot(a, 0, hy + 1.4);
        place(cage, cx, cy, 0, a);
        place(scaf, cx + sx, cy + sy, 0, a);
        e.progress = (p) => {
          const top = g.z0 + H * Math.max(0.12, p);
          cage.position.y = top - 0.4 + GZ(cx, cy);
          scaf.scale.y = Math.max(0.15, (top + 1) / (H + 2));
        };
        e.progress(prog);
        break;
      }
      case 'pier_cap':
      case 'abutment': {
        const [cx, cy] = g.c, a = g.a ?? 0, [hx, hy] = footprint(g);
        const crane = add('crane', () => makeCrane());
        const [ox, oy] = rot(a, -(hx + 10), hy * 0.4);
        place(crane, cx + ox, cy + oy, 0, a);
        if (c.type === 'pier_cap' && g.z0 > 1.5) {
          const w = Math.round((hx * 2 + 1) * 2) / 2, d = Math.round((hy * 2 + 1) * 2) / 2, h = Math.round(g.z0 * 2) / 2;
          const stg = add(`scaf:${w}:${d}:${h}`, () => makeScaffold(w, d, h));
          place(stg, cx, cy, 0, a);
        } else {
          const exc = add('exc', () => makeExcavator());
          const [qx, qy] = rot(a, hx + 6, 0);
          place(exc, cx + qx, cy + qy, 0, a + Math.PI);
        }
        break;
      }
      case 'span': {
        const path = g.path ?? [];
        if (path.length < 2) break;
        const info = pathInfo(path);
        const p0 = path[0], p1 = path[path.length - 1];
        const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        const yaw = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
        const mid = info.at(info.L / 2);
        const kind = structKind.get(c.structure);
        const ramp = kind ? kind === 'ramp' : (chord < 20 || (g.width ?? 8) < 6);
        if (!ramp && chord >= 12) {
          const len = Math.round(chord), wd = Math.round(g.width ?? 10), legH = 6;
          const deckZ = (p0[2] + p1[2]) / 2, depth = g.depth ?? 1.8;
          const gan = add(`gantry:${len}:${wd}`, () => makeGantry(len, wd, legH));
          place(gan, (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, Math.max(0, deckZ - depth - 0.2), yaw);
          // segment delivery: low-bed trailer parked beside the span
          const tr = add(`trailer:${Math.min(8, wd)}`, () => makeTrailer(Math.min(8, wd)));
          const [ox, oy] = rot(yaw, len * 0.15, -(wd / 2 + 4.5));
          place(tr, mid.x + ox, mid.y + oy, 0, yaw);
        } else {
          const crane = add('crane', () => makeCrane());
          const [ox, oy] = rot(mid.yaw, 0, (g.width ?? 8) / 2 + 8);
          place(crane, mid.x + ox, mid.y + oy, 0, mid.yaw - Math.PI / 2);
        }
        break;
      }
      case 'deck_slab': {
        const poly = g.poly ?? [];
        if (!poly.length) break;
        const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
        for (const k of [0, 2]) {
          const v = poly[k % poly.length];
          const dx = v[0] - cx, dy = v[1] - cy, L = Math.hypot(dx, dy) || 1;
          const crane = add('crane', () => makeCrane());
          place(crane, v[0] + (dx / L) * 10, v[1] + (dy / L) * 10, 0, Math.atan2(-dy, -dx));
        }
        break;
      }
      case 'approach': {
        const path = g.path ?? [];
        if (path.length < 2) break;
        const info = pathInfo(path), mid = info.at(info.L / 2);
        const exc = add('exc', () => makeExcavator());
        const [ox, oy] = rot(mid.yaw, 0, (g.width ?? 8) / 2 + 5);
        place(exc, mid.x + ox, mid.y + oy, 0, mid.yaw - Math.PI / 2);
        const rol = add('roller', () => makeRoller());
        e.movers.push(mover(rol, info, info.L * 0.3, info.L * 0.7, 1.1));
        break;
      }
      case 'service_road':
      case 'footpath_drain': {
        const l = g.l ?? [], r = g.r ?? [];
        const n = Math.min(l.length, r.length);
        if (n < 2) break;
        // outward offset 0.6 m beyond each edge
        const offs = (A, B) => A.slice(0, n).map((p, i) => {
          const q = B[i], dx = p[0] - q[0], dy = p[1] - q[1], d = Math.hypot(dx, dy) || 1;
          return [p[0] + (dx / d) * 0.6, p[1] + (dy / d) * 0.6];
        });
        const h = c.type === 'service_road' ? 0.25 : 0.45;
        barricadeLine(offs(l, r), h, e.bars);
        barricadeLine(offs(r, l), h, e.bars);
        const cl = l.slice(0, n).map((p, i) => [(p[0] + r[i][0]) / 2, (p[1] + r[i][1]) / 2, h]);
        const info = pathInfo(cl);
        if (c.type === 'service_road') {
          const rol = add('roller', () => makeRoller());
          e.movers.push(mover(rol, info, info.L * 0.15, info.L * 0.85, 1.3));
        } else {
          const ex = add('miniexc', () => makeExcavator(0.65));
          const m = info.at(info.L * (0.3 + 0.4 * ((phaseSeed * 0.618) % 1)));
          place(ex, m.x, m.y, 0, m.yaw);
        }
        break;
      }
      default: break;
    }
    for (const o of e.objs) if (o.userData.anim) o.userData.phase = e.ph;
    return e;
  }

  // ------------------------------------------------------------ apply / update
  const active = new Map(); // compId -> entry
  let compIndex = null, compSrc = null;
  function indexComponents(components) {
    if (components === compSrc && compIndex) return compIndex;
    compSrc = components;
    if (components instanceof Map) compIndex = components;
    else if (Array.isArray(components)) compIndex = new Map(components.map((c) => [c.id, c]));
    else compIndex = new Map(Object.entries(components ?? {}));
    return compIndex;
  }
  const statusOf = (s) => s?.status ?? (s?.progress >= 100 ? 'completed' : s?.progress > 0 ? 'in_progress' : 'not_started');

  function rebuildBarricades() {
    let n = 0;
    for (const e of active.values()) n += e.bars.length;
    ensureBarCapacity(n);
    let i = 0;
    if (barricades) for (const e of active.values()) for (const m of e.bars) { for (const im of barMeshes) im.setMatrixAt(i, m); i++; }
    for (const im of barMeshes) { im.count = i; im.instanceMatrix.needsUpdate = true; }
  }

  function apply(stateComponents, components) {
    const sc = stateComponents?.components && typeof stateComponents.components === 'object' && !('progress' in stateComponents.components) ? stateComponents.components : stateComponents ?? {};
    const comps = indexComponents(components);
    let changed = false;
    const want = new Set();
    for (const [id, s] of Object.entries(sc)) {
      if (statusOf(s) !== 'in_progress') continue;
      if (want.size >= maxSites) break;
      if (comps.has(id)) want.add(id);
    }
    for (const [id, e] of active) {
      if (want.has(id)) continue;
      for (const o of e.objs) release(o);
      active.delete(id);
      changed = true;
    }
    for (const id of want) {
      const st = sc[id];
      let e = active.get(id);
      if (!e) {
        e = buildSite(comps.get(id), st);
        active.set(id, e);
        changed = true;
      } else if (e.progress && st?.progress !== e.lastP) e.progress((st?.progress ?? 50) / 100);
      e.lastP = st?.progress;
    }
    if (changed) rebuildBarricades();
  }

  let t = 0, blink = 0;
  function update(dt) {
    if (!group.visible) return;
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    t += dt;
    blink += dt;
    const on = Math.floor(blink / 0.45) % 2 === 0;
    MAT.beaconA.emissiveIntensity = on ? 2.2 : 0.1;
    MAT.beaconB.emissiveIntensity = on ? 0.1 : 2.2;
    for (const e of active.values()) {
      for (const o of e.objs) if (o.userData.anim) o.userData.anim(o, t, o.userData.phase ?? 0);
      for (const m of e.movers) {
        const span = m.s1 - m.s0;
        if (span <= 0) continue;
        m.u += (dt * m.speed) / span;
        const k = m.u % 2, fwd = k < 1, s = m.s0 + span * (fwd ? k : 2 - k);
        const p = m.info.at(s);
        m.o.position.set(p.x, p.z + m.yOff + GZ(p.x, p.y), -p.y);
        m.o.rotation.y = p.yaw; // roller reverses without turning round
      }
    }
  }

  function setVisible(v) { group.visible = !!v; }

  function stats() {
    let objs = 0, meshes = 0;
    for (const e of active.values()) for (const o of e.objs) { objs++; o.traverse((x) => { if (x.isMesh) meshes++; }); }
    return { sites: active.size, objects: objs, meshes, barricades: barMeshes[0]?.count ?? 0, drawCalls: meshes + barMeshes.length };
  }

  function dispose() {
    scene.remove(group);
    const geos = new Set();
    const all = [...[...active.values()].flatMap((e) => e.objs), ...[...pools.values()].flat()];
    for (const o of all) o.traverse((x) => { if (x.isMesh) geos.add(x.geometry); });
    for (const g of geos) g.dispose();
    for (const p of barParts) p.geo.dispose(); for (const m of barMeshes) m.dispose();
    for (const m of Object.values(MAT)) m.dispose();
    active.clear(); pools.clear();
  }

  return { apply, update, setVisible, dispose, group, stats };
}

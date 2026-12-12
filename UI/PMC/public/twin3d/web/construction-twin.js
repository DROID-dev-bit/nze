// Construction twin: the 3D viewer (twin/index.html, served at /construction?p=<project>) built up over time.
// The schedule is the one rotary-live-progress-monitoring.vercel.app plays (work_progress/web/data:
// model.json + timeline.json, served here at /salem-progress/data/). Every proposed element of the viewer (pier
// columns, caps, portal beams, deck, barriers, finishing) is matched to its scheduled component by position, so:
//   not started -> translucent ghost, in progress -> builds up in yellow, completed -> the viewer's own material.
// On the last report every component is complete and the scene is exactly the viewer's.

const DATA = '/progress3d/data/';
const TYPE_ROWS = [
  ['pile', 'Piles', ['foundation']],
  ['foundation', 'Pile caps', ['foundation']],
  ['pier', 'Pier columns', ['pier']],
  ['pier_cap', 'Pier caps', ['pier_cap']],
  ['span', 'Deck spans', ['span', 'deck_slab']],
  ['approach', 'Approaches & abutments', ['approach', 'abutment']],
  ['road', 'At-grade roads & drains', ['service_road', 'footpath_drain']],
];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtD = iso => new Date(iso + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export async function init(T) {
  const { THREE, scene, D, $, U } = T;
  const [model, tlDemo, man] = await Promise.all(['model.json', 'timeline.json', 'manifest.json']
    .map(f => fetch(DATA + f, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.json(); })));
  const tlReal = await fetch(`/twin3d/projects/${encodeURIComponent(T.PID)}/construction_timeline.json`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
  const tl = tlReal || tlDemo, REAL = !!tlReal;

  // ------------------------------------------------------------ time axis (days from project start)
  const t0 = Date.parse(tl.project_start + 'T00:00Z');
  const dnum = iso => (Date.parse(iso + 'T00:00Z') - t0) / 864e5;
  const dstr = d => new Date(t0 + Math.round(d) * 864e5).toISOString().slice(0, 10);
  const SCH = tl.schedule;

  // ------------------------------------------------------------ components in viewer coordinates
  // work_progress local = (E - easting, N - northing); viewer local = (E - origin[0], N - origin[1]); world = (x, h, -y)
  const vo = (D.meta.utmOrigin || D.meta.origin || [0, 0]), wo = man.project.origin;
  const OX = wo.easting - vo[0], OY = wo.northing - vo[1];
  const P = ([x, y]) => [x + OX, y + OY];
  const comps = model.components.map((c, i) => {
    const s = SCH[c.id] || c.schedule || {};
    const o = { i, id: c.id, name: c.name, type: c.type, group: c.group, g: c.geom, deck: c.deck_level || 9,
      s: dnum(s.actual_start || s.planned_start), f: dnum(s.actual_finish || s.planned_finish),
      bar: s.barrier && s.barrier.map(dnum), surf: s.surfacing && s.surfacing.map(dnum), pf: s.piles_finish ? dnum(s.piles_finish) : null, piles: s.piles || 0 };
    if (!(o.f > o.s)) o.f = o.s + 1;
    return o;
  });
  const of = (...t) => comps.filter(c => t.includes(c.type));
  const fly = comps.filter(c => c.group === 'flyover');
  const flyDone = Math.max(...fly.map(c => c.f));
  const lastDay = Math.max(...comps.map(c => c.f), ...Object.values(tl.intervals).map(v => v.frames[v.frames.length - 1].day));
  const near = (list, x, y) => { let b = null, bd = 1e18; for (const c of list) { const [cx, cy] = c.xy, d = (cx - x) ** 2 + (cy - y) ** 2; if (d < bd) { bd = d; b = c; } } return b; };
  for (const c of comps) {
    const g = c.g;
    if (g.c) c.xy = P(g.c);
    else if (g.path) { const m = g.path[Math.floor(g.path.length / 2)]; c.xy = P(m); c.h = m[2]; }
    else if (g.poly) { const a = g.poly.map(P); c.xy = [a.reduce((s, p) => s + p[0], 0) / a.length, a.reduce((s, p) => s + p[1], 0) / a.length]; c.h = g.top; }
    else if (g.l) { const m = g.l[Math.floor(g.l.length / 2)], n = g.r[Math.floor(g.r.length / 2)]; c.xy = P([(m[0] + n[0]) / 2, (m[1] + n[1]) / 2]); c.h = 0; }
    else c.xy = [0, 0];
  }
  const piers = of('pier'), caps = of('pier_cap'), founds = of('foundation');

  // deck lookup: spans / approaches as 3D polylines, junction slab as polygon; 25 m grid
  const SEG = [], CELL = 25, grid = new Map();
  const key = (i, j) => i + ',' + j;
  for (const c of of('span', 'approach')) {
    const pts = c.g.path.map(p => { const [x, y] = P(p); return [x, y, p[2]]; });
    let L = 0; const cum = [0]; for (let k = 1; k < pts.length; k++) { L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); cum.push(L); }
    const hw = (c.g.width || 10) / 2;
    for (let k = 1; k < pts.length; k++) SEG.push({ c, a: pts[k - 1], b: pts[k], la: cum[k - 1], lb: cum[k], L: L || 1, hw });
  }
  const slabs = of('deck_slab').map(c => { const poly = c.g.poly.map(P); const xs = poly.map(p => p[0]); return { c, poly, top: c.g.top, x0: Math.min(...xs), x1: Math.max(...xs) }; });
  SEG.forEach((sg, n) => {
    const pad = sg.hw + 15;
    const i0 = Math.floor((Math.min(sg.a[0], sg.b[0]) - pad) / CELL), i1 = Math.floor((Math.max(sg.a[0], sg.b[0]) + pad) / CELL);
    const j0 = Math.floor((Math.min(sg.a[1], sg.b[1]) - pad) / CELL), j1 = Math.floor((Math.max(sg.a[1], sg.b[1]) + pad) / CELL);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = key(i, j); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(n); }
  });
  const inPoly = (x, y, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  // -> { c, r } : component and position along it (0..1); null when nothing within reach
  function deckAt(x, y, h) {
    let best = null, bc = 40;
    for (const s of slabs) if (inPoly(x, y, s.poly)) { const cost = 0.5 * Math.abs(h - s.top); if (cost < bc) { bc = cost; best = { c: s.c, r: (x - s.x0) / Math.max(1, s.x1 - s.x0) }; } }
    const list = grid.get(key(Math.floor(x / CELL), Math.floor(y / CELL)));
    if (list) for (const n of list) {
      const sg = SEG[n], ax = sg.a[0], ay = sg.a[1], dx = sg.b[0] - ax, dy = sg.b[1] - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      const d = Math.hypot(x - ax - dx * t, y - ay - dy * t), z = sg.a[2] + (sg.b[2] - sg.a[2]) * t;
      const cost = Math.max(0, d - sg.hw) + 0.5 * Math.abs(h - z) + 0.01 * d;
      if (cost < bc) { bc = cost; best = { c: sg.c, r: (sg.la + (sg.lb - sg.la) * t) / sg.L }; }
    }
    if (best) return best;
    // beyond every drawn span (ramp ends the schedule does not list): the nearest span / approach in plan
    let bd = 1e18;
    for (const sg of SEG) {
      const ax = sg.a[0], ay = sg.a[1], dx = sg.b[0] - ax, dy = sg.b[1] - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)), d = (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2;
      if (d < bd) { bd = d; best = { c: sg.c, r: t >= 1 ? 1 : (sg.la + (sg.lb - sg.la) * t) / sg.L, far: true }; }
    }
    return best;
  }
  // strict: only when (x, y, h) is on a proposed deck surface (vehicles); -> finishing end day, or null
  const onDeckCache = new Map();
  function deckOpenDay(x, y, h) {
    const k = Math.round(x / 4) + ',' + Math.round(y / 4) + ',' + Math.round(h / 2);
    if (onDeckCache.has(k)) return onDeckCache.get(k);
    let best = null, bc = 1e9;
    for (const s of slabs) if (Math.abs(h - s.top) < 3.5 && inPoly(x, y, s.poly)) { best = s.c; bc = 0; }
    const list = grid.get(key(Math.floor(x / CELL), Math.floor(y / CELL)));
    if (list && !best) for (const n of list) {
      const sg = SEG[n], ax = sg.a[0], ay = sg.a[1], dx = sg.b[0] - ax, dy = sg.b[1] - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      const d = Math.hypot(x - ax - dx * t, y - ay - dy * t), z = sg.a[2] + (sg.b[2] - sg.a[2]) * t;
      if (d <= sg.hw + 2 && Math.abs(h - z) < 3.5 && d < bc) { bc = d; best = sg.c; }
    }
    const v = best ? best.f : null; onDeckCache.set(k, v); return v;
  }
  // stage windows inside a span's schedule: deck first, then crash barriers, then surfacing / markings / planting
  const WIN = { deck: [0, 0.75], barriers: [0.6, 1], finishing: [0.85, 1] };
  const FALLBACK = { s: flyDone - 45, f: flyDone };

  // ------------------------------------------------------------ shader: ghost / in progress / as built
  const CU = { uDay: { value: 0 }, uGhost: { value: 1 } };
  const wrapped = new WeakSet();
  function wrap(mat, depth) {
    if (!mat || wrapped.has(mat)) return; wrapped.add(mat);
    const ob = mat.onBeforeCompile, kf = mat.customProgramCacheKey;
    mat.onBeforeCompile = function (sh, r) {
      if (ob) ob.call(this, sh, r);
      if (!sh.vertexShader.includes('#include <begin_vertex>') || !sh.fragmentShader.includes('void main() {')) return;
      sh.uniforms.uDay = CU.uDay; sh.uniforms.uGhost = CU.uGhost; sh.uniforms.uClk = U.uClock;
      sh.vertexShader = sh.vertexShader.replace('void main() {', 'attribute vec4 aCon; varying vec4 vCon; varying vec3 vWPc;\nvoid main() {')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCon=aCon; if(aCon.z<-0.5 && aCon.z>-1.5) vCon.z=clamp(position.y,0.,1.);')
        .replace('#include <project_vertex>', '#include <project_vertex>\n{ vec4 cw=vec4(transformed,1.0);\n#ifdef USE_INSTANCING\ncw=instanceMatrix*cw;\n#endif\nvWPc=(modelMatrix*cw).xyz; }');
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', `uniform float uDay,uGhost,uClk; varying vec4 vCon; varying vec3 vWPc;
void main() {
  float cK=clamp((uDay-vCon.x)/max(vCon.y-vCon.x,0.5),0.,1.), cG=0., cA=0., cF=0.;
  if(uDay<vCon.x || (uDay<vCon.y && vCon.z>cK+0.002)) cG=1.; else if(uDay<vCon.y) cA=1.;
  ${depth ? 'if(cG>0.5) discard;' : 'if(cG>0.5){ if(uGhost<0.5) discard; if(mod(floor(gl_FragCoord.x),3.)+mod(floor(gl_FragCoord.y),3.)>0.5) discard; }'}`);
      if (!depth) sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>', `#include <dithering_fragment>
  if(cG>0.5) gl_FragColor.rgb=vec3(0.55,0.78,1.0);
  else {
    // deck built but not yet surfaced: bare concrete riding surface (asphalt, markings come with the finishing)
    if(uDay<vCon.w) gl_FragColor.rgb=mix(gl_FragColor.rgb,vec3(0.60,0.59,0.56)*(0.85+0.15*fract(sin(dot(floor(vWPc.xz*0.5),vec2(12.9898,78.233)))*43758.5453)),0.9);
    if(cA>0.5){
      gl_FragColor.rgb*=0.82;                                                      // fresh (wet) concrete, darker
      if(vCon.z<0.0) gl_FragColor.rgb=mix(gl_FragColor.rgb,vec3(0.33,0.36,0.40),0.75);   // cast inside steel shuttering
      else if(abs(vCon.z-cK)<0.012 && cK<0.999) gl_FragColor.rgb=mix(gl_FragColor.rgb,vec3(1.0,0.77,0.0),0.55+0.25*sin(uClk*3.0));   // work front
    }
  }`);
    };
    mat.customProgramCacheKey = function () { return (kf ? kf.call(this) : '') + '|con' + (depth ? 'd' : ''); };
    mat.needsUpdate = true;
  }
  const mats = m => Array.isArray(m) ? m : [m];

  // split long triangles (plan length) so the schedule can change along a deck: one window per vertex
  function subdivide(geo, maxE) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const names = Object.keys(g.attributes);
    if (names.some(n => g.attributes[n].isInterleavedBufferAttribute)) return g;
    const src = names.map(n => ({ n, a: g.attributes[n].array, s: g.attributes[n].itemSize, ctor: g.attributes[n].array.constructor, norm: g.attributes[n].normalized }));
    const out = src.map(() => []), pos = g.attributes.position.array, nv = g.attributes.position.count;
    const vtx = v => src.map(({ a, s }) => Array.prototype.slice.call(a, v * s, v * s + s));
    const emit = tri => { for (let k = 0; k < src.length; k++) for (const v of tri) for (const x of v[k]) out[k].push(x); };
    const split = (tri, depth) => {
      const p = tri.map(v => v[0]);
      const L = [[0, 1], [1, 2], [2, 0]].map(([a, b]) => Math.hypot(p[a][0] - p[b][0], p[a][2] - p[b][2]));
      const m = L.indexOf(Math.max(...L));
      if (L[m] <= maxE || depth > 12) { emit(tri); return; }
      const a = m, b = (m + 1) % 3, c = (m + 2) % 3;
      const mid = tri[a].map((at, k) => at.map((x, j) => (x + tri[b][k][j]) / 2));
      split([tri[a], mid, tri[c]], depth + 1); split([mid, tri[b], tri[c]], depth + 1);
    };
    let need = false;
    for (let i = 0; i < pos.length && !need; i += 9) { const d = (a, b) => Math.hypot(pos[i + a * 3] - pos[i + b * 3], pos[i + a * 3 + 2] - pos[i + b * 3 + 2]); if (d(0, 1) > maxE || d(1, 2) > maxE || d(0, 2) > maxE) need = true; }
    if (!need) return g;
    for (let t = 0; t + 2 < nv; t += 3) split([vtx(t), vtx(t + 1), vtx(t + 2)], 0);
    const ng = new THREE.BufferGeometry();
    src.forEach((sa, k) => ng.setAttribute(sa.n, new THREE.BufferAttribute(new sa.ctor(out[k]), sa.s, sa.norm)));
    return ng;
  }

  // ------------------------------------------------------------ tag every proposed element with its schedule
  const v3 = new THREE.Vector3(), m4 = new THREE.Matrix4();
  const tStart = performance.now(); let nVert = 0, nInst = 0, nMiss = 0; const missAt = new Map();
  const groupsP = T.groups.proposed;
  const winFor = (comp, x, y, h) => {        // -> [start, finish, r]
    if (comp === 'piers') { const c = near(piers, x, y); return c ? [c.s, c.f, -1] : [FALLBACK.s, FALLBACK.f, -1]; }
    if (comp === 'caps') { const c = near(caps, x, y); return c ? [c.s, c.f, -2] : [FALLBACK.s, FALLBACK.f, -2]; }
    const w = WIN[comp] || WIN.finishing, hit = deckAt(x, y, h);
    if (hit && hit.far) nMiss++;
    if (!hit) { const mk = Math.round(x / 100) + ',' + Math.round(y / 100); missAt.set(mk, (missAt.get(mk) || 0) + 1); return [FALLBACK.s + (FALLBACK.f - FALLBACK.s) * w[0], FALLBACK.f, 0]; }
    const c = hit.c, d = c.f - c.s, rr = comp === 'deck' || comp === 'barriers' || comp === 'finishing' ? hit.r : 0;
    if (REAL && comp === 'deck') return [c.s, c.f, rr];
    if (REAL && comp === 'barriers' && c.bar) return [c.bar[0], c.bar[1], rr];
    if (REAL && c.surf) return [c.surf[0], c.surf[1], rr];
    return [c.s + d * w[0], c.s + d * w[1], rr];
  };
  const seenGeo = new WeakSet(), vPiers = [];
  const meshes = []; groupsP.traverse(o => { if (o.isMesh) meshes.push(o); });
  for (const o of meshes) {
    const comp = (mats(o.material)[0].userData || {}).comp || 'finishing';
    o.updateMatrixWorld(true);
    if (o.isInstancedMesh) {
      if (seenGeo.has(o.geometry)) o.geometry = o.geometry.clone();
      seenGeo.add(o.geometry);
      const n = o.count, a = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        o.getMatrixAt(i, m4); v3.set(0, 0, 0).applyMatrix4(m4).applyMatrix4(o.matrixWorld);
        const [s, f, r] = winFor(comp, v3.x, -v3.z, v3.y); a.set([s, f, r, 0], i * 4);
        if (comp === 'piers') { const M = new THREE.Matrix4().multiplyMatrices(o.matrixWorld, m4), p = new THREE.Vector3(), q = new THREE.Quaternion(), z = new THREE.Vector3(); M.decompose(p, q, z); vPiers.push({ p, q, H: z.y, s, f }); }
      }
      o.geometry.setAttribute('aCon', new THREE.InstancedBufferAttribute(a, 4)); nInst += n;
    } else {
      let g = o.geometry;
      if (comp === 'caps') {                   // portal cross beam: one window for the whole beam (latest cap under it)
        g.computeBoundingBox(); const b = g.boundingBox.clone().applyMatrix4(o.matrixWorld);
        const cx = (b.min.x + b.max.x) / 2, cy = -(b.min.z + b.max.z) / 2, R = Math.hypot(b.max.x - b.min.x, b.max.z - b.min.z) / 2 + 6;
        const under = caps.filter(c => Math.hypot(c.xy[0] - cx, c.xy[1] - cy) < R);
        const s = under.length ? Math.min(...under.map(c => c.s)) : (near(caps, cx, cy) || FALLBACK).s;
        const f = under.length ? Math.max(...under.map(c => c.f)) : (near(caps, cx, cy) || FALLBACK).f;
        if (seenGeo.has(g)) g = o.geometry = g.clone();
        const n = g.attributes.position.count, a = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) a.set([s, f, -2, 0], i * 4);
        g.setAttribute('aCon', new THREE.BufferAttribute(a, 4)); seenGeo.add(g); nVert += n;
      } else {
        g = subdivide(g, comp === 'deck' ? 10 : 16);
        if (g !== o.geometry) { const old = o.geometry; o.geometry = g; if (!seenGeo.has(old)) old.dispose(); }
        else if (seenGeo.has(g)) { g = o.geometry = g.clone(); }
        const asphalt = comp === 'deck' && !!mats(o.material)[0].map;
        seenGeo.add(g);
        const p = g.attributes.position, n = p.count, a = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) {
          v3.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
          const [s, f, r] = winFor(comp, v3.x, -v3.z, v3.y);
          a.set([s, f, r, asphalt ? winFor('finishing', v3.x, -v3.z, v3.y)[1] : 0], i * 4);
        }
        g.setAttribute('aCon', new THREE.BufferAttribute(a, 4)); nVert += n;
      }
    }
    for (const m of mats(o.material)) wrap(m, false);
    if (o.customDepthMaterial) wrap(o.customDepthMaterial, true);
  }
  if (nMiss) console.log('construction twin: untracked deck (100 m cells, count):', JSON.stringify([...missAt].sort((p, q) => q[1] - p[1]).slice(0, 12)));
  // a wrapped material may also be used outside the proposed corridor: those meshes are always "complete"
  scene.traverse(o => {
    if (!o.isMesh || o.geometry.attributes.aCon || !mats(o.material).some(m => wrapped.has(m))) return;
    const n = o.isInstancedMesh ? o.count : o.geometry.attributes.position.count, a = new Float32Array(n * 4).fill(-1);
    if (seenGeo.has(o.geometry)) o.geometry = o.geometry.clone();
    o.geometry.setAttribute('aCon', o.isInstancedMesh ? new THREE.InstancedBufferAttribute(a, 4) : new THREE.BufferAttribute(a, 4));
  });
  console.log(`construction twin: ${meshes.length} meshes, ${nVert.toLocaleString()} vertices, ${nInst} instances tagged (${nMiss} beyond the drawn spans, timed with the nearest span) in ${Math.round(performance.now() - tStart)} ms`);

  // sign boards on the deck appear with the deck finishing; deck traffic once the whole flyover is open
  for (const g of T.boardGroups) {
    const b = new THREE.Box3().setFromObject(g), c = b.getCenter(new THREE.Vector3());
    g.userData.conF = winFor('finishing', c.x, -c.z, b.min.y)[1];
  }

  // ------------------------------------------------------------ site works shown only while they are under way
  const site = new THREE.Group(); site.name = 'constructionSite'; scene.add(site);
  // foundations: pile cap cast at ground, backfilled once the pier column above it is complete
  const fMat = new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.92 });
  // excavation around each pile cap while it is being built (soil, slightly sunk), and steel formwork on rising pier lifts
  const pitMat = new THREE.MeshStandardMaterial({ color: 0x5e4a37, roughness: 1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const pitIM = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.06, 1).translate(0, 0.03, 0), pitMat, founds.length);
  pitIM.frustumCulled = false; pitIM.receiveShadow = true;
  const fwMat = new THREE.MeshStandardMaterial({ color: 0x5b636c, roughness: 0.45, metalness: 0.6 });
  const fwRib = new THREE.MeshStandardMaterial({ color: 0xd8a400, roughness: 0.55, metalness: 0.3 });
  const fIM = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), fMat, founds.length);
  fIM.frustumCulled = false; fIM.castShadow = true; fIM.receiveShadow = true; site.add(fIM, pitIM);
  // steel column formwork: panels around the column with yellow walers every 1.2 m
  const fwGeo = new THREE.BoxGeometry(2.25, 1, 3.05).translate(0, 0.5, 0);
  const fwIM = new THREE.InstancedMesh(fwGeo, fwMat, Math.max(1, vPiers.length)); fwIM.frustumCulled = false; fwIM.castShadow = true;
  const walerIM = new THREE.InstancedMesh(new THREE.BoxGeometry(2.45, 0.16, 3.25), fwRib, Math.max(1, vPiers.length * 3)); walerIM.frustumCulled = false; walerIM.castShadow = true;
  site.add(fwIM, walerIM);
  founds.forEach(c => { const p = piers.find(q => q.id.replace(/\/P$/, '') === c.id.replace(/\/F$/, '')); c.until = p ? p.f : c.f + 60; });
  const fCol = new THREE.Color(), q4 = new THREE.Quaternion(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  // at-grade works: carriageway / drain-cum-footpath strips, highlighted while being laid
  // carriageway being laid: granular base course; drain-cum-footpath: open concrete channel
  const agMat = new THREE.MeshStandardMaterial({ color: 0x8c8272, roughness: 1, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const agDrain = new THREE.MeshStandardMaterial({ color: 0xa9a59c, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  const agMesh = new Map();
  for (const c of of('service_road', 'footpath_drain')) {
    const L = c.g.l.map(P), R = c.g.r.map(P), n = Math.min(L.length, R.length); if (n < 2) continue;
    const pos = [], idx = [];
    for (let k = 0; k < n; k++) { pos.push(L[k][0], T.TH(L[k][0], -L[k][1]) + 0.35, -L[k][1], R[k][0], T.TH(R[k][0], -R[k][1]) + 0.35, -R[k][1]); if (k) idx.push(2 * k - 2, 2 * k - 1, 2 * k, 2 * k - 1, 2 * k + 1, 2 * k); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    g.computeVertexNormals(); const m = new THREE.Mesh(g, c.type === 'footpath_drain' ? agDrain : agMat); m.receiveShadow = true; m.visible = false; m.renderOrder = 4; site.add(m); agMesh.set(c.i, m);
  }

  // site equipment: the Vercel monitor's own module (piling rigs, crawler cranes, launching gantries, segment
  // trailers, excavators, rollers) placed where work is under way; its frame is work_progress local -> shift by the origin offset
  const eqHost = new THREE.Group(); eqHost.name = 'siteEquipment'; eqHost.position.set(OX, 0, -OY); scene.add(eqHost);
  let equip = null;
  try {
    const mod = await import('/progress3d/js/activity.js');
    equip = mod.createSiteActivity({ THREE, scene: eqHost, structures: REAL ? model.structures.map(x => ({ ...x, kind: 'ramp' })) : model.structures, barricades: true });
    equip.group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  } catch (e) { console.warn('site equipment not loaded', e); }
  const eqState = () => {
    const st = {};
    for (const c of comps) if (day >= c.s && day < c.f) st[c.id] = { status: 'in_progress', progress: Math.round((day - c.s) / (c.f - c.s) * 100) };
    return st;
  };

  // ------------------------------------------------------------ page chrome (viewer template)
  document.title = 'Construction · ' + (D.meta.name || 'Corridor');
  const h1 = $('title').querySelector('h1'); h1.textContent = '3D Construction · ' + (D.meta.name || 'Corridor');
  for (const id of ['progbtn', 'prog', 'help']) { const el = $(id); if (el) el.style.setProperty('display', 'none', 'important'); }
  const css = document.createElement('style');
  css.textContent = `
#progbtn,#livebtn{display:none!important}#zoomctl{left:336px!important}
#conp{position:fixed;left:16px;top:64px;width:304px;padding:12px 14px 10px;font-size:12.5px;z-index:3;max-height:calc(100vh - 250px);overflow:auto}
#conp .eb{font-size:10.5px;letter-spacing:.12em;color:var(--mut);font-weight:700;text-transform:uppercase}
#conp .hero{display:flex;align-items:flex-end;gap:12px;margin:4px 0 6px}
#conp .hero b{font-size:34px;line-height:1;font-weight:800;color:#fff;font-variant-numeric:tabular-nums}
#conp .hero div{font-size:11.5px;color:var(--mut);line-height:1.4}
#conp .hero .vr{font-weight:700}#conp .vr.bad{color:#ff8a65}#conp .vr.ok{color:#8bd17c}
.cbar{position:relative;height:6px;background:#2a333d;border-radius:4px;margin:3px 0 2px}
.cbar i{position:absolute;left:0;top:0;bottom:0;background:var(--acc);border-radius:4px;transition:width .35s}
.cbar s{position:absolute;top:-3px;bottom:-3px;width:2px;background:#fff;opacity:.85;transition:left .35s}
#conp .pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:10px 0 4px}
#conp .pair .t{display:flex;justify-content:space-between;color:#dfe6ee}#conp .pair .t b{font-variant-numeric:tabular-nums}
#conp table{width:100%;border-collapse:collapse;margin-top:10px;font-variant-numeric:tabular-nums}
#conp th{font-size:10.5px;color:var(--mut);font-weight:700;text-align:right;padding:0 0 3px;letter-spacing:.04em}
#conp th:first-child,#conp td:first-child{text-align:left}
#conp td{padding:4px 0;border-top:1px solid var(--line);text-align:right;color:#dfe6ee}
#conp td.a{color:var(--acc);font-weight:700}
#conp .lg{display:flex;flex-direction:column;gap:5px;margin-top:10px;padding-top:9px;border-top:1px solid var(--line)}
#conp .lg .it{display:flex;align-items:center;gap:8px}
#conp .lg i{width:14px;height:14px;border-radius:3px;flex:none}
#conp .lg .sp{flex:1}
#conp .act{margin-top:10px;padding-top:9px;border-top:1px solid var(--line)}
#conp .act .h{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px}
#conp .act button{display:flex;width:100%;gap:8px;align-items:center;background:transparent;border:0;color:var(--txt);font:inherit;font-size:12px;padding:4px 2px;border-radius:5px;cursor:pointer;text-align:left}
#conp .act button:hover{background:rgba(255,255,255,.08)}
#conp .act button span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#conp .act button em{font-style:normal;color:var(--acc);font-weight:700;font-variant-numeric:tabular-nums}
#conp .act .more{color:var(--mut);font-size:11px;padding:3px 2px}
#contl{position:fixed;left:50%;transform:translateX(-50%);bottom:76px;width:min(860px,calc(100vw - 600px));min-width:420px;padding:9px 14px 8px;z-index:3;font-size:12px}
#contl .r1{display:flex;align-items:center;gap:10px}
#contl .tp{display:flex;gap:2px}
#contl .tp button{width:30px;height:28px;border:0;border-radius:6px;background:rgba(255,255,255,.07);color:var(--txt);cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
#contl .tp button:hover{background:rgba(255,255,255,.15)}
#contl .tp button.pl{background:var(--acc);color:#111;width:36px}
#contl .tp svg{width:14px;height:14px;fill:currentColor}
#contl .seg{display:flex;gap:3px}
#contl .seg button{border:1px solid var(--line);background:transparent;color:var(--txt);border-radius:6px;padding:5px 8px;font:600 11.5px inherit;font-family:inherit;cursor:pointer}
#contl .seg button.on{background:var(--acc);color:#111;border-color:var(--acc)}
#contl select{background:#1d252e;color:var(--txt);border:1px solid var(--line);border-radius:6px;padding:4px 6px;font:inherit;font-size:11.5px}
#contl .key{display:flex;gap:10px;color:var(--mut);font-size:11px;margin-left:auto}
#contl .key i{display:inline-block;width:16px;height:0;border-top:2px solid var(--acc);vertical-align:middle;margin-right:5px}
#contl .key i.pl{border-top:2px dashed #8b96a3}
#contl .dt{text-align:right;min-width:128px}
#contl .dt b{display:block;font-size:14px;color:#fff}#contl .dt span{color:var(--mut);font-size:11px}
#contl .sc{position:relative;margin-top:6px;height:58px;cursor:pointer}
#contl .sc svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
#contl .tip{position:absolute;top:-6px;transform:translate(-50%,-100%);background:#0e1218;border:1px solid var(--line);border-radius:6px;padding:5px 8px;font-size:11px;white-space:nowrap;pointer-events:none;display:none}
#contl .tip b{color:#fff}
#contl input[type=range]{display:block;margin:4px 0 0}
@media (max-width:1100px){#contl{width:calc(100vw - 32px);min-width:0;bottom:70px}#conp{display:none}}`;
  document.head.appendChild(css);
  const panel = document.createElement('div'); panel.id = 'conp'; panel.className = 'panel';
  panel.innerHTML = `<div class="eb">Construction progress</div>
  <div class="hero"><b id="cOv">0%</b><div><div id="cAsof">—</div><div id="cVar" class="vr">—</div></div></div>
  <div class="cbar" title="Planned by this date"><i id="cOvB"></i><s id="cOvP"></s></div>
  <div class="pair">
    <div><div class="t"><span>Flyover</span><b id="cFl">0%</b></div><div class="cbar"><i id="cFlB"></i><s id="cFlP"></s></div></div>
    <div><div class="t"><span>At-grade</span><b id="cAg">0%</b></div><div class="cbar"><i id="cAgB"></i><s id="cAgP"></s></div></div>
  </div>
  <table><thead><tr><th>Work item</th><th>Done</th><th>Active</th><th>Total</th></tr></thead><tbody id="cTb"></tbody></table>
  <div class="lg">
    <div class="it"><i style="background:linear-gradient(135deg,#c9c5bd 0 50%,#5d6066 50%)"></i><span class="sp">Planned complete</span></div>
    <div class="it"><i style="background:linear-gradient(#FFC400 0 25%,#7d7a73 25%)"></i><span class="sp">In progress (yellow line = pour level)</span></div>
    <div class="it"><i style="background:repeating-linear-gradient(45deg,#8cc7ff 0 1px,transparent 1px 4px);border:1px solid #8cc7ff"></i><span class="sp">Not started (ghost)</span><label class="sw"><input type="checkbox" id="cGhost" checked><span></span></label></div>
    <div class="it"><i style="background:#2B2E33;border:2px solid #FFC400"></i><span class="sp">Site equipment</span><label class="sw"><input type="checkbox" id="cEq" checked><span></span></label></div>
  </div>
  <div class="note" id="cSrc" style="margin-top:8px;line-height:1.4"></div>
  <div class="act"><div class="h"><span class="eb">Active work fronts</span><span class="note" id="cActN"></span></div><div id="cAct"></div></div>`;
  document.body.appendChild(panel);
  const bar = document.createElement('div'); bar.id = 'contl'; bar.className = 'panel';
  bar.innerHTML = `<div class="r1">
    <div class="tp"><button id="cFirst" title="First report"><svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg></button><button id="cPrev" title="Previous report"><svg viewBox="0 0 24 24"><path d="M17 5v14L6 12z"/></svg></button><button id="cPlay" class="pl" title="Play / pause (Space)"><svg viewBox="0 0 24 24" id="cPlayI"><path d="M7 5v14l12-7z"/></svg></button><button id="cNext" title="Next report"><svg viewBox="0 0 24 24"><path d="M7 5v14l11-7z"/></svg></button><button id="cLast" title="As built (last report)"><svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg></button></div>
    <div class="seg" id="cInt"><button data-k="15d" class="on">15-day</button><button data-k="1m">1-month</button></div>
    <select id="cSpd" title="Playback speed"><option value="2400">0.5×</option><option value="1300" selected>1×</option><option value="650">2×</option><option value="300">4×</option></select>
    <div class="key"><span><i></i>Planned (contractor’s programme)</span></div>
    <div class="dt"><b id="cDate">—</b><span id="cFrm">—</span></div>
  </div>
  <div class="sc" id="cSc"><svg id="cSvg" preserveAspectRatio="none"></svg><div class="tip" id="cTip"></div></div>
  <input type="range" id="cScrub" min="0" max="1" step="1" value="0" aria-label="Report date">`;
  document.body.appendChild(bar);

  // ------------------------------------------------------------ S-curve (cumulative % vs time)
  const svgNS = 'http://www.w3.org/2000/svg', svg = $('cSvg');
  const DD = tl.data_date ? dnum(tl.data_date) : null;
  const allFrames = tl.intervals['15d'].frames;
  function drawCurve() {
    const W = svg.clientWidth || 800, H = svg.clientHeight || 58, pt = 6, pb = 12;
    const X = d => d / lastDay * W, Y = v => pt + (1 - v / 100) * (H - pt - pb);
    const line = (k, plan) => allFrames.map((f, i) => (i ? 'L' : 'M') + X(f.day).toFixed(1) + ',' + Y((plan ? f.planned : f.summary).overall).toFixed(1)).join('');
    let h = '';
    for (const v of [0, 50, 100]) h += `<line x1="0" x2="${W}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,${v ? .08 : .2})" stroke-width="1"/>`;
    for (const m of tl.milestones) { const x = X(dnum(m.date)); h += `<line x1="${x}" x2="${x}" y1="${H - pb + 2}" y2="${H - pb + 7}" stroke="#9aa6b2" stroke-width="1.5"><title>${esc(m.label)} · ${fmtD(m.date)}</title></line>`; }
    // year ticks
    for (let y = +tl.project_start.slice(0, 4) + 1; y <= +dstr(lastDay).slice(0, 4); y++) { const x = X(dnum(y + '-01-01')); h += `<text x="${x + 3}" y="${H - 1}" fill="#9aa6b2" font-size="9.5">${y}</text><line x1="${x}" x2="${x}" y1="${pt}" y2="${H - pb}" stroke="rgba(255,255,255,.06)"/>`; }
    if (DD !== null) { const x = X(DD); h += `<line x1="${x}" x2="${x}" y1="${pt - 4}" y2="${H - pb}" stroke="#ff8a65" stroke-width="1" stroke-dasharray="2 2"><title>Data date ${fmtD(tl.data_date)}: actual up to here, forecast after</title></line><text x="${x + 3}" y="${pt + 4}" fill="#ff8a65" font-size="9.5">data date</text>`; }
    h += `<path d="${line('o', true)}" fill="none" stroke="#8b96a3" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    h += `<path id="cAct2" d="" fill="none" stroke="#ffd400" stroke-width="2" stroke-linejoin="round"/>`;
    h += `<line id="cCur" x1="0" x2="0" y1="${pt - 4}" y2="${H - pb}" stroke="#fff" stroke-width="1.5"/><circle id="cDot" r="4" fill="#ffd400" stroke="#151b22" stroke-width="2"/>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = h;
    svg._X = X; svg._Y = Y;
  }
  function curveCursor(day, ov) {
    if (!svg._X) return;
    const x = svg._X(day), pts = allFrames.filter(f => f.day <= day).map((f, i) => (i ? 'L' : 'M') + svg._X(f.day).toFixed(1) + ',' + svg._Y(f.summary.overall).toFixed(1)).join('');
    const p = $('cAct2'); if (p) p.setAttribute('d', pts + (pts ? 'L' : 'M') + x.toFixed(1) + ',' + svg._Y(ov).toFixed(1));
    const c = $('cCur'); if (c) { c.setAttribute('x1', x); c.setAttribute('x2', x); }
    const d = $('cDot'); if (d) { d.setAttribute('cx', x); d.setAttribute('cy', svg._Y(ov)); }
  }
  addEventListener('resize', () => { drawCurve(); render(true); });

  // ------------------------------------------------------------ state
  let IV = '15d', frames = tl.intervals[IV].frames, fi = 0, day = 0, anim = null, playing = false;
  const lerpSum = (d, k) => {                                // summary at any day, linear between reports
    let a = allFrames[0], b = allFrames[allFrames.length - 1];
    for (let i = 0; i < allFrames.length - 1; i++) if (allFrames[i].day <= d && allFrames[i + 1].day >= d) { a = allFrames[i]; b = allFrames[i + 1]; break; }
    if (d >= b.day) return b[k]; const t = b.day > a.day ? (d - a.day) / (b.day - a.day) : 0;
    const o = {}; for (const key of Object.keys(a[k])) o[key] = a[k][key] + (b[k][key] - a[k][key]) * t; return o;
  };
  const pct = v => (Math.round(v * 10) / 10).toFixed(1) + '%';
  const setBar = (id, v, p) => { $(id + 'B').style.width = v + '%'; $(id + 'P').style.left = `calc(${p}% - 1px)`; };
  let lastUI = -1;
  function render(force) {
    CU.uDay.value = day;
    const dKey = Math.floor(day);
    if (!force && dKey === lastUI) return; lastUI = dKey;
    const A = lerpSum(day, 'summary'), Pl = lerpSum(day, 'planned');
    $('cOv').textContent = pct(A.overall); $('cFl').textContent = pct(A.flyover); $('cAg').textContent = pct(A.at_grade);
    setBar('cOv', A.overall, Pl.overall); setBar('cFl', A.flyover, Pl.flyover); setBar('cAg', A.at_grade, Pl.at_grade);
    $('cAsof').textContent = 'Plan for ' + fmtD(dstr(day));
    const dv = A.overall - Pl.overall, ve = $('cVar');
    ve.textContent = 'planned, not recorded';
    ve.className = 'vr ' + (dv < -0.05 ? 'bad' : 'ok');
    $('cDate').textContent = fmtD(dstr(day));
    $('cFrm').textContent = `Report ${fi + 1} of ${frames.length} · ${tl.intervals[IV].label}`;
    $('cScrub').value = fi;
    // counts by work item
    $('cTb').innerHTML = TYPE_ROWS.map(([key, label, types]) => {
      const l = comps.filter(c => types.includes(c.type));
      if (key === 'pile') {
        const pc = c => c.piles || 0, pfin = c => c.pf ?? c.s + (c.f - c.s) * 0.6;
        const tot = Math.round(l.reduce((a, c) => a + (pc(c) || 3.8), 0));
        const done = Math.round(l.reduce((a, c) => a + (pc(c) || 3.8) * Math.max(0, Math.min(1, (day - c.s) / Math.max(1, pfin(c) - c.s))), 0));
        const act = l.filter(c => day >= c.s && day < pfin(c)).length;
        return `<tr><td>${label}</td><td>${done}</td><td class="${act ? 'a' : ''}" title="pile groups under way">${act}</td><td>${tot}</td></tr>`;
      }
      const st = c => key === 'foundation' && c.pf != null ? c.pf : c.s;      // pile cap starts once its piles are done
      const done = l.filter(c => day >= c.f).length, act = l.filter(c => day >= st(c) && day < c.f).length;
      return `<tr><td>${label}</td><td>${done}</td><td class="${act ? 'a' : ''}">${act}</td><td>${l.length}</td></tr>`;
    }).join('');
    // active fronts
    const act = comps.filter(c => day >= c.s && day < c.f).sort((a, b) => (b.group === 'flyover') - (a.group === 'flyover') || (a.f - day) - (b.f - day));
    $('cActN').textContent = act.length ? act.length + ' under way' : (day >= lastDay ? 'Project complete' : 'None');
    $('cAct').innerHTML = act.slice(0, 7).map(c => `<button data-i="${c.i}" title="Fly to ${esc(c.name)} · ${fmtD(dstr(c.s))} → ${fmtD(dstr(c.f))}"><span>${esc(c.name)}</span><em>${Math.round((day - c.s) / (c.f - c.s) * 100)}%</em></button>`).join('')
      + (act.length > 7 ? `<div class="more">+ ${act.length - 7} more</div>` : '');
    $('cAct').querySelectorAll('button').forEach(b => b.onclick = () => focusComp(comps[+b.dataset.i]));
    curveCursor(day, A.overall);
    // foundations under way or waiting for their pier; at-grade strips being laid
    founds.forEach((c, i) => {
      const capS = c.pf ?? c.s, on = day >= capS && day < c.until, x = c.xy[0], y = c.xy[1], g = T.TH(x, -y), sz = c.g.size || [6, 6];
      const k = Math.min(1, (day - capS) / Math.max(1, c.f - capS));
      v3.set(x, g - 1.2, -y); q4.setFromAxisAngle(up, -(c.g.a || 0)); sc.set(on ? sz[0] : 0.0001, on ? 0.3 + 1.0 * Math.max(0.05, k) : 0.0001, on ? sz[1] : 0.0001);
      m4.compose(v3, q4, sc); fIM.setMatrixAt(i, m4);
      fIM.setColorAt(i, fCol.set(day < c.f ? 0x9d988f : 0xc4bfb5));            // fresh pour darker, cured lighter
      const dig = day >= c.s && day < Math.min(c.until, c.f + 10);
      v3.set(x, g, -y); sc.set(dig ? sz[0] + 4 : 0.0001, 1, dig ? sz[1] + 4 : 0.0001); m4.compose(v3, q4, sc); pitIM.setMatrixAt(i, m4);
    });
    fIM.instanceMatrix.needsUpdate = true; pitIM.instanceMatrix.needsUpdate = true; if (fIM.instanceColor) fIM.instanceColor.needsUpdate = true;
    // formwork on the current lift of each pier being cast (it climbs with the pour)
    let nf = 0, nw = 0; const Z = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const pc of vPiers) {
      if (!(day >= pc.s && day < pc.f)) continue;
      const k = (day - pc.s) / (pc.f - pc.s), top = Math.min(pc.H, k * pc.H + 1.2), bot = Math.max(0, k * pc.H - 2.4);
      v3.copy(pc.p).addScaledVector(up, bot); sc.set(1, Math.max(0.3, top - bot), 1); m4.compose(v3, pc.q, sc); fwIM.setMatrixAt(nf++, m4);
      for (let w = 0; w < 3; w++) { const yy = bot + 0.4 + w * 1.2; if (yy > top - 0.1) break; v3.copy(pc.p).addScaledVector(up, yy); sc.set(1, 1, 1); m4.compose(v3, pc.q, sc); walerIM.setMatrixAt(nw++, m4); }
    }
    fwIM.count = nf; walerIM.count = nw; fwIM.instanceMatrix.needsUpdate = true; walerIM.instanceMatrix.needsUpdate = true;
    for (const [i, m] of agMesh) { const c = comps[i]; m.visible = day >= c.s && day < c.f; }
    if (equip) try { equip.apply(eqState(), model.components); } catch (e) { console.warn('equipment', e); }
    updateWorkZones();
  }
  // ------------------------------------------------------------ traffic keeps out of barricaded work zones
  const capOf = new Map(caps.map(c => [c.id.replace(/\/C$/, ''), c]));
  const zoneDefs = [];
  for (const c of founds) {          // pier site: from the first pile until the pier cap is cast (cranes, staging at ground)
    const cap = capOf.get(c.id.replace(/\/F$/, '')), sz = c.g.size || [6, 6];
    zoneDefs.push({ s: c.s, f: cap ? cap.f : c.until, pts: [[c.xy[0], c.xy[1]]], r: Math.max(sz[0], sz[1]) / 2 + 3 });
  }
  for (const c of of('approach', 'abutment')) {
    const pts = c.g.path ? c.g.path.map(P) : [c.xy];
    zoneDefs.push({ s: c.s, f: c.f, pts, r: (c.g.width || 10) / 2 + 2 });
  }
  for (const c of of('service_road', 'footpath_drain')) {
    const L = c.g.l.map(P), R = c.g.r.map(P), n = Math.min(L.length, R.length), pts = [];
    let w = 3; for (let k = 0; k < n; k++) { pts.push([(L[k][0] + R[k][0]) / 2, (L[k][1] + R[k][1]) / 2]); w = Math.max(w, Math.hypot(L[k][0] - R[k][0], L[k][1] - R[k][1])); }
    zoneDefs.push({ s: c.s, f: c.f, pts, r: w / 2 + 1 });
  }
  let zoneKey = '';
  function updateWorkZones() {
    const TR = window.__traffic; if (!TR || !TR.setWorkZones) return;
    const act = zoneDefs.filter(z => day >= z.s && day < z.f), key = act.map(z => zoneDefs.indexOf(z)).join(',');
    if (key === zoneKey) return; zoneKey = key;
    const zones = [];
    for (const z of act) {             // points along a strip densified so the circles overlap
      for (let i = 0; i < z.pts.length; i++) {
        const a = z.pts[i], b = z.pts[i + 1]; zones.push({ x: a[0], y: a[1], r: z.r });
        if (b) { const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.floor(L / Math.max(2, z.r)); for (let k = 1; k < n; k++) zones.push({ x: a[0] + (b[0] - a[0]) * k / n, y: a[1] + (b[1] - a[1]) * k / n, r: z.r }); }
      }
    }
    try { const r = TR.setWorkZones(zones); console.log('work zones', r); } catch (e) { console.warn('work zones', e); }
  }
  function focusComp(c, dist) {
    const x = c.xy[0], y = c.xy[1], h = c.h ?? (c.type === 'foundation' ? 0 : c.deck * 0.6);
    T.flyOrbitTo(new THREE.Vector3(x, T.TH(x, -y) + h, -y), dist || (c.type === 'service_road' || c.type === 'footpath_drain' ? 160 : 110));
  }
  function goFrame(i, animate) {
    i = Math.max(0, Math.min(frames.length - 1, i));
    const target = frames[i].day; fi = i;
    if (animate) anim = { from: day, to: target, t: 0, ms: +$('cSpd').value * 0.9 };
    else { anim = null; day = target; }
    render(true);
  }
  function setPlay(on) {
    playing = on; $('cPlayI').innerHTML = on ? '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>' : '<path d="M7 5v14l12-7z"/>';
    if (on && fi >= frames.length - 1) goFrame(0, false);
    if (on && !anim) goFrame(fi + 1, true);
  }
  let lastT = performance.now(), zoneRetry = 0;
  window.__conTick = () => {
    const now = performance.now(), dt = now - lastT; lastT = now;
    if (!zoneKey && ++zoneRetry % 60 === 0) updateWorkZones();      // traffic is built after this page loads
    if (equip && equip.group.visible) try { equip.update(Math.min(0.05, dt / 1000)); } catch (e) { console.warn('equipment', e); equip = null; }
    if (anim) {
      anim.t += dt / anim.ms; const k = Math.min(1, anim.t);
      day = anim.from + (anim.to - anim.from) * k; render(false);
      if (k >= 1) { anim = null; render(true); if (playing) { if (fi < frames.length - 1) setTimeout(() => playing && !anim && goFrame(fi + 1, true), 250); else setPlay(false); } }
    }
    // things the viewer loop re-shows every frame
    for (const g of T.boardGroups) if (g.visible && day < (g.userData.conF ?? 0)) g.visible = false;
    // vehicles: none on a proposed deck before that deck is finished (ground roads and existing flyovers run as normal)
    if (day < flyDone) for (const fl of T.fleets) if (fl.group.visible) for (const im of fl.group.children) {
      if (!im.isInstancedMesh) continue;
      const a = im.instanceMatrix.array; let ch = false;
      for (let i = 0, n = im.count; i < n; i++) {
        const o = i * 16; if (a[o] === 0 && a[o + 5] === 0 && a[o + 10] === 0) continue;
        const y = a[o + 13]; if (y < 3) continue;
        const f = deckOpenDay(a[o + 12], -a[o + 14], y);
        if (f !== null && day < f) { for (let j = 0; j < 16; j++) a[o + j] = 0; ch = true; }
      }
      if (ch) im.instanceMatrix.needsUpdate = true;
    }
  };

  // ------------------------------------------------------------ controls
  $('cFirst').onclick = () => { setPlay(false); goFrame(0, false); };
  $('cPrev').onclick = () => { setPlay(false); goFrame(fi - 1, true); };
  $('cNext').onclick = () => { setPlay(false); goFrame(fi + 1, true); };
  $('cLast').onclick = () => { setPlay(false); goFrame(frames.length - 1, true); };
  $('cPlay').onclick = () => setPlay(!playing);
  $('cScrub').oninput = e => { setPlay(false); goFrame(+e.target.value, false); };
  $('cGhost').onchange = e => { CU.uGhost.value = e.target.checked ? 1 : 0; };
  $('cEq').onchange = e => { if (equip) equip.setVisible(e.target.checked); };
  $('cInt').querySelectorAll('button').forEach(b => b.onclick = () => {
    IV = b.dataset.k; frames = tl.intervals[IV].frames;
    $('cInt').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    let k = 0; frames.forEach((f, j) => { if (f.day <= day) k = j; });
    $('cScrub').max = frames.length - 1; goFrame(k, false);
  });
  const sc0 = $('cSc'), tip = $('cTip');
  const dayAtX = ev => { const r = svg.getBoundingClientRect(); return Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * lastDay; };
  sc0.onmousemove = ev => {
    const d = dayAtX(ev); let f = frames[0]; for (const x of frames) if (Math.abs(x.day - d) < Math.abs(f.day - d)) f = x;
    const r = svg.getBoundingClientRect(); tip.style.display = 'block'; tip.style.left = (svg._X(f.day) / (svg.viewBox.baseVal.width || r.width) * r.width) + 'px';
    tip.innerHTML = `<b>${fmtD(f.date)}</b> · planned <b>${pct(f.planned.overall)}</b>`;
  };
  sc0.onmouseleave = () => tip.style.display = 'none';
  sc0.onclick = ev => { const d = dayAtX(ev); let k = 0; frames.forEach((f, j) => { if (Math.abs(f.day - d) < Math.abs(frames[k].day - d)) k = j; }); setPlay(false); goFrame(k, true); };
  addEventListener('keydown', e => {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
    if (e.code === 'Space' && T.mode === 'orbit') { e.preventDefault(); setPlay(!playing); }
    else if (e.key === ',' || e.key === '<') $('cPrev').click(); else if (e.key === '.' || e.key === '>') $('cNext').click();
  });

  // ------------------------------------------------------------ start: the report on or before today (deep link #date=YYYY-MM-DD)
  $('cScrub').max = frames.length - 1;
  $('cSrc').textContent = REAL ? `The contractor's programme (${tl.source}), played day by day: the planned order of work, not a record of work done. Order of work fronts assumed (drawing order, all arms in parallel).` : 'Demo programme (rotary-live-progress-monitoring).';
  drawCurve();
  const hp = new URLSearchParams(location.hash.slice(1));
  const want = dnum(hp.get('date') || new Date().toISOString().slice(0, 10));
  let k0 = 0; frames.forEach((f, j) => { if (f.day <= want) k0 = j; });
  goFrame(hp.has('built') ? frames.length - 1 : k0, false);
  if (hp.has('play')) setPlay(true);
  window.__construction = { goFrame, focus: (id, dist) => { const c = comps.find(q => q.id === id); if (c) focusComp(c, dist); }, get day() { return day; }, set day(v) { day = v; render(true); }, frames: () => frames, lastDay, flyDone };
  return window.__construction;
}

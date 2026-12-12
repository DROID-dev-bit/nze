// Mathematical road model layer (agent 2): renders projects/<id>/roadmath.json surfaces (agent 1) and
// projects/<id>/roadmarks_math.json markings / kerbs / furniture (tools/roadmath/markings.py).
// Plan (x, y, z above existing ground)  ->  three (x, TH(x,-y) + z, -y).  Flat colours, no textures.
// init(twin) returns { setOn(bool) }; toggle "Mathematical road model" hides the old road surfaces + marks.
export async function init(T) {
  const { THREE, scene, D, PID, TH } = T;
  const get = f => fetch(`/twin3d/projects/${encodeURIComponent(PID)}/${f}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
  const [RM, MK] = await Promise.all([get('roadmath.json'), get('roadmarks_math.json')]);
  const root = new THREE.Group(); root.name = 'roadmath'; root.visible = false; scene.add(root);
  const H = (x, y) => (TH ? TH(x, -y) : 0);
  const v3 = (x, y, z) => new THREE.Vector3(x, H(x, y) + z, -y);
  const C = { white: 0xF4F4F0, yellow: 0xF2C200, asphalt: 0x3b3c3e, black: 0x1c1c1c, kerbW: 0xEDEDE8, steel: 0xb9bec4, green: 0x5f8f3a, shrub: 0x2f6b2a, soil: 0x6d5a44, conc: 0xbdb8ae };
  const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: o.r ?? 0.85, metalness: o.m ?? 0, side: o.side ?? THREE.FrontSide, polygonOffset: !!o.po, polygonOffsetFactor: o.po ? -4 : 0, polygonOffsetUnits: o.po ? -4 : 0, vertexColors: !!o.vc });
  const paint = { white: mat(C.white, { po: 1, side: THREE.DoubleSide }), yellow: mat(C.yellow, { po: 1, side: THREE.DoubleSide }) };
  const stats = {};

  // ---- surfaces from roadmath.json
  if (RM && RM.meshes) {
    const byRole = {};
    for (const m of RM.meshes) (byRole[m.role] = byRole[m.role] || []).push(m);
    const rc = { carriageway: C.asphalt, fillet: C.asphalt, median: C.green, rotaryIsland: C.green, kerb: C.conc };
    for (const [role, list] of Object.entries(byRole)) {
      const pos = [], idx = []; let base = 0;
      for (const m of list) { const P = m.positions; for (let i = 0; i < P.length; i += 3) { const v = v3(P[i], P[i + 1], P[i + 2]); pos.push(v.x, v.y, v.z); } for (const k of m.indices) idx.push(base + k); base += P.length / 3; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
      const me = new THREE.Mesh(g, mat(rc[role] ?? C.asphalt, { side: THREE.DoubleSide })); me.receiveShadow = true; root.add(me); stats['surf:' + role] = list.length;
    }
  }
  if (!MK) { console.warn('roadmath: roadmarks_math.json missing'); return api(); }

  // ---- continuous ribbons (edge / median edge / solid approach lines)
  const ribbons = { white: [], yellow: [] };
  for (const s of MK.strips) ribbons[s.color].push(s);
  for (const col of ['white', 'yellow']) {
    const pos = [], idx = []; let base = 0;
    for (const s of ribbons[col]) {
      const n = s.l.length / 3;
      for (let i = 0; i < n; i++) { const a = v3(s.l[3 * i], s.l[3 * i + 1], s.l[3 * i + 2]), b = v3(s.r[3 * i], s.r[3 * i + 1], s.r[3 * i + 2]); pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
        if (i < n - 1) { const k = base + 2 * i; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); } }
      base += 2 * n;
    }
    if (pos.length) root.add(flat(pos, idx, paint[col]));
  }
  // ---- polygons (zebra, stop lines, arrows) triangulated in plan
  for (const col of ['white', 'yellow']) {
    const pos = [], idx = []; let base = 0;
    for (const p of MK.polys.filter(q => q.color === col)) {
      const pts = []; for (let i = 0; i < p.p.length; i += 3) pts.push([p.p[i], p.p[i + 1], p.p[i + 2]]);
      let f; try { f = THREE.ShapeUtils.triangulateShape(pts.map(q => new THREE.Vector2(q[0], q[1])), []); } catch { continue; }
      for (const q of pts) { const v = v3(q[0], q[1], q[2]); pos.push(v.x, v.y, v.z); }
      for (const t of f) idx.push(base + t[0], base + t[1], base + t[2]); base += pts.length;
    }
    if (pos.length) root.add(flat(pos, idx, paint[col]));
  }
  function flat(pos, idx, m) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); const me = new THREE.Mesh(g, m); me.receiveShadow = true; me.renderOrder = 2; return me; }

  // ---- dashes: one InstancedMesh; unit plane (8 segments along x) bent by per-instance curvature in the vertex shader
  const dm = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  if (MK.dashes.length) {
    const g = new THREE.PlaneGeometry(1, 1, 8, 1); g.rotateX(-Math.PI / 2);   // x along, z across (three z = -plan y)
    const n = MK.dashes.length, kap = new Float32Array(n), len = new Float32Array(n);
    const dmat = paint.white.clone();
    // bend in instance-local units (x in [-0.5, 0.5] = along, local -z = plan left): lateral sagitta k (xL)^2 / 2, aK = k L^2 / w
    dmat.onBeforeCompile = sh => { sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aK;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.z -= 0.5 * aK * transformed.x * transformed.x;'); };
    const im = new THREE.InstancedMesh(g, dmat, n);
    MK.dashes.forEach((d, i) => { const [x, y, z, h, L, w, k] = d; const p = v3(x, y, z);
      e.set(0, h, 0); q.setFromEuler(e); sc.set(L, 1, w); dm.compose(p, q, sc); im.setMatrixAt(i, dm); kap[i] = k; len[i] = L; });
    for (let i = 0; i < n; i++) kap[i] = kap[i] * len[i] * len[i] / MK.dashes[i][5];
    g.setAttribute('aK', new THREE.InstancedBufferAttribute(kap, 1));
    im.renderOrder = 2; im.receiveShadow = true; root.add(im); stats.dashes = n;
  }
  // ---- kerb stones: 0.30 x 0.45 m, 0.15 m exposed, black / white 1.0 m blocks
  if (MK.kerbs.length) {
    const K = MK.meta.kerb, g = new THREE.BoxGeometry(1, K.h, K.w); g.translate(0, K.exposed - K.h / 2, 0);
    const im = new THREE.InstancedMesh(g, mat(0xffffff, { r: 0.7 }), MK.kerbs.length), cw = new THREE.Color(C.kerbW), cb = new THREE.Color(C.black);
    MK.kerbs.forEach((k, i) => { const [x, y, z, h, L, c] = k; e.set(0, h, 0); q.setFromEuler(e); sc.set(Math.max(0.05, L - 0.01), 1, 1); dm.compose(v3(x, y, z), q, sc); im.setMatrixAt(i, dm); im.setColorAt(i, c ? cw : cb); });
    im.castShadow = im.receiveShadow = true; root.add(im); stats.kerbs = MK.kerbs.length;
  }
  // ---- W-beam guardrail: posts (instanced) + rail (W profile swept along the polyline)
  if (MK.posts.length) {
    const g = new THREE.BoxGeometry(0.15, 1.0, 0.075); g.translate(0, 0.5, 0);
    const im = new THREE.InstancedMesh(g, mat(C.steel, { r: 0.4, m: 0.6 }), MK.posts.length);
    MK.posts.forEach((p, i) => { e.set(0, p[3], 0); q.setFromEuler(e); sc.set(1, 1, 1); dm.compose(v3(p[0], p[1], p[2]), q, sc); im.setMatrixAt(i, dm); });
    im.castShadow = true; root.add(im); stats.posts = MK.posts.length;
  }
  const W = [[0, -0.155], [0.04, -0.08], [0, 0], [0.04, 0.08], [0, 0.155]];   // W-beam section (offset, height) 310 mm
  for (const r of MK.rails) {
    const P = []; for (let i = 0; i < r.p.length; i += 3) P.push(v3(r.p[i], r.p[i + 1], r.p[i + 2]));
    const pos = [], idx = [];
    for (let i = 0; i < P.length; i++) { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)]; const t = b.clone().sub(a).setY(0).normalize(); const nrm = new THREE.Vector3(-t.z, 0, t.x).multiplyScalar(r.side);
      for (const [o, hh] of W) { const v = P[i].clone().addScaledVector(nrm, o); v.y += hh; pos.push(v.x, v.y, v.z); }
      if (i) for (let j = 0; j < W.length - 1; j++) { const k0 = (i - 1) * W.length + j, k1 = i * W.length + j; idx.push(k0, k1, k0 + 1, k1, k1 + 1, k0 + 1); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const me = new THREE.Mesh(g, mat(C.steel, { r: 0.35, m: 0.7, side: THREE.DoubleSide })); me.castShadow = true; root.add(me);
  }
  // ---- NJ barriers (decks): 0.81 m, yellow / black 1.0 m bands by s
  for (const b of MK.barriers) {
    const prof = [[-0.3, 0], [-0.25, 0.08], [-0.1, 0.33], [-0.08, 0.81], [0.08, 0.81], [0.1, 0.33], [0.25, 0.08], [0.3, 0]];
    const P = []; for (let i = 0; i < b.p.length; i += 3) P.push(v3(b.p[i], b.p[i + 1], b.p[i + 2]));
    const pos = [], col = [], idx = []; const cy = new THREE.Color(C.yellow), ck = new THREE.Color(C.black);
    for (let i = 0; i < P.length; i++) { const a = P[Math.max(0, i - 1)], c2 = P[Math.min(P.length - 1, i + 1)]; const t = c2.clone().sub(a).setY(0).normalize(); const nrm = new THREE.Vector3(-t.z, 0, t.x);
      const cc = Math.floor(b.s[i] / b.band) % 2 ? ck : cy;
      for (const [o, hh] of prof) { const v = P[i].clone().addScaledVector(nrm, o); v.y += hh; pos.push(v.x, v.y, v.z); col.push(cc.r, cc.g, cc.b); }
      if (i) for (let j = 0; j < prof.length - 1; j++) { const k0 = (i - 1) * prof.length + j, k1 = i * prof.length + j; idx.push(k0, k1, k0 + 1, k1, k1 + 1, k0 + 1); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
    root.add(new THREE.Mesh(g, mat(0xffffff, { vc: true, side: THREE.DoubleSide })));
  }
  // ---- planted medians + shrubs
  for (const m of MK.medians) {
    const pos = [], idx = []; const n = m.l.length / 3;
    for (let i = 0; i < n; i++) { const a = v3(m.l[3 * i], m.l[3 * i + 1], m.l[3 * i + 2]), b = v3(m.r[3 * i], m.r[3 * i + 1], m.r[3 * i + 2]); pos.push(a.x, a.y, a.z, b.x, b.y, b.z); if (i < n - 1) { const k = 2 * i; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); } }
    root.add(flat(pos, idx, mat(C.soil, { side: THREE.DoubleSide })));
  }
  if (MK.shrubs.length) {
    const g = new THREE.IcosahedronGeometry(1, 1); g.scale(1, 0.8, 1);
    const im = new THREE.InstancedMesh(g, mat(C.shrub, { r: 1 }), MK.shrubs.length);
    MK.shrubs.forEach((s, i) => { const r = s[3] / 2 + 0.1; sc.set(r, r, r); q.identity(); const p = v3(s[0], s[1], s[2]); p.y += r * 0.7; dm.compose(p, q, sc); im.setMatrixAt(i, dm); });
    im.castShadow = true; root.add(im); stats.shrubs = MK.shrubs.length;
  }
  console.log('roadmath layer', JSON.stringify(stats));
  return api();

  function api() {
    let hidden = [];
    function oldRoadMeshes() {
      const out = [];
      scene.traverse(o => { if (!o.isMesh || o === root || isIn(o)) return;
        const k = o.userData && o.userData.kind; const g = o.geometry;
        if (k === 'road' || k === 'median') out.push(o);
        else if (g && g.attributes && g.attributes.aDist) out.push(o);                      // old painted ribbons (ground + deck)
        else if (!k && o.material && o.material.side === THREE.DoubleSide && o.material.color && o.material.color.r > 0.85 && o.material.color.g > 0.85 && o.material.color.b > 0.8 && g && g.index === null && !o.isInstancedMesh) out.push(o);   // old arrows
      });
      return out;
    }
    function isIn(o) { for (let p = o; p; p = p.parent) if (p === root) return true; return false; }
    return {
      root, stats,
      setOn(on) {
        root.visible = on;
        if (on) { hidden = oldRoadMeshes().filter(o => o.visible); hidden.forEach(o => o.visible = false); }
        else { hidden.forEach(o => o.visible = true); hidden = []; }
      }
    };
  }
}

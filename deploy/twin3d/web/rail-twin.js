// Railway for the 3D viewer: broad-gauge track (ballast, concrete sleepers, rails), 25 kV overhead equipment (masts,
// cantilevers, contact + catenary wires), platforms with shelters and yellow Indian Railways name boards, station
// buildings, waiting passengers, colour-light signals and moving Indian passenger trains (white WAP-7 hauling red LHB
// coaches) that keep to their up / down line under absolute block working and stop at the platforms. Data: data.railway (tools/railway.py, from OpenStreetMap). Loaded by twin/index.html.

const GAUGE = 1.676, RAIL_TOP = 0.72;                    // broad gauge; rail head above ground (ballast + sleeper + rail)

export function init(T) {
  const { THREE, scene, TH, D, $ } = T;
  const RW = D.railway; if (!RW || !RW.tracks || !RW.tracks.length) return;
  const G = new THREE.Group(); G.name = 'railway'; scene.add(G);
  const H = (x, y) => { try { return TH(x, -y) || 0; } catch (e) { return 0; } };     // ground at local east/north
  const pts = a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push([a[i], a[i + 1]]); return o; };
  function resample(P, step) {
    const out = [P[0]]; let carry = 0;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]); let t = step - carry;
      while (t <= L) { out.push([a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]); t += step; }
      carry = L - (t - step);
    }
    const l = P[P.length - 1]; if (Math.hypot(l[0] - out[out.length - 1][0], l[1] - out[out.length - 1][1]) > 0.3) out.push(l);
    return out;
  }
  const normals = P => P.map((q, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)]; const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [-dy / l, dx / l]; });

  // ---------------------------------------------------------------- textures
  function canvasTex(w, h, draw, rep) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
    return t;
  }
  const sleeperTex = canvasTex(64, 128, (x, w, h) => {      // one sleeper bay (0.65 m) across the 3.6 m bed
    x.fillStyle = '#6f6a62'; x.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) { const g = 70 + Math.random() * 70; x.fillStyle = `rgb(${g},${g - 4},${g - 10})`; x.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    x.fillStyle = '#b9b4aa'; x.fillRect(18, 12, 28, h - 24);          // pre-stressed concrete sleeper
    x.fillStyle = '#3a3a3a'; x.fillRect(18, h * 0.27, 28, 4); x.fillRect(18, h * 0.71, 28, 4);   // fastenings
  }, true);

  // ---------------------------------------------------------------- tracks
  const tracks = RW.tracks.map(t => { const P = resample(pts(t.p), 2.0); return { P, N: normals(P), el: t.el, svc: t.svc }; });
  {
    const bed = [], bedUV = [], bedIdx = [], rail = [], railIdx = [];
    for (const t of tracks) {
      const { P, N } = t; let s = 0, b0 = bed.length / 3, r0 = rail.length / 3;
      for (let i = 0; i < P.length; i++) {
        if (i) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
        const [x, y] = P[i], [nx, ny] = N[i], h = H(x, y);
        for (const [o, dy, v] of [[-2.7, 0.0, 0], [-1.8, 0.38, 0.0], [1.8, 0.38, 1.0], [2.7, 0.0, 1]]) {
          bed.push(x + nx * o, h + dy, -(y + ny * o)); bedUV.push(s / 0.65, v);
        }
        for (const side of [-1, 1]) {
          const c = side * GAUGE / 2;
          for (const o of [c - 0.04, c + 0.04]) rail.push(x + nx * o, h + RAIL_TOP, -(y + ny * o));
        }
        if (i) {
          const a = b0 + (i - 1) * 4, b = b0 + i * 4;
          for (const [p, q] of [[0, 1], [1, 2], [2, 3]]) bedIdx.push(a + p, b + p, a + q, a + q, b + p, b + q);
          const c = r0 + (i - 1) * 4, d = r0 + i * 4;
          for (const k of [0, 2]) railIdx.push(c + k, d + k, c + k + 1, c + k + 1, d + k, d + k + 1);
        }
      }
    }
    const gb = new THREE.BufferGeometry(); gb.setAttribute('position', new THREE.Float32BufferAttribute(bed, 3)); gb.setAttribute('uv', new THREE.Float32BufferAttribute(bedUV, 2)); gb.setIndex(bedIdx); gb.computeVertexNormals();
    const mb = new THREE.Mesh(gb, new THREE.MeshStandardMaterial({ map: sleeperTex, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    mb.receiveShadow = true; G.add(mb);
    const gr = new THREE.BufferGeometry(); gr.setAttribute('position', new THREE.Float32BufferAttribute(rail, 3)); gr.setIndex(railIdx); gr.computeVertexNormals();
    G.add(new THREE.Mesh(gr, new THREE.MeshStandardMaterial({ color: 0xc8cdd2, metalness: 0.9, roughness: 0.25, side: THREE.DoubleSide })));
  }

  // ---------------------------------------------------------------- 25 kV OHE: masts, cantilevers, contact + catenary wires
  {
    const cell = new Map(), key = (x, y) => Math.floor(x / 6) + ',' + Math.floor(y / 6);
    tracks.forEach((t, ti) => t.P.forEach((q, i) => { if (i % 2) return; const k = key(q[0], q[1]); if (!cell.has(k)) cell.set(k, []); cell.get(k).push([q[0], q[1], ti]); }));
    const near = (x, y, ti, r) => { const gx = Math.floor(x / 6), gy = Math.floor(y / 6); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of cell.get((gx + a) + ',' + (gy + b)) || []) if (q[2] !== ti && Math.hypot(q[0] - x, q[1] - y) < r) return true; return false; };
    const decks = [];                                       // elevated deck outlines: no mast stands under a deck
    for (const st of D.structures || []) { const u = st.u || 10; for (const poly of st.polys || []) { const r = poly[0]; if (!r || r.length < 9) continue;
      const q = []; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let i = 0; i < r.length; i += 3) { const x = r[i] / u, y = r[i + 1] / u; q.push([x, y]); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      decks.push({ q, x0: x0 - 3, y0: y0 - 3, x1: x1 + 3, y1: y1 + 3 }); } }
    const inPoly = (q, x, y) => { let c = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) { const a = q[i], b = q[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
    const underDeck = (x, y) => decks.some(d => x > d.x0 && x < d.x1 && y > d.y0 && y < d.y1 && (inPoly(d.q, x, y) || inPoly(d.q, x + 2.5, y) || inPoly(d.q, x - 2.5, y) || inPoly(d.q, x, y + 2.5) || inPoly(d.q, x, y - 2.5)));
    const masts = [], wires = [];
    tracks.forEach((t, ti) => {
      const { P, N } = t;                                     // every line here is 25 kV electrified (SWR, Bengaluru)
      for (let i = 0; i < P.length; i += 25) {                  // every 50 m
        const [x, y] = P[i], [nx, ny] = N[i];
        let side = 0;
        for (const sd of [1, -1]) if (!near(x + nx * sd * 3.2, y + ny * sd * 3.2, ti, 2.6)) { side = sd; break; }
        if (!side) continue;                                     // between yard tracks: carried by a portal elsewhere
        if (underDeck(x + nx * side * 3.2, y + ny * side * 3.2)) continue;   // under a flyover the wire hangs from the deck
        masts.push({ x: x + nx * side * 3.2, y: y + ny * side * 3.2, h: H(x, y), a: Math.atan2(-ny * side, -nx * side) });
      }
      for (let i = 0; i + 5 < P.length; i += 5) {               // wires every 10 m (zig-zag stagger on the contact wire)
        const a = P[i], b = P[i + 5], ha = H(a[0], a[1]), hb = H(b[0], b[1]), za = ((i / 25) % 2 ? 0.2 : -0.2), zb = (((i + 5) / 25) % 2 ? 0.2 : -0.2);
        const [nax, nay] = N[i], [nbx, nby] = N[i + 5];
        wires.push(a[0] + nax * za, ha + 5.6, -(a[1] + nay * za), b[0] + nbx * zb, hb + 5.6, -(b[1] + nby * zb));
        wires.push(a[0], ha + 6.9, -a[1], b[0], hb + 6.9, -b[1]);
      }
    });
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa3a8, metalness: 0.6, roughness: 0.45 });
    const mastG = new THREE.BoxGeometry(0.32, 9.2, 0.26).translate(0, 4.6, 0);
    const cantG = new THREE.BoxGeometry(3.6, 0.09, 0.09).translate(1.8, 6.2, 0);
    const braceG = new THREE.BoxGeometry(3.4, 0.07, 0.07).translate(1.7, 0, 0).rotateZ(0.32).translate(0.05, 5.15, 0);
    const insG = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 8).rotateZ(Math.PI / 2).translate(0.45, 6.2, 0);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    for (const [geo, mat] of [[mastG, steel], [cantG, steel], [braceG, steel], [insG, new THREE.MeshStandardMaterial({ color: 0x7a4a2a, roughness: 0.6 })]]) {
      const im = new THREE.InstancedMesh(geo, mat, masts.length);
      masts.forEach((m, i) => { p.set(m.x, m.h, -m.y); q.setFromAxisAngle(up, m.a); m4.compose(p, q, sc); im.setMatrixAt(i, m4); });
      im.castShadow = true; G.add(im);
    }
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
    const wl = new THREE.LineSegments(wg, new THREE.LineBasicMaterial({ color: 0x3b3326 })); wl.frustumCulled = false; G.add(wl);
    T.__ohe = masts.length;
  }

  // ---------------------------------------------------------------- platforms, shelters, name boards, station buildings
  // a project label "<Name> Railway Station" (labels.json) within 700 m renames the board: local name in English + Kannada
  const boardName = st => {
    if (!st) return st;
    const L = (D.labels || []).find(l => l.extra && /railway station/i.test(l.t || '') && Math.hypot((l.x || 0) - st.x, (l.y || 0) - st.y) < 700);
    if (!L) return st;
    return { ...st, name: String(L.t).replace(/\s*railway station\s*/i, '').trim(), kn: (L.kn || '').split(/\s+/)[0] || st.kn };
  };
  const stationOf = n => boardName((RW.stations || []).find(s => s.name === n) || null);
  const plats = [];                                              // platform frames for benches + animated passengers
  function boardTex(st) {
    return canvasTex(512, 200, (x, w, h) => {
      x.fillStyle = '#ffd21f'; x.fillRect(0, 0, w, h); x.strokeStyle = '#111'; x.lineWidth = 8; x.strokeRect(6, 6, w - 12, h - 12);
      x.fillStyle = '#111'; x.textAlign = 'center'; x.textBaseline = 'middle';
      const kn = st && st.kn, en = (st && st.name || 'STATION').toUpperCase();
      if (kn) { x.font = '700 54px "Noto Sans Kannada", "Tunga", sans-serif'; x.fillText(kn, w / 2, 62); }
      x.font = `800 ${en.length > 22 ? 34 : 46}px "Segoe UI", Arial, sans-serif`; x.fillText(en, w / 2, kn ? 142 : h / 2);
    });
  }
  const concrete = new THREE.MeshStandardMaterial({ color: 0xc9c3b6, roughness: 0.9 });
  const roofM = new THREE.MeshStandardMaterial({ color: 0xdfe3e6, metalness: 0.35, roughness: 0.45, side: THREE.DoubleSide });
  const colM = new THREE.MeshStandardMaterial({ color: 0x5c6b73, metalness: 0.4, roughness: 0.5 });
  const stops = [];                                              // platform centres: trains stop here
  for (const pl of RW.platforms || []) {
    const P = pts(pl.p); if (P.length < 3) continue;
    let cx = 0, cy = 0; P.forEach(q => { cx += q[0]; cy += q[1]; }); cx /= P.length; cy /= P.length;
    const h = H(cx, cy);
    const sh = new THREE.Shape(P.map(q => new THREE.Vector2(q[0], q[1])));
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.84, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, h, 0);
    const pm = new THREE.Mesh(g, concrete); pm.receiveShadow = true; pm.castShadow = true; G.add(pm);
    const edge = new THREE.BufferGeometry().setFromPoints(P.concat([P[0]]).map(q => new THREE.Vector3(q[0], h + 0.86, -q[1])));
    G.add(new THREE.Line(edge, new THREE.LineBasicMaterial({ color: 0xf2c200 })));
    // principal axis -> shelter + boards
    let sxx = 0, syy = 0, sxy = 0; P.forEach(([x, y]) => { const dx = x - cx, dy = y - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9; P.forEach(([x, y]) => { const u = (x - cx) * ux + (y - cy) * uy, v = -(x - cx) * uy + (y - cy) * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); });
    const L = u1 - u0, W = v1 - v0, mu = (u0 + u1) / 2, mv = (v0 + v1) / 2, ox = cx + mu * ux - mv * uy, oy = cy + mu * uy + mv * ux;
    stops.push({ x: ox, y: oy, L, W, ang, h, station: pl.station || '' });
    const inPoly = (x, y) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
    plats.push({ ox, oy, ux, uy, L, W, h: h + 0.84, inP: inPoly, station: pl.station || '' });
    if (L > 40 && W > 3) {
      const cl = Math.min(L * 0.7, 300), rw = Math.min(W - 0.6, 9);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(cl, 0.18, rw + 1.2), roofM);
      roof.position.set(ox, h + 0.84 + 4.6, -oy); roof.rotation.y = ang; roof.castShadow = true; G.add(roof);
      const cols = [], n = Math.max(2, Math.floor(cl / 12));
      for (let k = 0; k <= n; k++) { const t = -cl / 2 + cl * k / n; cols.push([ox + ux * t, oy + uy * t]); }
      const im = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.16, 4.6, 8).translate(0, 2.3, 0), colM, cols.length);
      cols.forEach((c, i) => im.setMatrixAt(i, new THREE.Matrix4().makeTranslation(c[0], h + 0.84, -c[1]))); im.castShadow = true; G.add(im);
    }
    const st = stationOf(pl.station);
    if (st && L > 30) {
      const bm = new THREE.MeshBasicMaterial({ map: boardTex(st), side: THREE.DoubleSide, toneMapped: false });
      for (const t of [-L / 2 + 8, L / 2 - 8]) {
        const bx = ox + ux * t, by = oy + uy * t;
        const b = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 1.4), bm); b.position.set(bx, h + 0.84 + 2.9, -by); b.rotation.y = ang; G.add(b);
        for (const s of [-1.5, 1.5]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.6, 6), colM); post.position.set(bx + ux * s, h + 0.84 + 1.8, -(by + uy * s)); G.add(post); }
      }
    }
  }
  // ---------------------------------------------------------------- foot-over-bridge across each station's platforms
  // (clear height 7.5 m above rail level - above the 25 kV contact wire; staircase down to every platform)
  {
    const byStn = {};
    for (const s of stops) { if (!s.station || s.L < 40) continue; (byStn[s.station] = byStn[s.station] || []).push(s); }
    const fobM = new THREE.MeshStandardMaterial({ color: 0x8a9196, metalness: 0.4, roughness: 0.6 });
    const roofF = new THREE.MeshStandardMaterial({ color: 0x3c6e8f, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide });
    for (const [nm, P] of Object.entries(byStn)) {
      if (P.length < 2) continue;
      const a = P[0].ang, ux = Math.cos(a), uy = Math.sin(a), vx = -uy, vy = ux;      // u along the platforms, v across
      let cx = 0, cy = 0; P.forEach(p => { cx += p.x; cy += p.y; }); cx /= P.length; cy /= P.length;
      const vs = P.map(p => (p.x - cx) * vx + (p.y - cy) * vy), v0 = Math.min(...vs) - 4, v1 = Math.max(...vs) + 4, span = v1 - v0;
      const mx = cx + vx * (v0 + v1) / 2, my = cy + vy * (v0 + v1) / 2, g = H(mx, my), top = g + RAIL_TOP + 7.5;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(span, 0.5, 3.2), fobM); deck.position.set(mx, top, -my); deck.rotation.y = Math.atan2(vy, vx); deck.castShadow = true; G.add(deck);
      for (const s_ of [-1.55, 1.55]) {                                                      // side truss / parapet
        const w = new THREE.Mesh(new THREE.BoxGeometry(span, 1.3, 0.12), fobM); w.position.set(mx - Math.sin(Math.atan2(vy, vx)) * 0 + ux * s_, top + 0.9, -(my + uy * s_)); w.rotation.y = Math.atan2(vy, vx); G.add(w);
      }
      const rf = new THREE.Mesh(new THREE.BoxGeometry(span + 1, 0.12, 4.2), roofF); rf.position.set(mx, top + 3.0, -my); rf.rotation.y = Math.atan2(vy, vx); G.add(rf);
      // columns on each platform + staircase down along the platform
      for (const p of P) {
        const v = (p.x - cx) * vx + (p.y - cy) * vy, px = cx + vx * v + ux * ((mx - cx) * ux + (my - cy) * uy), py = cy + vy * v + uy * ((mx - cx) * ux + (my - cy) * uy);
        const h0 = p.h + 0.84;
        for (const s_ of [-1.3, 1.3]) { const c = new THREE.Mesh(new THREE.BoxGeometry(0.5, top - h0, 0.5), fobM); c.position.set(px + ux * s_, h0 + (top - h0) / 2, -(py + uy * s_)); G.add(c); }
        const rise = top - h0, run = rise * 1.7;                                               // ~30 deg stair
        const st = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(run, rise), 0.35, 2.2), fobM);
        st.position.set(px + ux * (run / 2 + 2), h0 + rise / 2, -(py + uy * (run / 2 + 2)));
        st.rotation.set(0, a, 0); st.rotateZ(-Math.atan2(rise, run)); G.add(st);
      }
    }
  }
  for (const b of RW.buildings || []) {
    const P = pts(b.p); if (P.length < 3) continue;
    let cx = 0, cy = 0; P.forEach(q => { cx += q[0]; cy += q[1]; }); cx /= P.length; cy /= P.length;
    const h = H(cx, cy), sh = new THREE.Shape(P.map(q => new THREE.Vector2(q[0], q[1])));
    const g = new THREE.ExtrudeGeometry(sh, { depth: 11, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, h, 0);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xe8dcc2, roughness: 0.8 })); m.castShadow = m.receiveShadow = true; G.add(m);
    const r = new THREE.ExtrudeGeometry(sh, { depth: 0.6, bevelEnabled: false }); r.rotateX(-Math.PI / 2); r.translate(0, h + 11, 0);
    G.add(new THREE.Mesh(r, roofM));
  }

  // ---------------------------------------------------------------- benches along every platform
  {
    const seat = new THREE.BoxGeometry(1.8, 0.06, 0.45).translate(0, 0.45, 0), back = new THREE.BoxGeometry(1.8, 0.4, 0.05).translate(0, 0.7, -0.2), legs = new THREE.BoxGeometry(1.6, 0.42, 0.35).translate(0, 0.21, 0);
    const bg = (() => { const g = [seat, back, legs].map(q => q.toNonIndexed()); const pos = []; g.forEach(q => pos.push(...q.attributes.position.array)); const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); o.computeVertexNormals(); return o; })();
    const list = [];
    for (const p of plats) { if (p.L < 30 || p.W < 3) continue; const n = Math.min(24, Math.floor(p.L * 0.6 / 14)); for (let k = 0; k < n; k++) { const t = -p.L * 0.3 + p.L * 0.6 * (k + 0.5) / n; list.push([p.ox + p.ux * t, p.oy + p.uy * t, p.h, Math.atan2(p.uy, p.ux)]); } }
    if (list.length) { const im = new THREE.InstancedMesh(bg, new THREE.MeshStandardMaterial({ color: 0x2f6f9f, roughness: 0.6, metalness: 0.3 }), list.length); const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
      list.forEach(([x, y, h, a], i) => { q.setFromEuler(e.set(0, a, 0)); m.compose(new THREE.Vector3(x, h, -y), q, new THREE.Vector3(1, 1, 1)); im.setMatrixAt(i, m); }); im.castShadow = true; G.add(im); }
  }
  // ---------------------------------------------------------------- platform passengers (animated, instanced, cap 150)
  // waiting (small sway), strolling along the platform; when a train stands at the platform some walk to the platform
  // edge and board, others step off the train and walk away to the stairs (platform end) and leave
  const TRN = new THREE.Group(); TRN.name = 'rail-transient'; G.add(TRN);   // trains + people: hidden in the PDF / with Traffic off
  const crowd = (() => {
    const MAXP = 150, cols = [0xc0392b, 0xe67e22, 0xf1c40f, 0x8e44ad, 0x2c3e50, 0x16a085, 0xd35400, 0xecf0f1, 0x7f8c8d, 0xe84393, 0x27ae60, 0x2980b9, 0xfdfefe, 0x6d4c41];
    const body = new THREE.CylinderGeometry(0.2, 0.24, 1.15, 6).translate(0, 0.58, 0), head = new THREE.SphereGeometry(0.13, 6, 5).translate(0, 1.32, 0);
    const live = plats.filter(p => p.L > 30 && p.W > 3); if (!live.length) return null;
    const tot = live.reduce((a, p) => a + p.L * p.W, 0);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const P = [];
    const spot = p => { for (let k = 0; k < 20; k++) { const u = (rnd() - 0.5) * p.L * 0.85, v = (rnd() - 0.5) * (p.W - 1.2); const x = p.ox + p.ux * u - p.uy * v, y = p.oy + p.uy * u + p.ux * v; if (p.inP(x, y)) return [x, y]; } return [p.ox, p.oy]; };
    for (const p of live) { const n = Math.max(4, Math.round(MAXP * p.L * p.W / tot)); for (let k = 0; k < n && P.length < MAXP; k++) { const [x, y] = spot(p); P.push({ p, x, y, tx: x, ty: y, st: rnd() < 0.7 ? 'wait' : 'walk', t: rnd() * 10, sp: 1.1 + rnd() * 0.5, ph: rnd() * 6.28, sc: 0.88 + rnd() * 0.24, vis: 1, col: cols[Math.floor(rnd() * cols.length)] }); } }
    const IB = new THREE.InstancedMesh(body, new THREE.MeshStandardMaterial({ roughness: 0.8 }), P.length), IH = new THREE.InstancedMesh(head, new THREE.MeshStandardMaterial({ color: 0x2b1d14, roughness: 0.7 }), P.length);
    const c = new THREE.Color(); P.forEach((q, i) => IB.setColorAt(i, c.set(q.col))); IB.castShadow = true; IB.frustumCulled = IH.frustumCulled = false; TRN.add(IB, IH);
    const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), e4 = new THREE.Euler(), pv = new THREE.Vector3(), sv = new THREE.Vector3();
    // where a stopped train stands next to a platform: the platform edge on the track side (v = +-W/2)
    function update(dt, standing) {
      for (const q of P) {
        const p = q.p, tr = standing.get(p);
        q.t -= dt;
        if (q.st === 'gone') { if (q.t <= 0) { const e = (rnd() < 0.5 ? -1 : 1) * p.L * 0.45, [x, y] = spot(p); q.x = p.ox + p.ux * e; q.y = p.oy + p.uy * e; q.tx = x; q.ty = y; q.st = 'walk'; q.vis = 1; q.t = 5 + rnd() * 20; } }   // new arrivals come down the stairs at the platform end
        else if (tr && q.st !== 'board' && q.st !== 'alight' && !q.boarded && q.t <= 0) {
          q.boarded = true;
          if (rnd() < 0.55) { const u = (q.x - p.ox) * p.ux + (q.y - p.oy) * p.uy, v = tr.side * (p.W / 2 - 0.3); q.tx = p.ox + p.ux * u - p.uy * v; q.ty = p.oy + p.uy * u + p.ux * v; q.st = 'board'; }
          else q.t = 3 + rnd() * 6;
        }
        else if (q.st === 'wait' && q.t <= 0) { if (rnd() < 0.4) { const [x, y] = spot(p); q.tx = x; q.ty = y; q.st = 'walk'; } q.t = 6 + rnd() * 20; }
        if (!tr) q.boarded = false;
        if (q.st === 'walk' || q.st === 'board' || q.st === 'alight') {
          const dx = q.tx - q.x, dy = q.ty - q.y, d = Math.hypot(dx, dy), stp = q.sp * dt;
          if (d <= stp) { q.x = q.tx; q.y = q.ty;
            if (q.st === 'board') { q.st = 'gone'; q.vis = 0; q.t = 40 + rnd() * 60; }               // stepped into the coach
            else if (q.st === 'alight') { q.st = 'gone'; q.vis = 0; q.t = 20 + rnd() * 40; }          // reached the stairs, left
            else { q.st = 'wait'; q.t = 4 + rnd() * 15; } }
          else { q.x += dx / d * stp; q.y += dy / d * stp; q.yaw = Math.atan2(dy, dx); }
        }
      }
      // passengers stepping off a standing train: re-use people who have left (state 'gone') on that platform
      for (const [p, tr] of standing) {
        if (tr.alighted) continue; tr.alighted = true;
        let n = 0; for (const q of P) { if (q.p !== p || q.st !== 'gone' || n > 12) continue; n++;
          const u = (rnd() - 0.5) * p.L * 0.6, v = tr.side * (p.W / 2 - 0.3); q.x = p.ox + p.ux * u - p.uy * v; q.y = p.oy + p.uy * u + p.ux * v;
          const ue = (u > 0 ? 1 : -1) * p.L * 0.45; q.tx = p.ox + p.ux * ue; q.ty = p.oy + p.uy * ue; q.st = 'alight'; q.vis = 1; }
      }
      P.forEach((q, i) => {
        const moving = q.st === 'walk' || q.st === 'board' || q.st === 'alight';
        const bob = moving ? Math.abs(Math.sin(performance.now() / 180 + q.ph)) * 0.06 : 0, sway = moving ? 0 : Math.sin(performance.now() / 900 + q.ph) * 0.03;
        q4.setFromEuler(e4.set(sway, q.yaw || 0, 0)); pv.set(q.x, q.p.h + bob, -q.y); const s = q.vis ? q.sc : 1e-4; sv.set(s, s, s);
        m4.compose(pv, q4, sv); IB.setMatrixAt(i, m4); IH.setMatrixAt(i, m4);
      });
      IB.instanceMatrix.needsUpdate = IH.instanceMatrix.needsUpdate = true;
    }
    T.__crowd = P.length;
    return { update, P };
  })();

  // ---------------------------------------------------------------- Indian passenger trains
  // Every coach is a red LHB coach (Rajdhani-style red with a cream band), hauled by a white WAP-7 (white body,
  // red + blue lining). Rules: one direction of travel per running line (up / down lines, never head-on), absolute
  // block working - a train never enters the 400 m block ahead while another train is in it, colour-light signals show
  // red behind a train and green ahead of a clear block; trains stop at every platform on their line (dwell 25-40 s).
  // Liveries in service on Indian Railways (South Western Railway, Bengaluru): red LHB expresses, blue ICF
  // expresses, Humsafar (blue with orange + green), Vande Bharat chair-car sets (white-blue and the newer saffron-grey),
  // MEMU locals; WAP-7 electric locos (white with red + blue lining, older red-cream), WAG-9 hauling goods
  // trains of covered wagons (BCN / BCNA, brown) and tank wagons (BTPN, black).
  const LIV = {
    wap7: { body: '#f4f4f1', band: '#c8102e', band2: '#1f3f8a', win: '#1d2328', roof: '#8d9296', len: 20.4, loco: true },
    wap7_old: { body: '#b3202a', band: '#f1e6c9', band2: '#f1e6c9', win: '#1d2328', roof: '#6d7175', len: 20.4, loco: true },
    wag9: { body: '#6e3b23', band: '#f2c200', band2: '#f2c200', win: '#1d2328', roof: '#55595e', len: 20.6, loco: true },
    lhb: { body: '#b3202a', band: '#e9dcc0', win: '#20262b', roof: '#5f6367', len: 23.5 },
    lhb_gen: { body: '#b3202a', band: '#e9dcc0', win: '#b3202a', roof: '#5f6367', len: 23.5, gen: true },
    icf: { body: '#1f3f8a', band: '#f0f0f0', win: '#151a1e', roof: '#55595e', len: 21.3 },
    hum: { body: '#24449b', band: '#f28c28', band3: '#3a9b3a', win: '#151a1e', roof: '#5b6066', len: 23.5 },
    vb_w: { body: '#f6f6f6', band: '#1f4fa3', win: '#1a2129', roof: '#e8e8e8', len: 23.0, emu: true },
    vb_s: { body: '#f08a24', band: '#4a4f56', win: '#1a2129', roof: '#6b7077', len: 23.0, emu: true },
    memu: { body: '#ece2c6', band: '#7a1f3a', win: '#1b2126', roof: '#8a8d90', len: 20.0, emu: true },
    bcn: { body: '#7b3f22', band: '#7b3f22', win: '#7b3f22', roof: '#6e3920', len: 15.0, wagon: true },
    btpn: { body: '#1e1f21', band: '#d8d8d8', win: '#1e1f21', roof: '#1e1f21', len: 12.0, wagon: true, tank: true },
  };
  function sideTex(L) {
    return canvasTex(512, 96, (x, w, h) => {
      x.fillStyle = L.body; x.fillRect(0, 0, w, h);
      if (L.loco) {
        x.fillStyle = L.band; x.fillRect(0, h * 0.52, w, h * 0.12); x.fillStyle = L.band2; x.fillRect(0, h * 0.66, w, h * 0.08);
        x.fillStyle = L.win; x.fillRect(8, h * 0.22, 40, h * 0.24); x.fillRect(w - 48, h * 0.22, 40, h * 0.24);
        x.fillStyle = '#6b7075'; for (let i = 0; i < 6; i++) x.fillRect(90 + i * 56, h * 0.18, 40, h * 0.28);   // louvres
        x.fillStyle = '#111'; x.font = 'bold 13px Arial'; x.fillText('WAP-7  30xxx', w / 2 - 40, h * 0.9); return;
      }
      if (L.wagon) {                                    // goods wagon: plain body, ribs, white stencil
        if (L.tank) { x.fillStyle = L.band; x.fillRect(w * 0.42, h * 0.3, w * 0.16, h * 0.2); return; }
        x.fillStyle = 'rgba(0,0,0,0.25)'; for (let i = 1; i < 12; i++) x.fillRect(i * w / 12, h * 0.1, 4, h * 0.8);
        x.fillStyle = '#eee'; x.font = 'bold 12px Arial'; x.fillText('BCNA  SWR', 20, h * 0.85); return;
      }
      x.fillStyle = L.band; x.fillRect(0, h * 0.26, w, h * 0.38);
      if (L.band3) { x.fillStyle = L.band; x.fillRect(0, h * 0.74, w, h * 0.08); x.fillStyle = L.band3; x.fillRect(0, h * 0.82, w, h * 0.08); x.fillStyle = L.body; x.fillRect(0, h * 0.26, w, h * 0.38); }
      if (L.emu) { x.fillStyle = L.band; x.fillRect(0, h * 0.68, w, h * 0.1); x.fillStyle = L.body; x.fillRect(0, h * 0.26, w, h * 0.38); }
      if (!L.gen) { x.fillStyle = L.win; const n = 10; for (let i = 0; i < n; i++) x.fillRect(48 + i * (w - 96) / n + 5, h * 0.31, (w - 96) / n - 12, h * 0.27); }
      else { x.fillStyle = '#7a1a20'; for (let i = 0; i < 8; i++) x.fillRect(80 + i * 44, h * 0.32, 28, h * 0.26); }
      x.fillStyle = '#3a1013'; for (const d of [10, w - 34]) x.fillRect(d, h * 0.16, 24, h * 0.74);      // doors
      x.fillStyle = L.band; x.fillRect(0, h * 0.86, w, 4);
    });
  }
  const carGeo = {}, carMat = {};
  for (const [k, L] of Object.entries(LIV)) {
    const hgt = L.tank ? 2.6 : L.wagon ? 2.9 : 3.0;
    const g = L.tank ? new THREE.CylinderGeometry(1.35, 1.35, L.len, 16).rotateZ(Math.PI / 2).translate(0, RAIL_TOP + 1.15 + 1.4, 0) : new THREE.BoxGeometry(L.len, hgt, 3.2).translate(0, RAIL_TOP + 1.15 + hgt / 2, 0);
    const endTex = canvasTex(64, 96, (x, w, h) => { x.fillStyle = L.body; x.fillRect(0, 0, w, h); x.fillStyle = L.win; x.fillRect(8, h * 0.18, w - 16, h * 0.3); if (L.loco) { x.fillStyle = L.band; x.fillRect(0, h * 0.55, w, 8); } x.fillStyle = '#ffe9a0'; x.fillRect(8, h * 0.78, 10, 8); x.fillRect(w - 18, h * 0.78, 10, 8); x.fillRect(w / 2 - 5, h * 0.06, 10, 6); });
    const side = new THREE.MeshStandardMaterial({ map: sideTex(L), roughness: 0.45, metalness: 0.25 });
    const end = new THREE.MeshStandardMaterial({ map: endTex, roughness: 0.5 });
    const roof = new THREE.MeshStandardMaterial({ color: L.roof, roughness: 0.6, metalness: 0.3 });
    carGeo[k] = g; carMat[k] = [end, end, roof, roof, side, side];
  }
  const underG = new THREE.BoxGeometry(1, 1.0, 2.6).translate(0, RAIL_TOP + 0.65, 0);
  const underM = new THREE.MeshStandardMaterial({ color: 0x24272a, roughness: 0.8 });
  const bogieG = new THREE.BoxGeometry(2.6, 0.75, 2.4).translate(0, RAIL_TOP + 0.45, 0);
  const pantoG = (() => { const a = new THREE.BoxGeometry(1.9, 0.06, 0.06).rotateZ(0.5).translate(0, RAIL_TOP + 4.6, 0), b = new THREE.BoxGeometry(1.9, 0.06, 0.06).rotateZ(-0.5).translate(0, RAIL_TOP + 4.6, 0), c = new THREE.BoxGeometry(0.12, 0.05, 1.9).translate(0, RAIL_TOP + 5.05, 0);
    const pos = []; for (const g of [a, b, c]) { const q = g.toNonIndexed().attributes.position; for (let i = 0; i < q.count; i++) pos.push(q.getX(i), q.getY(i), q.getZ(i)); }
    const G_ = new THREE.BufferGeometry(); G_.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); G_.computeVertexNormals(); return G_; })();
  const roofG = new THREE.CylinderGeometry(1.6, 1.6, 1, 16, 1, false, -Math.PI / 2, Math.PI).rotateZ(Math.PI / 2).scale(1, 0.22, 1).translate(0, RAIL_TOP + 1.15 + 3.0, 0);
  const bellowG = new THREE.BoxGeometry(1.0, 2.6, 2.4).translate(0, RAIL_TOP + 1.15 + 1.45, 0);
  const mkLine = P0 => {
    const P = resample(P0, 2.0), cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    const hs = P.map(q => H(q[0], q[1]));
    const st = [];
    for (const s of stops) {
      let best = 1e9, bi = 0; for (let i = 0; i < P.length; i += 2) { const d = Math.hypot(P[i][0] - s.x, P[i][1] - s.y); if (d < best) { best = d; bi = i; } }
      if (best < 14) st.push(cum[bi]);
    }
    return { P, cum, hs, len: cum[cum.length - 1], stops: st.sort((a, b) => a - b), trains: [] };
  };
  const runs = (RW.runs || []).map(r => mkLine(pts(r.p))).filter(r => r.len > 400);
  // platform lines: tracks running alongside a platform (station / yard lines that the through runs miss)
  for (const t of RW.tracks || []) {
    if (t.len < 120) continue;
    const L = mkLine(pts(t.p)); if (!L.stops.length) continue;
    if (runs.some(R => { let k = 0; for (let i = 0; i < L.P.length; i += 10) { let b = 1e9; for (let j = 0; j < R.P.length; j += 3) b = Math.min(b, Math.hypot(R.P[j][0] - L.P[i][0], R.P[j][1] - L.P[i][1])); if (b < 2.5) k++; } return k > L.P.length / 20; })) continue;
    L.platformLine = true; runs.push(L);
  }
  if (!runs.length) return;
  const at = (R, s) => {
    s = Math.max(0, Math.min(R.len, s)); let lo = 0, hi = R.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (R.cum[m] <= s) lo = m; else hi = m; }
    const u = (s - R.cum[lo]) / ((R.cum[hi] - R.cum[lo]) || 1), A = R.P[lo], B = R.P[hi];
    return [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, R.hs[lo] + (R.hs[hi] - R.hs[lo]) * u];
  };
  // the services of the day, in rotation: express (red LHB / blue ICF / Humsafar), Vande Bharat, MEMU, goods
  const SERVICES = [
    { name: 'LHB express', c: n => ['wap7', 'lhb_gen', ...Array(n).fill('lhb'), 'lhb_gen'], n: [16, 20], v: 30, stop: true },
    { name: 'ICF express', c: n => ['wap7_old', ...Array(n).fill('icf')], n: [14, 18], v: 27, stop: true },
    { name: 'Humsafar', c: n => ['wap7', 'lhb_gen', ...Array(n).fill('hum'), 'lhb_gen'], n: [14, 18], v: 30, stop: true },
    { name: 'Vande Bharat', c: n => ['vb_w', ...Array(n).fill('vb_w'), 'vb_w'], n: [6, 14], v: 33, stop: true, cab: true },
    { name: 'Vande Bharat', c: n => ['vb_s', ...Array(n).fill('vb_s'), 'vb_s'], n: [6, 14], v: 33, stop: true, cab: true },
    { name: 'MEMU', c: n => Array(n).fill('memu'), n: [8, 12], v: 22, stop: true, cab: true },
    { name: 'Goods (BCNA)', c: n => ['wag9', 'wag9', ...Array(n).fill('bcn')], n: [30, 40], v: 17, stop: false },
    { name: 'Goods (BTPN tankers)', c: n => ['wag9', ...Array(n).fill('btpn')], n: [30, 45], v: 17, stop: false },
  ];
  let svcI = 0;
  const pick = (onPlatform) => {
    let S; do { S = SERVICES[(svcI++) % SERVICES.length]; } while (onPlatform && !S.stop);
    const n = S.n[0] + Math.floor(Math.random() * (S.n[1] - S.n[0] + 1));
    const ks = S.c(n), cars = ks.map((k, i) => ({ k, L: LIV[k].len, flip: !!S.cab && i === ks.length - 1 }));
    return { S, cars, tl: cars.reduce((a, q) => a + q.L + 1.0, 0) };
  };
  const trains = [];
  // RULES - absolute block working (G&SR): one train at a time in a block section. A running line inside the model is
  // one block section, so it carries ONE moving train; the next service waits outside until the section is clear.
  // Each running line has one direction (up / down line). A platform line holds the train standing at the platform.
  // ---- the physical track: lines that share rails (OSM ways drawn twice, platform lines that are part of a running
  // line, crossovers) are ONE track - one direction, one block, at most one train
  const samples = R => { const o = []; for (let s = 0; s <= R.len; s += 10) o.push(at(R, s)); return o; };
  const cellK = (x, y) => Math.floor(x / 4) + ',' + Math.floor(y / 4);
  const grid = new Map();
  runs.forEach((R, i) => { R.smp = samples(R); R.P.forEach(q => { const k = cellK(q[0], q[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push([q[0], q[1], i]); }); });
  const nearLines = (x, y, r) => { const out = new Map(), gx = Math.floor(x / 4), gy = Math.floor(y / 4), rr = Math.ceil(r / 4);
    for (let a = -rr; a <= rr; a++) for (let b = -rr; b <= rr; b++) for (const q of grid.get((gx + a) + ',' + (gy + b)) || []) { const d = Math.hypot(q[0] - x, q[1] - y); if (d < r && (!out.has(q[2]) || d < out.get(q[2]))) out.set(q[2], d); }
    return out; };
  const par = runs.map((_, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i]));
  runs.forEach((R, i) => {
    const shared = new Map();
    for (const q of R.smp) for (const [j, d] of nearLines(q[0], q[1], 1.8)) if (j !== i && d < 1.8) shared.set(j, (shared.get(j) || 0) + 1);
    for (const [j, c] of shared) if (c >= 2) par[find(i)] = find(j);          // >= 20 m on the same rails
  });
  const groups = new Map(); runs.forEach((R, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(i); });
  const tangent = (R, s) => { const a = at(R, s - 3), b = at(R, s + 3), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  let gi = 0;
  for (const [g, mem] of groups) {
    const prim = mem.slice().sort((a, b) => (runs[a].platformLine - runs[b].platformLine) || (runs[b].len - runs[a].len))[0], R0 = runs[prim];
    // LEFT-HAND RUNNING (Indian Railways, double / multiple line): the neighbouring track lies on the driver's RIGHT
    let left = 0, right = 0;
    for (let s = 5; s < R0.len - 5; s += 20) {
      const q = at(R0, s), t = tangent(R0, s);
      for (const [j, d] of nearLines(q[0], q[1], 7.5)) {
        if (find(j) === g || d < 3.0) continue;
        const k = runs[j].P.reduce((b, p) => { const dd = Math.hypot(p[0] - q[0], p[1] - q[1]); return dd < b[0] ? [dd, p] : b; }, [1e9, null])[1];
        const cr = t[0] * (k[1] - q[1]) - t[1] * (k[0] - q[0]); cr > 0 ? left++ : right++;
      }
    }
    R0.dir = left > right ? -1 : left < right ? 1 : (gi++ % 2 ? -1 : 1);
    for (const i of mem) {                                    // every line of the track runs the same way
      const R = runs[i]; if (i === prim) continue;
      const q = R.smp[Math.floor(R.smp.length / 2)], s0 = R.len / 2;
      let best = 1e9, bs = 0; for (let s = 0; s <= R0.len; s += 5) { const p = at(R0, s), d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d < best) { best = d; bs = s; } }
      const t0 = tangent(R0, bs), t1 = tangent(R, s0);
      R.dir = (t0[0] * t1[0] + t0[1] * t1[1] >= 0 ? 1 : -1) * R0.dir; R.slave = true;
    }
    R0.group = mem;
  }
  runs.forEach((R, ri) => {
    if (R.slave) return;                                      // one train per physical track
    const p = pick(R.platformLine);
    const s0 = R.platformLine ? (R.stops[0] || R.len / 2) + R.dir * 60 : (R.dir > 0 ? R.len * (0.15 + 0.5 * Math.random()) : R.len * (0.85 - 0.5 * Math.random()));
    // TIMETABLE (Indian Railways working): booked halt by class - Mail/Express 2 min, Vande Bharat 1 min, MEMU 45 s;
    // goods run through. Each line has fixed paths (slots): every 10 min on a running line, 15 min on a platform line.
    const halt = p.S.name === 'MEMU' ? 30 : /Vande/.test(p.S.name) ? 45 : 60;     // booked halts 30-60 s at this station
    R.tt = { H: R.platformLine ? 900 : 600, off: (ri * 137) % 300 };
    const T_ = { R, dir: R.dir, cars: p.cars, tl: p.tl, S: p.S, halt, vmax: R.platformLine ? 8 : p.S.v * 0.6, v: 0, s: s0, dwell: R.platformLine ? halt : 0, done: new Set(), wait: 0 };
    trains.push(T_); R.trains.push(T_);
  });
  // ---- yard / siding / stabling lines (coaching yard, goods sidings): rakes stand there between services - every
  // such track that is not part of a running line holds a stabled rake (no loco on a coaching rake; a goods rake
  // keeps its loco). They are parked: they never move into a running line.
  {
    const STAB = [n => Array(n).fill('lhb'), n => Array(n).fill('icf'), n => Array(n).fill('hum'), n => ['wag9', ...Array(n).fill('bcn')], n => Array(n).fill('memu'), n => ['wag9', ...Array(n).fill('btpn')]];
    let k = 0;
    for (const t of RW.tracks || []) {
      if (t.len < 140) continue;
      const L = mkLine(pts(t.p));
      let onRun = 0; for (let s = 0; s <= L.len; s += 10) { const q = at(L, s); if (nearLines(q[0], q[1], 2.0).size) onRun++; }
      if (onRun > (L.len / 10) * 0.3) continue;                  // part of a running line: stays clear
      const mk = STAB[k++ % STAB.length], unit = 23.5, n = Math.max(4, Math.min(24, Math.floor(L.len * 0.75 / unit)));
      const ks = mk(n), cars = ks.map(c => ({ k: c, L: LIV[c].len })), tl = cars.reduce((a, q) => a + q.L + 1.0, 0);
      if (tl > L.len - 10) continue;
      L.trains = [];
      const T_ = { R: L, dir: 1, cars, tl, S: { stop: false }, vmax: 0, v: 0, s: (L.len + tl) / 2, dwell: 0, done: new Set(), wait: 0, stabled: true };
      trains.push(T_); L.trains.push(T_);
    }
  }
  // colour-light signals: at the approach to every platform stop and every ~500 m, on the driver's left
  const signals = [];
  runs.forEach(R => {
    if (R.slave) return;                                      // signals on the track's main line
    const pos = new Set();
    for (let s = 250; s < R.len - 50; s += 500) pos.add(Math.round(s));
    for (const s of R.stops) { const q = s - R.dir * 80; if (q > 10 && q < R.len - 10) pos.add(Math.round(q)); }
    for (const s of pos) {
      const a = at(R, s), b = at(R, s + R.dir * 2), dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l, ny = dx / l;                                       // left of the direction of travel
      signals.push({ R, s, x: a[0] + nx * 2.6, y: a[1] + ny * 2.6, h: a[2], yaw: Math.atan2(dy, dx) });
    }
  });
  {
    const postG = new THREE.CylinderGeometry(0.08, 0.1, 5.2, 6).translate(0, 2.6, 0);
    const headG = new THREE.BoxGeometry(0.42, 1.25, 0.32).translate(0, 5.4, 0);
    const lampG = new THREE.CircleGeometry(0.11, 10).translate(0, 5.65, 0.17);
    const im1 = new THREE.InstancedMesh(postG, new THREE.MeshStandardMaterial({ color: 0x9aa0a5, metalness: 0.5 }), signals.length);
    const im2 = new THREE.InstancedMesh(headG, new THREE.MeshStandardMaterial({ color: 0x15181b }), signals.length);
    const im3 = new THREE.InstancedMesh(lampG, new THREE.MeshBasicMaterial({ toneMapped: false }), signals.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    signals.forEach((g, i) => { p.set(g.x, g.h, -g.y); q.setFromAxisAngle(up, g.yaw + Math.PI / 2 + Math.PI); m4.compose(p, q, one); im1.setMatrixAt(i, m4); im2.setMatrixAt(i, m4); im3.setMatrixAt(i, m4); im3.setColorAt(i, new THREE.Color(0x22ff66)); });
    G.add(im1, im2, im3); signals.im = im3;
  }
  const count = {}; trains.forEach(t => t.cars.forEach(c => count[c.k] = (count[c.k] || 0) + 1));
  const ncars = trains.reduce((a, t) => a + t.cars.length, 0);
  const IM = {}, IU = new THREE.InstancedMesh(underG, underM, ncars), IBg = new THREE.InstancedMesh(bogieG, underM, ncars * 2);
  for (const k of Object.keys(count)) { IM[k] = new THREE.InstancedMesh(carGeo[k], carMat[k], count[k]); IM[k].castShadow = true; IM[k].frustumCulled = false; TRN.add(IM[k]); }
  const IP = new THREE.InstancedMesh(pantoG, new THREE.MeshStandardMaterial({ color: 0x30343a, metalness: 0.7 }), Math.max(1, trains.reduce((a, t) => a + t.cars.filter(c => LIV[c.k].loco).length, 0)));
  const IR = new THREE.InstancedMesh(roofG, new THREE.MeshStandardMaterial({ color: 0x6b6f73, roughness: 0.55, metalness: 0.35 }), ncars);
  const IW = new THREE.InstancedMesh(bellowG, new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.9 }), ncars);
  IU.frustumCulled = IP.frustumCulled = IBg.frustumCulled = IR.frustumCulled = IW.frustumCulled = false; TRN.add(IU, IP, IBg, IR, IW);
  // headlights on the leading vehicle (brighter at night)
  const hlM = new THREE.MeshBasicMaterial({ color: 0xfff6d0, toneMapped: false }), IHL = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6), hlM, Math.max(1, trains.length * 2)); IHL.frustumCulled = false; TRN.add(IHL);
  const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), Pv = new THREE.Vector3(), S1 = new THREE.Vector3(1, 1, 1), S0 = new THREE.Vector3(1e-4, 1e-4, 1e-4), E = new THREE.Euler();
  const OFF = new THREE.Matrix4(), BG = new THREE.Matrix4(), FLIP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
  const red = new THREE.Color(0xff2a1a), green = new THREE.Color(0x22ff66), amber = new THREE.Color(0xffb000);
  const occupied = (R, s0, s1) => R.trains.some(t => { const head = t.s, tail = t.s - t.dir * t.tl; const lo = Math.min(head, tail), hi = Math.max(head, tail); return hi > Math.min(s0, s1) && lo < Math.max(s0, s1); });
  let clock = 0;
  const nextSlot = R => { const H = R.tt ? R.tt.H : 600, o = R.tt ? R.tt.off : 0; return Math.max(60, H - ((clock - o) % H + H) % H); };
  function place(dt) {
    clock += dt;
    let ihl = 0; const standing = new Map();
    const idx = {}; let iu = 0, ip = 0, ib = 0, ir = 0, iw = 0;
    for (const t of trains) {
      const R = t.R;
      if (t.stabled) { t.v = 0; }
      else {
      if (t.wait > 0) { t.wait -= dt; }
      // next platform stop ahead (front of train stops at the platform's far end)
      let dStop = 1e9;
      if (!t.S || t.S.stop) for (const s of R.stops) { if (t.done.has(s)) continue; const d = (s + t.dir * 60 - t.s) * t.dir; if (d > -2 && d < dStop) dStop = d; }
      // absolute block: keep 400 m (or a red signal) behind the tail of the train ahead
      for (const o of R.trains) { if (o === t) continue; const gap = ((o.s - t.dir * o.tl) - t.s) * t.dir; if (gap > 0) dStop = Math.min(dStop, gap - 400 > 0 ? gap - 400 + 200 : Math.max(0, gap - 60)); }
      // stop signals: a train never passes a signal at danger (red = the block beyond it is occupied); it stops 10 m short
      for (const g of signals) {
        if (g.R !== R) continue; const d = (g.s - t.s) * t.dir;
        if (d > 0 && d < 600 && R.trains.some(o => o !== t && (() => { const head = o.s, tail = o.s - o.dir * o.tl, lo = Math.min(head, tail), hi = Math.max(head, tail), a = Math.min(g.s, g.s + R.dir * 450), b = Math.max(g.s, g.s + R.dir * 450); return hi > a && lo < b; })())) dStop = Math.min(dStop, d - 10);
      }
      if (t.dwell > 0) {
        t.dwell -= dt; t.v = 0;
        // STARTER SIGNAL: the booked halt is over, but the train leaves only when the block ahead is clear
        if (t.dwell <= 0 && occupied(R, t.s, t.s + t.dir * 450 + t.dir * 1) && R.trains.some(o => o !== t && ((o.s - t.s) * t.dir) > 0)) t.dwell = 5;
        if (t.dwell <= 0) R.stops.forEach(s => { if (Math.abs(s + t.dir * 60 - t.s) < 6) t.done.add(s); });
      }
      else if (t.wait <= 0) {
        // station limit: 30 km/h within 300 m of the platform the train is booked to stop at
        const vlim = (t.S && t.S.stop && dStop < 300) ? Math.min(t.vmax, 8.3) : t.vmax;
        const target = Math.min(vlim, Math.sqrt(Math.max(0, 2 * 0.5 * dStop)));
        t.v += Math.max(-1.2 * dt, Math.min(0.5 * dt, target - t.v));
        if (dStop < 1.5 && t.v < 0.6) { t.v = 0; const atStop = R.stops.some(s => !t.done.has(s) && Math.abs(s + t.dir * 60 - t.s) < 6); if (atStop) t.dwell = t.halt || 60; }
      } else t.v = 0;
      t.s += t.dir * t.v * dt;
      if (t.dir > 0 ? t.s > R.len + t.tl : t.s < -t.tl) {             // leaves the model; the next service enters later
        t.s = t.dir > 0 ? -10 : R.len + 10; t.done.clear(); t.v = t.vmax * 0.7; t.wait = nextSlot(R);   // the next service runs in its booked path (timetable slot)
        if (occupied(R, t.dir > 0 ? 0 : R.len, t.dir > 0 ? 450 : R.len - 450)) t.wait += 60;            // home signal at danger: held outside
      }
      }
      // train standing at a platform: which platform, which side its track is on
      if (t.dwell > 0 && crowd) { const a = at(R, t.s - t.dir * t.tl / 2); for (const p of plats) { const dx = a[0] - p.ox, dy = a[1] - p.oy, u = dx * p.ux + dy * p.uy, v = -dx * p.uy + dy * p.ux; if (Math.abs(u) < p.L / 2 + 20 && Math.abs(v) < p.W / 2 + 4) { const prev = t._st; if (!prev || prev.p !== p) t._st = { p, side: v > 0 ? 1 : -1, alighted: false }; standing.set(p, t._st); } } } else t._st = null;
      if (!t.stabled && t.wait <= 0 && t.s > 0 && t.s < R.len) { const a = at(R, t.s), b = at(R, t.s - t.dir * 2), dx = a[0] - b[0], dy = a[1] - b[1], l = Math.hypot(dx, dy) || 1; for (const sd of [-0.8, 0.8]) { const x = a[0] + dx / l * 0.3 - dy / l * sd, y = a[1] + dy / l * 0.3 + dx / l * sd; IHL.setMatrixAt(ihl++, OFF.makeTranslation(x, a[2] + 1.6, -y)); } }
      let off = 0;
      for (const c of t.cars) {
        const sc = t.s - t.dir * (off + c.L / 2), a = at(R, sc - c.L * 0.42), b = at(R, sc + c.L * 0.42); off += c.L + 1.0;
        const vis = t.wait <= 0 && sc > 0 && sc < R.len;
        const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2, h = (a[2] + b[2]) / 2;
        const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]), pitch = Math.atan2(b[2] - a[2], Math.hypot(b[0] - a[0], b[1] - a[1]));
        E.set(0, yaw, pitch, 'YZX'); Q.setFromEuler(E); Pv.set(x, h, -y);
        if ((c.flip ? -1 : 1) * t.dir < 0) Q.multiply(FLIP);                 // a driving cab faces outward
        M4.compose(Pv, Q, vis ? S1 : S0);
        const k = c.k, i = idx[k] = (idx[k] ?? -1) + 1; IM[k].setMatrixAt(i, M4);
        IU.setMatrixAt(iu++, OFF.copy(M4).multiply(BG.makeScale(c.L - 6.5, 1, 1)));
        for (const bo of [-c.L * 0.36, c.L * 0.36]) IBg.setMatrixAt(ib++, OFF.copy(M4).multiply(BG.makeTranslation(bo, 0, 0)));
        if (LIV[k].loco) IP.setMatrixAt(ip++, M4);
        else if (!LIV[k].wagon) IR.setMatrixAt(ir++, OFF.copy(M4).multiply(BG.makeScale(c.L - 0.4, 1, 1)));
        IW.setMatrixAt(iw++, vis && !LIV[k].wagon && off > c.L + 1.5 ? OFF.copy(M4).multiply(BG.makeTranslation(t.dir * (c.L / 2 + 0.5), 0, 0)) : OFF.makeScale(0, 0, 0));
      }
    }
    while (ihl < IHL.count) IHL.setMatrixAt(ihl++, OFF.makeScale(0, 0, 0)); IHL.instanceMatrix.needsUpdate = true;
    const nt = (T.U && T.U.uNight) ? T.U.uNight.value : 0; hlM.color.setRGB(1, 0.96, 0.8).multiplyScalar(0.6 + nt * 3);
    if (crowd) crowd.update(dt, standing);
    while (ip < IP.count) IP.setMatrixAt(ip++, OFF.makeScale(0, 0, 0));
    while (ir < IR.count) IR.setMatrixAt(ir++, OFF.makeScale(0, 0, 0));
    IR.instanceMatrix.needsUpdate = true; IW.instanceMatrix.needsUpdate = true;
    for (const k in IM) IM[k].instanceMatrix.needsUpdate = true; IU.instanceMatrix.needsUpdate = true; IP.instanceMatrix.needsUpdate = true; IBg.instanceMatrix.needsUpdate = true;
    // signal aspects: red if the block ahead of the signal is occupied, amber if the next one is, else green
    if (signals.im) {
      signals.forEach((g, i) => {
        const a1 = g.s, a2 = g.s + g.R.dir * 450, a3 = a2 + g.R.dir * 450;
        signals.im.setColorAt(i, occupied(g.R, a1, a2) ? red : occupied(g.R, a2, a3) ? amber : green);
      });
      signals.im.instanceColor.needsUpdate = true;
    }
  }
  let last = performance.now(), acc = 0;
  (function loop() { requestAnimationFrame(loop); const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
    const tt = $('tTraffic'); if (!window.__pdfCapture) TRN.visible = !tt || tt.checked;
    if (G.visible && TRN.visible && !window.__twinPaused) place(window.__railHold ? 0 : dt); })();   // __railHold: trains stand (railway traffic block, e.g. during dismantling)
  window.__railTransient = [TRN];
  place(0);

  // ---------------------------------------------------------------- toggle in the View panel
  try {
    const anchor = $('tProp') && $('tProp').closest('.row');
    if (anchor) {
      const row = document.createElement('div'); row.className = 'row';
      row.innerHTML = 'Railway &amp; trains<label class="sw"><input type="checkbox" id="tRail" checked><span></span></label>';
      anchor.parentNode.insertBefore(row, anchor.nextSibling);
      row.querySelector('input').onchange = e => { G.visible = e.target.checked; };
    }
  } catch (e) {}
  window.__rail = { G, trains, runs, stops, signals: signals.length, crowd: T.__crowd, ohe: T.__ohe, tracks: tracks.length, source: RW.source };
}

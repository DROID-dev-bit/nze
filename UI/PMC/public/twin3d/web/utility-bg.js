// Background for the utility page: the junction from the Baiyyappanahalli twin (viewer?p=baiyyappanahalli-elevated-rotary)
// - its roads with lane markings, footpaths, medians, parks, buildings, trees and the railway - WITHOUT the proposed
// rotary. Both drawings are in UTM 43N; the twin's data is in 0.1 m from its own origin, so only an origin shift is needed.
export async function addTwinBackground({ THREE, scene, mergeGeometries, group, roadMesh, D, pid = 'baiyyappanahalli-elevated-rotary' }) {
  const T = await fetch(`/twin3d/projects/${encodeURIComponent(pid)}/data.json`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null);
  if (!T) return null;
  const to = (T.meta && (T.meta.utmOrigin || T.meta.origin)) || [785640, 1438360], uo = (D.meta && D.meta.origin) || [786000, 1438600];
  const ox = to[0] - uo[0], oy = to[1] - uo[1];                       // twin local -> utility local (metres)
  const dm = (x, y) => new THREE.Vector2(x / 10 + ox, y / 10 + oy);   // twin 0.1 m -> utility local (east, north)
  const BG = new THREE.Group(); BG.name = 'twin-background'; scene.add(BG);

  const tex = (base, spots, n, rep) => { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
    g.fillStyle = base; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < n; i++) { g.fillStyle = spots[i % spots.length]; g.globalAlpha = 0.18 + Math.random() * 0.3; const r = Math.random() * 1.8 + 0.4; g.fillRect(Math.random() * 256, Math.random() * 256, r, r); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
  // world-space UVs so textures tile at a fixed size (1 repeat = 12 m)
  const worldUV = g => { const p = g.attributes.position, uv = []; for (let i = 0; i < p.count; i++) uv.push(p.getX(i) / 12, p.getZ(i) / 12); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); return g; };
  const M = {
    road: new THREE.MeshStandardMaterial({ map: tex('#3c3f44', ['#2e3136', '#4a4d52', '#55575b'], 5000, 1), roughness: 0.95 }),
    foot: new THREE.MeshStandardMaterial({ map: tex('#cfc8b9', ['#bdb5a4', '#ddd6c8', '#c3bba9'], 4000, 1), roughness: 0.9 }),
    median: new THREE.MeshStandardMaterial({ color: '#c7c1b3', roughness: 0.9 }),
    park: new THREE.MeshStandardMaterial({ map: tex('#8fa66a', ['#7d955a', '#a2b67c', '#6f8a4f'], 5000, 1), roughness: 1 }),
    platform: new THREE.MeshStandardMaterial({ color: '#c9c2b4', roughness: 0.9 }),
    mark: new THREE.MeshBasicMaterial({ color: '#f4f4f0' }),
    bld: new THREE.MeshStandardMaterial({ color: '#eceae5', roughness: 0.85 }),
    roof: new THREE.MeshStandardMaterial({ color: '#d5d8dd', roughness: 0.9 }),
  };
  for (const m of [M.road, M.foot, M.median, M.park, M.platform, M.mark]) { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -1; }

  // flat ground layers (kept thin and low so the utility page's cap outlines, pipe traces and markers stay on top)
  const shapes = polys => polys.map(poly => { const rings = poly.map(r => { const o = []; for (let i = 0; i + 1 < r.length; i += 2) o.push(dm(r[i], r[i + 1])); return o; });
    const s = new THREE.Shape(rings[0]); for (const h of rings.slice(1)) s.holes.push(new THREE.Path(h)); return s; });
  const flat = (polys, mat, y, name) => { if (!polys || !polys.length) return;
    const gs = shapes(polys).map(s => { const g = new THREE.ShapeGeometry(s); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); return worldUV(g.index ? g.toNonIndexed() : g); });
    const m = new THREE.Mesh(mergeGeometries(gs), mat); m.receiveShadow = true; m.name = name; BG.add(m); };
  const G = T.ground || {};
  flat(G.park, M.park, 0.01, 'park');
  flat(G.road, M.road, 0.02, 'road');
  flat(G.foot, M.foot, 0.035, 'footpath');
  flat(G.median, M.median, 0.045, 'median');
  flat(G.platform, M.platform, 0.05, 'platform');

  // lane markings: 15 cm white strips; d = 2 dashed (3 m on, 3 m off)
  { const v = [];
    for (const mk of T.marks || []) {
      const P = []; for (let i = 0; i + 1 < mk.p.length; i += 2) { const q = dm(mk.p[i], mk.p[i + 1]); if (!P.length || P[P.length - 1].distanceTo(q) > 0.05) P.push(q); }
      let acc = 0;
      for (let i = 1; i < P.length; i++) {
        const a = P[i - 1], b = P[i], L = a.distanceTo(b); if (L < 0.01) continue;
        const dx = (b.x - a.x) / L, dy = (b.y - a.y) / L, nx = -dy * 0.075, ny = dx * 0.075;
        const seg = (s0, s1) => { const A = [a.x + dx * s0, a.y + dy * s0], B = [a.x + dx * s1, a.y + dy * s1];
          v.push(A[0] + nx, 0.06, -(A[1] + ny), A[0] - nx, 0.06, -(A[1] - ny), B[0] + nx, 0.06, -(B[1] + ny), A[0] - nx, 0.06, -(A[1] - ny), B[0] - nx, 0.06, -(B[1] - ny), B[0] + nx, 0.06, -(B[1] + ny)); };
        if (mk.d === 2) { for (let s = 0; s < L; s += 0.5) { if (((acc + s) % 6) < 3) seg(s, Math.min(L, s + 0.5)); } } else seg(0, L);
        acc += L;
      }
    }
    if (v.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals(); const m = new THREE.Mesh(g, M.mark); m.name = 'markings'; BG.add(m); } }

  // buildings: footprints raised to their height, light walls and roofs as in the twin
  { const walls = [], roofs = [];
    for (const b of T.buildings || []) {
      const P = []; for (let i = 0; i + 1 < b.p.length; i += 2) P.push(dm(b.p[i], b.p[i + 1])); if (P.length < 3) continue;
      const h = Math.max(3, +b.h || 6), s = new THREE.Shape(P);
      const w = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false }); w.rotateX(-Math.PI / 2); walls.push(w.index ? w.toNonIndexed() : w);
      const r = new THREE.ShapeGeometry(s); r.rotateX(-Math.PI / 2); r.translate(0, h + 0.02, 0); roofs.push(r.index ? r.toNonIndexed() : r);
    }
    const strip = g => { g.deleteAttribute('uv'); return g; };
    if (walls.length) { const m = new THREE.Mesh(mergeGeometries(walls.map(strip)), M.bld); m.castShadow = m.receiveShadow = true; m.name = 'buildings'; BG.add(m); }
    if (roofs.length) { const m = new THREE.Mesh(mergeGeometries(roofs.map(strip)), M.roof); m.receiveShadow = true; BG.add(m); } }

  // trees drawn in the twin (not its illustrative city trees); a surveyed tree of the utility drawing wins where both stand
  { const sv = (D.util || []).filter(u => u.k && u.k.startsWith('tree')).map(u => u.p);
    const near = (x, y) => sv.some(p => Math.abs(p[0] - x) < 3 && Math.abs(p[1] - y) < 3);
    const list = (T.trees || []).filter(t => t[3]).map(t => [t[0] / 10 + ox, t[1] / 10 + oy, t[2]]).filter(t => !near(t[0], t[1]));
    if (list.length) {
      const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.24, 3, 6).translate(0, 1.5, 0), new THREE.MeshStandardMaterial({ color: '#6b5440', roughness: 1 }), list.length);
      const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(2.2, 1), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, flatShading: true }), list.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color(), GR = ['#4f7a3a', '#5b8a43', '#466e34', '#6a9450'];
      list.forEach((t, i) => { const k = 0.8 + ((t[0] * 13 + t[1] * 7) % 10 + 10) % 10 / 20;
        m4.compose(p.set(t[0], 0, -t[1]), q.identity(), s.set(k, k, k)); trunk.setMatrixAt(i, m4);
        m4.compose(p.set(t[0], 3 * k + 1.6 * k, -t[1]), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t[0] % 6.28), s.set(k, k * 0.9, k)); crown.setMatrixAt(i, m4);
        crown.setColorAt(i, c.set(GR[i % GR.length])); });
      trunk.castShadow = crown.castShadow = true; BG.add(trunk, crown);
    } }

  // railway: ballast bed and two rails per track (broad gauge, 1.676 m); twin tracks are in metres
  { const bed = [], rails = [];
    const tracks = (T.railway && T.railway.tracks && T.railway.tracks.length) ? T.railway.tracks.map(t => { const o = []; for (let i = 0; i + 1 < t.p.length; i += 2) o.push(new THREE.Vector2(t.p[i] + ox, t.p[i + 1] + oy)); return o; })
      : (T.rail || []).map(r => { const o = []; for (let i = 0; i + 1 < r.length; i += 2) o.push(dm(r[i], r[i + 1])); return o; });
    for (const P of tracks) for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], L = a.distanceTo(b); if (L < 0.05) continue;
      const g = new THREE.BoxGeometry(L, 0.25, 3.4); g.rotateY(Math.atan2(b.y - a.y, b.x - a.x)); g.translate((a.x + b.x) / 2, 0.08, -(a.y + b.y) / 2); g.deleteAttribute('uv'); bed.push(g.toNonIndexed());
      const nx = -(b.y - a.y) / L * 0.838, ny = (b.x - a.x) / L * 0.838;
      for (const sgn of [1, -1]) rails.push(new THREE.Vector3(a.x + nx * sgn, 0.3, -(a.y + ny * sgn)), new THREE.Vector3(b.x + nx * sgn, 0.3, -(b.y + ny * sgn)));
    }
    if (bed.length) { const m = new THREE.Mesh(mergeGeometries(bed), new THREE.MeshStandardMaterial({ map: tex('#8d877b', ['#6f6a60', '#a39d90', '#5f5a52'], 6000, 1), roughness: 1 })); m.receiveShadow = true; m.name = 'railway'; BG.add(m); }
    if (rails.length) BG.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(rails), new THREE.LineBasicMaterial({ color: '#4b4f55' }))); }

  // the utility page's own flat grey "existing road" surface sits on the same roads: the twin's roads replace it,
  // and the purple proposed-ROW veil is lifted just above the new ground so it still reads
  const ex = group('existing'); if (ex.children[0]) ex.children[0].visible = false;
  if (roadMesh) roadMesh.position.y = 0.06;
  return BG;
}

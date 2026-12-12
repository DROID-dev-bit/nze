// Real-world identity of the surroundings: every named place OpenStreetMap knows around the corridor (temples, churches,
// mosques, schools, hospitals, banks, apartments, offices, parks ...) gets a name board with its symbol, on the roof
// parapet of the modelled building that stands there, facing the nearest road (or on a post where the drawing has no
// building). Data: data.osmAreas (tools/railway.py, OpenStreetMap contributors, ODbL). Loaded by twin/index.html.

export function init(T) {
  const { THREE, scene, TH, D, $ } = T;
  const A = (D.osmAreas || []).filter(a => a.n && a.p && a.p.length >= 6);

  const G = new THREE.Group(); G.name = 'place-names'; scene.add(G);
  const H = (x, y) => { try { return TH(x, -y) || 0; } catch (e) { return 0; } };
  const ring = a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push([a[i], a[i + 1]]); return o; };
  const inPoly = (q, x, y) => { let c = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) { const a = q[i], b = q[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const cen = q => { let x = 0, y = 0; q.forEach(p => { x += p[0]; y += p[1]; }); return [x / q.length, y / q.length]; };
  const area = q => { let s = 0; for (let i = 0, j = q.length - 1; i < q.length; j = i++) s += (q[j][0] + q[i][0]) * (q[j][1] - q[i][1]); return Math.abs(s / 2); };

  // what kind of place: symbol + board colours
  const kindOf = a => {
    const t = (a.t || '') + ' ' + (a.am || '') + ' ' + (a.rel || ''), n = a.n.toLowerCase();
    if (/church|christian/.test(t) || /church|chapel|cathedral/.test(n)) return ['church', '#ffffff', '#1d3c78'];
    if (/temple|hindu/.test(t) || /temple|mandir|devasthana|gudi/.test(n)) return ['temple', '#fff3d6', '#b3361b'];
    if (/mosque|muslim/.test(t) || /masjid|mosque/.test(n)) return ['mosque', '#ffffff', '#106b3a'];
    if (/school|college|university|education|kindergarten/.test(t) || /school|college|vidya/.test(n)) return ['school', '#ffffff', '#174a8b'];
    if (/hospital|clinic|doctors/.test(t) || /hospital|clinic|nursing/.test(n)) return ['hospital', '#ffffff', '#c4161c'];
    if (/bank/.test(t) || /bank/.test(n)) return ['bank', '#0b4f9c', '#ffffff'];
    if (/fuel/.test(t) || /petrol|fuel|indian oil|bharat petroleum|hp /.test(n)) return ['fuel', '#f36f21', '#ffffff'];
    if (/park|garden|playground/.test(t) || /park\b|garden/.test(n)) return ['park', '#2f6b2f', '#ffffff'];
    if (/military/.test(t) || /engineers group|army|battalion|batallion/.test(n)) return ['military', '#3d4a2a', '#f0e6c8'];
    if (/police/.test(t) || /police/.test(n)) return ['police', '#123a7a', '#ffffff'];
    if (/office|commercial|retail|industrial/.test(t)) return ['office', '#222b33', '#ffd21f'];
    if (/apartments|residential|house|detached/.test(t) || /apartment|residency|nivas|manzil|villa|homes|enclave/.test(n)) return ['home', '#f6f1e7', '#5a3b22'];
    return ['place', '#1f2a33', '#ffffff'];
  };
  function icon(x, k, cx, cy, r, fg) {
    x.save(); x.fillStyle = fg; x.strokeStyle = fg; x.lineWidth = r * 0.22; x.lineCap = 'round';
    if (k === 'church') { x.fillRect(cx - r * 0.12, cy - r, r * 0.24, r * 2); x.fillRect(cx - r * 0.6, cy - r * 0.45, r * 1.2, r * 0.24); }
    else if (k === 'temple') { x.beginPath(); x.moveTo(cx, cy - r); x.lineTo(cx + r * 0.75, cy + r * 0.55); x.lineTo(cx - r * 0.75, cy + r * 0.55); x.closePath(); x.fill(); x.fillRect(cx - r * 0.9, cy + r * 0.55, r * 1.8, r * 0.35); x.beginPath(); x.arc(cx, cy - r * 1.05, r * 0.14, 0, 7); x.fill(); }
    else if (k === 'mosque') { x.beginPath(); x.arc(cx, cy, r * 0.8, 0, 7); x.fill(); x.fillStyle = x.__bg; x.beginPath(); x.arc(cx + r * 0.32, cy - r * 0.12, r * 0.68, 0, 7); x.fill(); }
    else if (k === 'school') { x.beginPath(); x.moveTo(cx - r, cy - r * 0.2); x.lineTo(cx, cy - r * 0.8); x.lineTo(cx + r, cy - r * 0.2); x.lineTo(cx, cy + r * 0.4); x.closePath(); x.fill(); x.fillRect(cx - r * 0.55, cy, r * 1.1, r * 0.6); }
    else if (k === 'hospital') { x.fillRect(cx - r * 0.25, cy - r * 0.85, r * 0.5, r * 1.7); x.fillRect(cx - r * 0.85, cy - r * 0.25, r * 1.7, r * 0.5); }
    else if (k === 'bank') { x.beginPath(); x.moveTo(cx - r, cy - r * 0.35); x.lineTo(cx, cy - r); x.lineTo(cx + r, cy - r * 0.35); x.closePath(); x.fill(); for (let i = -2; i <= 2; i++) x.fillRect(cx + i * r * 0.38 - r * 0.08, cy - r * 0.25, r * 0.16, r * 0.9); x.fillRect(cx - r, cy + r * 0.7, r * 2, r * 0.22); }
    else if (k === 'fuel') { x.fillRect(cx - r * 0.6, cy - r * 0.8, r * 0.9, r * 1.7); x.beginPath(); x.moveTo(cx + r * 0.3, cy - r * 0.4); x.lineTo(cx + r * 0.75, cy - r * 0.1); x.lineTo(cx + r * 0.75, cy + r * 0.6); x.stroke(); }
    else if (k === 'park') { x.beginPath(); x.arc(cx, cy - r * 0.25, r * 0.7, 0, 7); x.fill(); x.fillRect(cx - r * 0.1, cy, r * 0.2, r * 0.95); }
    else if (k === 'home') { x.beginPath(); x.moveTo(cx - r, cy); x.lineTo(cx, cy - r * 0.9); x.lineTo(cx + r, cy); x.closePath(); x.fill(); x.fillRect(cx - r * 0.7, cy, r * 1.4, r * 0.85); }
    else if (k === 'military') { x.beginPath(); for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * 4 * Math.PI / 5; x.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); } x.closePath(); x.fill(); }
    else if (k === 'police') { x.beginPath(); x.moveTo(cx, cy - r); x.lineTo(cx + r * 0.8, cy - r * 0.6); x.lineTo(cx + r * 0.6, cy + r * 0.5); x.lineTo(cx, cy + r); x.lineTo(cx - r * 0.6, cy + r * 0.5); x.lineTo(cx - r * 0.8, cy - r * 0.6); x.closePath(); x.fill(); }
    else { x.beginPath(); x.arc(cx, cy, r * 0.75, 0, 7); x.fill(); }
    x.restore();
  }
  function boardTex(a, k, bg, fg) {
    const en = a.n.length > 34 ? a.n.slice(0, 33) + '…' : a.n, kn = a.kn && a.kn !== a.n ? a.kn : '';
    const c = document.createElement('canvas'); c.width = 1024; c.height = 220; const x = c.getContext('2d'); x.__bg = bg;
    x.fillStyle = bg; x.fillRect(0, 0, 1024, 220); x.strokeStyle = fg; x.globalAlpha = 0.5; x.lineWidth = 6; x.strokeRect(8, 8, 1008, 204); x.globalAlpha = 1;
    icon(x, k, 110, 110, 62, fg);
    x.fillStyle = fg; x.textBaseline = 'middle';
    const fs = en.length > 24 ? 52 : 66;
    if (kn) { x.font = `700 46px "Noto Sans Kannada", "Tunga", sans-serif`; x.fillText(kn, 210, 64); x.font = `800 ${fs - 10}px "Segoe UI", Arial, sans-serif`; x.fillText(en.toUpperCase(), 210, 152); }
    else { x.font = `800 ${fs}px "Segoe UI", Arial, sans-serif`; x.fillText(en.toUpperCase(), 210, 112); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  }

  // modelled buildings
  const B = (D.buildings || []).map(b => { const q = []; for (let i = 0; i < b.p.length; i += 2) q.push([b.p[i] / 10, b.p[i + 1] / 10]); return { q, h: b.h || 9, c: cen(q) }; });
  // road points (to face the board to the road)
  const RP = [];
  for (const poly of (D.ground && D.ground.road) || []) { const r = poly[0]; if (!r) continue; for (let i = 0; i < r.length; i += 8) RP.push([r[i] / 10, r[i + 1] / 10]); }
  for (const r of D.osmRoads || []) for (let i = 0; i < r.p.length; i += 4) RP.push([r.p[i], r.p[i + 1]]);
  const nearestRoad = (x, y) => { let b = 1e18, o = null; for (const p of RP) { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < b) { b = d; o = p; } } return o; };

  const used = new Set(); let nB = 0, nP = 0;
  const postM = new THREE.MeshStandardMaterial({ color: 0x6d7378, metalness: 0.5, roughness: 0.5 });
  // biggest / most important first; one board per building
  A.sort((a, b) => (kindOf(b)[0] !== 'home') - (kindOf(a)[0] !== 'home'));
  for (const a of A) {
    const q = ring(a.p); if (q.length < 3) continue;
    const [k, bg, fg] = kindOf(a);
    if (a.k === 'landuse' && !['military', 'school', 'hospital', 'park', 'church', 'temple', 'mosque'].includes(k)) continue;
    const c = cen(q);
    // the modelled building standing on this place
    let host = null, best = 1e9;
    for (let i = 0; i < B.length; i++) {
      if (used.has(i)) continue; const b = B[i];
      if (inPoly(q, b.c[0], b.c[1]) || inPoly(b.q, c[0], c[1])) { const d = Math.hypot(b.c[0] - c[0], b.c[1] - c[1]); if (d < best) { best = d; host = i; } }
    }
    const tex = boardTex(a, k, bg, fg);
    const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.FrontSide, toneMapped: false });
    if (host !== null) {
      used.add(host); const b = B[host];
      // the footprint edge nearest the road carries the board
      const rp = nearestRoad(b.c[0], b.c[1]) || [b.c[0] + 1, b.c[1]];
      let be = 0, bd = 1e18;
      for (let i = 0; i < b.q.length; i++) { const p = b.q[i], n = b.q[(i + 1) % b.q.length], mx = (p[0] + n[0]) / 2, my = (p[1] + n[1]) / 2, d = (mx - rp[0]) ** 2 + (my - rp[1]) ** 2; if (d < bd && Math.hypot(n[0] - p[0], n[1] - p[1]) > 3) { bd = d; be = i; } }
      const p = b.q[be], n = b.q[(be + 1) % b.q.length], ex = n[0] - p[0], ey = n[1] - p[1], el = Math.hypot(ex, ey) || 1;
      let nx = ey / el, ny = -ex / el; const mx = (p[0] + n[0]) / 2, my = (p[1] + n[1]) / 2;
      if (inPoly(b.q, mx + nx * 0.5, my + ny * 0.5)) { nx = -nx; ny = -ny; }        // outward normal
      const w = Math.min(Math.max(el * 0.8, 6), 16), hgt = w * 220 / 1024;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, hgt), mat);
      const g = H(mx, my);
      m.position.set(mx + nx * 0.25, g + b.h + hgt / 2 + 0.25, -(my + ny * 0.25)); m.rotation.y = Math.atan2(nx, -ny);   // face (nx, ny) in plan
      G.add(m); nB++;
    } else if (!['home', 'place', 'office'].includes(k) && (a.k !== 'building' || area(q) > 60)) {   // landmarks only on posts
      // no modelled building: a standing sign at the entrance nearest the road
      const rp = nearestRoad(c[0], c[1]); if (!rp) continue;
      let sx = c[0], sy = c[1];
      // walk from the centre toward the road until the edge of the place
      for (let t = 0; t <= 1; t += 0.05) { const x = c[0] + (rp[0] - c[0]) * t, y = c[1] + (rp[1] - c[1]) * t; if (!inPoly(q, x, y)) break; sx = x; sy = y; }
      if (Math.hypot(sx - rp[0], sy - rp[1]) > 120) continue;
      const dx = rp[0] - sx, dy = rp[1] - sy, dl = Math.hypot(dx, dy) || 1, g = H(sx, sy);
      const w = 4.2, hgt = w * 220 / 1024;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, hgt), mat); m.position.set(sx, g + 2.6, -sy); m.rotation.y = Math.atan2(dx / dl, -dy / dl); G.add(m);
      for (const s of [-1, 1]) { const po = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6), postM); po.position.set(sx + (dy / dl) * s * 1.8, g + 1.3, -(sy - (dx / dl) * s * 1.8)); G.add(po); }
      nP++;
    }
  }
  // ---------------------------------------------------------------- fuel stations: brand from the logo block in the drawing
  const BR = {
    IOCL: { bg: '#f37021', fg: '#ffffff', band: '#1b3f94', name: 'IndianOil', logo: 'iocl' },
    BPCL: { bg: '#ffd200', fg: '#00539f', band: '#00539f', name: 'BHARAT PETROLEUM', logo: 'bpcl' },
    HPCL: { bg: '#0b3d91', fg: '#ffffff', band: '#e31e24', name: 'HP', logo: 'hp' },
    SHELL: { bg: '#ffd500', fg: '#dd1d21', band: '#dd1d21', name: 'Shell', logo: 'shell' },
    NAYARA: { bg: '#0a2f6b', fg: '#ffffff', band: '#e2261d', name: 'NAYARA', logo: 'n' },
    'JIO-BP': { bg: '#0a8f3c', fg: '#ffffff', band: '#ffd100', name: 'jio-bp', logo: 'n' },
  };
  function brandTex(b, w = 1024, h = 128) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
    x.fillStyle = b.bg; x.fillRect(0, 0, w, h); x.fillStyle = b.band; x.fillRect(0, h - 18, w, 18);
    const lg = (cx, cy, r) => {
      if (b.logo === 'iocl') { x.fillStyle = '#1b3f94'; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill(); x.fillStyle = '#f37021'; x.beginPath(); x.arc(cx, cy, r * 0.72, 0, 7); x.fill(); x.fillStyle = '#1b3f94'; x.fillRect(cx - r, cy - r * 0.12, r * 2, r * 0.24); }
      else if (b.logo === 'bpcl') { x.fillStyle = '#00539f'; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill(); x.fillStyle = '#ffd200'; x.font = `900 ${r * 1.1}px Arial`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('BP', cx, cy + 2); x.textAlign = 'left'; }
      else { x.fillStyle = b.fg; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill(); }
    };
    x.textBaseline = 'middle'; x.fillStyle = b.fg; x.font = `800 ${h * 0.5}px "Segoe UI", Arial, sans-serif`;
    const tw = x.measureText(b.name).width, gap = 70;
    for (let s = 40; s < w; s += tw + gap + h) { lg(s + h * 0.35, h * 0.42, h * 0.3); x.fillStyle = b.fg; x.fillText(b.name, s + h * 0.8, h * 0.44); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  }
  function pylonTex(b) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 768; const x = c.getContext('2d');
    x.fillStyle = b.bg; x.fillRect(0, 0, 256, 768); x.fillStyle = b.band; x.fillRect(0, 300, 256, 12);
    x.fillStyle = b.fg; x.font = '800 40px "Segoe UI", Arial'; x.textAlign = 'center'; x.fillText(b.name.length > 10 ? b.name.split(' ')[0] : b.name, 128, 250);
    x.fillStyle = '#111'; x.fillRect(20, 340, 216, 400);
    x.font = '700 34px Consolas, monospace'; x.fillStyle = '#ff3b30';
    [['PETROL', '102.84'], ['DIESEL', '88.95'], ['POWER', '111.20']].forEach(([k, v], i) => { x.fillStyle = '#ddd'; x.font = '700 26px Arial'; x.fillText(k, 128, 395 + i * 120); x.fillStyle = '#ff3b30'; x.font = '700 44px Consolas, monospace'; x.fillText(v, 128, 445 + i * 120); });
    if (b.logo === 'iocl' || b.logo === 'bpcl') { x.fillStyle = b.logo === 'iocl' ? '#1b3f94' : '#00539f'; x.beginPath(); x.arc(128, 120, 80, 0, 7); x.fill(); x.fillStyle = b.bg; x.beginPath(); x.arc(128, 120, 56, 0, 7); x.fill(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  let nBrand = 0;
  for (const bd of D.buildings || []) {
    const b = BR[bd.brand]; if (!b) continue;
    const q = []; for (let i = 0; i < bd.p.length; i += 2) q.push([bd.p[i] / 10, bd.p[i + 1] / 10]);
    const [cx, cy] = cen(q);
    let sxx = 0, syy = 0, sxy = 0; q.forEach(([x, y]) => { const dx = x - cx, dy = y - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
    const a = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(a), uy = Math.sin(a);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9; q.forEach(([x, y]) => { const u = (x - cx) * ux + (y - cy) * uy, v = -(x - cx) * uy + (y - cy) * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); });
    const L = u1 - u0, W = v1 - v0, mx = cx + ((u0 + u1) / 2) * ux - ((v0 + v1) / 2) * uy, my = cy + ((u0 + u1) / 2) * uy + ((v0 + v1) / 2) * ux, g = H(mx, my);
    const tex = brandTex(b);
    // fascia all round the canopy (canopy deck 5.6..6.6 m)
    for (const [len, nx, ny] of [[L, -uy, ux], [L, uy, -ux], [W, ux, uy], [W, -ux, -uy]]) {          // outward normal of each canopy face
      const off = (len === L ? W : L) / 2 + 0.06, ox = nx * off, oy = ny * off, rot = 0;
      const t = tex.clone(); t.needsUpdate = true; t.wrapS = THREE.RepeatWrapping; t.repeat.set(Math.max(1, len / 12), 1);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(len, 1.0), new THREE.MeshBasicMaterial({ map: t, toneMapped: false, side: THREE.FrontSide }));
      m.position.set(mx + ox, g + 6.1, -(my + oy)); m.rotation.y = Math.atan2(nx, -ny) + rot; G.add(m);
    }
    // price pylon at the corner nearest the road
    const rp = nearestRoad(mx, my) || [mx + 10, my];
    const dx = rp[0] - mx, dy = rp[1] - my, dl = Math.hypot(dx, dy) || 1, off = Math.max(L, W) / 2 + 3;
    const px = mx + dx / dl * Math.min(off, dl - 2), py = my + dy / dl * Math.min(off, dl - 2);
    const pm = new THREE.MeshStandardMaterial({ map: pylonTex(b), roughness: 0.6 });
    const pyl = new THREE.Mesh(new THREE.BoxGeometry(1.6, 7.5, 0.5), [pm, pm, new THREE.MeshStandardMaterial({ color: b.band }), new THREE.MeshStandardMaterial({ color: b.band }), pm, pm]);
    pyl.position.set(px, H(px, py) + 3.75, -py); pyl.rotation.y = Math.atan2(dx / dl, dy / dl) + Math.PI / 2; G.add(pyl); nBrand++;
  }
  window.__brands = nBrand;
  try {
    const anchor = $('tTree') && $('tTree').closest('.row');
    if (anchor) {
      const row = document.createElement('div'); row.className = 'row';
      row.innerHTML = 'Place names (OSM)<label class="sw"><input type="checkbox" id="tPlaces" checked><span></span></label>';
      anchor.parentNode.insertBefore(row, anchor.nextSibling);
      row.querySelector('input').onchange = e => { G.visible = e.target.checked; };
    }
  } catch (e) {}
  window.__places = { onBuildings: nB, onPosts: nP, source: 'OpenStreetMap contributors (ODbL)' };
}

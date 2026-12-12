// Corridor Twin - traffic engine (planned lane network + vehicle dynamics)
//
// 1. NETWORK (built once at load - "the paths are planned before anybody drives"):
//    drawn travel lanes (d = 5, drawn 1.7 m right of the lane centre, point order = direction of travel) are moved to
//    the lane centre and resampled every 1.0 m (so s -> point index is exact). Where the drawing's lanes break (a
//    junction mouth, a rotary entry/exit, a lane gap) the lanes are joined by CONNECTORS: cubic Bezier curves tangent
//    to both lanes (G1), handle lengths optimised for the smallest peak curvature; a connector is only accepted when
//      - its peak curvature <= 1/Rmin (6 m for a junction turn, 20 m for a merge / diverge / straight-on), and
//      - every sample lies on the road surface (ground road polygons for ground lanes, deck polygons for deck lanes)
//        and not on a median.  No U-turns, no reversing against the lane direction.
//    CONFLICT ZONES between any two paths at the same level that come within 2.0 m of each other (crossing, merging,
//    converging) are found geometrically, each with a priority: circulating (rotary, IRC:65) > drawn lane (major
//    road) > straight connector > left turn > right turn; equal ranks give way to the vehicle from the RIGHT (Indian
//    Rules of the Road Regulations 2017, uncontrolled junction).
//    ROUTES: every lane end that leads nowhere is a SINK (the road leaves the model), every lane start nothing feeds is
//    a SOURCE. A reverse Dijkstra per sink gives the cost-to-go of every link -> each vehicle carries a destination and
//    always takes the link with the smallest cost-to-go (shortest path, turn penalties right 15 m / left 5 m).
//    DEMAND: every source lane offers 1800 pcu/h x v/c target (0.70 default, slider in the Traffic panel). OD flows are
//    split by a gravity model (exp(-cost/1500 m)) and then scaled so that NO element is loaded above the v/c target:
//    lanes 1800 pcu/h, minor movements at conflict zones by the Harders gap-acceptance capacity
//    c = q_p e^(-q_p tc/3600) / (1 - e^(-q_p tf/3600)), tc = 4.0 s, tf = 2.5 s. So the demand cannot self-jam.
// 2. DYNAMICS (fixed 20 Hz step, deterministic):
//    longitudinal - Intelligent Driver Model (Treiber 2000) per vehicle class (a, b, T, s0, v0), ballistic update;
//    curve speed  - v <= sqrt(mu g R), mu = 0.22 (anticipated over the next 60 m);
//    gap acceptance at conflict zones - minor stream waits at the stop line unless the next major vehicle arrives
//                   later than tc = 4.0 s (3.0 s for a merge), never enters a junction box it cannot leave;
//    lane change  - MOBIL (Kesting 2007, politeness 0.3, threshold 0.2 m/s2, keep-left bias) only between parallel
//                   lanes of the same carriageway, never within 30 m of a lane end or a conflict zone (solid lines);
//    steering     - kinematic bicycle model in the lane's Frenet frame (lateral offset e, heading error) with a
//                   curvature feed-forward + Stanley feedback; the rendered pose is lane centre + e, heading + error,
//                   so the body follows the lane curvature without sliding.
//    A rigid-body library is not used: tyres/contacts add nothing to lane-level traffic, cost CPU for 1000+
//    vehicles and make the result non-deterministic; the models above are the standard microscopic traffic ones.

const DT = 0.05;                     // 20 Hz
const CLS = {                        // IDM per class; PCU after IRC:106-1990 (urban roads)
  car:   { a: 1.5, b: 2.0, T: 1.3, s0: 2.0, v0: 16.7, len: 4.4, wb: 2.6, pcu: 1.0, share: 0.30 },
  suv:   { a: 1.3, b: 2.0, T: 1.4, s0: 2.0, v0: 16.7, len: 4.7, wb: 2.8, pcu: 1.0, share: 0.10 },
  auto:  { a: 1.0, b: 1.8, T: 1.2, s0: 1.5, v0: 11.1, len: 2.8, wb: 2.0, pcu: 2.0, share: 0.15 },
  bike:  { a: 2.0, b: 2.5, T: 1.0, s0: 1.0, v0: 15.0, len: 2.0, wb: 1.3, pcu: 0.75, share: 0.35 },
  bus:   { a: 0.9, b: 1.5, T: 1.6, s0: 2.5, v0: 13.9, len: 11.2, wb: 6.0, pcu: 2.2, share: 0.05 },
  truck: { a: 0.8, b: 1.5, T: 1.8, s0: 2.5, v0: 12.5, len: 7.6, wb: 4.5, pcu: 2.2, share: 0.05 },
};
const TYPES = Object.keys(CLS);
const SAT = 1800, TC = 4.0, TC_MERGE = 3.0, TF = 2.5, MU = 0.22, G = 9.81;
const NEAR = 2.0;                    // conflict: centre lines closer than this
const CENTRE = 1.7;                  // drawn travel lane -> lane centre

function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const angD = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

// ---------------------------------------------------------------- geometry helpers
function resample(pts, step = 1.0) {           // pts [[x,y,z]] -> points every `step` m
  const out = [pts[0].slice()]; let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const A = pts[i - 1], B = pts[i], d = Math.hypot(B[0] - A[0], B[1] - A[1]); if (d < 1e-6) continue;
    let t = step - carry;
    while (t <= d + 1e-9) { const u = t / d; out.push([A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u]); t += step; }
    carry = d - (t - step);
  }
  const L = pts[pts.length - 1], q = out[out.length - 1];
  if (Math.hypot(L[0] - q[0], L[1] - q[1]) > 0.3) out.push(L.slice()); else out[out.length - 1] = L.slice();
  return out;
}
function finishPath(P) {                       // cum, tangents, left normals, signed curvature, curve speed
  const p = P.pts, n = p.length;
  P.cum = new Float64Array(n); for (let i = 1; i < n; i++) P.cum[i] = P.cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  P.len = P.cum[n - 1];
  P.tx = new Float32Array(n); P.ty = new Float32Array(n); P.kap = new Float32Array(n); P.vc = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    P.tx[i] = dx / l; P.ty[i] = dy / l;
  }
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 3), i1 = Math.min(n - 1, i + 3);
    if (i1 - i0 < 2) { P.kap[i] = 0; continue; }
    const h0 = Math.atan2(P.ty[i0], P.tx[i0]), h1 = Math.atan2(P.ty[i1], P.tx[i1]);
    P.kap[i] = angD(h1, h0) / Math.max(0.5, P.cum[i1] - P.cum[i0]);
  }
  for (let i = 0; i < n; i++) { const k = Math.abs(P.kap[i]); P.vc[i] = k < 1e-4 ? 99 : Math.max(3.5, Math.sqrt(MU * G / k)); }
  P.z = p.reduce((a, q) => a + q[2], 0) / n;
  P.veh = []; P.out = []; P.inc = []; P.conf = [];
  return P;
}
const idxOf = (P, s) => Math.max(0, Math.min(P.pts.length - 2, Math.floor(s)));     // 1 m resampling
function poseAt(P, s) {
  s = Math.max(0, Math.min(P.len, s));
  const i = idxOf(P, s), A = P.pts[i], B = P.pts[i + 1], seg = (P.cum[i + 1] - P.cum[i]) || 1, u = Math.min(1, (s - P.cum[i]) / seg);
  const tx = P.tx[i] + (P.tx[i + 1] - P.tx[i]) * u, ty = P.ty[i] + (P.ty[i + 1] - P.ty[i]) * u, l = Math.hypot(tx, ty) || 1;
  return [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u, tx / l, ty / l, P.kap[i] + (P.kap[i + 1] - P.kap[i]) * u];
}
function bezier(e, he, b, hb, k1, k2) {
  const q1 = [e[0] + Math.cos(he) * k1, e[1] + Math.sin(he) * k1], q2 = [b[0] - Math.cos(hb) * k2, b[1] - Math.sin(hb) * k2];
  const m = 40, raw = [];
  for (let i = 0; i <= m; i++) { const t = i / m, u = 1 - t;
    raw.push([u * u * u * e[0] + 3 * u * u * t * q1[0] + 3 * u * t * t * q2[0] + t * t * t * b[0], u * u * u * e[1] + 3 * u * u * t * q1[1] + 3 * u * t * t * q2[1] + t * t * t * b[1], e[2] * u + b[2] * t]); }
  return raw;
}
function maxCurv(raw) {                         // peak curvature of a polyline (3-point circles)
  let k = 0;
  for (let i = 1; i < raw.length - 1; i++) {
    const a = raw[i - 1], b = raw[i], c = raw[i + 1];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const cr = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    if (ab * bc * ca > 1e-9) k = Math.max(k, 2 * cr / (ab * bc * ca));
  }
  return k;
}

// ---------------------------------------------------------------- road surface (point in polygon)
function surface(D) {
  const ring = (r, st, u) => { const o = []; for (let i = 0; i < r.length; i += st) o.push([r[i] / u, r[i + 1] / u]); return o; };
  const mk = (polys) => polys.map(p => { const R = p.map(r => r); let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const [x, y] of R[0]) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } return { R, bb: [a, b, c, d] }; });
  const ground = mk((D.ground.road || []).map(p => p.map(r => ring(r, 2, 10))));
  const median = mk((D.ground.median || []).map(p => p.map(r => ring(r, 2, 10))));
  const deck = mk(D.structures.filter(s => s.name === 'proposed' || s.name === 'flyover').flatMap(st => st.polys.map(p => p.map(r => ring(r, 3, st.u || 10)))));
  const pip = (r, x, y) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  const inSet = (S, x, y) => S.some(({ R, bb }) => x >= bb[0] && x <= bb[2] && y >= bb[1] && y <= bb[3] && pip(R[0], x, y) && !R.slice(1).some(h => pip(h, x, y)));
  return {
    onRoad(x, y, z) { return z > 1.5 ? inSet(deck, x, y) : (inSet(ground, x, y) && !inSet(median, x, y)); },
    anyRoad(x, y) { return inSet(ground, x, y) || inSet(deck, x, y); },
  };
}

// ---------------------------------------------------------------- network
function buildNetwork(lanes, env, opt) {
  const SURF = surface(env.D), rots = env.rotaries || [];
  // lane centre lines
  let paths = [];
  for (const L of lanes) {
    const p = L.pts, n = p.length; if (n < 2) continue;
    const c = p.map((q, i) => { const a = p[Math.max(0, i - 1)], b = p[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [q[0] - dy / l * CENTRE, q[1] + dx / l * CENTRE, q[2] || 0]; });
    const P = finishPath({ pts: resample(c), kind: 'lane', home: L.home });
    if (P.len >= 8) paths.push(P);
  }
  // duplicates (lanes drawn on top of each other): keep the longest, cut the others where they run on a kept lane
  const grid = new Map(), C = 2, key = (x, y) => Math.floor(x / C) + ',' + Math.floor(y / C);
  const addGrid = P => P.pts.forEach((q, i) => { const k = key(q[0], q[1]); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push([P, i]); });
  const kept = []; let dup = 0;
  for (const P of paths.sort((a, b) => b.len - a.len)) {
    const on = P.pts.map((q, i) => { const gx = Math.floor(q[0] / C), gy = Math.floor(q[1] / C);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const [K, j] of grid.get((gx + a) + ',' + (gy + b)) || []) { const r = K.pts[j]; if (Math.hypot(r[0] - q[0], r[1] - q[1]) < 1.6 && Math.abs(r[2] - q[2]) < 1.5 && Math.abs(angD(Math.atan2(P.ty[i], P.tx[i]), Math.atan2(K.ty[j], K.tx[j]))) < 0.35) return true; }
      return false; });
    for (let i = 0; i < on.length;) { if (!on[i]) { i++; continue; } let j = i; while (j + 1 < on.length && on[j + 1]) j++; if (j - i < 12) for (let k = i; k <= j; k++) on[k] = false; i = j + 1; }
    if (!on.some(Boolean)) { kept.push(P); addGrid(P); continue; }
    dup++;
    let cur = [];
    const flush = () => { if (cur.length >= 9) { const Q = finishPath({ pts: cur, kind: 'lane', home: P.home }); kept.push(Q); addGrid(Q); } cur = []; };
    for (let i = 0; i < P.pts.length; i++) { if (on[i]) flush(); else cur.push(P.pts[i]); }
    flush();
  }
  paths = kept;
  // rotary ring lanes (circulating): most points in the ring band and the lane turns
  for (const P of paths) for (const R of rots) {
    let ok = 0; for (const q of P.pts) { const d = Math.hypot(q[0] - R.x, q[1] - R.y); if (d >= R.r - 1 && d <= R.r + 26) ok++; }
    let turn = 0; for (let i = 0; i < P.pts.length; i++) turn += P.kap[i] * (i ? P.cum[i] - P.cum[i - 1] : 0);
    if (ok >= 0.8 * P.pts.length && Math.abs(turn) > 0.35) P.ring = R;
  }
  paths.forEach((P, i) => P.id = i);
  // spatial index of lane points
  const PG = new Map(), PC = 4, pkey = (x, y) => Math.floor(x / PC) + ',' + Math.floor(y / PC);
  for (const P of paths) for (let i = 0; i < P.pts.length; i += 1) { const k = pkey(P.pts[i][0], P.pts[i][1]); let a = PG.get(k); if (!a) PG.set(k, a = []); a.push([P, i]); }
  const around = (x, y, r, f) => { const g = Math.ceil(r / PC), gx = Math.floor(x / PC), gy = Math.floor(y / PC); for (let a = -g; a <= g; a++) for (let b = -g; b <= g; b++) for (const e of PG.get((gx + a) + ',' + (gy + b)) || []) f(e[0], e[1]); };
  const links = [];
  const link = (P, at, Q, s, extra) => { const L = { id: links.length, from: P, at, to: Q, s, ...extra }; links.push(L); P.out.push(L); Q.inc.push(L); return L; };
  const conns = [], rejected = { curvature: 0, offRoad: 0 };
  const hd = (P, i) => Math.atan2(P.ty[i], P.tx[i]);
  const tryConn = (e, he, b, hb, ze, zb, Rmin) => {     // best G1 cubic between two poses, or null
    const d = Math.hypot(b[0] - e[0], b[1] - e[1]); let best = null;
    for (const f1 of [0.25, 0.35, 0.45, 0.55]) for (const f2 of [0.25, 0.35, 0.45, 0.55]) {
      const raw = bezier([e[0], e[1], ze], he, [b[0], b[1], zb], hb, d * f1, d * f2), k = maxCurv(raw);
      if (!best || k < best.k) best = { raw, k };
    }
    if (best.k > 1 / Rmin) { rejected.curvature++; return null; }
    let tw = 0; for (let i = 2; i < best.raw.length; i++) { const a = best.raw[i - 2], b = best.raw[i - 1], c = best.raw[i]; tw += Math.abs(angD(Math.atan2(c[1] - b[1], c[0] - b[0]), Math.atan2(b[1] - a[1], b[0] - a[0]))); }
    if (tw > Math.abs(angD(hb, he)) + 0.5) { rejected.curvature++; return null; }      // no S-bends / loops: the curve turns one way, once
    let off = 0; for (let i = 2; i < best.raw.length - 2; i += 2) { const q = best.raw[i]; if (!SURF.onRoad(q[0], q[1], (ze + zb) / 2)) off++; }
    if (off > 1) { rejected.offRoad++; return null; }
    return best;
  };
  const mkConn = (P, at, Q, s, raw, turn) => {
    const C = finishPath({ pts: resample(raw), kind: 'conn', home: P.home, turn });
    C.id = paths.length + conns.length; conns.push(C);
    link(P, at, C, 0); link(C, C.len, Q, s);
    return C;
  };
  // (a) lane ends: carry on (a lane starting right there), else connect through the junction / into the lane it merges with
  for (const P of paths) {
    const n = P.pts.length, e = P.pts[n - 1], he = hd(P, n - 1);
    let direct = null;
    around(e[0], e[1], 4, (Q, j) => { if (Q === P && j > 3) return; if (Q === P) return; const q = Q.pts[j]; if (Math.hypot(q[0] - e[0], q[1] - e[1]) < 1.2 && Math.abs(q[2] - e[2]) < 1 && Math.abs(angD(hd(Q, j), he)) < 0.3 && Q.len - Q.cum[j] > 4 && (!direct || Q.cum[j] < direct.s)) direct = { Q, s: Q.cum[j] }; });
    if (direct && (direct.s < 2 || direct.Q.ring)) { link(P, P.len, direct.Q, direct.s); continue; }
    // loop closure (ring drawn as an open circle)
    if (P.ring && Math.hypot(P.pts[0][0] - e[0], P.pts[0][1] - e[1]) < 14) { const k = Math.min(P.pts.length - 1, 4), r = tryConn(e, he, P.pts[k], hd(P, k), e[2], P.pts[k][2], 15); if (r) { mkConn(P, P.len, P, P.cum[k], r.raw, 0); continue; } }
    const byQ = new Map();
    around(e[0], e[1], 40, (Q, j) => {
      if (Q === P) return; const q = Q.pts[j], dx = q[0] - e[0], dy = q[1] - e[1], d = Math.hypot(dx, dy);
      if (d < 3 || d > 40 || Math.abs(q[2] - e[2]) > 1.5) return;
      if ((dx * Math.cos(he) + dy * Math.sin(he)) / d < 0.3) return;                         // ahead of me
      const turn = angD(hd(Q, j), he); if (Math.abs(turn) > 1.95) return;                    // no U-turn
      if (Q.len - Q.cum[j] < 15 && !Q.ring) return;                                         // not into a lane's very end
      if (Q.ring && Math.abs(turn) > 1.6) return;                                            // a rotary is entered tangentially (to the left, clockwise)
      const score = d + Math.abs(turn) * 10 + (Q.cum[j] > 2 ? 4 : 0);
      const c = byQ.get(Q); if (!c || score < c.score) byQ.set(Q, { Q, j, d, turn, score });
    });
    const cand = [...byQ.values()].sort((a, b) => a.score - b.score), pick = [];
    for (const c of cand) {
      if (pick.length >= 3) break;
      if (!pick.every(p_ => Math.abs(angD(hd(p_.Q, p_.j), hd(c.Q, c.j))) > 0.5)) continue;   // one per direction (straight / left / right)
      const Rmin = Math.abs(c.turn) > 0.5 ? 6 : 20;
      // try the nearest point and a few metres further on the target (a merge joins smoothly)
      let r = null, jj = c.j;
      for (const dj of [0, 4, 8, 12]) { const j = Math.min(c.Q.pts.length - 2, c.j + dj); r = tryConn(e, he, c.Q.pts[j], hd(c.Q, j), e[2], c.Q.pts[j][2], Rmin); if (r) { jj = j; break; } }
      if (!r) continue;
      mkConn(P, P.len, c.Q, c.Q.cum[jj], r.raw, c.turn); pick.push(c);
    }
  }
  // (b) lane starts nothing feeds: fed from the lanes behind (junction turns into it, a diverge / rotary exit)
  for (const Q of paths) {
    if (Q.inc.some(L => L.s < 3)) continue;
    const b = Q.pts[0], hb = hd(Q, 0); const byP = new Map();
    around(b[0], b[1], 40, (P, i) => {
      if (P === Q) return; const q = P.pts[i], dx = b[0] - q[0], dy = b[1] - q[1], d = Math.hypot(dx, dy);
      if (d < 3 || d > 40 || Math.abs(q[2] - b[2]) > 1.5) return;
      const hp = hd(P, i); if ((dx * Math.cos(hp) + dy * Math.sin(hp)) / d < 0.3) return;    // the lane start is ahead of that point
      const turn = angD(hb, hp); if (Math.abs(turn) > 1.95) return;
      if (P.cum[i] < 10 && !P.ring) return;
      if (P.ring && Math.abs(turn) > 1.6) return;                                            // leave a rotary tangentially
      const score = d + Math.abs(turn) * 10;
      const c = byP.get(P); if (!c || score < c.score) byP.set(P, { P, i, d, turn, score });
    });
    const cand = [...byP.values()].sort((a, b) => a.score - b.score), pick = [];
    for (const c of cand) {
      if (pick.length >= 3) break;
      if (!pick.every(p_ => Math.abs(angD(hd(p_.P, p_.i), hd(c.P, c.i))) > 0.5)) continue;
      const Rmin = Math.abs(c.turn) > 0.5 ? 6 : 20;
      let r = null, ii = c.i;
      for (const di of [0, 4, 8, 12]) { const i = Math.max(1, c.i - di); r = tryConn(c.P.pts[i], hd(c.P, i), b, hb, c.P.pts[i][2], b[2], Rmin); if (r) { ii = i; break; } }
      if (!r) continue;
      mkConn(c.P, c.P.cum[ii], Q, 0, r.raw, c.turn); pick.push(c);
    }
  }
  if (opt.variant && opt.variant.edit) { opt.variant.edit({ paths, conns, links, link, mkConn, tryConn, hd, around, SURF, rots }); links.forEach((L, i) => L.id = i); }
  const all = paths.concat(conns); all.forEach((P, i) => P.id = i);
  for (const P of all) P.out.sort((a, b) => a.at - b.at);
  // surface / lane validation
  let lanePts = 0, laneOff = 0; const offLanes = [];
  for (const P of all) { let o = 0, c = 0; for (let i = 0; i < P.pts.length; i += 3) { c++; if (!SURF.anyRoad(P.pts[i][0], P.pts[i][1])) o++; } lanePts += c; laneOff += o; P.offRoadFrac = o / Math.max(1, c); if (o / Math.max(1, c) > 0.2) offLanes.push(P); }
  for (const P of offLanes) P.closed = true;      // a "lane" mostly off the road surface is drawing noise: not driven
  // sources / sinks
  for (const P of all) { P.src = !P.closed && !P.inc.length && P.out.length > 0 && P.kind === 'lane'; P.sink = !P.closed && !P.out.length && P.inc.length > 0; }
  // ---------------- conflicts (geometric, between paths at the same level)
  const CG = new Map(), CC = 3, ck = (x, y) => Math.floor(x / CC) + ',' + Math.floor(y / CC);
  for (const P of all) if (!P.closed) for (let i = 0; i < P.pts.length; i++) { const k = ck(P.pts[i][0], P.pts[i][1]); let a = CG.get(k); if (!a) CG.set(k, a = []); a.push([P, i]); }
  const linked = (A, B, sa, sb) => A.out.some(L => L.to === B && Math.abs(L.s - sb) < 8 && Math.abs(L.at - sa) < 8) || B.out.some(L => L.to === A && Math.abs(L.s - sa) < 8 && Math.abs(L.at - sb) < 8);
  const pairNear = new Map();               // "A|B" -> { A, B, ia: Set, ib: Set }
  for (const A of all) {
    if (A.closed) continue;
    for (let i = 0; i < A.pts.length; i++) {
      const q = A.pts[i], gx = Math.floor(q[0] / CC), gy = Math.floor(q[1] / CC);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const [B, j] of CG.get((gx + a) + ',' + (gy + b)) || []) {
        if (B.id <= A.id) continue; const r = B.pts[j];
        if (Math.abs(r[2] - q[2]) > 2 || Math.hypot(r[0] - q[0], r[1] - q[1]) > NEAR) continue;
        const k = A.id + '|' + B.id; let e = pairNear.get(k); if (!e) pairNear.set(k, e = { A, B, ia: [], ib: [] });
        e.ia.push(i); e.ib.push(j);
      }
    }
  }
  const rank = P => P.ring ? 4 : P.kind === 'lane' ? 3 : Math.abs(P.turn || 0) < 0.4 ? 2 : (P.turn > 0 ? 1.5 : 1);    // turn > 0 = left (counter-clockwise)
  const conflicts = [];
  for (const { A, B, ia, ib } of pairNear.values()) {
    // split into runs along A (a pair can meet more than once)
    const order = ia.map((v, k) => k).sort((x, y) => ia[x] - ia[y]);
    let run = [];
    const emit = () => {
      if (!run.length) return;
      const a0 = Math.min(...run.map(k => ia[k])), a1 = Math.max(...run.map(k => ia[k])), b0 = Math.min(...run.map(k => ib[k])), b1 = Math.max(...run.map(k => ib[k]));
      run = [];
      if (a0 === 0 && b0 === 0) return;                                              // two branches from one point
      if (linked(A, B, A.cum[a0], B.cum[b0]) || linked(A, B, A.cum[a1], B.cum[b1]) || linked(A, B, A.cum[a1], B.cum[b0]) || linked(A, B, A.cum[a0], B.cum[b1])) return;
      if (A.ring && B.ring) return;
      if (A.kind === 'lane' && B.kind === 'lane' && !A.ring && !B.ring) return;                // two drawn lanes: the drawing separates them (lane lines)                                                   // two circulating lanes run side by side
      const ha = Math.atan2(A.ty[a0], A.tx[a0]), hb = Math.atan2(B.ty[b0], B.tx[b0]);
      if (Math.abs(angD(ha, hb)) < 0.12 && a0 > 0 && b0 > 0 && a1 < A.pts.length - 2 && b1 < B.pts.length - 2) return;   // parallel lanes running close (drawing tolerance), not a conflict
      const merge = (a1 >= A.pts.length - 3) || (b1 >= B.pts.length - 3);
      let ra = rank(A), rb = rank(B);
      if (ra === rb) { const cr = Math.cos(ha) * Math.sin(hb) - Math.sin(ha) * Math.cos(hb); if (cr > 0) rb += 0.1; else ra += 0.1; }   // B from A's right -> B first
      const c = { id: conflicts.length, A, B, za: [A.cum[a0], A.cum[a1]], zb: [B.cum[b0], B.cum[b1]], major: ra > rb ? A : B, merge, lastT: -99, uses: 0 };
      conflicts.push(c);
      A.conf.push({ c, me: 'A', z: c.za, other: B, oz: c.zb, minor: c.major !== A });
      B.conf.push({ c, me: 'B', z: c.zb, other: A, oz: c.za, minor: c.major !== B });
    };
    let last = -9;
    for (const k of order) { if (ia[k] - last > 3) emit(); run.push(k); last = ia[k]; }
    emit();
  }
  for (const P of all) P.conf.sort((a, b) => a.z[0] - b.z[0]);
  // feeders of a path (for "who is coming towards this conflict"), 2 levels, 80 m
  for (const P of all) {
    P.feed = [];
    for (const L of P.inc) { const o = L.s - L.at; P.feed.push({ X: L.from, o, s: L.s }); for (const M of L.from.inc) { const o2 = o + M.s - M.at; if (L.at - M.s < 80) P.feed.push({ X: M.from, o: o2, s: L.s, via: L.from }); } }
  }
  // neighbour lanes for MOBIL (parallel, same carriageway, 2.6-4.8 m apart)
  for (const P of all) {
    if (P.kind !== 'lane' || P.closed) continue; P.nbL = []; P.nbR = [];
    for (let i = 0; i < P.pts.length; i += 2) {
      const q = P.pts[i], h = hd(P, i); let L = null, R = null;
      around(q[0], q[1], 5, (Q, j) => {
        if (Q === P || Q.kind !== 'lane' || Q.closed || Math.abs(Q.pts[j][2] - q[2]) > 1) return;
        if (Math.abs(angD(hd(Q, j), h)) > 0.2) return;
        const dx = Q.pts[j][0] - q[0], dy = Q.pts[j][1] - q[1], lat = -dx * Math.sin(h) + dy * Math.cos(h), lon = dx * Math.cos(h) + dy * Math.sin(h);
        if (Math.abs(lon) > 0.8 || Math.abs(lat) < 2.6 || Math.abs(lat) > 4.8) return;
        if (lat > 0 && (!L || lat < L.lat)) L = { Q, s: Q.cum[j], lat }; if (lat < 0 && (!R || -lat < -R.lat)) R = { Q, s: Q.cum[j], lat };
      });
      P.nbL[i >> 1] = L; P.nbR[i >> 1] = R;
    }
  }
  return { paths: all, links, conflicts, conns, rejected, dup, lanePts, laneOff, offLanes: offLanes.length };
}

// ---------------------------------------------------------------- design variants (?tv=l1,l2,l3) - path edits
const midNear = (C, x, y, r) => { const q = C.pts[C.pts.length >> 1]; return Math.hypot(q[0] - x, q[1] - y) < r; };
function removeConn(N, C) {
  const i = N.conns.indexOf(C); if (i >= 0) N.conns.splice(i, 1);
  for (const L of [...C.inc, ...C.out]) { const k = N.links.indexOf(L); if (k >= 0) N.links.splice(k, 1); L.from.out.splice(L.from.out.indexOf(L), 1); L.to.inc.splice(L.to.inc.indexOf(L), 1); }
}
export const VARIANTS = {
  // L1: median closed at the minor side roads (left-in / left-out); right turns only at ONE junction (x -372, y 400)
  l1: { edit(N) { for (const C of N.conns.slice()) if (C.z < 1.5 && (C.turn || 0) < -0.5 && midNear(C, -381, 403, 140) && !midNear(C, -372, 400, 22)) removeConn(N, C); } },
  // L2: parallel acceleration lane - every merge within 130 m joins the through lane 45 m further on (long, flat merge)
  l2: { edit(N) {
    for (const C of N.conns.slice()) {
      if (!midNear(C, 565, 578, 130) || !C.out[0] || !C.inc[0] || Math.abs(C.turn || 0) > 0.6) continue;
      const L = C.out[0], Q = L.to; if (L.s < 2 || Q.len - L.s < 60) continue;
      const P = C.inc[0].from, at = C.inc[0].at, i = Math.max(1, Math.min(P.pts.length - 1, Math.round(at))), j = Math.min(Q.pts.length - 3, Math.round(L.s) + 45);
      const r = N.tryConn(P.pts[i], N.hd(P, i), Q.pts[j], N.hd(Q, j), P.pts[i][2], Q.pts[j][2], 20);
      if (r) { removeConn(N, C); N.mkConn(P, P.cum[i], Q, Q.cum[j], r.raw, C.turn); }
    }
  } },
  // L3: spiral (turbo) marking - no exits from the two inner circulating lanes (no weaving across the ring),
  //     plus a free-left slip from each arm entry to the next exit (bypasses the ring)
  l3: { edit(N) {
    const R = N.rots[0]; if (!R) return;
    const rad = P => P.pts.reduce((a, q) => a + Math.hypot(q[0] - R.x, q[1] - R.y), 0) / P.pts.length;
    const ring = N.paths.filter(P => P.ring).sort((a, b) => rad(a) - rad(b)), inner = new Set(ring.slice(0, Math.max(0, ring.length - 2)));
    for (const C of N.conns.slice()) { const f = C.inc[0] && C.inc[0].from, t = C.out[0] && C.out[0].to; if (f && inner.has(f) && t && !t.ring) removeConn(N, C); }
    const dR = q => Math.hypot(q[0] - R.x, q[1] - R.y);
    const ends = N.paths.filter(P => !P.ring && P.z > 1.5 && dR(P.pts[P.pts.length - 1]) < R.r + 30 && P.out.some(L => L.to.kind === 'conn' && L.to.out[0] && L.to.out[0].to.ring));
    const starts = N.paths.filter(P => !P.ring && P.z > 1.5 && dR(P.pts[0]) < R.r + 30 && P.inc.some(L => L.from.kind === 'conn'));
    let n = 0;
    for (const E of ends) { const e = E.pts[E.pts.length - 1], he = N.hd(E, E.pts.length - 1);
      for (const X of starts) { const b = X.pts[0], hb = N.hd(X, 0), turn = angD(hb, he), d = Math.hypot(b[0] - e[0], b[1] - e[1]);
        if (turn < 0.9 || turn > 2.1 || d > 70) continue;
        const r = N.tryConn(e, he, b, hb, e[2], b[2], 12); if (r) { N.mkConn(E, E.len, X, 0, r.raw, turn); n++; break; } } }
    N.slips = n;
  } },
};

// ---------------------------------------------------------------- routing (reverse Dijkstra per sink)
function heapPush(h, e) { h.push(e); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function heapPop(h) { const t = h[0], l = h.pop(); if (h.length) { h[0] = l; let i = 0; for (;;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < h.length && h[a][0] < h[m][0]) m = a; if (b < h.length && h[b][0] < h[m][0]) m = b; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } } return t; }
const turnPen = L => L.to.kind === 'conn' ? (Math.abs(L.to.turn || 0) < 0.4 ? 0 : L.to.turn > 0 ? 5 : 15) : 0;
function routing(net) {
  const sinks = net.paths.filter(P => P.sink), nL = net.links.length;
  const cost = sinks.map(K => {
    const c = new Float64Array(nL).fill(Infinity), h = [];
    for (const L of K.inc) if (!L.from.closed) { c[L.id] = K.len - L.s; heapPush(h, [c[L.id], L]); }
    while (h.length) {
      const [d, L] = heapPop(h); if (d > c[L.id]) continue;
      for (const M of L.from.inc) {
        if (M.s > L.at + 0.5 || M.from.closed) continue;
        const nd = d + (L.at - M.s) + turnPen(L);
        if (nd < c[M.id]) { c[M.id] = nd; heapPush(h, [nd, M]); }
      }
    }
    return c;
  });
  sinks.forEach((K, k) => K.sinkIdx = k);
  return { sinks, cost };
}
// cost-to-go from (P, s) to sink k, and the link to take
function nextLink(P, s, k, R, jitter = 0) {
  if (P.sink && P.sinkIdx === k) return { cost: P.len - s, L: null };
  let best = Infinity, bl = null;
  for (const L of P.out) { if (L.at < s - 0.01) continue; const c = R.cost[k][L.id]; if (c === Infinity) continue; const t = (L.at - s) + c + turnPen(L) + jitter * L.to.veh.length * 6; if (t < best) { best = t; bl = L; } }
  return { cost: best, L: bl };
}

// ---------------------------------------------------------------- demand (OD + capacity-constrained scaling)
function demand(net, R, vc) {
  const sources = net.paths.filter(P => P.src);
  const avgPcu = TYPES.reduce((a, t) => a + CLS[t].pcu * CLS[t].share, 0);
  const ods = [];
  for (const S of sources) {
    const opts = [];
    R.sinks.forEach((K, k) => { const c = nextLink(S, 0, k, R).cost; if (c < Infinity && c > 30) opts.push({ k, c }); });
    if (!opts.length) continue;
    const w = opts.map(o => Math.exp(-o.c / 1500)), W = w.reduce((a, b) => a + b, 0);
    opts.forEach((o, i) => { const route = []; let P = S, s = 0, guard = 0; while (guard++ < 200) { route.push(P); const nl = nextLink(P, s, o.k, R); if (!nl.L) break; P = nl.L.to; s = nl.L.s; } ods.push({ S, k: o.k, f: SAT * vc * w[i] / W, route, base: SAT * vc * w[i] / W }); });
  }
  // iterative scaling: lane load <= vc*1800, minor movement at a conflict <= vc * Harders capacity
  const harders = qp => { if (qp < 1) return SAT; const a = Math.exp(-qp * TC / 3600), b = 1 - Math.exp(-qp * TF / 3600); return Math.min(SAT, qp * a / b); };
  let worst = 0;
  for (let it = 0; it < 40; it++) {
    const load = new Map(); for (const od of ods) for (const P of new Set(od.route)) load.set(P, (load.get(P) || 0) + od.f);
    const fac = new Map(); worst = 0;
    for (const [P, q] of load) { const r = q / (SAT * vc); worst = Math.max(worst, r); if (r > 1) fac.set(P, 1 / r); }
    for (const c of net.conflicts) {
      const mi = c.major === c.A ? c.B : c.A, qp = load.get(c.major) || 0, qm = load.get(mi) || 0; if (!qm) continue;
      const cap = harders(qp) * vc, r = qm / cap; worst = Math.max(worst, r); if (r > 1) fac.set(mi, Math.min(fac.get(mi) || 1, 1 / r));
    }
    if (!fac.size) break;
    for (const od of ods) { let m = 1; for (const P of od.route) if (fac.has(P)) m = Math.min(m, fac.get(P)); od.f *= Math.pow(m, 0.6); }
  }
  for (const S of sources) { S.ods = ods.filter(o => o.S === S); S.q = S.ods.reduce((a, o) => a + o.f, 0) / avgPcu; S.qBase = S.ods.reduce((a, o) => a + o.base, 0) / avgPcu; }
  const load = new Map(); for (const od of ods) for (const P of new Set(od.route)) load.set(P, (load.get(P) || 0) + od.f);
  for (const P of net.paths) P.load = load.get(P) || 0;
  return { sources, ods, worst, avgPcu };
}

// ---------------------------------------------------------------- simulation
export function createTraffic(env) {
  const { THREE } = env;
  const params = new URLSearchParams(location.search);
  const variantName = params.get('tv') || '';
  const vlist = variantName.split(',').map(n => VARIANTS[n]).filter(Boolean);
  const variant = vlist.length ? { edit: N => vlist.forEach(V_ => V_.edit(N)) } : null;
  let vcTarget = +(params.get('vc') || localStorageGet('twinTrafficVC') || 0.7);
  const t0 = performance.now();
  const net = buildNetwork(env.lanes, env, { variant });
  const R = routing(net);
  let DEM = demand(net, R, vcTarget);
  const rnd = mulberry(23);
  const tBuild = performance.now() - t0;

  // ------------------------------------------- rendering pool (instanced meshes, fixed capacity)
  const CAP = env.maxVehicles || 1600;
  const group = new THREE.Group(); env.parent.add(group);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.25 });
  const pool = {}, meshes = {};
  for (const t of TYPES) {
    const n = Math.ceil(CAP * CLS[t].share * 1.25) + 4;
    const im = new THREE.InstancedMesh(env.geos[t], mat, n); im.castShadow = true; im.receiveShadow = true; im.frustumCulled = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < n; i++) im.setColorAt(i, new THREE.Color(t === 'car' || t === 'suv' ? env.CAR_COLS[Math.floor(rnd() * env.CAR_COLS.length)] : t === 'bus' ? env.BUS_COLS[Math.floor(rnd() * env.BUS_COLS.length)] : 0xffffff));
    const iml = new THREE.InstancedMesh(env.lampGeoFor(t), env.vehLightMat, n); iml.frustumCulled = false; iml.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const imp = new THREE.InstancedMesh(env.poolGeoFor(t), env.vehPoolMat, n); imp.frustumCulled = false; imp.instanceMatrix.setUsage(THREE.DynamicDrawUsage); imp.renderOrder = 3;
    const Z = new THREE.Matrix4().makeScale(0, 0, 0); for (let i = 0; i < n; i++) { im.setMatrixAt(i, Z); iml.setMatrixAt(i, Z); imp.setMatrixAt(i, Z); }
    group.add(im, iml, imp); meshes[t] = im; meshes[t + 'L'] = iml; meshes[t + 'P'] = imp;
    pool[t] = { free: Array.from({ length: n }, (_, i) => n - 1 - i), im, iml, imp };
  }
  const fleet = { group, meshes, paths: net.paths };

  // ------------------------------------------- vehicles
  const V = [];                // live vehicles
  let simT = 0, acc = 0, nextId = 0, spawned = 0, arrived = 0, removedStuck = 0;
  const sumWait = { n: 0, t: 0 };
  function pickType() { let r = rnd(), a = 0; for (const t of TYPES) { a += CLS[t].share; if (r < a) return t; } return 'car'; }
  function planFrom(v) {       // the planned links ahead (cost-to-go per sink): [{X, o, entry, exit, L}]
    if (!(v.P.sink && v.P.sinkIdx === v.dest) && nextLink(v.P, v.s, v.dest, R).cost === Infinity) {   // destination no longer reachable from here (lane change / missed branch): re-route
      let bk = -1, bc = Infinity; for (let k = 0; k < R.sinks.length; k++) { const c = nextLink(v.P, v.s, k, R).cost; if (c < bc) { bc = c; bk = k; } }
      if (bk >= 0) { v.dest = bk; rerouted++; }
    }
    const plan = []; let X = v.P, o = 0, entry = v.s, guard = 0;
    while (guard++ < 8) {
      const nl = nextLink(X, entry, v.dest, R, 1);
      const L = nl.L; plan.push({ X, o, entry, exit: L ? L.at : X.len, L });
      if (!L || o + (L.at) - v.s > 160) break;
      o = o + L.at - L.s; X = L.to; entry = L.s;
    }
    v.plan = plan;
  }
  function spawn(S, type, s, vIn) {
    const p = pool[type]; if (!p.free.length) return null;
    const od = pickOD(S); if (!od) return null;
    const c = CLS[type], drv = 0.9 + rnd() * 0.2;
    const v = { id: nextId++, type, c, i: p.free.pop(), p, P: S, s, v: vIn, e: type === 'bike' ? 0.4 : 0, eRef: type === 'bike' ? 0.4 : 0, epsi: 0, dest: od.k, len: c.len, v0: c.v0 * drv, T: c.T * (2 - drv), wait: 0, held: [], lcT: rnd() * 2, lc: false, born: simT, hidden: false };
    planFrom(v); V.push(v); S.veh.push(v); spawned++;
    return v;
  }
  function pickOD(S) { const ods = S.ods; if (!ods || !ods.length) return null; const tot = ods.reduce((a, o) => a + o.f, 0); let r = rnd() * tot; for (const o of ods) { r -= o.f; if (r <= 0) return o; } return ods[ods.length - 1]; }
  function despawn(v) { for (const h of v.held) if (h.c.holder === v) h.c.holder = null; v.held.length = 0; const k = v.P.veh.indexOf(v); if (k >= 0) v.P.veh.splice(k, 1); v.p.free.push(v.i); v.dead = true; const Z = _z; v.p.im.setMatrixAt(v.i, Z); v.p.iml.setMatrixAt(v.i, Z); v.p.imp.setMatrixAt(v.i, Z); }
  const _z = new THREE.Matrix4().makeScale(0, 0, 0);

  // source arrival processes (Poisson, seeded)
  function resetArrivals() { for (const S of DEM.sources) { S.queue = 0; S.nextT = simT + (S.q > 0 ? -Math.log(1 - rnd()) * 3600 / S.q : 1e9); S.served = 0; S.offered = 0; } }
  resetArrivals();

  // ---- IDM
  const idm = (v, gap, vl) => {
    const c = v.c, v0 = Math.max(1, Math.min(v.v0, v.P.vlim || 99));
    const free = c.a * (1 - Math.pow(v.v / v0, 4));
    if (gap >= 1e8) return free;
    const ss = c.s0 + Math.max(0, v.v * v.T + v.v * (v.v - vl) / (2 * Math.sqrt(c.a * c.b)));
    return free - c.a * Math.pow(ss / Math.max(gap, 0.1), 2);
  };
  for (const P of net.paths) P.vlim = P.z > 1.5 ? 16.7 : 11.1;          // 60 km/h on the deck, 40 km/h at grade

  // ---- WORK ZONES (opt-in, construction page): barricaded areas act as a stopped obstacle at their entry.
  // Vehicles slow down, change to a free lane (MOBIL sees the obstacle), and a vehicle blocked for good is
  // diverted (taken out) instead of waiting forever. No zones set -> nothing changes.
  let WZ_ON = false, diverted = 0;
  function zoneGapOn(P, s0, lim) {          // distance from s0 to the next barricade on P (1e9 if none within lim)
    const z = P.wz; if (!z) return 1e9;
    for (let i = 0; i < z.length; i += 2) { if (z[i + 1] < s0) continue; if (z[i] <= s0) return 1e9; return z[i] - s0 <= lim ? z[i] - s0 : 1e9; }
    return 1e9;
  }
  function zoneGap(v) {
    if (!WZ_ON) return 1e9;
    const front = v.s + v.len / 2;
    let g = zoneGapOn(v.P, front, 150); if (g < 1e9) return Math.max(0, g - 1);
    for (let j = 1; j < v.plan.length; j++) {
      const it = v.plan[j], X = it.X; if (it.o - v.s > 150) break;
      if (X.wz) { const gg = zoneGapOn(X, it.entry || 0, 150); if (gg < 1e9) return Math.max(0, it.o + (it.entry || 0) + gg - front - 1); }
    }
    return 1e9;
  }
  function inZone(P, s) { const z = P.wz; if (!z) return false; for (let i = 0; i < z.length; i += 2) if (s >= z[i] - 3 && s <= z[i + 1] + 3) return true; return false; }
  // leader along the plan: returns [gap, leaderSpeed, leader]
  function leaderOf(v) {
    const L = leaderOf0(v); if (!WZ_ON) return L;
    const zg = zoneGap(v); v.zStop = zg < L[0]; return v.zStop ? [zg, 0, null] : L;
  }
  function leaderOf0(v) {
    const arr = v.P.veh; let k = v.k; if (arr[k] !== v) k = arr.indexOf(v);
    if (k + 1 < arr.length) { const u = arr[k + 1]; return [u.s - v.s - (u.len + v.len) / 2, u.v, u]; }
    for (let j = 1; j < v.plan.length; j++) {
      const it = v.plan[j], X = it.X;
      let best = null; for (const u of X.veh) if (u.s >= it.entry - 0.5 && (!best || u.s < best.s)) best = u;
      if (best) return [it.o + best.s - v.s - (best.len + v.len) / 2, best.v, best];
      if (it.o + it.exit - v.s > 120) break;
    }
    // vehicles still on my lane beyond the point where I turn off (they overlap the start of my connector)
    return [1e9, 0, null];
  }
  // vehicles approaching / occupying zone oz of path B: list of [frontDistToZoneStart (neg = inside), speed, u]
  function approaching(B, oz, out) {
    for (const u of B.veh) { const f = u.s + u.len / 2, r = u.s - u.len / 2; if (r > oz[1] + 0.5) continue; out.push([oz[0] - f, u.v, u, r < oz[1] + 0.5 && f > oz[0] - 0.5]); }
    for (const F of B.feed) { if (F.s > oz[0] + 0.5) continue; for (const u of F.X.veh) { if (!u.plan || u.plan.length < 2) continue; const nx = F.via ? (u.plan[1].X === F.via && u.plan[2] && u.plan[2].X === B) : u.plan[1].X === B; if (!nx) continue; const f = u.s + F.o + u.len / 2; if (oz[0] - f > 90) continue; out.push([oz[0] - f, u.v, u, false]); } }
  }
  const _ap = [];
  // CONFLICT-ZONE RESERVATION (intersection manager). Every vehicle must hold a zone before it enters it. The zones
  // of one junction (zones on my plan less than 25 m apart) are acquired ATOMICALLY - all or none - so nobody ever
  // holds one zone while waiting for another (no hold-and-wait -> no circular wait -> no gridlock). A set is granted
  // only if (a) no other vehicle holds any of its zones, (b) for zones where I am the minor stream, the next moving
  // higher-priority vehicle arrives later than the critical gap (tc 4.0 s, merge 3.0 s), and (c) ENTRY METERING:
  // there is storage beyond the last zone for my whole vehicle (leader at least that far ahead, or moving away).
  // A zone is released when my rear has cleared it.
  function zonesAhead(v) {
    const out = [];
    for (const it of v.plan) {
      if (it.o + it.entry - v.s > 90) break;
      for (const cf of it.X.conf) {
        if (cf.z[1] < it.entry || cf.z[0] > it.exit + 0.5) continue;
        const d0 = it.o + cf.z[0] - (v.s + v.len / 2), d1 = it.o + cf.z[1] - (v.s - v.len / 2);
        if (d1 < 0 || d0 > 90) continue;
        out.push({ cf, d0, d1 });
      }
    }
    return out.sort((x, y) => x.d0 - y.d0);
  }
  function conflictBrake(v, a) {
    v.yielding = null;
    // a vehicle ahead of me that has not reached a zone I hold goes first: give my claim back (FIFO along the lane)
    if (v.held.length) { const [g] = leaderOf(v); for (let i = v.held.length - 1; i >= 0; i--) { const h = v.held[i]; if (h.start > 0.5 && g < h.start) { if (h.c.holder === v) h.c.holder = null; v.held.splice(i, 1); } } }
    const Z = zonesAhead(v); if (!Z.length) return a;
    const i0 = Z.findIndex(z => z.cf.c.holder !== v); if (i0 < 0) return a;
    const first = Z[i0];
    if (first.d0 > Math.max(12, v.v * 3 + 4)) return a;                  // request ~3 s before the zone
    const set = [first]; let end = first.d1;
    for (let i = i0 + 1; i < Z.length; i++) { if (Z[i].d0 > end + 25) break; set.push(Z[i]); end = Math.max(end, Z[i].d1); }
    let ok = set.every(z => !z.cf.c.holder || z.cf.c.holder === v || z.cf.c.holder.dead); v.why = ok ? '' : 'held'; if (!ok) v.whyU = set.find(z => z.cf.c.holder && z.cf.c.holder !== v).cf.c.holder;
    const inBox = v.held.some(h => h.start < 0);                       // already inside a junction box: clearing it comes first
    if (ok && !inBox) for (const z of set) {
      if (!z.cf.minor || z.cf.c.holder === v) continue;
      _ap.length = 0; approaching(z.cf.other, z.cf.oz, _ap);
      for (const [d, uv, u] of _ap) { if (u === v || uv < 0.5) continue; if (d < 3 || d / Math.max(uv, 0.1) < (z.cf.c.merge ? TC_MERGE : TC)) { ok = false; v.why = 'gap'; v.whyU = u; break; } }
      if (!ok) break;
    }
    if (ok) { const [g, vl] = leaderOf(v); if (g < first.d0 || (g < 1e8 && vl < 3 && g < end + 1.5 && !inBox)) { ok = false; v.why = g < first.d0 ? 'notfirst' : 'storage'; v.whyU = leaderOf(v)[2]; } }   // only the first vehicle before the zone may claim it
    if (ok) { for (const z of set) if (z.cf.c.holder !== v) { z.cf.c.holder = v; z.cf.c.uses++; v.held.push({ c: z.cf.c, rem: z.d1 + 0.5, start: z.d0 }); } return a; }
    v.yielding = first.cf.c;
    if (v.v < 0.1) for (let i = v.held.length - 1; i >= 0; i--) { const h = v.held[i]; if (h.start > 0.5) { if (h.c.holder === v) h.c.holder = null; v.held.splice(i, 1); } }   // waiting: keep no claim on zones not yet entered
    return Math.min(a, idm(v, Math.max(first.d0 - 0.8, 0.05), 0));
  }
  function curveBrake(v, a) {
    for (const it of v.plan) {
      const X = it.X;
      for (let s = Math.max(it.entry, it === v.plan[0] ? v.s : it.entry); s <= it.exit; s += 3) {
        const d = it.o + s - v.s; if (d > 60) return a;
        const vc = X.vc[idxOf(X, s)]; if (v.v > vc) a = Math.min(a, Math.max(-4, (vc * vc - v.v * v.v) / (2 * Math.max(d, 2))));
      }
    }
    return a;
  }
  // MOBIL
  function accOn(v, P, s, k) {         // IDM acceleration of v if it were at (P, s), leader on P
    let gl = 1e9, vl = 0; for (const u of P.veh) if (u !== v && u.s > s && u.s - s < gl + 1e-9) { gl = u.s - s; vl = u.v; }
    if (gl < 1e9) { const u = P.veh.find(w => w !== v && Math.abs(w.s - s - gl) < 1e-6); gl -= (u.len + v.len) / 2; }
    if (WZ_ON) { const zg = zoneGapOn(P, s + v.len / 2, 150); if (zg < gl) { gl = Math.max(0, zg - 1); vl = 0; } }
    return idm(v, gl, vl);
  }
  function follower(P, s) { let f = null; for (const u of P.veh) if (u.s < s && (!f || u.s > f.s)) f = u; return f; }
  function tryLaneChange(v) {
    const P = v.P; if (P.kind !== 'lane' || !P.nbL || v.lc) return;
    const zEsc = WZ_ON && v.zStop;
    if (!zEsc && (v.s < 20 || P.len - v.s < 40)) return;
    if (!zEsc && P.conf.some(cf => cf.z[0] - v.s < 40 && cf.z[1] > v.s - 10)) return;          // solid lines near a conflict
    const k = Math.floor(v.s) >> 1, cur = v.plan.length ? nextLink(P, v.s, v.dest, R).cost : Infinity;
    const aMe = v.accNow;
    let best = null;
    for (const side of ['L', 'R']) {
      const nb = (side === 'L' ? P.nbL : P.nbR)[k]; if (!nb) continue;
      const Q = nb.Q, sQ = nb.s + (v.s - P.cum[Math.min(P.cum.length - 1, k << 1)]);
      if (sQ < 15 || Q.len - sQ < 40 || Q.conf.some(cf => cf.z[0] - sQ < 40 && cf.z[1] > sQ - 10)) continue;
      if (WZ_ON && inZone(Q, sQ)) continue;
      const cq = nextLink(Q, sQ, v.dest, R).cost; if (!(cq < cur + 40)) continue;           // keeps my route
      const nf = follower(Q, sQ);
      if (Q.veh.some(u => Math.abs(u.s - sQ) < (u.len + v.len) / 2 + 2)) continue;
      const aNew = accOn(v, Q, sQ);
      let dF = 0;
      if (nf) { const gNew = sQ - nf.s - (nf.len + v.len) / 2; const aNF = idm(nf, gNew, v.v); if (aNF < -3) continue; dF += aNF - (nf.accNow || 0); }
      const of = follower(P, v.s); if (of) { const ld = leaderOf(v); const aOF = idm(of, ld[0] < 1e8 ? ld[0] + v.len + (v.s - of.s) - (of.len + v.len) / 2 : 1e9, ld[1]); dF += aOF - (of.accNow || 0); }
      const bias = side === 'L' ? 0.15 : -0.15;                                  // keep left; overtake on the right
      const inc = aNew - aMe + 0.3 * dF + bias;
      if (inc > 0.2 && (!best || inc > best.inc)) best = { Q, sQ, inc, lat: nb.lat };
    }
    if (best) {
      const k2 = v.P.veh.indexOf(v); if (k2 >= 0) v.P.veh.splice(k2, 1);
      v.P = best.Q; v.s = best.sQ; v.e = v.e - best.lat; v.lc = true; best.Q.veh.push(v); planFrom(v); laneChanges++;
    }
  }
  let laneChanges = 0, rerouted = 0, forced = 0;

  function step(dt) {
    simT += dt;
    for (const P of net.paths) if (P.veh.length > 1) { const a = P.veh; for (let i = 1; i < a.length; i++) { const x = a[i]; let j = i - 1; while (j >= 0 && a[j].s > x.s) { a[j + 1] = a[j]; j--; } a[j + 1] = x; } }
    for (const P of net.paths) for (let k = 0; k < P.veh.length; k++) P.veh[k].k = k;
    // accelerations
    for (const v of V) {
      const [gap, vl] = leaderOf(v);
      let a = idm(v, gap, vl);
      a = curveBrake(v, a);
      a = conflictBrake(v, a);
      if (SIG.length) a = signalBrake(v, a);
      v.accNow = Math.max(-9, Math.min(v.c.a, a));
    }
    // integrate (ballistic), lateral bicycle model, hand-over along the plan
    for (const v of V) {
      const a = v.accNow; let ds;
      if (v.v + a * dt < 0) { ds = v.v > 0 ? -v.v * v.v / (2 * a) : 0; v.v = 0; } else { ds = v.v * dt + 0.5 * a * dt * dt; v.v += a * dt; }
      // hard contact constraint (no interpenetration): never past the rear of the vehicle ahead
      const [g0] = leaderOf(v); if (ds > Math.max(0, g0 - 0.3)) { ds = Math.max(0, g0 - 0.3); if (ds === 0) v.v = 0; }
      v.s += Math.max(0, ds);
      if (v.held.length) { for (const h of v.held) { h.rem -= Math.max(0, ds); h.start -= Math.max(0, ds); } for (let i = v.held.length - 1; i >= 0; i--) if (v.held[i].rem < 0) { if (v.held[i].c.holder === v) v.held[i].c.holder = null; v.held.splice(i, 1); } }
      v.wait = v.v < 0.3 ? v.wait + dt : 0; if (v.v < 0.3) { sumWait.t += dt; }
      // kinematic bicycle in the Frenet frame of the lane
      const k = v.P.kap[idxOf(v.P, v.s)], vv = Math.max(v.v, 0.0);
      let delta = Math.atan(v.c.wb * k) - v.epsi - Math.atan(0.5 * (v.e - v.eRef) / (vv + 1.5));
      delta = Math.max(-0.6, Math.min(0.6, delta));
      if (vv > 0.01) {
        v.e += vv * Math.sin(v.epsi) * dt;
        v.epsi += (vv * Math.tan(delta) / v.c.wb - k * vv * Math.cos(v.epsi) / (1 - k * v.e)) * dt;
        v.epsi = Math.max(-0.5, Math.min(0.5, v.epsi));
      }
      if (v.lc && Math.abs(v.e - v.eRef) < 0.25) v.lc = false;
      // hand-over
      let guard = 0;
      while (guard++ < 4) {
        const it = v.plan[0];
        if (!it.L) { if (v.s >= v.P.len - 0.5) { despawn(v); arrived++; } break; }
        if (v.s < it.L.at) break;
        const L = it.L, over = v.s - L.at;
        if (L.to.veh.some(u => u !== v && Math.abs(u.s - L.s) < (u.len + v.len) / 2 + 0.3)) { v.s = L.at - 0.01; v.v = 0; break; }   // no room where I join: wait
        const k2 = v.P.veh.indexOf(v); if (k2 >= 0) v.P.veh.splice(k2, 1);
        v.P = L.to; v.s = L.s + over; L.to.veh.push(v); v.committed = v.committed;
        planFrom(v);
      }
    }
    if (WZ_ON) for (const v of V) if (!v.dead && v.zStop && v.wait > 12) { despawn(v); diverted++; }
    for (let i = V.length - 1; i >= 0; i--) if (V[i].dead) V.splice(i, 1);
    // gridlock guard: a vehicle that has not moved for 120 s is taken out of the model (counted - must stay 0)
    // lane changes (each vehicle considers it about once a second)
    for (const v of V) { v.lcT -= dt; if (v.lcT <= 0) { v.lcT = 1; tryLaneChange(v); } }
    // arrivals + spawning (only when the entry gap allows)
    for (const S of DEM.sources) {
      while (simT >= S.nextT) { S.queue++; S.offered++; S.nextT += -Math.log(1 - rnd()) * 3600 / Math.max(S.q, 1e-3); }
      if (!S.queue) continue;
      if (WZ_ON && S.wz && S.wz[0] < 12) { S.queue = 0; continue; }
      let first = null; for (const u of S.veh) if (!first || u.s < first.s) first = u;
      const type = pickType(), c = CLS[type];
      const room = first ? first.s - first.len / 2 - c.len - c.s0 - (first.v < 2 ? 1 : first.v * 0.9) : 1e9;
      if (room > 0) { const v = spawn(S, type, c.len / 2, Math.min(c.v0 * 0.7, first ? Math.max(0, first.v) : 99, S.vlim)); if (v) { S.queue--; S.served++; } }
    }
  }

  // initial state: vehicles placed along the planned routes at the equilibrium spacing of their flow, then settled
  function seed() {
    for (const od of DEM.ods) {
      const qv = od.f / DEM.avgPcu; if (qv < 1) continue;
      const sp = 11 * 3600 / qv;                                    // metres between vehicles of this OD at ~11 m/s
      let off = rnd() * sp;
      for (const P of od.route) {
        for (let s = off; s < P.len - 6; s += sp) {
          if (P.veh.some(u => Math.abs(u.s - s) < 14) || P.conf.some(cf => s > cf.z[0] - 8 && s < cf.z[1] + 8)) continue;
          const type = pickType(); const p = pool[type]; if (!p.free.length) continue;
          const c = CLS[type], drv = 0.9 + rnd() * 0.2;
          const v = { id: nextId++, type, c, i: p.free.pop(), p, P, s, v: Math.min(8, P.vlim), e: type === 'bike' ? 0.4 : 0, eRef: type === 'bike' ? 0.4 : 0, epsi: 0, dest: od.k, len: c.len, v0: c.v0 * drv, T: c.T * (2 - drv), wait: 0, held: [], lcT: rnd() * 2, lc: false, born: 0 };
          if (nextLink(P, s, od.k, R).cost === Infinity) { p.free.push(v.i); continue; }
          planFrom(v); V.push(v); P.veh.push(v);
        }
        off = Math.max(0, off - P.len) % sp;
      }
    }
    for (let i = 0; i < 600; i++) step(0.1);                        // 60 s settle
  }

  // ------------------------------------------- fixed-time signals (only where the drawing has signal heads)
  // two phases per junction (approach axes), Webster cycle C0 = (1.5 L + 5) / (1 - Y), greens in proportion to y
  const SIG = [];
  (function setupSignals() {
    const heads = (env.D.furn && env.D.furn.signal || []).map((q, i) => ({ x: q[0] / 10, y: q[1] / 10, i }));
    for (const h of heads) { let J = SIG.find(J => Math.hypot(J.x - h.x, J.y - h.y) < 45); if (!J) SIG.push(J = { x: h.x, y: h.y, heads: [], appr: [] }); J.heads.push(h.i); }
    for (const J of SIG) {
      for (const P of net.paths) {
        if (P.kind !== 'lane' || P.closed || P.z > 1.5) continue;
        let best = 1e9, bi = -1; for (let i = 0; i < P.pts.length; i++) { const d = Math.hypot(P.pts[i][0] - J.x, P.pts[i][1] - J.y); if (d < best) { best = d; bi = i; } }
        if (best < 28 && P.cum[bi] > 14) { const h = Math.atan2(P.ty[bi], P.tx[bi]); J.appr.push({ P, s: P.cum[bi] - 10, h }); }
      }
      J.C = 60; J.g = [26, 26]; J.off = 0;
      if (!J.appr.length) continue;
      const h0 = J.appr[0].h; J.appr.forEach(a => a.ph = Math.abs(Math.cos(a.h - h0)) > 0.7 ? 0 : 1);
      const y = [0, 1].map(ph => Math.max(0.05, ...J.appr.filter(a => a.ph === ph).map(a => (a.P.load || 0) / SAT)));
      const Lost = 8, Y = Math.min(0.85, y[0] + y[1]), C = Math.max(40, Math.min(120, (1.5 * Lost + 5) / (1 - Y)));
      J.C = C; J.g = y.map(v => (C - Lost) * v / (y[0] + y[1]));
      for (const a of J.appr) (a.P.stops || (a.P.stops = [])).push({ s: a.s, J, ph: a.ph });
    }
  })();
  function sigState(J, ph, t) {        // 'G' | 'A' | 'R'
    const c = (t + J.off) % J.C, g0 = J.g[0], g1 = J.g[1];
    if (ph === 0) return c < g0 ? 'G' : c < g0 + 3 ? 'A' : 'R';
    const c1 = c - g0 - 4; return c1 >= 0 && c1 < g1 ? 'G' : c1 >= g1 && c1 < g1 + 3 ? 'A' : 'R';
  }
  function signalBrake(v, a) {
    for (const it of v.plan) { if (!it.X.stops) continue; for (const st of it.X.stops) {
      const d = it.o + st.s - (v.s + v.len / 2); if (d < -0.3 || d > 60 || st.s < it.entry || st.s > it.exit) continue;
      const ph = sigState(st.J, st.ph, simT); if (ph === 'R' || (ph === 'A' && d > v.v * v.v / (2 * 3))) a = Math.min(a, idm(v, Math.max(d, 0.05), 0));
    } }
    return a;
  }
  function paintSignals() {
    if (!SIG.length || !env.setSignal) return;
    for (const J of SIG) { const st = sigState(J, 0, simT); for (const i of J.heads) env.setSignal(i, st); }
  }

  // ------------------------------------------- render
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _sc = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
  function render(ahead) {
    for (const v of V) {
      const s = Math.min(v.P.len, v.s + v.v * ahead), q = poseAt(v.P, s);
      const nx = -q[4], ny = q[3];
      const x = q[0] + nx * v.e, y = q[1] + ny * v.e, z = q[2];
      const hdg = Math.atan2(q[4], q[3]) + v.epsi;
      v.wx = x; v.wy = y; v.wz = z; v.lat = v.lc ? 0 : v.e - v.eRef;
      _p.set(x, (z < 0.5 ? z + env.TH(x, -y) : z) + 0.05, -y);
      _q.setFromAxisAngle(_up, hdg);
      const fade = Math.min(1, v.P.src ? Math.max(0.05, v.s / 5) : 1, v.P.sink ? Math.max(0.05, (v.P.len - v.s) / 5) : 1);
      v.hidden = fade < 0.3;
      _sc.setScalar(fade); _m.compose(_p, _q, _sc);
      v.p.im.setMatrixAt(v.i, _m); v.p.iml.setMatrixAt(v.i, _m); v.p.imp.setMatrixAt(v.i, _m);
    }
    for (const t in meshes) meshes[t].instanceMatrix.needsUpdate = true;
    paintSignals();
  }
  seed();
  render(0);

  // ------------------------------------------- UI: v/c slider next to the traffic switch
  try {
    const cb = document.getElementById('tTraffic');
    if (cb && cb.parentElement && !document.getElementById('tTrafficVC')) {
      const w = document.createElement('div'); w.id = 'tTrafficVC'; w.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;margin:2px 0 4px 22px;opacity:.85';
      w.innerHTML = '<span title="Traffic demand as volume / capacity ratio (saturation flow 1800 pcu/h/lane)">Demand v/c</span><input type="range" min="0.2" max="1.0" step="0.05" style="width:90px"><b></b>';
      const r = w.querySelector('input'), b = w.querySelector('b'); r.value = vcTarget; b.textContent = vcTarget.toFixed(2);
      r.oninput = () => { b.textContent = (+r.value).toFixed(2); }; r.onchange = () => api.setVC(+r.value);
      cb.parentElement.insertAdjacentElement('afterend', w);
    }
  } catch (e) { /* no panel */ }

  const api = {
    fleets: [fleet], net, routing: R,
    get demand() { return DEM; },
    update(dt) {
      acc += Math.min(dt, 0.25);
      while (acc >= DT) { step(DT); acc -= DT; }
      render(acc);
    },
    advance(sec) { const n = Math.round(sec / DT); for (let i = 0; i < n; i++) step(DT); render(0); return simT; },
    vehicles() { return V; },
    // zones: [{x, y, r}] in plan metres (x east, y north; world = (x, h, -y)), at-grade lanes only. [] or null clears.
    setWorkZones(zones) {
      zones = (zones || []).filter(z => z && isFinite(z.x) && isFinite(z.y) && z.r > 0);
      WZ_ON = zones.length > 0;
      const C = 30, G = new Map();
      for (const z of zones) for (let i = Math.floor((z.x - z.r) / C); i <= Math.floor((z.x + z.r) / C); i++) for (let j = Math.floor((z.y - z.r) / C); j <= Math.floor((z.y + z.r) / C); j++) { const k = i + ',' + j; if (!G.has(k)) G.set(k, []); G.get(k).push(z); }
      const hit = (x, y) => { const l = G.get(Math.floor(x / C) + ',' + Math.floor(y / C)); if (l) for (const z of l) if ((x - z.x) ** 2 + (y - z.y) ** 2 <= z.r * z.r) return true; return false; };
      for (const P of net.paths) {
        P.wz = null; if (!WZ_ON || P.z > 1.5 || !P.pts) continue;
        const iv = []; let a = -1;
        // sample every ~2 m along the path
        for (let s = 0; s <= P.len; s += 2) { const q = poseAt(P, s), h = hit(q[0], q[1]); if (h && a < 0) a = s; if (!h && a >= 0) { iv.push(a, s); a = -1; } }
        if (a >= 0) iv.push(a, P.len);
        if (iv.length) P.wz = iv;
      }
      // vehicles already inside a barricaded area are diverted
      for (const v of V) if (!v.dead && v.P.wz && inZone(v.P, v.s)) { despawn(v); diverted++; }
      for (let i = V.length - 1; i >= 0; i--) if (V[i].dead) V.splice(i, 1);
      return { zones: zones.length, lanesAffected: net.paths.filter(P => P.wz).length };
    },
    get diverted() { return diverted; },
    setVC(x) { vcTarget = Math.max(0.1, Math.min(1.2, x)); localStorageSet('twinTrafficVC', vcTarget); DEM = demand(net, R, vcTarget); resetArrivals(); },
    stats() {
      const lanes = net.paths.filter(P => P.kind === 'lane'), cn = net.paths.filter(P => P.kind === 'conn');
      let entryQueue = 0, offered = 0, served = 0; for (const S of DEM.sources) { entryQueue += S.queue; offered += S.offered; served += S.served; }
      return {
        simT: +simT.toFixed(1), vehicles: V.length, rerouted, forcedGaps: forced, spawned, arrived, removedStuck, laneChanges, entryQueue, offered, served,
        vcTarget, worstElementVC: +(DEM.worst * vcTarget).toFixed(2), sources: DEM.sources.length, sinks: R.sinks.length, ods: DEM.ods.length,
        demandVehH: Math.round(DEM.sources.reduce((a, S) => a + S.q, 0)), demandUnconstrainedVehH: Math.round(DEM.sources.reduce((a, S) => a + S.qBase, 0)),
        lanes: lanes.length, connectors: cn.length, links: net.links.length, conflicts: net.conflicts.length, duplicatesCut: net.dup,
        connectorsRejected: net.rejected, signalJunctions: SIG.map(J => ({ x: Math.round(J.x), y: Math.round(J.y), cycle: Math.round(J.C), greens: J.g.map(Math.round) })), lanesClosedOffRoad: net.offLanes, buildMs: Math.round(tBuild), variant: variantName || null,
        stuckNow: V.filter(v => v.wait > 60).length,
      };
    },
    // per-area figures for the study: vehicles, stopped, mean speed, demand of the sources and capacity use in radius r
    area(x, y, r) {
      const inR = (P) => P.pts.some(q => Math.hypot(q[0] - x, q[1] - y) < r);
      const vs = V.filter(v => v.wx !== undefined && Math.hypot(v.wx - x, v.wy - y) < r);
      const srcs = DEM.sources.filter(inR).map(S => ({ id: S.id, qVehH: Math.round(S.q), qBaseVehH: Math.round(S.qBase), queue: S.queue }));
      const loads = net.paths.filter(P => inR(P) && P.load > 0).map(P => P.load / SAT);
      const cfs = net.conflicts.filter(c => { const p = c.A.pts[Math.min(c.A.pts.length - 1, Math.round(c.za[0]))]; return Math.hypot(p[0] - x, p[1] - y) < r; });
      return { n: vs.length, stopped: vs.filter(v => v.v < 0.5).length, meanSpeed: vs.length ? +(vs.reduce((a, v) => a + v.v, 0) / vs.length).toFixed(2) : 0, sources: srcs, maxLaneVC: loads.length ? +Math.max(...loads).toFixed(2) : 0, conflicts: cfs.length, mergeConflicts: cfs.filter(c => c.merge).length };
    },
  };
  return api;
}
function localStorageGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) { /* private mode */ } }

// construct.js — step-by-step construction simulation of one metro / flyover span (Three.js r160).
//
// API (wired by main.js):
//   const sim = createConstructionSim({ THREE, scene, camera, controls, renderer, host, site, hideReal, onExit, onXray? });
//   sim.open(); sim.close(); sim.isOpen; sim.setStage(i, {instant}); sim.next(); sim.prev(); sim.play(); sim.pause();
//   sim.seek(t01); sim.applyStage(stage, t01); sim.setXray(bool); sim.update(dt); sim.dispose();
// The construction state is a pure function of (stage, t): applyStage() can scrub forwards and backwards.
// Traffic (under the span, and on the deck once open) runs on its own clock.
import * as K from './kit.js';

const STAGES = [
  { chip: 'Foundations', title: 'Ground preparation & deep foundations',
    caption: 'The median is barricaded while traffic keeps flowing. Bored cast-in-situ piles (1.2 m dia, ~20 m) are drilled through soil into bedrock, then tied together by a reinforced-concrete pile cap.' },
  { chip: 'Piers', title: 'Pier columns & pier caps',
    caption: 'Rebar cages are lowered onto the pile-cap starter bars, the column is cast in lifts with climbing formwork, then a hammerhead pier cap is cast and elastomeric bearings are set.' },
  { chip: 'Segments', title: 'Pre-cast box-girder erection',
    caption: 'Match-cast segments arrive from the casting yard on low-bed trailers. An overhead launching gantry lifts each one and hangs it in sequence from pier to pier until the gap is closed.' },
  { chip: 'Post-tension', title: 'Epoxy jointing & post-tensioning',
    caption: 'Joints are epoxy-bonded, strand tendons are threaded through the internal ducts and stressed by hydraulic jacks at both ends. The span becomes self-supporting and is checked.' },
  { chip: 'Finish & open', title: 'Deck finishing & opening to traffic',
    caption: 'Crash barriers, expansion joints, asphalt wearing course, markings and lighting are installed. Barricades come down and traffic runs on both levels.' },
];
const STAGE_SEC = 13;   // seconds per stage at 1x
const HOLD_SEC = 1.4;   // pause between stages while auto-playing

export function createConstructionSim(opts) {
  const { THREE, scene, camera, controls, host, site } = opts;
  const hideReal = opts.hideReal || (() => {});
  const onExit = opts.onExit || (() => {});
  const KM = K.kitMaterials(THREE);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ph = (P, a, b) => clamp01((P - a) / (b - a));
  const sm = (x) => x * x * (3 - 2 * x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const owned = [];
  const own = (x) => { owned.push(x); return x; };

  // ------------------------------------------------------------------ local frame (X along span A->B, Y up, origin mid-span on ground)
  const gY = site.groundY ?? 0;
  const pA = site.piers[0].pos.clone(), pB = site.piers[1].pos.clone();
  const L = Math.max(8, Math.hypot(pB.x - pA.x, pB.z - pA.z));
  const yaw = Math.atan2(-(pB.z - pA.z), pB.x - pA.x);
  const root = new THREE.Group(); root.name = 'construction-sim';
  root.position.set((pA.x + pB.x) / 2, gY, (pA.z + pB.z) / 2);
  root.rotation.y = yaw;
  root.updateMatrixWorld(true);
  const W = site.width || 8.5, D = site.depth || 2.2;
  const hd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  let topA, topB;
  const dp = site.deckPath || [];
  if (dp.length >= 2) {
    let a = dp[0], b = dp[dp.length - 1];
    if (hd(a, pA) > hd(b, pA)) [a, b] = [b, a];
    topA = a.y - gY; topB = b.y - gY;
  } else topA = topB = (site.piers[0].capTop ?? 7) - gY + D + 0.35;
  topA = Math.max(D + 5, topA); topB = Math.max(D + 5, topB);
  const grade = (topB - topA) / L, pitch = Math.atan(grade);
  const deckTopAt = (x) => topA + grade * (x + L / 2);
  const xA = -L / 2, xB = L / 2, pierX = [xA, xB];
  const BRG = 0.35, PC_D = 2.2, CAP_T = 0.1, CAP_B = -1.9, CAP_S = 7.0;
  const capTop = pierX.map((x) => deckTopAt(x) - D - BRG);
  const colH = capTop.map((c) => Math.max(1.5, c - PC_D - CAP_T));
  const PILE_R = 0.6, PILE_TIP = -22, PILE_LEN = CAP_B - PILE_TIP;
  const pileOff = [[-2.25, -2.25], [2.25, -2.25], [2.25, 2.25], [-2.25, 2.25]];
  const N = Math.min(12, Math.max(8, Math.round((L - 0.8) / 3)));
  const deckLen = L - 0.8, segLen = deckLen / N;
  const segX = (i) => xA + 0.4 + segLen * (i + 0.5);
  const pierName = (i) => site.piers[i].name || site.piers[i].id || (i ? 'Pier B' : 'Pier A');

  // ------------------------------------------------------------------ materials (own copies so X-ray never touches shared kit materials)
  const mat = (c, r = 0.9, m = 0, extra = {}) => own(new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, ...extra }));
  const M = {
    conc: mat('#C4BFB5'), fresh: mat('#8C8A85', 0.95), ply: mat('#B98A52'), seg: mat('#CBC6BC'),
    pile: mat('#A9A59D'), pileFresh: mat('#7E7C78', 0.95), bore: mat('#2B2622', 1), spoil: mat('#7A5F42', 1),
    site: mat('#B7A383', 1, 0, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    casing: mat('#4A4E54', 0.45, 0.6), bearing: mat('#222427', 0.8), pedestal: mat('#A9A49B'),
    joint: mat('#FFC400', 0.5, 0, { emissive: '#FFB000', emissiveIntensity: 1.2 }),
    duct: mat('#8F99A4', 0.5, 0.3, { transparent: true, opacity: 0.55, depthWrite: false }),
    tendon: mat('#9A5A22', 0.35, 0.6, { emissive: '#000000' }),
    jack: mat('#F2B705', 0.5, 0.3), parapet: mat('#D6D2C9'), asphalt: mat('#35383C', 0.95),
    mark: mat('#F4F4F0', 0.6), xjoint: mat('#2B2E33', 0.35, 0.8),
    ghost: mat('#C9C4BA', 0.9, 0, { transparent: true, opacity: 0.3, depthWrite: false }),
    beacon: own(KM.beacon.clone()),
    rock: mat('#7E8087', 1),
  };
  const XRAY_MATS = [M.conc, M.fresh, M.seg, M.ply, M.parapet, M.asphalt];
  const soilMats = [
    { name: 'Fill / topsoil', top: 0, bot: -2.5, c: '#8B6B4A' },
    { name: 'Silty sand', top: -2.5, bot: -9, c: '#B08F62' },
    { name: 'Weathered rock', top: -9, bot: -16, c: '#8C8577' },
    { name: 'Hard bedrock (granite gneiss)', top: -16, bot: -26, c: '#5C5F66' },
  ].map((l) => ({ ...l, m: mat(l.c, 1, 0, { transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide }) }));

  // ------------------------------------------------------------------ helpers
  const add = (parent, geo, m, x = 0, y = 0, z = 0, shadow = true) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    o.castShadow = shadow; o.receiveShadow = true;
    parent.add(o);
    return o;
  };
  const gBox = (w, h, d) => own(new THREE.BoxGeometry(w, h, d));
  const gCylUp = (r, seg = 20, open = false) => own(new THREE.CylinderGeometry(r, r, 1, seg, 1, open).translate(0, 0.5, 0));
  const gCylDown = (r, seg = 16) => own(new THREE.CylinderGeometry(r, r, 1, seg).translate(0, -0.5, 0));
  const shadowAll = (o) => { o.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } }); return o; };
  const makeLabel = (text, h = 1.4, opt = {}) => {
    const fs = 44, pad = 18;
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    g.font = `600 ${fs}px Inter, "Segoe UI", system-ui, sans-serif`;
    const w = Math.ceil(g.measureText(text).width) + pad * 2;
    c.width = w; c.height = fs + pad * 1.4;
    g.font = `600 ${fs}px Inter, "Segoe UI", system-ui, sans-serif`;
    g.fillStyle = opt.bg || 'rgba(255,255,255,0.94)';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = opt.bar || '#FFC400'; g.fillRect(0, 0, 8, c.height);
    g.fillStyle = opt.fg || '#1B1F24'; g.textBaseline = 'middle';
    g.fillText(text, pad, c.height / 2 + 2);
    const t = own(new THREE.CanvasTexture(c)); t.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(own(new THREE.SpriteMaterial({ map: t, depthTest: opt.depthTest ?? true, transparent: true })));
    s.scale.set((h * c.width) / c.height, h, 1);
    s.renderOrder = 10;
    return s;
  };
  // InstancedMesh copies of every mesh in a kit group, one instance per matrix
  const instanceGroup = (group, matrices, parent) => {
    const out = [];
    group.updateMatrixWorld(true);
    group.traverse((c) => {
      if (!c.isMesh) return;
      const im = new THREE.InstancedMesh(c.geometry, c.material, matrices.length);
      const tmp = new THREE.Matrix4();
      matrices.forEach((m, i) => im.setMatrixAt(i, tmp.multiplyMatrices(m, c.matrixWorld)));
      im.castShadow = true; im.receiveShadow = true;
      parent.add(im); out.push(im);
    });
    return out;
  };

  // ------------------------------------------------------------------ road frame + work zone
  const up = new THREE.Vector3(0, 1, 0);
  let rO = new THREE.Vector3(), rD = new THREE.Vector3(1, 0, 0);
  if (site.roadAxis?.origin && site.roadAxis?.dir) {
    rO = root.worldToLocal(site.roadAxis.origin.clone()); rO.y = 0;
    rD = site.roadAxis.dir.clone().applyAxisAngle(up, -yaw); rD.y = 0;
    if (rD.lengthSq() < 1e-6) rD.set(1, 0, 0);
    rD.normalize();
  }
  const rN = rD.clone().cross(up).normalize(); // right-hand side of +rD
  const sOf = (v) => v.clone().sub(rO).dot(rD), qOf = (v) => v.clone().sub(rO).dot(rN);
  const PA = new THREE.Vector3(xA, 0, 0), PB = new THREE.Vector3(xB, 0, 0);
  const sMin = Math.min(sOf(PA), sOf(PB)) - 14, sMax = Math.max(sOf(PA), sOf(PB)) + 14;
  const qMin = Math.min(qOf(PA), qOf(PB)) - 5.4, qMax = Math.max(qOf(PA), qOf(PB)) + 5.4;
  const zLenS = sMax - sMin, zLenQ = qMax - qMin, sC = (sMin + sMax) / 2, qC = (qMin + qMax) / 2;
  const zone = new THREE.Group(); zone.name = 'work-zone';
  zone.position.copy(rO).addScaledVector(rD, sC).addScaledVector(rN, qC);
  zone.rotation.y = Math.atan2(-rD.z, rD.x);
  root.add(zone);
  const sitePatch = add(zone, own(new THREE.PlaneGeometry(zLenS, zLenQ).rotateX(-Math.PI / 2)), M.site, 0, 0.02, 0, false);
  // barricades (long sides + ends, gate where the segment trailers enter on the -X side of the span)
  const barG = new THREE.Group(); zone.add(barG);
  const putBar = (len, x, z, rot) => { if (len < 0.8) return; const b = K.createBarricade(THREE, len); b.position.set(x, 0, z); b.rotation.y = rot; barG.add(b); };
  putBar(zLenS, 0, -zLenQ / 2, 0); putBar(zLenS, 0, zLenQ / 2, Math.PI);
  const gateQ = THREE.MathUtils.clamp(qOf(new THREE.Vector3(xA - 20, 0, 0)) - qC, -zLenQ / 2 + 3, zLenQ / 2 - 3);
  const gateEnd = sOf(new THREE.Vector3(xA - 20, 0, 0)) < sC ? -1 : 1;
  for (const e of [-1, 1]) {
    const x = (e * zLenS) / 2, rot = e < 0 ? -Math.PI / 2 : Math.PI / 2;
    if (e === gateEnd) {
      const a = gateQ - 3.2 - -zLenQ / 2, b = zLenQ / 2 - (gateQ + 3.2);
      putBar(a, x, -zLenQ / 2 + a / 2, rot); putBar(b, x, zLenQ / 2 - b / 2, rot);
    } else putBar(zLenQ, x, 0, rot);
  }
  // cones + flashing warning lamps (instanced)
  const coneMs = [], lampMs = [];
  const m4 = new THREE.Matrix4();
  for (const side of [-1, 1]) {
    for (let x = -zLenS / 2 - 14; x <= zLenS / 2 + 14.01; x += 3.5) {
      const taper = Math.max(0, Math.abs(x) - zLenS / 2) / 14; // lane taper beyond the zone ends
      coneMs.push(new THREE.Matrix4().makeTranslation(x, 0, side * (zLenQ / 2 + 0.9 - taper * 1.2)));
    }
    for (let x = -zLenS / 2 + 1; x <= zLenS / 2 - 1; x += 5) lampMs.push(new THREE.Matrix4().makeTranslation(x, 2.12, side * zLenQ / 2));
  }
  const coneG = new THREE.Group(); zone.add(coneG);
  instanceGroup(K.createCone(THREE), coneMs, coneG);
  const lamp = new THREE.InstancedMesh(own(new THREE.SphereGeometry(0.13, 10, 8)), M.beacon, lampMs.length);
  lampMs.forEach((m, i) => lamp.setMatrixAt(i, m));
  barG.add(lamp);
  // casting-yard sign at the trailer entry
  const yardSign = makeLabel('From casting yard  →', 1.5);
  yardSign.position.set(xA - 30, 4.2, 0);
  root.add(yardSign);

  // ------------------------------------------------------------------ underground: soil layers (X-ray)
  const soilG = new THREE.Group(); soilG.visible = false; root.add(soilG);
  const sx = L + 26, sz = 22;
  for (const l of soilMats) {
    const h = l.top - l.bot;
    add(soilG, gBox(sx, h, sz), l.m, 0, (l.top + l.bot) / 2, 0, false);
    const e = new THREE.LineSegments(own(new THREE.EdgesGeometry(gBox(sx, h, sz))), own(new THREE.LineBasicMaterial({ color: '#5C4A36', transparent: true, opacity: 0.5 })));
    e.position.y = (l.top + l.bot) / 2; soilG.add(e);
    const lab = makeLabel(l.name, 1.1, { depthTest: false, bar: l.c });
    lab.position.set(xA - 11, (l.top + l.bot) / 2, -sz / 2);
    lab.center.set(0, 0.5);
    soilG.add(lab);
  }

  // ------------------------------------------------------------------ piers: piles, cap, column, pier cap, bearings
  const piers = [0, 1].map((i) => {
    const g = new THREE.Group(); g.position.x = pierX[i]; root.add(g);
    const P = { g, piles: [] };
    for (const [ox, oz] of pileOff) {
      const bore = add(g, gCylDown(PILE_R + 0.03, 14), M.bore, ox, 0.0, oz, false);
      const pile = add(g, gCylUp(PILE_R, 18), M.pile, ox, PILE_TIP, oz);
      const casing = add(g, own(new THREE.CylinderGeometry(PILE_R + 0.1, PILE_R + 0.1, 6, 18, 1, true).translate(0, -2, 0)), M.casing, ox, 0, oz);
      casing.material.side = THREE.DoubleSide;
      P.piles.push({ ox, oz, bore, pile, casing });
    }
    // pile cap
    P.cap = add(g, gCylUpBox(CAP_S, CAP_S), M.pile, 0, CAP_B, 0);
    P.capForm = new THREE.Group(); g.add(P.capForm);
    for (const [x, z, w, d] of [[0, -CAP_S / 2 - 0.08, CAP_S + 0.3, 0.12], [0, CAP_S / 2 + 0.08, CAP_S + 0.3, 0.12], [-CAP_S / 2 - 0.08, 0, 0.12, CAP_S], [CAP_S / 2 + 0.08, 0, 0.12, CAP_S]])
      add(P.capForm, gBox(w, 2.6, d), M.ply, x, CAP_B + 1.2, z);
    const rb = [];
    for (let k = 0; k < 13; k++) for (const y of [CAP_B + 0.25, CAP_T - 0.25]) {
      const t = -CAP_S / 2 + 0.4 + (k * (CAP_S - 0.8)) / 12;
      rb.push(new THREE.Matrix4().makeTranslation(t, y, 0), new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(0, y, t));
    }
    P.capRebar = new THREE.InstancedMesh(own(new THREE.CylinderGeometry(0.03, 0.03, CAP_S - 0.4, 5).rotateZ(Math.PI / 2)), KM.rebar, rb.length);
    rb.forEach((m, k) => P.capRebar.setMatrixAt(k, m));
    g.add(P.capRebar);
    // piling rig + spoil heap
    P.rig = shadowAll(K.createPilingRig(THREE)); g.add(P.rig);
    P.spoil = add(g, own(new THREE.ConeGeometry(2.2, 1.6, 12).translate(0, 0.8, 0)), M.spoil, i ? 4.5 : -4.5, 0, -6.2);
    // column (2.0 m dia) + cage + climbing form
    P.cage = shadowAll(K.createRebarCage(THREE, 0.8, colH[i] + PC_D - 1.2)); g.add(P.cage);
    P.col = add(g, gCylUp(1.0, 32), M.conc, 0, CAP_T, 0);
    P.climb = add(g, own(new THREE.CylinderGeometry(1.16, 1.16, 2.4, 28, 1, true)), KM.steelYellow, 0, 0, 0);
    P.climb.material = own(KM.steelYellow.clone()); P.climb.material.side = THREE.DoubleSide;
    P.climbDeck = add(g, own(new THREE.RingGeometry(1.16, 2.0, 28).rotateX(-Math.PI / 2)), KM.steelDark, 0, 0, 0);
    // hammerhead pier cap
    const hw = Math.max(W * 0.42, 2.6);
    const s = new THREE.Shape();
    s.moveTo(-1.25, 0); s.lineTo(1.25, 0); s.lineTo(hw, 1.3); s.lineTo(hw, PC_D); s.lineTo(-hw, PC_D); s.lineTo(-hw, 1.3); s.closePath();
    const capGeo = own(new THREE.ExtrudeGeometry(s, { depth: 2.8, bevelEnabled: false }).rotateY(Math.PI / 2).translate(-1.4, 0, 0));
    P.pcap = add(g, capGeo, M.conc, 0, capTop[i] - PC_D, 0);
    P.props = new THREE.Group(); g.add(P.props);
    for (const x of [-1.1, 1.1]) for (const z of [-hw + 0.5, hw - 0.5]) add(P.props, gBox(0.25, 1, 0.25), KM.steelYellow, x, 0, z).userData.prop = true;
    // bearings: pedestal + elastomeric pad under each web, both sides of the pier
    P.bearings = [];
    const bz = W * 0.25 - 0.3;
    for (const x of [-0.75, 0.75]) for (const z of [-bz, bz]) {
      const b = new THREE.Group(); b.position.set(x, capTop[i], z); g.add(b);
      add(b, gBox(0.9, 0.2, 0.9), M.pedestal, 0, 0.1, 0);
      add(b, gBox(0.7, 0.15, 0.7), M.bearing, 0, 0.275, 0);
      P.bearings.push(b);
    }
    P.hw = hw;
    return P;
  });
  function gCylUpBox(w, d) { return own(new THREE.BoxGeometry(w, 1, d).translate(0, 0.5, 0)); }
  // a crawler crane that lowers the cages
  const crane = shadowAll(K.createCrawlerCrane(THREE)); root.add(crane);
  const craneTip = crane.userData.tip;

  // ------------------------------------------------------------------ superstructure: gantry, segments, trailer
  const legH = 2 * D + 2.2;
  const gantryY = Math.max(...capTop);
  const gantry = shadowAll(K.createLaunchingGantry(THREE, L, W, legH)); root.add(gantry);
  const xPick = xA - 9.5;
  const carryY = Math.max(topA, topB) + 0.4; // bottom of a carried segment (clears hung segments)
  const segs = [];
  for (let i = 0; i < N; i++) {
    const s = K.createBoxSegment(THREE, segLen - 0.04, W, D);
    s.userData.mesh.material = M.seg;
    shadowAll(s); root.add(s);
    segs.push(s);
  }
  const trailer = shadowAll(K.createSegmentTrailer(THREE, segLen, W)); root.add(trailer);
  const trailerFrom = xPick - Math.min(22, 0.6 * L + 6);

  // ------------------------------------------------------------------ jointing + post-tensioning
  const { shape: secShape, webTop, webBottom } = K.boxSectionShape(THREE, W, D);
  const jointGeo = own(new THREE.ExtrudeGeometry(secShape, { depth: 0.09, bevelEnabled: false }).rotateY(Math.PI / 2).translate(-0.045, 0, 0));
  const joints = [];
  for (let j = 1; j < N; j++) {
    const x = xA + 0.4 + segLen * j;
    const o = add(root, jointGeo, M.joint, x, deckTopAt(x) - D - 0.015, 0, false);
    o.scale.set(1, 1.015, 1.012); o.rotation.z = pitch;
    joints.push(o);
  }
  const webZ = (y) => webBottom + ((webTop - webBottom) * y) / (D - 0.5) - 0.28;
  const tendons = [], ducts = [], anchors = [];
  for (const side of [-1, 1]) for (const lvl of [0, 1]) {
    const pts = [];
    for (let k = 0; k <= 40; k++) {
      const xi = k / 40, x = xA + 0.45 + xi * (deckLen - 0.1);
      const yRel = 0.42 + lvl * 0.28 + (D - 1.2 - 0.42) * (2 * xi - 1) ** 2;
      pts.push(new THREE.Vector3(x, deckTopAt(x) - D + yRel, side * webZ(yRel)));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tg = own(new THREE.TubeGeometry(curve, 120, 0.065, 6, false));
    const t = add(root, tg, M.tendon, 0, 0, 0, false);
    t.userData.idx = tg.index.count;
    tendons.push(t);
    ducts.push(add(root, own(new THREE.TubeGeometry(curve, 60, 0.1, 8, false)), M.duct, 0, 0, 0, false));
    anchors.push(pts[0], pts[pts.length - 1]);
  }
  const jackG = new THREE.Group(); root.add(jackG);
  const jackGeo = own(new THREE.CylinderGeometry(0.24, 0.24, 0.8, 14).rotateZ(Math.PI / 2));
  const ramGeo = own(new THREE.CylinderGeometry(0.11, 0.11, 0.5, 10).rotateZ(Math.PI / 2));
  anchors.forEach((p, k) => {
    const dir = k % 2 ? 1 : -1;
    add(jackG, jackGeo, M.jack, p.x + dir * 0.55, p.y, p.z);
    add(jackG, ramGeo, KM.steelDark, p.x + dir * 0.1, p.y, p.z);
  });
  for (const i of [0, 1]) add(jackG, gBox(1.0, 0.8, 0.7), M.jack, pierX[i], capTop[i] + 0.4, (i ? -1 : 1) * (piers[i].hw - 0.5));

  // ------------------------------------------------------------------ deck finishing (built in a deck-aligned frame: x 0..deckLen, y=0 deck top)
  const deckG = new THREE.Group();
  deckG.position.set(xA + 0.4, deckTopAt(xA + 0.4), 0); deckG.rotation.z = pitch; root.add(deckG);
  const nj = new THREE.Shape();
  nj.moveTo(-0.25, 0); nj.lineTo(0.25, 0); nj.lineTo(0.2, 0.08); nj.lineTo(0.08, 0.33); nj.lineTo(0.07, 1.1); nj.lineTo(-0.07, 1.1); nj.lineTo(-0.08, 0.33); nj.lineTo(-0.2, 0.08); nj.closePath();
  const parGeo = own(new THREE.ExtrudeGeometry(nj, { depth: deckLen, bevelEnabled: false }).rotateY(Math.PI / 2));
  const parapets = [-1, 1].map((sd) => add(deckG, parGeo, M.parapet, 0, 0, sd * (W / 2 - 0.27)));
  const asphalt = add(deckG, own(new THREE.BoxGeometry(1, 0.07, W - 1.1).translate(0.5, 0.035, 0)), M.asphalt, 0, 0, 0);
  asphalt.scale.x = deckLen;
  const edgeLines = [-1, 1].map((sd) => { const o = add(deckG, own(new THREE.BoxGeometry(1, 0.012, 0.15).translate(0.5, 0, 0)), M.mark, 0, 0.076, sd * (W / 2 - 0.85), false); o.scale.x = deckLen; return o; });
  const nd = Math.floor(deckLen / 6);
  const dash = new THREE.InstancedMesh(own(new THREE.BoxGeometry(3, 0.012, 0.15)), M.mark, nd);
  for (let k = 0; k < nd; k++) dash.setMatrixAt(k, m4.makeTranslation(1.5 + 3 + k * 6, 0.076, 0));
  deckG.add(dash);
  const xjoints = [0, deckLen].map((x) => add(deckG, own(new THREE.BoxGeometry(0.5, 0.09, W - 0.6)), M.xjoint, x, 0.03, 0));
  const lights = [[deckLen * 0.25, -1], [deckLen * 0.75, 1]].map(([x, sd]) => {
    const s = shadowAll(K.createStreetlight(THREE));
    s.position.set(x, 1.1, sd * (W / 2 - 0.27)); s.rotation.y = sd < 0 ? -Math.PI / 2 : Math.PI / 2;
    deckG.add(s); return s;
  });
  // approach spans (ghosted) to hint at the continuous viaduct / ramps
  const ghostLen = 0.7 * L;
  const ghosts = [-1, 1].map((sd) => {
    const g = K.createBoxSegment(THREE, ghostLen, W, D);
    g.userData.mesh.material = M.ghost; g.userData.mesh.castShadow = false;
    const x = sd * (L / 2 + ghostLen / 2 + 0.05);
    g.position.set(x, deckTopAt(x) - D, 0); g.rotation.z = pitch;
    root.add(g); return g;
  });

  // ------------------------------------------------------------------ traffic
  const vehicles = [];
  const roadHalf = Math.max(L, 30) / 2 + 80;
  const lanes = [
    { q: qMin - 1.9, dir: 1 }, { q: qMin - 5.3, dir: 1 },
    { q: qMax + 1.9, dir: -1 }, { q: qMax + 5.3, dir: -1 },
  ];
  const palette = ['#D7DBE0', '#1B1F24', '#B3261E', '#F1F1EE', '#5B6F86', '#C8A24A', '#8A9099', '#2F4858'];
  let vi = 0;
  const SHOW_TRAFFIC = false; // no cars / buses / trucks under the span or on the finished deck
  if (SHOW_TRAFFIC) lanes.forEach((ln, li) => {
    for (let k = 0; k < 4; k++) {
      const kind = (li + k) % 7 === 3 ? 'bus' : (li + k) % 5 === 4 ? 'truck' : 'car';
      const v = shadowAll(kind === 'bus' ? K.createBus(THREE) : kind === 'truck' ? K.createTruck(THREE) : K.createCar(THREE, palette[vi++ % palette.length]));
      root.add(v);
      vehicles.push({ v, lane: ln, s0: (k / 4) * 2 * roadHalf + li * 13, speed: (kind === 'car' ? 11 : 8.5) + ((li * 7 + k * 3) % 5) * 0.6 });
    }
  });
  const roadYaw = Math.atan2(-rD.z, rD.x);
  const deckCars = [];
  const deckSpan = L + 2 * ghostLen;
  for (let k = 0; SHOW_TRAFFIC && k < 6; k++) {
    const v = shadowAll(k === 2 ? K.createBus(THREE) : K.createCar(THREE, palette[(k * 3 + 1) % palette.length]));
    root.add(v);
    deckCars.push({ v, dir: k % 2 ? -1 : 1, s0: (k / 6) * deckSpan * 1.7, speed: 12 + (k % 3) });
  }

  // ------------------------------------------------------------------ deterministic state
  const pilePhase = (P, j) => { const a = 0.08 + j * 0.145; return ph(P, a, a + 0.145); };
  const rigStation = (j) => { const [ox, oz] = pileOff[j]; const d = Math.hypot(ox, oz); return [ox + (ox / d) * 3.0, oz + (oz / d) * 3.0, Math.atan2(oz / d, -ox / d)]; };
  let subStep = '', tension = 0, checkK = 0;

  function applyState(P) {
    // ---------- stage 1: barricades, piling, pile cap
    const barIn = sm(ph(P, 0, 0.06)), barOut = sm(ph(P, 4.55, 4.72));
    barG.position.y = -2.2 * (1 - barIn) - 2.2 * barOut;
    barG.visible = barIn > 0 && barOut < 1;
    coneG.visible = P > 0.02 && P < 4.66;
    sitePatch.visible = P > 0.01 && P < 4.72;
    let drilledTotal = 0;
    piers.forEach((pr, i) => {
      let rigPos = null;
      pr.piles.forEach((pl, j) => {
        const k = pilePhase(P, j);
        const casIn = sm(ph(k, 0.08, 0.22)), drill = sm(ph(k, 0.2, 0.72)), fill = sm(ph(k, 0.75, 0.98));
        const depth = drill * (0 - PILE_TIP);
        drilledTotal += drill;
        pl.casing.visible = k > 0.08 && k < 0.99;
        pl.casing.position.y = 1.0 + 6 * (1 - casIn);
        pl.bore.visible = k > 0.2 && P < 1.0;
        pl.bore.scale.y = Math.max(0.01, depth);
        pl.pile.visible = fill > 0;
        pl.pile.scale.y = Math.max(0.01, fill * PILE_LEN);
        pl.pile.material = P < 1.2 ? M.pileFresh : M.pile;
        if (k > 0 && k < 1) {
          const [rx, rz, ry] = rigStation(j);
          const prev = j > 0 ? rigStation(j - 1) : [rx * 3.5, rz * 3.5, ry];
          const mv = sm(ph(k, 0, 0.12));
          rigPos = [lerp(prev[0], rx, mv), lerp(prev[1], rz, mv), ry];
          pr.rig.userData.setDrill(k < 0.2 ? -1 : k < 0.75 ? depth : lerp(-(0 - PILE_TIP), -1, ph(k, 0.72, 0.8)), depth * 2.6 + k * 30);
        }
      });
      const done = ph(P, 0.66, 0.74);
      if (!rigPos) { const [rx, rz, ry] = rigStation(3); rigPos = [rx * (1 + 3 * sm(done)), rz * (1 + 3 * sm(done)), ry]; pr.rig.userData.setDrill(-1, 0); }
      if (P < 0.08) { const [rx, rz, ry] = rigStation(0); const e = sm(ph(P, 0.0, 0.08)); rigPos = [rx * lerp(3.5, 1, e), rz * lerp(3.5, 1, e), ry]; }
      pr.rig.position.set(rigPos[0], 0, rigPos[1]); pr.rig.rotation.y = rigPos[2];
      pr.rig.visible = P < 0.74;
      pr.spoil.visible = P > 0.1 && P < 0.98;
      pr.spoil.scale.setScalar(0.25 + 0.75 * Math.min(1, drilledTotal / (4 * (i + 1))) * (1 - sm(ph(P, 0.9, 0.98))));
      // pile cap
      const form = sm(ph(P, 0.68, 0.73)), fill = sm(ph(P, 0.76, 0.92)), strip = sm(ph(P, 0.93, 0.98));
      pr.capForm.visible = form > 0 && strip < 1;
      pr.capForm.position.y = -3 * (1 - form) + 3 * strip;
      pr.capRebar.visible = P > 0.72 && P < 1.0;
      pr.cap.visible = fill > 0;
      pr.cap.scale.y = Math.max(0.01, fill * (CAP_T - CAP_B));
      pr.cap.material = P < 1.25 ? M.pileFresh : M.pile;

      // ---------- stage 2: cage, column, pier cap, bearings
      const cA = i === 0 ? [1.04, 1.18] : [1.3, 1.42];
      const cage = sm(ph(P, cA[0], cA[1]));
      pr.cage.visible = P > cA[0] - 0.02;
      pr.cage.position.y = CAP_T + 7 * (1 - cage);
      const gA = i === 0 ? [1.2, 1.56] : [1.42, 1.7];
      const grow = ph(P, gA[0], gA[1]);
      const lifts = 4, gq = Math.min(1, (Math.floor(grow * lifts) + sm((grow * lifts) % 1)) / lifts); // cast in lifts
      pr.col.visible = grow > 0;
      pr.col.scale.y = Math.max(0.01, (grow >= 1 ? 1 : gq) * colH[i]);
      pr.col.material = P < 1.85 ? M.fresh : M.conc;
      pr.climb.visible = pr.climbDeck.visible = grow > 0 && grow < 1;
      pr.climb.position.y = CAP_T + gq * colH[i] + 0.6;
      pr.climbDeck.position.y = CAP_T + gq * colH[i] - 0.5;
      const capForm = sm(ph(P, 1.6, 1.68)), capCast = P >= 1.7;
      pr.props.visible = capForm > 0 && P < 1.9;
      pr.props.children.forEach((c) => { const h = capTop[i] - PC_D - CAP_T; c.scale.y = h * capForm; c.position.y = CAP_T + (h * capForm) / 2; });
      pr.pcap.visible = capForm > 0;
      pr.pcap.scale.set(1, Math.max(0.01, capForm), 1);
      pr.pcap.material = !capCast ? M.ply : P < 1.94 ? M.fresh : M.conc;
      pr.bearings.forEach((b, k) => {
        const d = sm(ph(P, 1.86 + k * 0.025, 1.92 + k * 0.025));
        b.visible = d > 0; b.position.y = capTop[i] + 1.6 * (1 - d);
      });
    });
    // crane: lowers cage A, slews, lowers cage B, parks
    crane.visible = P > 1.0 && P < 1.97;
    {
      const sl = sm(ph(P, 1.2, 1.29));
      const xa = xA + craneTip.x, xb = xB - craneTip.x;
      crane.position.set(lerp(xa, xb, sl), 0, lerp(-1.5, 1.5, sl));
      crane.rotation.y = lerp(Math.PI, 0, sl);
      const i = P < 1.25 ? 0 : 1;
      const cageTop = piers[i].cage.position.y + colH[i] + PC_D - 1.2 + 1.2;
      const lifting = (i === 0 && P < 1.19) || (i === 1 && P > 1.28 && P < 1.43);
      crane.userData.setHook(lifting ? Math.max(2, craneTip.y - cageTop) : 6);
    }

    // ---------- stage 3: gantry + segments
    const gIn = sm(ph(P, 2.0, 2.1)), gOut = sm(ph(P, 4.0, 4.18));
    gantry.visible = P > 2.0 && P < 4.18;
    gantry.position.set(-L * 0.95 * (1 - gIn) + L * 1.1 * gOut, gantryY, 0);
    const c = 0.86 / N;
    let trolleyX = xPick, hookY = carryY + D + 0.8, trailerX = null, placed = 0;
    for (let i = 0; i < N; i++) {
      const s = segs[i];
      const k = ph(P, 2.1 + i * c, 2.1 + (i + 1) * c);
      const xf = segX(i), yf = deckTopAt(xf) - D;
      s.visible = P >= 2.1 + i * c;
      if (k >= 1) { s.position.set(xf, yf, 0); s.rotation.z = pitch; placed++; continue; }
      if (k <= 0) continue;
      const prevX = i > 0 ? segX(i - 1) : xPick;
      const rest = carryY + D + 0.8;
      let sx = xPick, sy = 0, rz = 0;
      if (k < 0.33) {
        trailerX = lerp(trailerFrom, xPick, 1 - (1 - ph(k, 0, 0.28)) ** 2);
        sx = trailerX; sy = trailer.userData.deckY;
        trolleyX = lerp(prevX, xPick, sm(ph(k, 0, 0.26)));
        hookY = lerp(rest, sy + D, sm(ph(k, 0.26, 0.33)));
        if (k < 0.26) hookY = lerp(i > 0 ? deckTopAt(prevX) + 1.0 : rest, rest, sm(ph(k, 0, 0.12)));
      } else if (k < 0.5) {
        sy = lerp(trailer.userData.deckY, carryY, sm(ph(k, 0.33, 0.5)));
        trolleyX = xPick; hookY = sy + D;
      } else if (k < 0.8) {
        sy = carryY; sx = lerp(xPick, xf, sm(ph(k, 0.5, 0.8)));
        trolleyX = sx; hookY = sy + D;
      } else {
        const e = sm(ph(k, 0.8, 0.95));
        sx = xf; sy = lerp(carryY, yf, e); rz = pitch * e;
        trolleyX = xf; hookY = sy + D + sm(ph(k, 0.95, 1)) * 1.0;
      }
      if (k > 0.33 && k < 0.72) trailerX = lerp(xPick, trailerFrom, sm(ph(k, 0.42, 0.7)));
      s.position.set(sx, sy, 0); s.rotation.z = rz;
    }
    if (P >= 2.1 + N * c) { trolleyX = segX(N - 1); hookY = deckTopAt(trolleyX) + 1.2 + sm(ph(P, 2.96, 3.1)) * 2; }
    gantry.userData.setTrolley(trolleyX - gantry.position.x);
    gantry.userData.setHookY(hookY - gantryY);
    trailer.visible = trailerX !== null;
    if (trailerX !== null) trailer.position.set(trailerX, 0, 0);
    yardSign.visible = P > 2.0 && P < 3.0;

    // ---------- stage 4: joints, tendons, stressing, check
    const jg = ph(P, 3.0, 3.2);
    joints.forEach((j, k) => { j.visible = P > 3.0 + k * 0.01 && P < 4.0; });
    M.joint.emissiveIntensity = P < 3.25 ? 0.6 + 1.0 * Math.sin(Math.PI * jg) : 0.35;
    const thread = ph(P, 3.15, 3.45);
    ducts.forEach((d) => { d.visible = P > 3.0; });
    tendons.forEach((t, k) => {
      const f = ph(thread, k * 0.12, 0.64 + k * 0.12);
      t.visible = f > 0;
      t.geometry.setDrawRange(0, Math.floor((f * t.userData.idx) / 36) * 36);
    });
    tension = sm(ph(P, 3.48, 3.78));
    M.tendon.color.set('#9A5A22').lerp(new THREE.Color('#FF3B1F'), tension);
    M.tendon.emissive.set('#FF2A00').multiplyScalar(0.55 * tension);
    jackG.visible = P > 3.42 && P < 4.02;
    jackG.children.forEach((o, k) => { if (o.geometry === ramGeo) o.position.x = anchors[k >> 1].x + (k % 4 < 2 ? -1 : 1) * (0.1 + 0.12 * tension); });
    checkK = ph(P, 3.8, 3.98);

    // ---------- stage 5: finishing + opening
    const par = sm(ph(P, 4.12, 4.32));
    parapets.forEach((p) => { p.visible = par > 0; p.scale.x = Math.max(0.001, par); });
    const xj = sm(ph(P, 4.26, 4.34));
    xjoints.forEach((o) => { o.visible = xj > 0; o.scale.y = Math.max(0.01, xj); });
    const asp = ph(P, 4.3, 4.5);
    asphalt.visible = asp > 0; asphalt.scale.x = Math.max(0.01, asp * deckLen);
    const mk = ph(P, 4.48, 4.58);
    edgeLines.forEach((o) => { o.visible = mk > 0; o.scale.x = Math.max(0.01, mk * deckLen); });
    dash.visible = mk > 0; dash.count = Math.round(mk * nd);
    const lt = sm(ph(P, 4.5, 4.64));
    lights.forEach((s) => { s.visible = lt > 0; s.scale.y = Math.max(0.01, lt); });
    const gh = ph(P, 4.6, 4.75);
    ghosts.forEach((g) => { g.visible = gh > 0; });
    M.ghost.opacity = 0.5 * gh;
    soilG.children.forEach((c) => { if (c.isSprite) c.visible = P < 2; });

    // ---------- sub-step text
  }

  function subStepText(s, u) {
    const P = s + u;
    if (s === 0) {
      if (u < 0.08) return 'Barricading the median work zone, traffic diverted to outer lanes';
      if (u < 0.66) { const j = Math.min(3, Math.floor((u - 0.08) / 0.145)); const k = pilePhase(P, j); return `Bored piling, pile ${j + 1} of 4 at each pier — ${k < 0.2 ? 'setting temporary casing' : k < 0.75 ? 'drilling to rock socket' : 'tremie concreting'}`; }
      if (u < 0.76) return 'Excavation, pile-head trimming, pile-cap formwork & rebar';
      if (u < 0.93) return 'Casting the pile cap (7 × 7 × 2 m)';
      return 'Formwork stripped, pile cap curing';
    }
    if (s === 1) {
      if (u < 0.2) return `Crawler crane lowering the column rebar cage at ${pierName(0)}`;
      if (u < 0.42) return `Casting ${pierName(0)} column in lifts, cage going in at ${pierName(1)}`;
      if (u < 0.6) return 'Columns rising with climbing formwork';
      if (u < 0.86) return 'Hammerhead pier caps: falsework, formwork, concrete';
      return 'Setting elastomeric bearings on pedestals';
    }
    if (s === 2) {
      if (u < 0.1) return 'Launching gantry advanced onto the piers';
      const i = Math.min(N - 1, Math.floor((u - 0.1) / (0.86 / N)));
      if (u >= 0.96) return `All ${N} segments hung — span closed`;
      return `Segment ${i + 1} of ${N}: deliver, lift, travel, place`;
    }
    if (s === 3) {
      if (u < 0.15) return `Epoxy applied to ${N - 1} match-cast joints, temporary stressing bars`;
      if (u < 0.45) return 'Threading 4 tendons (12 × 15.2 mm strand) through the ducts';
      if (u < 0.8) return 'Stressing from both ends with hydraulic jacks';
      return 'Grouting ducts, structural check & load test';
    }
    if (u < 0.12) return 'Gantry launched forward to the next span';
    if (u < 0.32) return 'Slip-formed crash barriers';
    if (u < 0.5) return 'Expansion joints, asphalt wearing course';
    if (u < 0.75) return 'Lane markings, streetlights, barricades removed';
    return 'Span open to traffic on both levels';
  }

  // traffic (clock driven)
  let clock = 0;
  const _p = new THREE.Vector3();
  function updateTraffic(P) {
    for (const t of vehicles) {
      let s = ((t.s0 + t.speed * clock) % (2 * roadHalf)) - roadHalf;
      s = sC + s * t.lane.dir;
      _p.copy(rO).addScaledVector(rD, s).addScaledVector(rN, t.lane.q);
      t.v.position.copy(_p);
      t.v.rotation.y = roadYaw + (t.lane.dir < 0 ? Math.PI : 0);
    }
    const open = ph(P, 4.75, 4.95);
    deckCars.forEach((t, k) => {
      const show = open > k / 6;
      t.v.visible = show;
      if (!show) return;
      const s = ((t.s0 + t.speed * clock) % deckSpan) - deckSpan / 2;
      const x = s * t.dir;
      t.v.position.set(x, deckTopAt(x) + 0.07, -t.dir * W * 0.2);
      t.v.rotation.set(0, t.dir < 0 ? Math.PI : 0, pitch * t.dir);
    });
  }

  // ------------------------------------------------------------------ X-ray
  let xray = false, autoXray = false;
  function setXray(on) {
    xray = !!on;
    for (const m of XRAY_MATS) { m.transparent = xray; m.opacity = xray ? 0.28 : 1; m.depthWrite = !xray; m.needsUpdate = true; }
    soilG.visible = xray;
    sitePatchMatSync();
    if (ui) ui.xray.checked = xray;
    opts.onXray?.(xray);
  }
  function sitePatchMatSync() { M.site.transparent = xray; M.site.opacity = xray ? 0.25 : 1; M.site.needsUpdate = true; }

  // ------------------------------------------------------------------ camera framing
  const shots = [
    () => ({ t: [xA + 4, -3, 0], p: [xA - 8, 24, 26 + W / 2] }),
    () => ({ t: [xA + 3, colH[0] * 0.5 + 1.5, 0], p: [xA - 20, colH[0] + 14, 30] }),
    () => ({ t: [0, capTop[0] + 2, 0], p: [-L * 0.7, capTop[0] + L * 0.6, L * 1.3] }),
    () => ({ t: [xA + 5, topA - D * 0.6, 0], p: [xA + 14 + W * 0.4, topA - D - 1.5, W / 2 + 11] }),
    () => ({ t: [L * 0.05, topA - 1, 0], p: [-L * 0.95, topA + 5, L * 0.62] }),
  ];
  let camTween = null;
  function frame(stage, instant = false) {
    const s = shots[stage]();
    const tt = root.localToWorld(new THREE.Vector3(...s.t)), tp = root.localToWorld(new THREE.Vector3(...s.p));
    if (instant) { controls.target.copy(tt); camera.position.copy(tp); camera.lookAt(tt); controls.update?.(); camTween = null; return; }
    camTween = { ft: controls.target.clone(), fp: camera.position.clone(), tt, tp, k: 0 };
  }
  const cancelTween = () => { camTween = null; };

  // ------------------------------------------------------------------ UI
  let ui = null;
  function buildUI() {
    if (!document.querySelector('link[href="css/construct.css"]')) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/construct.css'; document.head.appendChild(l);
    }
    const el = document.createElement('div');
    el.className = 'cs-panel';
    el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Construction sequence simulation');
    el.innerHTML = `
      <div class="cs-head">
        <div class="cs-ttl"><span class="cs-eyebrow">Construction sequence</span><span class="cs-span">${esc(pierName(0))} – ${esc(pierName(1))} · ${L.toFixed(1)} m span · ${N} segments</span></div>
        <label class="cs-x" title="Cut-away: translucent ground and concrete"><input type="checkbox" class="cs-xray"/><span>X-ray</span></label>
        <button class="cs-close" title="Close simulation (Esc)" aria-label="Close">×</button>
      </div>
      <div class="cs-chips">${STAGES.map((s, i) => `<button class="cs-chip" data-i="${i}"><b>${i + 1}</b><span>${s.chip}</span></button>`).join('')}</div>
      <div class="cs-body">
        <div class="cs-cap">
          <div class="cs-label"></div>
          <div class="cs-text"></div>
          <div class="cs-step"><span class="cs-dot"></span><span class="cs-steptext"></span></div>
        </div>
        <div class="cs-readout" hidden>
          <div class="cs-gauge">
            <svg viewBox="0 0 120 74" aria-hidden="true">
              <path d="M12 66 A48 48 0 0 1 108 66" class="g-track"/>
              <path d="M12 66 A48 48 0 0 1 108 66" class="g-val" pathLength="100"/>
              <path d="M84 24 A48 48 0 0 1 108 66" class="g-red"/>
              <line x1="60" y1="66" x2="60" y2="26" class="g-needle"/>
              <circle cx="60" cy="66" r="4" class="g-hub"/>
            </svg>
            <div class="g-num"><b class="g-bar">0</b> bar</div>
          </div>
          <div class="cs-stats">
            <div><span>Jacking force / tendon</span><b class="r-force">0 kN</b></div>
            <div><span>Strand elongation</span><b class="r-elong">0 mm</b></div>
            <div><span>Stress (% UTS)</span><b class="r-uts">0%</b></div>
          </div>
          <div class="cs-check">
            <div class="ck-h">Structural check</div>
            <div class="ck" data-k="0"><i></i><span>Tendon stress ≤ 75% UTS</span><b class="ck-v0">—</b></div>
            <div class="ck" data-k="1"><i></i><span>Deflection vs L/800</span><b class="ck-v1">—</b></div>
            <div class="ck" data-k="2"><i></i><span>Joint closure / grout</span><b class="ck-v2">—</b></div>
            <div class="ck" data-k="3"><i></i><span>Static load test</span><b class="ck-v3">—</b></div>
          </div>
        </div>
      </div>
      <div class="cs-foot">
        <button class="cs-btn cs-prev" title="Previous stage ( [ or PageUp )">Prev</button>
        <button class="cs-btn cs-play primary" title="Play all stages">Play</button>
        <button class="cs-btn cs-next" title="Next stage ( ] or PageDown )">Next</button>
        <div class="cs-prog" title="Drag to scrub"><i></i></div>
        <span class="cs-time"></span>
      </div>`;
    host.appendChild(el);
    const q = (s) => el.querySelector(s);
    ui = {
      el, xray: q('.cs-xray'), chips: [...el.querySelectorAll('.cs-chip')], label: q('.cs-label'), text: q('.cs-text'), step: q('.cs-steptext'),
      play: q('.cs-play'), prog: q('.cs-prog'), bar: q('.cs-prog i'), time: q('.cs-time'), readout: q('.cs-readout'),
      gval: q('.g-val'), needle: q('.g-needle'), gbar: q('.g-bar'), force: q('.r-force'), elong: q('.r-elong'), uts: q('.r-uts'),
      cks: [...el.querySelectorAll('.ck')], ckv: [0, 1, 2, 3].map((k) => q(`.ck-v${k}`)),
    };
    ui.xray.checked = xray;
    ui.xray.addEventListener('change', () => { autoXray = false; setXray(ui.xray.checked); });
    q('.cs-close').addEventListener('click', () => api.close());
    q('.cs-prev').addEventListener('click', () => api.prev());
    q('.cs-next').addEventListener('click', () => api.next());
    ui.play.addEventListener('click', () => (playing && playAll ? api.pause() : api.play()));
    ui.chips.forEach((c) => c.addEventListener('click', () => api.setStage(+c.dataset.i)));
    let drag = false;
    const scrub = (e) => { const r = ui.prog.getBoundingClientRect(); api.seek(clamp01((e.clientX - r.left) / r.width)); };
    ui.prog.addEventListener('pointerdown', (e) => { drag = true; ui.prog.setPointerCapture(e.pointerId); playing = false; scrub(e); });
    ui.prog.addEventListener('pointermove', (e) => { if (drag) scrub(e); });
    ui.prog.addEventListener('pointerup', () => { drag = false; });
    // keep pointer/wheel events on the panel from reaching the 3D navigator
    for (const ev of ['pointerdown', 'wheel', 'dblclick']) el.addEventListener(ev, (e) => e.stopPropagation());
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let lastUi = '';
  function syncUI() {
    if (!ui) return;
    const P = stage + t;
    const key = `${stage}|${playing}|${playAll}`;
    if (key !== lastUi) {
      lastUi = key;
      ui.chips.forEach((c, i) => { c.classList.toggle('on', i === stage); c.classList.toggle('done', i < stage); });
      ui.label.textContent = `Stage ${stage + 1} · ${STAGES[stage].title}`;
      ui.text.textContent = STAGES[stage].caption;
      ui.play.textContent = playing && playAll ? 'Pause' : 'Play';
      ui.play.classList.toggle('on', playing && playAll);
      ui.readout.hidden = stage !== 3;
      ui.el.classList.toggle('wide', stage === 3);
    }
    ui.step.textContent = subStep;
    ui.bar.style.width = `${(t * 100).toFixed(1)}%`;
    ui.time.textContent = `${stage + 1}/5 · ${Math.round(t * 100)}%`;
    if (stage === 3) {
      const tau = tension, bar = Math.round(tau * 412);
      const ang = -90 + tau * 0.824 * 180; // 412 of 500 bar full scale
      ui.needle.setAttribute('transform', `rotate(${ang.toFixed(1)} 60 66)`);
      ui.gval.style.strokeDasharray = `${(tau * 82.4).toFixed(1)} 100`;
      ui.gbar.textContent = bar;
      ui.force.textContent = `${Math.round(tau * 2343)} kN`;
      ui.elong.textContent = `${Math.round(tau * 7.15 * L)} mm`;
      ui.uts.textContent = `${(tau * 74.6).toFixed(1)}%`;
      const defl = (L * 1000) / 800;
      const vals = ['74.6% PASS', `${(defl * 0.18).toFixed(1)} / ${defl.toFixed(1)} mm`, '100% PASS', 'PASS'];
      ui.cks.forEach((c, k) => { const ok = checkK > (k + 1) / 5; c.classList.toggle('ok', ok); c.classList.toggle('run', !ok && checkK > k / 5); ui.ckv[k].textContent = ok ? vals[k] : checkK > k / 5 ? 'checking' : '—'; });
    }
  }

  // ------------------------------------------------------------------ playback
  let stage = 0, t = 0, playing = false, playAll = false, hold = 0, isOpen = false;
  function applyStage(s, tt) {
    stage = Math.max(0, Math.min(4, s | 0)); t = clamp01(tt);
    applyState(stage + t);
    updateTraffic(stage + t);
    subStep = subStepText(stage, t);
    syncUI();
  }
  function onKey(e) {
    if (!isOpen) return;
    const tag = (e.target && e.target.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag) && e.target.type !== 'checkbox') return;
    if (e.code === 'BracketRight' || e.code === 'PageDown') { api.next(); e.preventDefault(); }
    else if (e.code === 'BracketLeft' || e.code === 'PageUp') { api.prev(); e.preventDefault(); }
    else if (e.code === 'KeyX' && !e.ctrlKey && !e.metaKey) { autoXray = false; setXray(!xray); }
    else if (e.code === 'Escape') { api.close(); }
  }

  const api = {
    get isOpen() { return isOpen; },
    get stage() { return stage; },
    get t() { return t; },
    get group() { return root; },
    stages: STAGES.map((s) => s.chip),
    open() {
      if (isOpen) return;
      isOpen = true;
      scene.add(root);
      hideReal(true);
      if (!ui) buildUI();
      ui.el.hidden = false;
      window.addEventListener('keydown', onKey, true);
      controls.addEventListener?.('start', cancelTween);
      applyStage(0, 0);
      frame(0);
      playing = true; playAll = true; hold = 0;
      try { if (new URLSearchParams(location.hash.slice(1)).get('xray') === '1') setXray(true); } catch { /* no hash */ }
      syncUI();
    },
    close() {
      if (!isOpen) return;
      isOpen = false; playing = false; camTween = null;
      if (xray) setXray(false);
      scene.remove(root);
      hideReal(false);
      if (ui) ui.el.hidden = true;
      window.removeEventListener('keydown', onKey, true);
      controls.removeEventListener?.('start', cancelTween);
      onExit();
    },
    setStage(i, o = {}) {
      const s = Math.max(0, Math.min(4, i | 0));
      if (s === 3 && !xray) { autoXray = true; setXray(true); }
      else if (s !== 3 && autoXray) { autoXray = false; setXray(false); }
      applyStage(s, o.t ?? 0);
      if (!o.keepPlay) playing = o.play ?? true;
      hold = 0;
      frame(s, !!o.instant);
      lastUi = ''; syncUI();
    },
    next() { if (stage < 4) api.setStage(stage + 1, { keepPlay: playAll }); else api.seek(1); },
    prev() { if (t > 0.15 && !playing) api.setStage(stage, { keepPlay: true }); else api.setStage(Math.max(0, stage - 1), { keepPlay: playAll }); },
    play() {
      if (stage === 4 && t >= 1) api.setStage(0);
      playing = true; playAll = true; hold = 0; lastUi = ''; syncUI();
    },
    pause() { playing = false; playAll = false; lastUi = ''; syncUI(); },
    seek(t01) { applyStage(stage, t01); },
    applyStage,
    setXray(on) { autoXray = false; setXray(on); },
    get xray() { return xray; },
    update(dt) {
      if (!isOpen) return;
      dt = Math.min(0.1, Math.max(0, dt || 0));
      clock += dt;
      if (playing) {
        if (t < 1) t = Math.min(1, t + dt / STAGE_SEC);
        else if (playAll && stage < 4) { hold += dt; if (hold > HOLD_SEC) { api.setStage(stage + 1, { keepPlay: true }); } }
        else if (!playAll || stage === 4) { playing = playAll && stage < 4; if (stage === 4) playAll = false; lastUi = ''; }
        applyState(stage + t);
        subStep = subStepText(stage, t);
      }
      // blinking work-zone lamps
      M.beacon.emissiveIntensity = (clock * 1.6) % 1 < 0.5 ? 1.6 : 0.15;
      if (camTween) {
        camTween.k = Math.min(1, camTween.k + dt / 1.6);
        const e = sm(camTween.k);
        controls.target.lerpVectors(camTween.ft, camTween.tt, e);
        camera.position.lerpVectors(camTween.fp, camTween.tp, e);
        if (camTween.k >= 1) camTween = null;
      }
      updateTraffic(stage + t);
      syncUI();
    },
    dispose() {
      api.close();
      ui?.el.remove(); ui = null;
      root.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
      for (const x of owned) x.dispose?.();
      owned.length = 0;
    },
  };
  applyState(0);
  return api;
}

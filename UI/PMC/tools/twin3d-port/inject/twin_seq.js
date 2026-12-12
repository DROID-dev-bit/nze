// ------------------------------------------------------------------ website: construction sequence (#seq)
// The proposed structure is built component by component (foundations and piers, pier caps, girders and deck,
// barriers, finishing) while the camera makes two circles round the rotary: a high bird's-eye circle, then a low
// circle among the piers, and ends looking straight down. Unbuilt parts show as a light ghost of the design.
const SEQ = { on: false, t: 0, play: true, user: false };
const SEQ_STAGES = [
  ['piers', 'Foundations and piers', 'Piles are bored and concreted, pile caps tie them together, and the piers rise from them.', 16],
  ['caps', 'Pier caps', 'A pier cap is cast on top of each pier to carry the bearings for the girders.', 10],
  ['deck', 'Girders and deck slab', 'Precast I-girders are lifted onto the bearings and the deck slab is cast over them.', 18],
  ['barriers', 'Crash barriers and median', 'Concrete crash barriers go along both edges and the median separates the two directions.', 9],
  ['finishing', 'Surfacing, markings and lights', 'The wearing coat, lane markings and street lights complete the road.', 9],
];
const SEQ_INTRO = 4, SEQ_OUTRO = 8, SEQ_T = SEQ_INTRO + SEQ_STAGES.reduce((a, s) => a + s[3], 0) + SEQ_OUTRO;
let SEQ_C = null;
// centre of the elevated rotary ring (UTM 43N E 786000.31, N 1439083.31; piers PR-1..PR-4 stand about 40 m from it)
function rotaryCentre() { const o = (D.meta && (D.meta.utmOrigin || D.meta.origin)) || [785640, 1438360]; return new THREE.Vector3(786000.31 - o[0], 0, -(1439083.31 - o[1])); }
const seqEase = x => x * x * (3 - 2 * x);
function seqUi() {
  if (document.getElementById('seqbar')) return;
  const st = document.createElement('style');
  st.textContent = `body.seq #modes,body.seq #help,body.seq #side,body.seq #mini,body.seq #infobox,body.seq #embchip,body.seq #embnav,body.seq #build,body.seq #legend,body.seq #joy,body.seq #wxchip,body.seq #card,body.seq #zoomctl{display:none!important}
  #seqbar{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);width:min(640px,calc(100vw - 24px));z-index:30;background:rgba(14,18,24,.86);color:#eef2f6;border-radius:12px;padding:12px 16px 12px;font:13px/1.45 Inter,system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.28)}
  #seqbar .h{display:flex;justify-content:space-between;gap:10px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#9aa6b2}
  #seqbar .t{font-size:17px;font-weight:650;margin-top:2px}#seqbar .d{color:#c9d1da;margin-top:2px;min-height:19px}
  #seqbar .pb{height:5px;background:rgba(255,255,255,.16);border-radius:4px;margin:10px 0 8px;overflow:hidden;position:relative}#seqbar .pb i{position:absolute;left:0;top:0;bottom:0;background:#ffd400;border-radius:4px}
  #seqbar .steps{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;margin-bottom:8px}#seqbar .steps span{height:3px;border-radius:2px;background:rgba(255,255,255,.18)}#seqbar .steps span.on{background:#ffd400}#seqbar .steps span.done{background:#b39500}
  #seqbar .b{display:flex;gap:8px;align-items:center}#seqbar button{font:inherit;font-weight:600;border:0;border-radius:7px;padding:5px 12px;cursor:pointer;background:#ffd400;color:#111}#seqbar button.g{background:rgba(255,255,255,.12)}
  #seqbar small{color:#9aa6b2;margin-left:auto;font-size:11px}`;
  document.head.appendChild(st);
  const b = document.createElement('div'); b.id = 'seqbar';
  b.innerHTML = `<div class="h"><span>Construction sequence</span><span id="seqstep"></span></div><div class="t" id="seqtitle"></div><div class="d" id="seqdesc"></div>
    <div class="pb"><i id="seqpb"></i></div><div class="steps" id="seqsteps">${SEQ_STAGES.map(() => '<span></span>').join('')}</div>
    <div class="b"><button id="seqplay">Pause</button><button class="g" id="seqre">Replay</button><small id="seqhint">Drag to look around at any time</small></div>`;
  document.body.appendChild(b);
  $('seqplay').onclick = () => { if (SEQ.t >= SEQ_T) { seqStart(); SEQ.t = 0; return; } SEQ.play = !SEQ.play; $('seqplay').textContent = SEQ.play ? 'Pause' : 'Play'; };
  $('seqre').onclick = () => { seqStart(); SEQ.t = 0; };
  controls.addEventListener('start', () => { if (SEQ.on) { SEQ.user = true; $('seqhint').textContent = 'Replay to follow the camera again'; } });
}
function seqStart() {
  SEQ_C = rotaryCentre();
  SEQ.on = true; SEQ.t = +(new URLSearchParams(location.hash.slice(1)).get('seqt') || 0); SEQ.play = true; SEQ.user = false;
  document.body.classList.add('seq'); if (mode !== 'orbit') setMode('orbit'); orbitAnim = null;
  $('tStatus').checked = true; U.uSt.value = 1; U.uDirP.value = 1; $('tStMode').checked = false; U.uStMode.value = 0;
  for (const [k] of COMPS) { PR.target[k] = 0; PROGU[k].value = 0; }
  seqUi(); $('seqplay').textContent = 'Pause'; $('seqhint').textContent = 'Drag to look around at any time';
}
function seqCam(t) {
  const c = SEQ_C, T1 = 35, T2 = SEQ_T - SEQ_OUTRO - 2;
  // circle 1: high bird's-eye round the rotary; circle 2: from the open island inside the ring, at road level, turning
  // to look out at every ring pier and the underside of the deck; outro: straight down (the 2D view)
  const blend = seqEase(Math.min(1, Math.max(0, (t - (T1 - 3)) / 6)));
  const th = 0.6 + (t < T1 ? (t / T1) * Math.PI * 2 : Math.PI * 2 + ((t - T1) / (T2 - T1)) * Math.PI * 2);
  const ux = Math.cos(th), uz = Math.sin(th);
  const pr = 300 + (14 - 300) * blend, ph = 230 + (4 - 230) * blend, tr = 70 * blend, ty = 8 * blend;
  let px = c.x + pr * ux, py = ph, pz = c.z + pr * uz, tx = c.x + tr * ux, tyy = ty, tz = c.z + tr * uz;
  if (t > T2) { const k = seqEase(Math.min(1, (t - T2) / (SEQ_T - T2))); px += (c.x - px) * k; pz += (c.z + 1 - pz) * k; py += (520 - py) * k; tx += (c.x - tx) * k; tz += (c.z - tz) * k; tyy += (0 - tyy) * k; }
  camera.position.set(px, py, pz); controls.target.set(tx, tyy, tz);
}
function seqTick(dt) {
  if (SEQ.play) SEQ.t = Math.min(SEQ_T, SEQ.t + dt);
  const t = SEQ.t; let acc = SEQ_INTRO, cur = -1, loc = 0;
  SEQ_STAGES.forEach(([k, , , d], i) => {
    const s = Math.max(0, Math.min(1, (t - acc) / d));
    const p = s < 0.55 ? 0.12 * (s / 0.55) : 0.12 + 0.88 * ((s - 0.55) / 0.45);   // slow round the rotary, then the arms
    PR.target[k] = p; PROGU[k].value = p;
    if (t >= acc && t < acc + d) { cur = i; loc = s; }
    acc += d;
  });
  if (t >= acc) cur = SEQ_STAGES.length;
  if (!SEQ.user) seqCam(t);
  const S = SEQ_STAGES[cur];
  $('seqstep').textContent = cur < 0 ? 'The design, before work starts' : S ? `Step ${cur + 1} of ${SEQ_STAGES.length}` : 'Complete';
  $('seqtitle').textContent = cur < 0 ? 'The site and the planned structure' : S ? S[1] : 'The finished elevated rotary';
  $('seqdesc').textContent = cur < 0 ? 'The light outline shows what will be built.' : S ? S[2] : 'An illustration of the construction order, not a record of work done.';
  $('seqpb').style.width = (t / SEQ_T * 100).toFixed(1) + '%';
  [...$('seqsteps').children].forEach((el, i) => { el.className = i < cur ? 'done' : i === cur ? 'on' : ''; });
  if (t >= SEQ_T && SEQ.play) { SEQ.play = false; $('seqplay').textContent = 'Play again'; }
}

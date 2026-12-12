
// ------------------------------------------------------------------ website
// #site=<url of /api/drawings/site-state>: today's state as recorded on the website. Each pier's foundation is drawn
//   from its piles in the latest daily drawing (finished / cannot be done); everything else from the verified schedule.
//   Nothing simulated is shown: the timeline, demo / live switch and the simulated dates are hidden.
// #demo: the build-up played as an illustration of the order of work (no dates), for "how construction is done".
const WEB = new URLSearchParams(location.hash.slice(1));
const SITE = WEB.get('site'), DEMO = WEB.has('demo');
let SITE_S = null;
const pierKey = (n) => String(n || '').toUpperCase().replace(/^([A-Z]+)-?(\d+)$/, '$1-$2');
function siteRows(c, s) {
  const ev = s.evidence?.piles;
  if (c.type === 'foundation') {
    const d = SITE_S?.drawingDate ? fmtDate(SITE_S.drawingDate) : '—';
    return ev
      ? `<dt>Piles (drawing ${d})</dt><dd>${ev.finished} finished of ${ev.total}${ev.blocked ? ` · <b style="color:var(--bad)">${ev.blocked} cannot be done</b>` : ''}${ev.darkGreen ? ` · ${ev.darkGreen} filled dark green (tree colour, not pile progress)` : ''}</dd>
         <dt>Shown as</dt><dd>${Math.round(s.progress)}% (share of piles finished; complete once the pile cap is recorded)</dd>`
      : `<dt>Piles (drawing ${d})</dt><dd><span class="muted">This pier is not in the drawing</span></dd>`;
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
  const p = S.piles, d = S.drawingDate ? fmtDate(S.drawingDate) : null;
  const missing = Object.keys(piers).filter((k) => !shown.has(k) && piers[k].total);
  setBadge(d ? 'live' : 'wait', d ? `Recorded progress · drawing of ${d}` : 'Recorded progress · no drawing uploaded yet');
  note.innerHTML = d
    ? `<b>Today</b> · piles from the drawing of ${d}: <b>${p.finished}</b> finished, <b>${p.blocked}</b> cannot be done (red rings), ${p.noStatus + p.darkGreen} not started. `
      + `Each pier's foundation grows with its share of finished piles. Piers, caps and spans: as recorded on the website.`
      + (missing.length ? ` <span style="opacity:.75">${missing.length} drawing piers are not in this 3D model (${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '…' : ''}).</span>` : '')
    : 'No daily drawing has been uploaded yet: every part shows as planned (ghost).';
}

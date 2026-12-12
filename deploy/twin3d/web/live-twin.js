// Live construction twin for the 3D viewer (twin/index.html?p=<project>).
// Every construction component derived from the drawing (foundation, pier, cap, span, approach, deck slab,
// road section) is shown in its own status colour, updated in real time over the project websocket.
// Loaded by the viewer with import('/twin3d/web/live-twin.js').then(m => m.init(window.__twin)).

const COL = { not_started: '#9aa3ad', in_progress: '#FFC400', completed: '#2E9E4F', late: '#E53935', issue: '#8E24AA', on_hold: '#8E24AA' };
const TYPE_LABEL = { foundation: 'Foundations', pier: 'Pier columns', pier_cap: 'Pier caps', span: 'Spans', deck_slab: 'Deck slabs', approach: 'RE-wall approaches', road: 'Road sections' };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function init(T) {
  const { THREE, scene, V, TH, PID, clickMeshes, flyOrbitTo, toast, $ } = T;
  const api = (p, write) => write ? `/api/projects/${encodeURIComponent(PID)}${p}` : `/twin3d/apidata/${encodeURIComponent(PID)}${p}.json`;
  let model, state, ana;
  try {
    [model, state] = await Promise.all([fetch(api('/components')).then(r => r.ok ? r.json() : Promise.reject(r.status)),
                                        fetch(api('/state')).then(r => r.json())]);
  } catch (e) { console.warn('live twin: no component model', e); return; }
  const btn = $('livebtn'); if (btn) btn.style.display = '';
  const byId = new Map(model.components.map(c => [c.id, c]));
  const plan = (model.baseline && model.baseline.plan) || {};

  // ---------------------------------------------------------------- 3D overlay
  const G = new THREE.Group(); G.name = 'liveTwin'; G.visible = false; scene.add(G);
  const W = (c) => { const [x, z] = V(c.x * 10, c.y * 10); return [x, z]; };
  const ground = (x, z) => { try { return TH(x, z) || 0; } catch (e) { return 0; } };
  const pierH = new Map();                    // pier name (per structure) -> soffit level
  for (const c of model.components) if (c.type === 'pier') pierH.set(c.structure + '|' + c.pier, c.h);
  const sets = {};                            // type -> {mesh, list}
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), e = new THREE.Euler();
  function inst(type, geo, mat, list, place) {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((c, i) => { place(c); q.setFromEuler(e); m4.compose(p, q, s); im.setMatrixAt(i, m4); im.setColorAt(i, new THREE.Color(COL.not_started)); e.set(0, 0, 0); });
    im.instanceMatrix.needsUpdate = true; im.frustumCulled = false; im.renderOrder = 5;
    im.userData = { kind: 'live', list, type };
    G.add(im); clickMeshes.push(im); sets[type] = { mesh: im, list };
  }
  const of = t => model.components.filter(c => c.type === t);
  const matFor = (op = 0.92) => new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.05, transparent: op < 1, opacity: op, depthWrite: op >= 1 });
  inst('foundation', new THREE.CylinderGeometry(2.6, 2.6, 0.6, 20).translate(0, 0.3, 0), matFor(), of('foundation'), c => {
    const [x, z] = W(c); p.set(x, ground(x, z) + 0.05, z); s.set(1, 1, 1); });
  inst('pier', new THREE.CylinderGeometry(1.15, 1.15, 1, 16).translate(0, 0.5, 0), matFor(0.85), of('pier'), c => {
    const [x, z] = W(c); const g = ground(x, z); p.set(x, g + 0.6, z); s.set(1, Math.max(0.5, (c.h || 8) - 1.7 - g - 0.6), 1); });
  inst('pier_cap', new THREE.CylinderGeometry(2.4, 2.4, 1.6, 20).translate(0, 0.8, 0), matFor(0.85), of('pier_cap'), c => {
    const [x, z] = W(c); p.set(x, (c.h || 8) - 1.7, z); s.set(1, 1, 1); });
  inst('span', new THREE.BoxGeometry(1, 0.5, 2.2), matFor(0.95), of('span'), c => {
    const [ax, az] = V(c.ax * 10, c.ay * 10), [bx, bz] = V(c.bx * 10, c.by * 10);
    const ha = pierH.get(c.structure + '|' + c.a) ?? 8, hb = pierH.get(c.structure + '|' + c.b) ?? 8;
    const L = Math.hypot(bx - ax, bz - az);
    p.set((ax + bx) / 2, (ha + hb) / 2 + 2.3, (az + bz) / 2); s.set(Math.max(1, L - 2.5), 1, 1); e.set(0, -Math.atan2(bz - az, bx - ax), 0); });
  const pin = new THREE.ConeGeometry(2.2, 6, 4).rotateX(Math.PI).translate(0, 3, 0);
  for (const t of ['approach', 'deck_slab', 'road'])
    inst(t, pin.clone(), matFor(), of(t), c => { const [x, z] = W(c); const g = ground(x, z); p.set(x, (t === 'deck_slab' ? Math.max(g + 8, 10) : g) + 1.5, z); s.set(1, 1, 1); });

  const today = () => state.as_of || new Date().toISOString().slice(0, 10);
  function statusOf(c) {
    const r = state.components[c.id];
    const pg = r ? r.progress : 0, st = r ? r.status : 'not_started';
    const pf = plan[c.id] && plan[c.id][1];
    if (st !== 'completed' && pf && pf < today()) return 'late';
    return st || 'not_started';
  }
  const tmpC = new THREE.Color();
  function paint() {
    for (const { mesh, list } of Object.values(sets)) {
      list.forEach((c, i) => mesh.setColorAt(i, tmpC.set(COL[statusOf(c)] || COL.not_started)));
      mesh.instanceColor.needsUpdate = true;
    }
  }
  paint();

  // ---------------------------------------------------------------- panel
  const css = document.createElement('style');
  css.textContent = `#livep{position:fixed;right:262px;top:14px;width:340px;max-height:calc(100vh - 120px);overflow:auto;display:none;z-index:30;font-size:12.5px;padding:12px 14px}
  @media (max-width:900px){#livep{right:8px;left:8px;width:auto;top:8px;max-height:55vh}}
  #livep h4{margin:0 0 6px} #livep .k{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:6px 0}
  #livep .k div{background:rgba(127,127,127,.12);border-radius:6px;padding:6px} #livep .k b{display:block;font-size:16px}
  #livep .bar{height:7px;background:rgba(127,127,127,.25);border-radius:4px;overflow:hidden;margin:2px 0 6px} #livep .bar i{display:block;height:100%;background:#2E9E4F}
  #livep .lg{display:flex;flex-wrap:wrap;gap:8px;margin:4px 0} #livep .lg span{display:inline-flex;align-items:center;gap:4px} #livep .lg i{width:10px;height:10px;border-radius:2px;display:inline-block}
  #livep .late{cursor:pointer;padding:3px 0;border-bottom:1px solid rgba(127,127,127,.2)} #livep .late:hover{text-decoration:underline}
  #livep .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#9aa3ad;margin-right:4px} #livep .dot.on{background:#2E9E4F}
  #livec{position:fixed;left:16px;bottom:90px;width:320px;display:none;z-index:31;font-size:12.5px;padding:12px 14px}
  #livep .x,#livec .x{float:right;cursor:pointer;opacity:.7}
  #livec input[type=range]{width:100%}`;
  document.head.appendChild(css);
  const P = document.createElement('div'); P.id = 'livep'; P.className = 'panel'; document.body.appendChild(P);
  const Cd = document.createElement('div'); Cd.id = 'livec'; Cd.className = 'panel'; document.body.appendChild(Cd);
  let wsOn = false;

  function curve(svgW, svgH) {
    const pc = ana.plannedCurve || [], ac = ana.actualCurve || [];
    if (pc.length < 2) return '';
    const t0 = Date.parse(pc[0][0]), t1 = Date.parse(pc[pc.length - 1][0]);
    const X = d => 30 + (Date.parse(d) - t0) / Math.max(1, t1 - t0) * (svgW - 40), Y = v => svgH - 18 - v / 100 * (svgH - 28);
    const path = a => a.map((r, i) => `${i ? 'L' : 'M'}${X(r[0]).toFixed(1)},${Y(r[1]).toFixed(1)}`).join('');
    const now = X(ana.asOf);
    return `<svg width="${svgW}" height="${svgH}" style="display:block">
      <line x1="30" y1="${Y(0)}" x2="${svgW - 10}" y2="${Y(0)}" stroke="currentColor" stroke-opacity=".3"/>
      <line x1="30" y1="${Y(100)}" x2="30" y2="${Y(0)}" stroke="currentColor" stroke-opacity=".3"/>
      <text x="2" y="${Y(100) + 4}" font-size="9" fill="currentColor">100%</text><text x="10" y="${Y(0)}" font-size="9" fill="currentColor">0</text>
      <path d="${path(pc)}" fill="none" stroke="#7aa6d6" stroke-width="2" stroke-dasharray="4 3"/>
      ${ac.length ? `<path d="${path(ac)}" fill="none" stroke="#2E9E4F" stroke-width="2.4"/>` : ''}
      ${now >= 30 && now <= svgW ? `<line x1="${now}" y1="${Y(100)}" x2="${now}" y2="${Y(0)}" stroke="#E53935" stroke-opacity=".7"/>` : ''}
      <text x="${svgW - 120}" y="12" font-size="9" fill="#7aa6d6">- - planned</text><text x="${svgW - 60}" y="12" font-size="9" fill="#2E9E4F">— actual</text></svg>`;
  }
  async function loadAna() { try { ana = await fetch(api('/analytics')).then(r => r.json()); } catch (e) { ana = null; } }
  function render() {
    if (!ana) { P.innerHTML = '<h4>Live construction twin</h4><div class="note">Analytics unavailable.</div>'; return; }
    const cnt = {}; for (const c of model.components) { const s_ = statusOf(c); cnt[s_] = (cnt[s_] || 0) + 1; }
    const f = v => v == null ? '—' : v;
    const sv = ana.scheduleVarianceDays;
    P.innerHTML = `<span class="x" id="livex">✕</span><h4>Live construction twin</h4>
      <div class="note"><span class="dot ${wsOn ? 'on' : ''}"></span>${wsOn ? 'Live feed connected' : 'Live feed offline'} · as of ${esc(f(ana.asOf))} · ${ana.components} components</div>
      <div class="k"><div>Actual<b>${ana.overall.toFixed(1)}%</b></div><div>Planned<b>${ana.planned.toFixed(1)}%</b></div><div>SPI<b>${ana.spi ? ana.spi.toFixed(2) : '—'}</b></div>
        <div>Schedule<b style="color:${sv == null ? '' : sv < 0 ? '#E53935' : '#2E9E4F'}">${sv == null ? '—' : (sv < 0 ? sv + ' d' : '+' + sv + ' d')}</b></div>
        <div>Forecast end<b style="font-size:12px">${esc(f(ana.forecastFinish))}</b></div><div>Planned end<b style="font-size:12px">${esc(ana.plannedFinish)}</b></div></div>
      <div class="lg">${['completed', 'in_progress', 'not_started', 'late', 'issue'].map(k => `<span><i style="background:${COL[k]}"></i>${k.replace('_', ' ')} ${cnt[k] || 0}</span>`).join('')}</div>
      <div style="margin:6px 0 2px"><b>Planned vs actual (S-curve)</b></div>${curve(316, 120)}
      <div style="margin:8px 0 2px"><b>By work type</b></div>
      ${ana.byType.map(t => `<div>${esc(TYPE_LABEL[t.type] || t.label)} <span style="float:right">${t.done}/${t.n} · ${t.pct}%</span><div class="bar"><i style="width:${t.pct}%"></i></div></div>`).join('')}
      <div style="margin:8px 0 2px"><b>By structure</b></div>
      ${ana.byStructure.map(t => `<div>${esc(t.structure)} <span style="float:right">${t.done}/${t.n} · ${t.pct}%</span><div class="bar"><i style="width:${t.pct}%"></i></div></div>`).join('')}
      <div style="margin:8px 0 2px"><b>Behind plan (${ana.lateCount})</b></div>
      ${ana.late.slice(0, 15).map(l => `<div class="late" data-id="${esc(l.id)}">${esc(l.name)} — ${l.progress}% · ${l.daysLate} d late</div>`).join('') || '<div class="note">Nothing behind plan.</div>'}
      ${ana.completedPerWeek.length ? `<div style="margin:8px 0 2px"><b>Completed per week</b></div><div style="display:flex;align-items:flex-end;gap:2px;height:46px">${(() => { const mx = Math.max(...ana.completedPerWeek.map(w => w[1])); return ana.completedPerWeek.map(w => `<i title="${w[0]}: ${w[1]}" style="flex:1;background:#2E9E4F;height:${Math.max(2, w[1] / mx * 44)}px"></i>`).join(''); })()}</div>` : ''}
      ${ana.cv && ana.cv.readings ? `<div class="note" style="margin-top:6px">Camera/CV readings: ${ana.cv.readings} · mean confidence ${ana.cv.meanConfidence}</div>` : ''}
      <div class="note" style="margin-top:8px">Click any coloured element in 3D to see or update it. Feed: POST ${esc(api('/ingest/cv'))}</div>`;
    $('livex').onclick = () => toggle(false);
    P.querySelectorAll('.late').forEach(el => el.onclick = () => focus(byId.get(el.dataset.id)));
  }
  function focus(c) {
    if (!c) return; const [x, z] = W(c); flyOrbitTo(new THREE.Vector3(x, (c.h || ground(x, z)) , z), 120); card(c);
  }
  function card(c) {
    const r = state.components[c.id] || {}, pl = plan[c.id] || [];
    const st = statusOf(c);
    Cd.innerHTML = `<span class="x" id="livecx">✕</span><h4 style="margin:0 0 4px">${esc(c.name)}</h4>
      <div class="note">${esc(c.id)} · ${esc(TYPE_LABEL[c.type] || c.type)} · structure ${esc(c.structure)}${c.drawn === false ? ' · position not drawn (auto-placed)' : ''}</div>
      <div style="margin:6px 0"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${COL[st]}"></span> <b>${esc(st.replace('_', ' '))}</b> · ${r.progress ?? 0}%
        ${r.source ? ` · from ${esc(r.source)}${r.confidence != null ? ' (conf. ' + r.confidence + ')' : ''}` : ''}${r.updated ? ' · ' + esc(r.updated) : ''}</div>
      <div class="note">Planned ${esc(pl[0] || '—')} → ${esc(pl[1] || '—')}</div>
      <label style="display:block;margin-top:6px">Progress <b id="lcv">${r.progress ?? 0}</b>%<input type="range" id="lcr" min="0" max="100" step="5" value="${r.progress ?? 0}"></label>
      <label>Status <select id="lcs">${['auto', 'issue', 'on_hold'].map(o => `<option value="${o}">${o}</option>`).join('')}</select></label>
      <label style="display:block">Date <input type="date" id="lcd" value="${new Date().toISOString().slice(0, 10)}"></label>
      <div class="acts" style="margin-top:6px"><button class="btn pri" id="lcsave">Save</button></div>`;
    Cd.style.display = 'block';
    $('livecx').onclick = () => Cd.style.display = 'none';
    $('lcr').oninput = ev => $('lcv').textContent = ev.target.value;
    $('lcsave').onclick = async () => {
      const v = { progress: +$('lcr').value }; const s_ = $('lcs').value; if (s_ !== 'auto') v.status = s_;
      const res = await fetch(api('/state', 1), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'site-engineer', as_of: $('lcd').value, components: { [c.id]: v } }) });
      if (!res.ok) { toast('Update rejected: ' + (await res.text()).slice(0, 120)); return; }
      toast('Saved'); if (!wsOn) await refresh(); card(c);
    };
  }
  async function refresh() {
    state = await fetch(api('/state')).then(r => r.json()); paint(); await loadAna(); if (P.style.display === 'block') render();
  }
  function toggle(on) {
    on = on ?? !G.visible; G.visible = on; P.style.display = on ? 'block' : 'none'; if (!on) Cd.style.display = 'none';
    if (btn) btn.classList.toggle('on', on);
    if (on) { loadAna().then(render); }
  }
  const EMB = document.body.classList.contains('embed') && parent !== window;
  // project.json options.liveUrl: Live opens that progress page full-screen over the twin (e.g. the Salem Jn /
  // Baiyyappanahalli construction-progress monitor at /salem-progress/). Not inside an embedding page.
  let liveUrl = null;
  if (!EMB) {
    try {
      const pj = await fetch(`/twin3d/projects/${encodeURIComponent(PID)}/project.json`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null);
      const u = pj && pj.options && pj.options.liveUrl;
      if (typeof u === 'string' && /^(\/[^/]|https:\/\/)/.test(u)) liveUrl = u;
    } catch (e) { /* no project.json: built-in live twin */ }
  }
  let LP = null;
  function livePage(on) {
    if (!LP) {
      LP = document.createElement('div'); LP.id = 'livepage';
      LP.style.cssText = 'position:fixed;inset:0;z-index:9000;display:none;flex-direction:column;background:#11141a';
      LP.innerHTML = `<div style="display:flex;align-items:center;gap:10px;padding:7px 12px;background:#11141a;color:#fff;font:600 13px system-ui,sans-serif">
          <span style="width:9px;height:9px;border-radius:50%;background:#FFC400;box-shadow:0 0 0 4px rgba(255,196,0,.25)"></span>
          <span>Live construction progress</span><span style="flex:1"></span>
          <a id="livepageNew" target="_blank" rel="noopener" style="color:#FFC400;text-decoration:none;font-weight:600">Open in new tab ↗</a>
          <button id="livepageX" style="margin-left:8px;background:#FFC400;color:#111;border:0;border-radius:6px;padding:6px 12px;font:700 13px system-ui,sans-serif;cursor:pointer">✕ Back to 3D twin</button></div>
        <iframe title="Live construction progress" allow="fullscreen" style="flex:1;border:0;width:100%;background:#fff"></iframe>`;
      document.body.appendChild(LP);
      LP.querySelector('#livepageNew').href = liveUrl;
      LP.querySelector('#livepageX').onclick = () => livePage(false);
    }
    on = on ?? LP.style.display === 'none';
    const fr = LP.querySelector('iframe');
    if (on && !fr.getAttribute('src')) fr.src = liveUrl;   // loaded once, kept while the twin is open
    LP.style.display = on ? 'flex' : 'none';
    window.__twinPaused = on;                              // only one 3D view renders at a time
    if (btn) btn.classList.toggle('on', on);
  }
  if (btn) btn.onclick = () => (liveUrl ? livePage() : toggle());
  addEventListener('keydown', ev => {
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (liveUrl && LP && LP.style.display !== 'none' && ev.key === 'Escape') { livePage(false); return; }
    if (ev.key === 'l' || ev.key === 'L') liveUrl ? livePage() : toggle();
  });
  window.__live = { pick: hit => { const set = hit.object.userData; const c = set.list && set.list[hit.instanceId]; if (!c) return;
    if (EMB) { try { parent.postMessage({ type: 'twin:pick', id: c.id }, location.origin); } catch (e) {} } else card(c); }, toggle, refresh, model };
  // work-progress page (embedded): the page drives the markers - component states of the report shown on its timeline
  if (EMB) {
    const st = document.createElement('style'); st.textContent = '#livep,#livec{display:none!important}'; document.head.appendChild(st);
    addEventListener('message', ev => {
      if (ev.origin !== location.origin || !ev.data) return; const m = ev.data;
      if (m.type === 'twin:liveState') {
        state = { as_of: m.as_of, components: {} };
        for (const [k, v] of Object.entries(m.components || {})) state.components[k] = { progress: v.progress, status: v.status === 'late' ? (v.progress >= 100 ? 'completed' : v.progress > 0 ? 'in_progress' : 'not_started') : v.status };
        paint(); if (m.show !== undefined) G.visible = !!m.show;
      }
      if (m.type === 'twin:liveShow') G.visible = !!m.show;
    });
    // CONSTRUCTION EQUIPMENT at every component in progress (the work_progress site activity: piling rigs at
    // foundations, crawler cranes + rebar cages + scaffold at piers, staging under caps, launching gantries with
    // segment trailers on spans, excavator + roller on RE-wall approaches, rollers + barricades on road sections)
    const gAt = (x, y) => ground(x, -y);                      // component plan (east, north) -> twin ground level
    const piersOf = new Map();
    for (const c of model.components) if (c.type === 'pier') { if (!piersOf.has(c.structure)) piersOf.set(c.structure, []); piersOf.get(c.structure).push(c); }
    for (const L of piersOf.values()) L.sort((a, b) => (a.order || 0) - (b.order || 0));
    const pierByName = new Map(model.components.filter(c => c.type === 'pier').map(c => [c.structure + '|' + c.pier, c]));
    const yawAt = c => {                                      // alignment direction at a pier (from its neighbours)
      const L = piersOf.get(c.structure) || []; const i = L.findIndex(p => p.pier === c.pier);
      const a = L[Math.max(0, i - 1)], b = L[Math.min(L.length - 1, i + 1)];
      return a && b && a !== b ? Math.atan2(b.y - a.y, b.x - a.x) : 0;
    };
    const nearestPier = c => { let best = null, bd = 1e18; for (const L of piersOf.values()) for (const p of L) { const d = (p.x - c.x) ** 2 + (p.y - c.y) ** 2; if (d < bd) { bd = d; best = p; } } return best; };
    const roads = model.components.filter(c => c.type === 'road').sort((a, b) => (a.order || 0) - (b.order || 0));
    const EQ = [];
    for (const c of model.components) {
      if (c.x == null) continue;
      const g0 = gAt(c.x, c.y), top = (c.h || 8) - 1.7 - g0;
      let geom = null, type = c.type;
      if (c.type === 'foundation') geom = { kind: 'box', c: [c.x, c.y], a: yawAt(c), size: [6.5, 6.5], z0: -1.8, z1: 0.03 };
      else if (c.type === 'pier') geom = { kind: 'cyl', c: [c.x, c.y], a: yawAt(c), r: 1.15, z0: 0, z1: Math.max(1, top) };
      else if (c.type === 'pier_cap') geom = { kind: 'box', c: [c.x, c.y], a: yawAt(c), size: [2.2, 9.6], z0: Math.max(0.5, top), z1: Math.max(0.5, top) + 1.6 };
      else if (c.type === 'span' && c.ax != null) {
        const pa = pierByName.get(c.structure + '|' + c.a), pb = pierByName.get(c.structure + '|' + c.b);
        const za = (pa ? pa.h : 8.5) - gAt(c.ax, c.ay), zb = (pb ? pb.h : 8.5) - gAt(c.bx, c.by);
        geom = { kind: 'deck', path: [[c.ax, c.ay, za], [c.bx, c.by, zb]], width: 10, depth: 1.8 };
      } else if (c.type === 'approach') {
        const p = nearestPier(c); let dx = 1, dy = 0; if (p) { dx = c.x - p.x; dy = c.y - p.y; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l; }
        geom = { kind: 'ramp', path: [[c.x - dx * 20, c.y - dy * 20, 3], [c.x + dx * 20, c.y + dy * 20, 0.3]], width: 8 };
      } else if (c.type === 'deck_slab') {
        const r = Math.min(40, Math.sqrt(c.area || 900) / 2);
        geom = { poly: [[c.x - r, c.y - r], [c.x + r, c.y - r], [c.x + r, c.y + r], [c.x - r, c.y + r]] };
      } else if (c.type === 'road') {
        const i = roads.indexOf(c), n = roads[i + 1] || roads[i - 1]; if (!n) continue;
        let dx = n.x - c.x, dy = n.y - c.y; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        const L = Math.min(45, l * 0.45), px = -dy * 5, py = dx * 5;
        const a = [c.x - dx * L, c.y - dy * L], b = [c.x + dx * L, c.y + dy * L];
        geom = { l: [[a[0] + px, a[1] + py], [b[0] + px, b[1] + py]], r: [[a[0] - px, a[1] - py], [b[0] - px, b[1] - py]] }; type = 'service_road';
      }
      if (geom) EQ.push({ id: c.id, type, structure: c.structure, geom });
    }
    let site = null, eqOn = true, lastStates = null;
    import('/twin3d/web/activity.js').then(({ createSiteActivity }) => {
      site = createSiteActivity({ THREE, scene, groundAt: gAt, maxSites: 160 });
      site.setVisible(eqOn); if (lastStates) site.apply(lastStates, EQ);
      let t0 = performance.now();
      (function eqLoop() { requestAnimationFrame(eqLoop); const t = performance.now(); site.update((t - t0) / 1000); t0 = t; })();
    }).catch(e => console.warn('site activity not loaded', e));
    addEventListener('message', ev => {
      if (ev.origin !== location.origin || !ev.data) return; const m = ev.data;
      if (m.type === 'twin:liveState') { lastStates = state.components; if (site) site.apply(lastStates, EQ); }
      if (m.type === 'twin:equipShow') { eqOn = !!m.show; if (site) site.setVisible(eqOn); }
      if (m.type === 'twin:hideChip') { const ch = document.getElementById('embchip'); if (ch) ch.style.setProperty('display', 'none', 'important'); }
    });
    try { parent.postMessage({ type: 'twin:liveReady' }, location.origin); } catch (e) {}   // host re-sends the current states
  }

  // ---------------------------------------------------------------- real-time feed
  let pulse = 0, timer = null;
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/projects/${encodeURIComponent(PID)}`);
    ws.onopen = () => { wsOn = true; if (P.style.display === 'block') render(); timer = setInterval(() => ws.readyState === 1 && ws.send('ping'), 25000); };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type !== 'state') return;
      for (const [k, v] of Object.entries(m.changes || {})) state.components[k] = v;
      if (m.as_of && (!state.as_of || m.as_of > state.as_of)) state.as_of = m.as_of;
      paint(); pulse = 1;
      const n = Object.keys(m.changes || {}).length;
      toast(`Live update: ${n} component${n === 1 ? '' : 's'} · overall ${m.overall}%`);
      loadAna().then(() => { if (P.style.display === 'block') render(); });
    };
    ws.onclose = () => { wsOn = false; clearInterval(timer); if (P.style.display === 'block') render(); setTimeout(connect, 4000); };
  }
  connect();
  // the overlay glows softly and flashes briefly when a live update arrives
  (function anim() {
    requestAnimationFrame(anim);
    if (!G.visible) return;
    const t = performance.now() / 600;
    for (const { mesh } of Object.values(sets)) mesh.material.emissive && mesh.material.emissive.setRGB(0.12 * (0.5 + 0.5 * Math.sin(t)) * (1 + pulse), 0.09 * (0.5 + 0.5 * Math.sin(t)) * (1 + pulse), 0);
    pulse *= 0.97;
  })();
  if (/[#&]live\b/.test(location.hash)) toggle(true);
}

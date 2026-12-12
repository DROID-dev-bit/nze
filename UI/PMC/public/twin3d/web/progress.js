// Work progress page (Corridor Twin Studio) - the work_progress construction-progress monitor, driven by each
// project's own component model (/api/projects/<id>/components: foundations, piers, caps, spans, approaches,
// road sections, each with its planned start/finish) and showing the project's OWN 3D twin (embedded viewer).
//   Demo  = timeline simulation of the planned programme (15-day / 1-month reports, actual = plan +/- realistic slips)
//   Live  = the real site / camera-CV state (/state + websocket), as of the last report
// The twin builds up with the timeline (piers, caps, deck, barriers, finishing: built = solid, planned = ghost) and
// every component carries a status marker (not started / in progress / completed / late).

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DAY = 86400000;
const iso = t => new Date(t).toISOString().slice(0, 10);
const fmt = t => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const COL = { not_started: '#9aa3ad', in_progress: '#FFC400', completed: '#2E9E4F', late: '#E53935' };
const ST_LABEL = { completed: 'Completed', in_progress: 'In progress', not_started: 'Not started', late: 'Behind plan' };
const TYPE_LABEL = { foundation: 'Foundations', pier: 'Pier columns', pier_cap: 'Pier caps', span: 'Spans (girders + slab)', deck_slab: 'Deck slabs', approach: 'RE-wall approaches', road: 'At-grade roads' };
const TYPE_SHORT = { foundation: 'Foundations', pier: 'Piers', pier_cap: 'Pier caps', span: 'Spans', deck_slab: 'Deck slabs', approach: 'RE-walls', road: 'Roads' };

const params = new URLSearchParams(location.search);
let PID = params.get('p');
let M = null, PLAN = {}, comps = [], byId = new Map();
let mode = 'simulation', interval = '15d', dates = [], idx = 0, playT = null;
let live = { as_of: null, components: {} }, ana = null, ws = null, wsOn = false;
let ready = false, curSnap = null, selected = null;
let SHIFT = 0;                 // Demo: the programme is moved so that today falls part-way through it (dummy data, as work_progress)
let MS = [];                   // programme milestones (Demo)

// ---------------------------------------------------------------- deterministic "actual" programme (Demo mode)
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 100000) / 100000; }
function simWindow(c) {
  const p = PLAN[c.id]; if (!p) return null;
  const off = mode === 'live' ? 0 : SHIFT, ps = Date.parse(p[0]) + off, pf = Date.parse(p[1]) + off;
  const r = hash(c.id), r2 = hash(c.id + '#'), r3 = hash(c.id + '*');
  let shift = (r - 0.4) * 24;                           // most work starts within -10 / +14 days of plan
  if (r2 < 0.12) shift += 20 + r3 * 30;                 // ~12 % of items slip 3-7 weeks (late items)
  const fac = 0.9 + r3 * 0.4;                           // durations 0.9-1.3 x planned
  const aS = ps + shift * DAY, aF = aS + Math.max(DAY, (pf - ps) * fac);
  return { ps, pf, aS, aF };
}
const clamp01 = v => Math.max(0, Math.min(1, v));
function progAt(c, t, planned) {
  if (mode === 'live' && !planned) { const r = live.components[c.id]; return r ? (r.progress || 0) / 100 : 0; }
  const w = c._w || (c._w = simWindow(c)); if (!w) return 0;
  return planned ? clamp01((t - w.ps) / Math.max(DAY, w.pf - w.ps)) : clamp01((t - w.aS) / Math.max(DAY, w.aF - w.aS));
}
function statusAt(c, t) {
  if (mode === 'live') {
    const r = live.components[c.id]; const p = r ? (r.progress || 0) : 0;
    if (r && (r.status === 'issue' || r.status === 'on_hold')) return 'late';
    const w = c._w || (c._w = simWindow(c));
    if (p < 100 && w && t > w.pf) return 'late';
    return p >= 100 ? 'completed' : p > 0 ? 'in_progress' : 'not_started';
  }
  const p = progAt(c, t), w = c._w || (c._w = simWindow(c));
  if (p >= 1) return 'completed';
  if (w && t > w.pf) return 'late';
  return p > 0 ? 'in_progress' : 'not_started';
}
// barriers / finishing follow the deck of each span (crash barriers ~2 weeks after the slab, surfacing after them)
function lagged(c, t, lag, dur) {
  if (mode === 'live') { const p = progAt(c, t); return p >= 1 ? clamp01(0.5) : 0; }
  const w = c._w || (c._w = simWindow(c)); if (!w) return 0;
  return clamp01((t - (w.aF + lag * DAY)) / (dur * DAY));
}

// ---------------------------------------------------------------- snapshot at a date
function snapshot(t) {
  const S = { t, overall: 0, planned: 0, fly: 0, flyP: 0, ag: 0, agP: 0, count: { completed: 0, in_progress: 0, not_started: 0, late: 0 }, types: {}, structs: {}, comps: {}, status: {}, late: [] };
  let W = 0, Wf = 0, Wa = 0;
  const tw = {}, sw = {};
  for (const c of comps) {
    const w = c.weight || 1, p = progAt(c, t), pp = progAt(c, t, true), st = statusAt(c, t);
    S.overall += w * p; S.planned += w * pp; W += w;
    if (c.group === 'at_grade') { S.ag += w * p; S.agP += w * pp; Wa += w; } else { S.fly += w * p; S.flyP += w * pp; Wf += w; }
    S.count[st]++; S.status[c.id] = { progress: Math.round(p * 100), status: st };
    const T = S.types[c.type] || (S.types[c.type] = { n: 0, done: 0, p: 0 }); T.n++; T.p += w * p; tw[c.type] = (tw[c.type] || 0) + w; if (p >= 1) T.done++;
    const sk = c.structure || '-', U = S.structs[sk] || (S.structs[sk] = { n: 0, done: 0, p: 0, c }); U.n++; U.p += w * p; sw[sk] = (sw[sk] || 0) + w; if (p >= 1) U.done++;
    if (st === 'late') { const ww = c._w; S.late.push({ c, p, daysLate: ww ? Math.round((t - ww.pf) / DAY) : 0 }); }
  }
  S.overall = W ? S.overall / W * 100 : 0; S.planned = W ? S.planned / W * 100 : 0;
  S.fly = Wf ? S.fly / Wf * 100 : 0; S.flyP = Wf ? S.flyP / Wf * 100 : 0;
  S.ag = Wa ? S.ag / Wa * 100 : 0; S.agP = Wa ? S.agP / Wa * 100 : 0;
  for (const k in S.types) S.types[k].pct = tw[k] ? S.types[k].p / tw[k] * 100 : 0;
  for (const k in S.structs) S.structs[k].pct = sw[k] ? S.structs[k].p / sw[k] * 100 : 0;
  S.late.sort((a, b) => b.daysLate - a.daysLate);
  // the twin's construction layers (the viewer's progress model): piers, caps, deck, barriers, finishing
  const avg = (f, sel) => { let a = 0, n = 0; for (const c of comps) if (sel(c)) { a += f(c) * (c.weight || 1); n += c.weight || 1; } return n ? a / n * 100 : 0; };
  const deckT = c => c.type === 'span' || c.type === 'deck_slab' || c.type === 'approach';
  S.twin = {
    piers: avg(c => progAt(c, t), c => c.type === 'foundation' || c.type === 'pier'),
    caps: avg(c => progAt(c, t), c => c.type === 'pier_cap'),
    deck: avg(c => progAt(c, t), deckT),
    barriers: avg(c => lagged(c, t, 14, 21), deckT),
    finishing: (avg(c => lagged(c, t, 35, 30), deckT) * 0.7 + avg(c => progAt(c, t), c => c.type === 'road') * 0.3),
  };
  return S;
}

// ---------------------------------------------------------------- 3D twin (embedded viewer) messaging
const frame = $('twin-frame');
const post = m => { try { frame.contentWindow && frame.contentWindow.postMessage(m, location.origin); } catch (e) {} };
addEventListener('message', ev => {
  if (ev.origin !== location.origin || !ev.data || typeof ev.data.type !== 'string') return;
  const m = ev.data;
  if (m.type === 'twin:ready' && !ready) { ready = true; $('loading').hidden = true; overview(); pushTwin(); }
  if (m.type === 'twin:pick' && m.id && byId.has(m.id)) inspect(byId.get(m.id), false);
  if (m.type === 'twin:liveReady') { post({ type: 'twin:hideChip' }); pushTwin(); }   // the page shows the one overall %
});
function pushTwin() {
  if (!ready || !curSnap) return;
  const S = curSnap, r = v => Math.round(v * 10) / 10;
  post({ type: 'twin:setComps', comps: { piers: r(S.twin.piers), caps: r(S.twin.caps), deck: r(S.twin.deck), barriers: r(S.twin.barriers), finishing: r(S.twin.finishing) }, date: iso(S.t) });
  post({ type: 'twin:liveState', as_of: iso(S.t), components: S.status, show: $('f-markers').checked });
}

// ---------------------------------------------------------------- render
function bar(id, v, planId, pv) { $(id).style.width = Math.max(0, Math.min(100, v)) + '%'; if (planId) $(planId).style.left = `calc(${Math.max(0, Math.min(100, pv))}% - 1px)`; }
function render() {
  const t = mode === 'live' ? Date.parse(live.as_of || iso(Date.now())) : dates[idx];
  const S = curSnap = snapshot(t);
  $('kpi-overall').textContent = S.overall.toFixed(1) + '%';
  $('kpi-asof').textContent = 'as of ' + fmt(t);
  const v = S.overall - S.planned;
  $('kpi-var').textContent = (v >= 0 ? '+' : '') + v.toFixed(1) + ' pts vs plan (' + S.planned.toFixed(1) + '%)';
  $('kpi-var').className = 'var ' + (v >= -0.5 ? 'good' : 'bad');
  bar('bar-overall', S.overall, 'bar-overall-plan', S.planned);
  $('kpi-fly').textContent = S.fly.toFixed(0) + '%'; bar('bar-fly', S.fly, 'bar-fly-plan', S.flyP);
  $('kpi-ag').textContent = S.ag.toFixed(0) + '%'; bar('bar-ag', S.ag, 'bar-ag-plan', S.agP);
  const nf = comps.filter(c => c.group !== 'at_grade').length, na = comps.length - nf;
  $('kpi-fly-sub').textContent = `${nf} components · plan ${S.flyP.toFixed(0)}%`;
  $('kpi-ag-sub').textContent = `${na} road sections · plan ${S.agP.toFixed(0)}%`;
  $('status-grid').innerHTML = ['completed', 'in_progress', 'not_started', 'late'].map(k =>
    `<div class="st-cell"><b>${S.count[k]}</b><span><i style="background:${COL[k]}"></i>${ST_LABEL[k]}</span></div>`).join('') +
    `<div class="st-cell"><b>${S.late.length ? S.late[0].daysLate + ' d' : '0 d'}</b><span>Worst delay</span></div><div class="st-cell"><b>${comps.length}</b><span>Components</span></div>`;
  $('type-list').innerHTML = Object.entries(S.types).map(([k, T]) =>
    `<div class="struct-row" title="${esc(TYPE_LABEL[k] || k)}" style="grid-template-columns:76px 1fr 36px"><b>${esc(TYPE_SHORT[k] || k)}</b><div class="bar"><i style="width:${T.pct.toFixed(1)}%"></i></div><span>${T.pct.toFixed(0)}%</span></div>`).join('');
  $('struct-list').innerHTML = Object.entries(S.structs).sort((a, b) => a[0].localeCompare(b[0])).map(([k, U]) =>
    `<div class="struct-row" data-s="${esc(k)}"><b>${esc(k)}</b><div class="bar"><i style="width:${U.pct.toFixed(1)}%"></i></div><span>${U.pct.toFixed(0)}%</span></div>`).join('');
  $('struct-list').querySelectorAll('.struct-row').forEach(el => el.onclick = () => focusStructure(el.dataset.s));
  $('late-n').textContent = S.late.length ? S.late.length + ' items' : '';
  $('late-list').innerHTML = S.late.slice(0, 40).map(l => `<div class="struct-row" data-id="${esc(l.c.id)}" style="grid-template-columns:1fr 46px"><b style="font-weight:600">${esc(l.c.name)}</b><span style="color:var(--bad)">${l.daysLate} d</span></div>`).join('') || '<div class="empty">Nothing behind plan.</div>';
  $('late-list').querySelectorAll('.struct-row').forEach(el => el.onclick = () => inspect(byId.get(el.dataset.id), true));
  $('tl-date').textContent = fmt(t);
  $('tl-frame').textContent = mode === 'live' ? `Live state · ${Object.keys(live.components).length} components reported` : `Report ${idx + 1} of ${dates.length} · ${interval === '15d' ? '15-day' : 'monthly'} interval`;
  $('scrub').value = idx;
  drawCurve();
  if (mode !== 'live') { const next = MS.find(m => m.t > t), last = [...MS].reverse().find(m => m.t <= t);
    $('tl-frame').textContent += (last ? ` · ✓ ${last.label}` : '') + (next ? ` · next: ${next.label} (${fmt(next.t)})` : ''); }
  if (selected) inspect(selected, false, true);
  pushTwin();
}

// ---------------------------------------------------------------- S-curve
let curveCache = null;
function curves() {
  if (curveCache && curveCache.mode === mode && curveCache.n === dates.length) return curveCache;
  const pl = [], ac = [];
  for (const t of dates) {
    let W = 0, a = 0, p = 0;
    for (const c of comps) { const w = c.weight || 1; W += w; p += w * progAt(c, t, true); if (mode !== 'live') a += w * progAt(c, t); }
    pl.push([t, p / W * 100]); if (mode !== 'live') ac.push([t, a / W * 100]);
  }
  if (mode === 'live' && ana && ana.actualCurve) for (const r of ana.actualCurve) ac.push([Date.parse(r[0]), r[1]]);
  return (curveCache = { mode, n: dates.length, pl, ac });
}
function drawCurve() {
  const host = $('scurve'), Wd = host.clientWidth || 600, H = host.clientHeight || 80;
  if (!dates.length) { host.innerHTML = ''; return; }
  const { pl, ac } = curves(), t0 = dates[0], t1 = dates[dates.length - 1];
  const X = t => 40 + (t - t0) / Math.max(1, t1 - t0) * (Wd - 50), Y = v => H - 14 - v / 100 * (H - 22);
  const path = a => a.map((r, i) => `${i ? 'L' : 'M'}${X(r[0]).toFixed(1)},${Y(r[1]).toFixed(1)}`).join('');
  const tNow = mode === 'live' ? Date.parse(live.as_of || iso(Date.now())) : dates[idx];
  const acNow = mode === 'live' ? ac : ac.filter(r => r[0] <= tNow);
  const grid = [0, 25, 50, 75, 100].map(v => `<line class="grid" x1="40" x2="${Wd - 10}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="4" y="${Y(v) + 3}">${v}%</text>`).join('');
  host.innerHTML = `<svg class="scurve" viewBox="0 0 ${Wd} ${H}" preserveAspectRatio="none">${grid}
    <path class="line planned" d="${path(pl)}"/>${acNow.length > 1 ? `<path class="line actual" d="${path(acNow)}"/>` : ''}
    ${MS.map(m => `<line class="milestone" x1="${X(m.t)}" x2="${X(m.t)}" y1="${Y(100)}" y2="${Y(0)}"><title>${esc(m.label)} · ${fmt(m.t)}</title></line>`).join('')}
    <line class="head-line" x1="${X(tNow)}" x2="${X(tNow)}" y1="${Y(100)}" y2="${Y(0)}"/>
    ${curSnap ? `<circle class="head-dot" cx="${X(tNow)}" cy="${Y(curSnap.overall)}" r="4"/>` : ''}</svg>`;
  host.querySelector('svg').onclick = ev => { if (mode === 'live') return; const r = host.getBoundingClientRect(); const t = t0 + (ev.clientX - r.left - 40) / Math.max(1, r.width - 50) * (t1 - t0); let k = 0; dates.forEach((d, i) => { if (d <= t) k = i; }); go(k); };
  // year / quarter labels under the scrubber
  const ms = []; const y0 = new Date(t0).getFullYear(), y1 = new Date(t1).getFullYear();
  for (let y = y0; y <= y1; y++) for (const mth of [0, 6]) { const t = Date.UTC(y, mth, 1); if (t >= t0 && t <= t1) ms.push([t, mth ? 'Jul ' + y : String(y)]); }
  $('ms-row').innerHTML = ms.map(([t, l]) => `<span style="left:${((t - t0) / Math.max(1, t1 - t0) * 100).toFixed(2)}%">${l}</span>`).join('') +
    MS.map(m => `<span class="ms" title="${esc(m.label)} · ${fmt(m.t)}" style="left:${((m.t - t0) / Math.max(1, t1 - t0) * 100).toFixed(2)}%">◆</span>`).join('');

}

// ---------------------------------------------------------------- inspector / focus
function inspect(c, fly, quiet) {
  if (!c) return; selected = c;
  const t = curSnap ? curSnap.t : Date.now(), st = statusAt(c, t), p = progAt(c, t), w = c._w || (c._w = simWindow(c));
  const pl = PLAN[c.id] || [];
  $('inspector').innerHTML = `<div class="card-h">Inspector <button class="btn" id="insp-fly" style="padding:2px 8px">Focus in 3D</button></div>
    <div class="insp-h">${esc(c.name)}</div>
    <div style="margin:4px 0 8px"><span class="pill" style="background:${COL[st]}22;color:${st === 'in_progress' ? '#8a6a00' : COL[st]}"><i style="width:8px;height:8px;border-radius:2px;background:${COL[st]};display:inline-block"></i>${ST_LABEL[st]} · ${Math.round(p * 100)}%</span></div>
    <div class="insp-row"><span>ID</span><span>${esc(c.id)}</span></div>
    <div class="insp-row"><span>Work type</span><span>${esc(TYPE_LABEL[c.type] || c.type)}</span></div>
    <div class="insp-row"><span>Structure</span><span>${esc(c.structure)}${c.pier ? ' · ' + esc(c.pier) : ''}</span></div>
    ${c.ch != null ? `<div class="insp-row"><span>Chainage</span><span>${(+c.ch).toFixed(0)} m</span></div>` : ''}
    <div class="insp-row"><span>Planned</span><span>${w ? iso(w.ps) + ' → ' + iso(w.pf) : esc(pl[0] || '—') + ' → ' + esc(pl[1] || '—')}</span></div>
    ${mode !== 'live' && w ? `<div class="insp-row"><span>Actual (programme)</span><span>${iso(w.aS)} → ${iso(w.aF)}</span></div>` : ''}
    ${mode === 'live' && live.components[c.id] ? `<div class="insp-row"><span>Reported</span><span>${esc(live.components[c.id].source || 'site')} ${esc(live.components[c.id].updated || '')}</span></div>` : ''}
    ${c.drawn === false ? '<div class="empty" style="margin-top:6px">Position not drawn in the CAD - placed along the alignment.</div>' : ''}`;
  $('insp-fly').onclick = () => focusComp(c);
  if (fly) focusComp(c);
}
// Overview: the whole project (every structure + road section), not just the main alignment
function overview() {
  const cs = comps.filter(c => c.x != null); if (!cs.length) { post({ type: 'twin:view', view: 'overview' }); return; }
  const xs = cs.map(c => c.x), ys = cs.map(c => c.y);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
  const ext = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  post({ type: 'twin:focusXY', x, y, dist: Math.max(300, ext * 0.85) });
}
function focusComp(c) { if (c && c.x != null) post({ type: 'twin:focusXY', x: c.x, y: c.y, h: c.h, dist: 110 }); }
function focusStructure(s) {
  const cs = comps.filter(c => c.structure === s && c.x != null); if (!cs.length) return;
  const x = cs.reduce((a, c) => a + c.x, 0) / cs.length, y = cs.reduce((a, c) => a + c.y, 0) / cs.length;
  const ext = Math.max(...cs.map(c => Math.hypot(c.x - x, c.y - y)));
  post({ type: 'twin:focusXY', x, y, dist: Math.min(900, Math.max(160, ext * 2.2)) });
}

// ---------------------------------------------------------------- timeline
function buildDates() {
  const off = mode === 'live' ? 0 : SHIFT;
  const starts = Object.values(PLAN).map(p => Date.parse(p[0]) + off), ends = Object.values(PLAN).map(p => Date.parse(p[1]) + off);
  const t0 = Math.min(...starts), t1 = Math.max(...ends) + 60 * DAY;
  dates = [];
  const d = new Date(t0);
  if (interval === '1m') { d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); while (d.getTime() <= t1) { dates.push(d.getTime()); d.setUTCMonth(d.getUTCMonth() + 1); } }
  else { for (let t = t0 + 15 * DAY; t <= t1; t += 15 * DAY) dates.push(t); }
  $('scrub').max = Math.max(0, dates.length - 1);
  curveCache = null;
  MS = milestones();
}
// programme milestones from the (simulated) actual dates - drawn on the S-curve and the scrubber, as in work_progress
function milestones() {
  if (mode === 'live') return [];
  const W = c => c._w || (c._w = simWindow(c));
  const of = t => comps.filter(c => c.type === t && W(c));
  const mn = (L, k) => L.length ? Math.min(...L.map(c => W(c)[k])) : null, mx = (L, k) => L.length ? Math.max(...L.map(c => W(c)[k])) : null;
  const out = [];
  const add = (t, label) => { if (t && isFinite(t)) out.push({ t, label }); };
  add(mn(of('foundation'), 'aS'), 'Mobilisation & first pile');
  add(mn(of('pier'), 'aF'), 'First pier cast');
  add(mn(of('span'), 'aF'), 'First span erected');
  add(mx(of('deck_slab'), 'aF'), 'Junction deck complete');
  add(mx([...of('span'), ...of('approach')], 'aF'), 'Flyover structure complete');
  add(mx(of('road'), 'aF'), 'At-grade roads complete');
  add(Math.max(...comps.filter(c => W(c)).map(c => W(c).aF)), 'Project completion');
  // 50 % completion (weighted)
  for (const t of dates) { let a = 0, Wt = 0; for (const c of comps) { a += (c.weight || 1) * progAt(c, t); Wt += c.weight || 1; } if (a / Wt >= 0.5) { add(t, '50 % complete'); break; } }
  return out.sort((a, b) => a.t - b.t);
}
function go(k) { idx = Math.max(0, Math.min(dates.length - 1, k)); render(); }
function play(on) {
  if (playT) { clearInterval(playT); playT = null; }
  $('play-ico').innerHTML = on ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M7 5v14l12-7z"/>';
  if (!on) return;
  if (idx >= dates.length - 1) idx = 0;
  playT = setInterval(() => { if (idx >= dates.length - 1) return play(false); go(idx + 1); }, +$('speed').value);
}

// ---------------------------------------------------------------- live feed
async function loadLive() {
  try { live = await fetch(`/api/projects/${encodeURIComponent(PID)}/state`).then(r => r.json()); } catch (e) { live = { as_of: null, components: {} }; }
  live.components = live.components || {};
  try { ana = await fetch(`/api/projects/${encodeURIComponent(PID)}/analytics`).then(r => r.json()); } catch (e) { ana = null; }
  curveCache = null;
}
function connect() {
  try { ws && ws.close(); } catch (e) {}
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/projects/${encodeURIComponent(PID)}`);
  ws.onopen = () => { wsOn = true; badge(); };
  ws.onclose = () => { wsOn = false; badge(); if (mode === 'live') setTimeout(connect, 4000); };
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.type !== 'state') return;
    for (const [k, v] of Object.entries(m.changes || {})) live.components[k] = v;
    if (m.as_of && (!live.as_of || m.as_of > live.as_of)) live.as_of = m.as_of;
    if (mode === 'live') { curveCache = null; render(); }
  };
}
function badge() {
  const b = $('feed-badge');
  if (mode === 'simulation') { b.className = 'feed-badge'; $('feed-text').textContent = 'Demo Mode: Timeline Simulation'; b.title = $('proj-sub').textContent; return; }
  const n = Object.keys(live.components).length;
  b.className = 'feed-badge ' + (wsOn ? 'live' : 'wait');
  $('feed-text').textContent = wsOn ? `Live · site & camera-CV feed · ${n ? n + ' components reported' : 'waiting for first report'}` : 'Live feed offline - reconnecting…';
}
async function setMode(m) {
  mode = m; play(false);
  document.querySelectorAll('#mode-seg button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  $('timeline').classList.toggle('disabled', m === 'live');
  if (m === 'live') { await loadLive(); connect(); } else { try { ws && ws.close(); } catch (e) {} }
  comps.forEach(c => delete c._w);
  curveCache = null; badge(); render();
}

// ---------------------------------------------------------------- boot
async function boot() {
  const list = await fetch('/api/projects').then(r => r.json()).catch(() => []);
  const ok = list.filter(p => p.status === 'ready' && p.hasModel);
  if (!PID || !ok.some(p => p.id === PID)) PID = (ok[0] || {}).id;
  $('proj-pick').innerHTML = ok.map(p => `<option value="${esc(p.id)}" ${p.id === PID ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  $('proj-pick').onchange = e => { location.search = '?p=' + encodeURIComponent(e.target.value); };
  if (!PID) { $('loading').textContent = 'No ready project.'; return; }
  const P = ok.find(p => p.id === PID);
  $('proj-name').textContent = P.name; document.title = P.name + ' · Work progress';
  $('btn-dash').href = '/dashboard?p=' + encodeURIComponent(PID);
  $('btn-twin').href = '/twin3d/twin/index.html?p=' + encodeURIComponent(PID);
  M = await fetch(`/api/projects/${encodeURIComponent(PID)}/components`).then(r => r.json());
  comps = M.components; byId = new Map(comps.map(c => [c.id, c])); PLAN = (M.baseline && M.baseline.plan) || {};
  const st = new Set(comps.map(c => c.structure));
  $('proj-sub').textContent = `${comps.length} construction components · ${st.size} structures · baseline ${M.baseline ? M.baseline.start : ''}`;
  // Demo (dummy data, as work_progress): if the real baseline has barely started, the demo programme is moved so that
  // today falls ~45 % of the way through it - the twin opens part-built, with work in progress everywhere
  { const st0 = Math.min(...Object.values(PLAN).map(p => Date.parse(p[0]))), st1 = Math.max(...Object.values(PLAN).map(p => Date.parse(p[1])));
    const now = Date.now();
    const plannedAt = t => { let a = 0, W = 0; for (const c of comps) { const p = PLAN[c.id]; if (!p) continue; const ps = Date.parse(p[0]), pf = Date.parse(p[1]); a += (c.weight || 1) * clamp01((t - ps) / Math.max(DAY, pf - ps)); W += c.weight || 1; } return W ? a / W : 0; };
    SHIFT = 0;
    if (plannedAt(now) < 0.25) {             // baseline has barely started: move it so ~48 % is planned by today
      let lo = st0, hi = st1; for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (plannedAt(mid) < 0.48) lo = mid; else hi = mid; }
      SHIFT = Math.round((now - lo) / DAY) * DAY;
    }
    if (SHIFT) $('proj-sub').textContent += ` · demo programme from ${fmt(st0 + SHIFT)} (dummy data)`; }
  buildDates();
  // start on the report nearest today (inside the programme), so the twin opens part-built
  const now = Date.now(); idx = 0; dates.forEach((d, i) => { if (d <= now) idx = i; });
  frame.src = `/twin3d/twin/index.html?p=${encodeURIComponent(PID)}#embed`;
  const ping = setInterval(() => { if (ready) clearInterval(ping); else post({ type: 'twin:ping' }); }, 1000);
  setTimeout(() => clearInterval(ping), 240000);
  render();
}

document.querySelectorAll('#mode-seg button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
document.querySelectorAll('#interval-seg button').forEach(b => b.onclick = () => {
  const t = dates[idx]; interval = b.dataset.int;
  document.querySelectorAll('#interval-seg button').forEach(x => x.classList.toggle('on', x === b));
  buildDates(); let k = 0; dates.forEach((d, i) => { if (d <= t) k = i; }); go(k);
});
$('b-first').onclick = () => go(0); $('b-last').onclick = () => go(dates.length - 1);
$('b-prev').onclick = () => go(idx - 1); $('b-next').onclick = () => go(idx + 1);
$('b-play').onclick = () => play(!playT);
$('speed').onchange = () => { if (playT) play(true); };
$('scrub').oninput = e => go(+e.target.value);
document.querySelectorAll('#view-tools .chip').forEach(b => b.onclick = () => {
  document.querySelectorAll('#view-tools .chip').forEach(x => x.classList.toggle('on', x === b));
  if (b.dataset.view === 'front') post({ type: 'twin:focusFront', comp: 'deck' }); else if (b.dataset.view === 'overview') overview(); else post({ type: 'twin:view', view: b.dataset.view });
});
$('f-markers').onchange = () => post({ type: 'twin:liveShow', show: $('f-markers').checked });
$('f-fronts').onchange = () => post({ type: 'twin:fronts', show: $('f-fronts').checked });
$('f-equip').onchange = () => post({ type: 'twin:equipShow', show: $('f-equip').checked });
$('btn-json').onclick = () => {
  const S = curSnap; if (!S) return;
  $('drawer-title').textContent = 'Progress state · ' + iso(S.t);
  $('drawer-body').textContent = JSON.stringify({ schema: 'corridor.progress-state/v1', project: PID, as_of: iso(S.t), source: mode === 'live' ? 'live' : 'demo-simulation',
    overall: +S.overall.toFixed(2), planned: +S.planned.toFixed(2), flyover: +S.fly.toFixed(2), at_grade: +S.ag.toFixed(2), twin_layers: S.twin, components: S.status }, null, 2);
  $('drawer').hidden = false;
};
$('drawer-close').onclick = () => $('drawer').hidden = true;
addEventListener('resize', () => drawCurve());
addEventListener('keydown', e => { if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return; if (e.key === ' ') { e.preventDefault(); play(!playT); } if (e.key === 'ArrowRight') go(idx + 1); if (e.key === 'ArrowLeft') go(idx - 1); });
boot();

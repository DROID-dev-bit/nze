// checks.js — Design check page: engineering review findings (markdown), model warnings (data.json meta) and build summary (build.log)
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = n => `<svg class="i"><use href="#i-${n}"/></svg>`;
const md = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
const fmtN = (v, d = 0) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
const words = k => { const s = String(k).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
function banner(msg, info) { $('bannerMsg').textContent = msg; $('banner').classList.toggle('info', !!info); $('banner').classList.add('show'); }

const SEV = {
  critical: { label: 'Critical', cls: 's-critical' }, major: { label: 'Major', cls: 's-major' },
  minor: { label: 'Minor', cls: 's-minor' }, info: { label: 'Info', cls: 's-info' }, warn: { label: 'Warning', cls: 's-warn' },
};
const chip = k => `<span class="chip ${SEV[k].cls}"><i></i>${SEV[k].label}</span>`;

const qs = new URLSearchParams(location.search);
let PID = qs.get('p') || '';
let sevFilter = qs.get('sev') || 'all';
let findings = [], META = null;

// ------------------------------------------------------------------ twin deep link
// The twin (/viewer) accepts #at=E,N (UTM) or #at=lat,lon and flies the orbit camera to that point.
const twinAt = (E, N) => `/twin3d/twin/index.html?p=${encodeURIComponent(PID)}#at=${Math.round(E)},${Math.round(N)}&d=180`;
const COORD_RX = /\(\s*(\d{6}(?:\.\d+)?)\s*,\s*(\d{7}(?:\.\d+)?)\s*\)/;
function coordsIn(...texts) { for (const t of texts) { const m = COORD_RX.exec(t || ''); if (m) return [+m[1], +m[2]]; } return null; }

// ------------------------------------------------------------------ markdown review
function parseReview(text) {
  const out = { title: '', sections: [] };
  let cur = { head: '', lines: [] };
  for (const line of text.split(/\r?\n/)) {
    if (/^#\s+/.test(line) && !out.title) { out.title = line.replace(/^#\s+/, '').trim(); continue; }
    if (/^##\s+/.test(line)) { out.sections.push(cur); cur = { head: line.replace(/^##\s+/, '').trim(), lines: [] }; continue; }
    cur.lines.push(line);
  }
  out.sections.push(cur);
  for (const s of out.sections) {
    s.tables = []; let t = null;
    for (const l of s.lines) {
      if (/^\s*\|/.test(l)) {
        const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue;
        if (!t) { t = { head: cells, rows: [] }; s.tables.push(t); } else t.rows.push(cells);
      } else t = null;
    }
    s.list = s.lines.filter(l => /^\s*\d+\.\s+/.test(l)).map(l => l.replace(/^\s*\d+\.\s+/, ''));
  }
  return out;
}
const col = (head, rx) => head.findIndex(h => rx.test(h));
function sevOf(cell) {
  const raw = String(cell || '').replace(/\*\*/g, '').trim();
  const m = /^(C|M|m|i)(?:\s*\/\s*(C|M|m|i))?\b/.exec(raw);
  const map = { C: 'critical', M: 'major', m: 'minor', i: 'info' };
  const key = m ? map[m[1]] : /crit/i.test(raw) ? 'critical' : /major/i.test(raw) ? 'major' : /minor/i.test(raw) ? 'minor' : 'info';
  let note = m ? raw.slice(m[0].length).trim().replace(/^\((.*)\)$/, '$1') : '';
  if (m && m[2]) note = `Rated ${m[1]}/${m[2]}` + (note ? ' · ' + note : '');
  return { key, note };
}
function findingsFrom(rev) {
  for (const s of rev.sections) for (const t of s.tables) {
    const h = t.head, iS = col(h, /^sev/i);
    if (iS < 0) continue;
    const iN = col(h, /^#$|^no\.?$/i), iL = col(h, /locat/i), iD = col(h, /drawn|measured/i), iR = col(h, /requir/i), iF = col(h, /fix|action/i);
    return t.rows.map((r, k) => {
      const sv = sevOf(r[iS]);
      const f = { n: iN >= 0 ? r[iN] : String(k + 1), loc: r[iL] || '', drawn: r[iD] || '', req: r[iR] || '', fix: r[iF] || '', sev: sv.key, sevNote: sv.note };
      f.at = coordsIn(f.loc, f.drawn);
      f.hay = [f.n, f.loc, f.drawn, f.req, f.fix, SEV[f.sev].label].join(' ').toLowerCase();
      return f;
    });
  }
  return [];
}

async function fetchReview(name) {
  // docs/ is not served by server.py; these are the routes the review could be published on, most specific first
  const cands = [
    `/api/projects/${encodeURIComponent(PID)}/review`,
    `/twin3d/projects/${encodeURIComponent(PID)}/IRC_REVIEW.md`,
    `/twin3d/projects/${encodeURIComponent(PID)}/review.md`,
    `/docs/IRC_REVIEW.md`,
  ];
  for (const u of cands) {
    try {
      const r = await fetch(u, { cache: 'no-store' });
      if (!r.ok) continue;
      let t = await r.text();
      if (/json/.test(r.headers.get('content-type') || '')) { try { const j = JSON.parse(t); t = j.markdown || j.text || j.md || ''; } catch (e) { continue; } }
      if (!/\|\s*Sev/i.test(t)) continue;
      // the shared docs/ file is written for one project; only use it for the project it names
      if (u.startsWith('/docs/') && !(t.includes(PID) || (name && t.toLowerCase().includes(String(name).split(/[\s(]/)[0].toLowerCase())))) continue;
      return { text: t, url: u };
    } catch (e) {}
  }
  return null;
}

function renderFindings() {
  const q = $('q').value.trim().toLowerCase();
  const rows = findings.filter(f => (sevFilter === 'all' || f.sev === sevFilter) && (!q || f.hay.includes(q)));
  $('shown').textContent = rows.length === findings.length ? `${findings.length} findings` : `${rows.length} of ${findings.length}`;
  $('findRows').innerHTML = rows.length ? rows.map(f => `<tr>
    <td class="n num">${esc(f.n)}</td>
    <td class="sev">${chip(f.sev)}${f.sevNote ? `<span class="sevnote">${md(f.sevNote)}</span>` : ''}</td>
    <td class="loc" data-h="Location">${md(f.loc)}${f.at ? `<div class="go"><a class="btn sm" href="${twinAt(f.at[0], f.at[1])}" target="_blank" rel="noopener" title="E ${f.at[0]} N ${f.at[1]} (UTM 43N)">${ICON('pin')}Open in 3D</a></div>` : ''}</td>
    <td data-h="Drawn / measured">${md(f.drawn)}</td>
    <td data-h="Requirement">${md(f.req)}</td>
    <td data-h="Suggested fix">${md(f.fix)}</td>
  </tr>`).join('') : `<tr class="nores"><td colspan="6">No findings match the current filter.</td></tr>`;
  document.querySelectorAll('#sevSeg button').forEach(b => b.classList.toggle('on', b.dataset.sev === sevFilter));
  const u = new URL(location.href); if (sevFilter === 'all') u.searchParams.delete('sev'); else u.searchParams.set('sev', sevFilter);
  history.replaceState(null, '', u);
}

function renderReview(rev, src) {
  findings = findingsFrom(rev);
  const cnt = k => findings.filter(f => f.sev === k).length;
  $('kAll').textContent = findings.length; $('kC').textContent = cnt('critical'); $('kM').textContent = cnt('major');
  $('kMi').textContent = cnt('minor') + cnt('info'); $('kMiS').textContent = `${cnt('minor')} minor · ${cnt('info')} info`;
  $('kAllS').textContent = `${findings.filter(f => f.at).length} located on the model`;
  $('revTitle').textContent = rev.title ? '· ' + rev.title.replace(/^.*?[–-]\s*/, '') : '';
  $('revSrc').innerHTML = `Source: <code>${esc(src)}</code>. Coordinates are UTM 43N (EPSG:32643); “Open in 3D” flies the twin to the first coordinate in the location.`;
  $('sevSeg').innerHTML = [['all', 'All', findings.length], ['critical', 'Critical', cnt('critical')], ['major', 'Major', cnt('major')], ['minor', 'Minor', cnt('minor')], ['info', 'Info', cnt('info')]]
    .map(([k, l, n]) => `<button type="button" data-sev="${k}">${l}<em>${n}</em></button>`).join('');
  document.querySelectorAll('#sevSeg button').forEach(b => b.onclick = () => { sevFilter = b.dataset.sev; renderFindings(); });
  if (!['all', 'critical', 'major', 'minor', 'info'].includes(sevFilter)) sevFilter = 'all';
  $('findPanel').hidden = false; renderFindings();

  // priorities + model-vs-code conflicts
  const pr = rev.sections.find(s => /priorit/i.test(s.head) && s.list.length);
  const cf = rev.sections.find(s => /conflict|assumption/i.test(s.head) && s.tables.length);
  if (pr) $('prio').innerHTML = pr.list.map(l => `<li>${md(l)}</li>`).join(''); else $('prioPanel').hidden = true;
  if (cf) {
    const t = cf.tables[0], iI = col(t.head, /item/i), iM = col(t.head, /model/i), iC = col(t.head, /code/i), iA = col(t.head, /action/i);
    $('confCnt').textContent = `· ${t.rows.length} items`;
    $('confRows').innerHTML = t.rows.map(r => `<tr><td style="min-width:140px"><b>${md(r[iI])}</b>${iM >= 0 && r[iM] ? `<span class="sevnote">${md(r[iM])}</span>` : ''}</td><td>${md(r[iC] || '')}</td><td>${md(r[iA] || '')}</td></tr>`).join('');
  } else $('confPanel').hidden = true;
  $('extras').hidden = !(pr || cf);
}

function reviewMissing() {
  ['kAll', 'kC', 'kM', 'kMi'].forEach(k => $(k).textContent = '–');
  $('kAllS').textContent = 'No review published'; $('kMiS').textContent = '';
  $('reviewMissing').hidden = false;
  $('reviewMissingMsg').innerHTML = `No engineering review document was found for this project. The page reads it from <code>/api/projects/${esc(PID)}/review</code> or <code>/projects/${esc(PID)}/IRC_REVIEW.md</code>. Model warnings and the build summary below come from the latest 3D model build.`;
}

// ------------------------------------------------------------------ model warnings (data.json meta)
const WARN_KEY = /warn|shortfall|flag|assum|acqui|clash|issue|violat|conflict|forced|error|deficien|noncompl/i;
const MSG_KEYS = ['message', 'msg', 'text', 'warning', 'note', 'detail', 'description', 'title', 'label', 'issue', 'reason', 'name', 'kind', 'type'];
function collectWarnings(meta) {
  const groups = [], seen = new Set();
  const push = (title, items) => { items = items.filter(v => v != null && v !== '' && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)); if (items.length) groups.push({ title, items }); };
  const w = meta.warnings ?? meta.warning ?? meta.designWarnings ?? meta.checks;
  if (Array.isArray(w)) {
    // a flat list may carry its own category per item; group by it when present
    const by = new Map();
    for (const it of w) { const c = it && typeof it === 'object' ? (it.category || it.group || it.kind || it.type || it.code) : null; const k = c ? words(c) : 'Warnings'; if (!by.has(k)) by.set(k, []); by.get(k).push(it); }
    for (const [k, v] of by) push(k, v);
  } else if (w && typeof w === 'object') {
    for (const [k, v] of Object.entries(w)) push(words(k), Array.isArray(v) ? v : [v]);
  } else if (typeof w === 'string') push('Warnings', [w]);
  seen.add(w);
  (function scan(o, path, depth) {
    if (!o || typeof o !== 'object' || depth > 3 || seen.has(o)) return;
    const ent = Array.isArray(o) ? o.map((v, i) => [i, v]) : Object.entries(o);
    for (const [k, v] of ent) {
      if (depth === 0 && /^(warnings?|designWarnings|checks)$/.test(k)) continue;
      const label = Array.isArray(o) ? (v && v.name ? `${path} ${k + 1} (${v.name})` : `${path} ${k + 1}`) : (path ? `${path} · ${words(k).toLowerCase()}` : words(k));
      if (Array.isArray(v) && !Array.isArray(o) && WARN_KEY.test(k) && v.length && !seen.has(v)) { seen.add(v); push(label, v); }
      else if (typeof v === 'string' && !Array.isArray(o) && /warn|assum|flag/i.test(k)) push(label, [v]);
      else if (v && typeof v === 'object') scan(v, label, depth + 1);
    }
  })(meta, '', 0);
  return groups;
}
function itemHtml(it, origin) {
  if (it == null) return '';
  if (typeof it !== 'object') return `<div class="witem"><div>${chip('warn')}</div><div class="t">${md(it)}</div><div></div></div>`;
  if (Array.isArray(it)) return `<div class="witem"><div>${chip('warn')}</div><div class="t">${esc(it.join(', '))}</div><div></div></div>`;
  const lk = Object.fromEntries(Object.keys(it).map(k => [k.toLowerCase(), k]));
  const get = (...ks) => { for (const k of ks) if (lk[k] != null && it[lk[k]] != null && it[lk[k]] !== '') return it[lk[k]]; };
  const msgKey = MSG_KEYS.find(k => lk[k] != null && typeof it[lk[k]] === 'string');
  const sevRaw = String(get('severity', 'level', 'sev', 'priority') || '').toLowerCase();
  const sev = /crit|high|error|block/.test(sevRaw) ? 'critical' : /maj|med/.test(sevRaw) ? 'major' : /min|low/.test(sevRaw) ? 'minor' : /info/.test(sevRaw) ? 'info' : 'warn';
  let E = get('e', 'east', 'easting'), N = get('n', 'north', 'northing'), at = null;
  const lat = get('lat', 'latitude'), lon = get('lon', 'lng', 'longitude'), x = get('x'), y = get('y');
  if (typeof E === 'number' && typeof N === 'number') at = `${Math.round(E)},${Math.round(N)}`;
  else if (typeof lat === 'number' && typeof lon === 'number') at = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  else if (typeof x === 'number' && typeof y === 'number' && origin) at = `${Math.round(x + origin[0])},${Math.round(y + origin[1])}`;
  const used = new Set([msgKey && lk[msgKey], ...['severity', 'level', 'sev', 'priority', 'category', 'group', 'e', 'n', 'east', 'north', 'easting', 'northing', 'lat', 'lon', 'lng', 'latitude', 'longitude', 'x', 'y'].map(k => lk[k])]);
  const kv = Object.entries(it).filter(([k, v]) => !used.has(k) && v != null && v !== '').slice(0, 8).map(([k, v]) => {
    const vs = Array.isArray(v) ? (v.every(e => typeof e !== 'object') ? v.join(', ') : `${v.length} items`) : typeof v === 'object' ? Object.entries(v).slice(0, 4).map(([a, b]) => `${a} ${typeof b === 'object' ? '…' : b}`).join(', ') : typeof v === 'number' ? fmtN(v, Math.abs(v) < 100 && v % 1 ? 2 : 0) : v;
    return `<span>${esc(words(k))} <b>${esc(vs)}</b></span>`;
  }).join('');
  const title = msgKey ? it[lk[msgKey]] : (kv ? '' : JSON.stringify(it));
  return `<div class="witem"><div>${chip(sev)}</div><div>${title ? `<div class="t">${md(title)}</div>` : ''}${kv ? `<div class="k">${kv}</div>` : ''}</div>
    <div>${at ? `<a class="btn sm go" href="/viewer?p=${encodeURIComponent(PID)}#at=${at}&d=180" target="_blank" rel="noopener">${ICON('pin')}Open in 3D</a>` : ''}</div></div>`;
}
function renderWarnings(meta) {
  const groups = collectWarnings(meta), origin = meta.utmOrigin || meta.origin;
  const total = groups.reduce((a, g) => a + g.items.length, 0);
  $('kW').textContent = total; $('kWS').textContent = groups.length ? `${groups.length} categor${groups.length === 1 ? 'y' : 'ies'}` : 'None reported';
  $('warnSrc').textContent = 'data.json · meta';
  const v = meta.validation;
  const val = v && typeof v === 'object' ? `<div class="wgroup"><h3>Overlay check against the drawing <span>(model vs DXF)</span></h3><div class="facts">${Object.entries(v).map(([k, x]) =>
    `<div class="fact"><small>${esc(words(k).replace(/ pct$/, ' (%)'))}</small><b class="num">${typeof x === 'number' ? fmtN(x, x % 1 ? 1 : 0) + (/pct$/i.test(k) ? '%' : /area/i.test(k) ? ' m²' : '') : esc(x)}</b></div>`).join('')}</div></div>` : '';
  $('warnBody').innerHTML = (groups.length
    ? groups.map(g => `<div class="wgroup"><h3>${esc(g.title)} <span>${g.items.length}</span></h3>${g.items.slice(0, 60).map(it => itemHtml(it, origin)).join('')}${g.items.length > 60 ? `<div class="wnone">and ${g.items.length - 60} more</div>` : ''}</div>`).join('')
    : `<div class="wnone">This model build reported no warnings (no <code>meta.warnings</code> or flagged lists in <code>data.json</code>). Rebuild the model to refresh them.</div>`) + val;
}

// ------------------------------------------------------------------ build.log summary
function renderBuild(log, proj) {
  const all = (rx, f) => { const out = []; let m; const g = new RegExp(rx.source, 'g' + (rx.flags.includes('i') ? 'i' : '')); while ((m = g.exec(log))) out.push(f(m)); return out; };
  const one = rx => rx.exec(log);
  const facts = [];
  const add = (label, val, sub) => { if (val != null && val !== '') facts.push({ label, val, sub }); };
  const done = all(/\[\s*([\d.]+)s\]\s+done/, m => +m[1]).pop();
  const size = one(/wrote model ([\d.]+) MB/);
  add('Build time', done != null ? (done >= 60 ? `${Math.floor(done / 60)} min ${Math.round(done % 60)} s` : `${done.toFixed(0)} s`) : null, size ? `model ${size[1]} MB` : '');
  const pn = one(/pier names: (\d+) labels, (\d+) of (\d+) piers named/);
  if (pn) add('Piers', fmtN(pn[3]), `${pn[2]} named from the drawing`);
  const pc = one(/piers standing in a carriageway: (\d+)/);
  if (pc) add('Piers in a carriageway', pc[1], 'flagged for design review');
  const grades = all(/max grade ([\d.]+)%/, m => +m[1]);
  if (grades.length) add('Steepest deck grade', Math.max(...grades).toFixed(2) + '%', 'IRC:SP:90 main approach max 3.5%');
  const forced = all(/forces grade above ([\d.]+)% at (\d+) segments/, m => +m[2]);
  if (forced.length) add('Over-steep segments', fmtN(forced.reduce((a, b) => a + b, 0)), 'drawn geometry forces grade > limit, all deck chains');
  const rail = one(/(\d+) deck nodes above railway tracks -> soffit >= rail level \+ ([\d.]+) m/);
  if (rail) add('Clearance over railway', `${rail[2]} m`, `assumed · ${rail[1]} deck nodes over track`);
  const road = one(/(\d+) deck nodes above at-grade carriageways -> soffit >= road \+ ([\d.]+) m/);
  if (road) add('Clearance over roads', `${road[2]} m`, `${road[1]} deck nodes over carriageway`);
  const bc = one(/buildings: (\d+) cut back where[^(]*\(([\d.]+) m2/);
  if (bc) add('Buildings cut back', bc[1], `${fmtN(bc[2])} m² inside the corridor`);
  const acq = one(/'acquired': (\d+), 'trimmed': (\d+)/);
  if (acq) add('Buildings to acquire', acq[1], `${acq[2]} trimmed to the road edge`);
  const match = one(/MATCH vs drawing: ([\d.]+)% of drawn road edges[^,]*, ([\d.]+)% of surface edges/);
  if (match) add('Drawn edges matched', match[1] + '%', `${match[2]}% of model edges on a drawn line`);
  const osm = one(/railway from OSM: (\d+) tracks \(([\d.]+) km, (\d+) electrified\)/);
  if (osm) add('Railway tracks (OSM)', osm[1], `${osm[2]} km · ${osm[3]} electrified`);
  const tr = one(/trees (\d+) survey \+ (\d+) scattered/);
  if (tr) add('Trees', fmtN(+tr[1] + +tr[2]), `${tr[1]} from survey`);
  const flags = [...new Set(log.split(/\r?\n/).filter(l => /flag/i.test(l) && !/^\s*\[\s*[\d.]+s\]\s+forced:/.test(l)).map(l => l.replace(/^\s*\[\s*[\d.]+s\]\s*/, '').trim()))].slice(0, 12);
  $('buildWhen').textContent = proj && proj.built ? `· built ${proj.built}` : '';
  if (!facts.length && !flags.length) { $('buildBody').innerHTML = '<div class="wnone">The build log has no summary lines.</div>'; return; }
  $('buildBody').innerHTML = `<div class="facts">${facts.map(f => `<div class="fact"><small>${esc(f.label)}</small><b class="num">${esc(f.val)}</b>${f.sub ? `<div class="sub">${esc(f.sub)}</div>` : ''}</div>`).join('')}</div>` +
    (flags.length ? `<ul class="logflags">${flags.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : '');
}

// ------------------------------------------------------------------ boot
async function boot() {
  let projects = [];
  try { const r = await fetch('/api/projects', { cache: 'no-store' }); if (r.ok) projects = await r.json(); } catch (e) {}
  if (!PID) { const p = projects.find(p => p.id === 'baiyyappanahalli-elevated-rotary' && p.hasModel) || projects.find(p => p.hasModel) || projects[0]; PID = p ? p.id : ''; }
  if (!PID) { banner('No projects are available.'); return; }
  const proj = projects.find(p => p.id === PID) || { id: PID, name: PID };
  const id = encodeURIComponent(PID);
  $('projSel').innerHTML = (projects.length ? projects : [proj]).map(p => `<option value="${esc(p.id)}" ${p.id === PID ? 'selected' : ''}>${esc(p.name || p.id)}</option>`).join('');
  $('projSel').onchange = () => { location.search = '?p=' + encodeURIComponent($('projSel').value); };
  $('crumbProj').textContent = proj.name || PID; $('crumbProj').href = '/dashboard?p=' + id;
  $('navDash').href = '/dashboard?p=' + id; $('navProg').href = '/progress?p=' + id; $('navChecks').href = '/twin3d/web/checks.html?p=' + id;
  $('openTwin').href = '/twin3d/twin/index.html?p=' + id;
  $('pMeta').innerHTML = [['Project', proj.name || PID], ['Drawings', proj.source], ['CRS', proj.crs || 'EPSG:32643'], ['Model built', proj.built]]
    .filter(([, v]) => v).map(([k, v]) => `<span><i>${k}</i>${esc(v)}</span>`).join('');
  document.title = `Design check · ${proj.name || PID} · Corridor Twin Studio`;
  $('prTitle').textContent = `Design check · ${proj.name || PID}`;

  const [rev, data, log] = await Promise.all([
    fetchReview(proj.name),
    fetch(`/twin3d/projects/${id}/data.json`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null),
    fetch(`/twin3d/projects/${id}/build.log`, { cache: 'no-store' }).then(r => r.ok ? r.text() : null).catch(() => null),
  ]);
  if (rev) renderReview(parseReview(rev.text), rev.url === '/docs/IRC_REVIEW.md' ? 'docs/IRC_REVIEW.md' : rev.url); else reviewMissing();
  META = data && data.meta;
  if (META) renderWarnings(META);
  else { $('kW').textContent = '–'; $('kWS').textContent = 'Model not built'; $('warnBody').innerHTML = '<div class="wnone">No 3D model data is available for this project yet.</div>'; }
  if (log) renderBuild(log, proj); else $('buildBody').innerHTML = '<div class="wnone">No build log is available for this project.</div>';
}

$('q').oninput = () => findings.length && renderFindings();
$('printBtn').onclick = () => window.print();
window.addEventListener('beforeprint', () => {
  const d = new Date();
  $('prDate').textContent = 'Printed ' + d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + d.toTimeString().slice(0, 5);
  const q = $('q').value.trim(), parts = [];
  if (sevFilter !== 'all') parts.push(SEV[sevFilter].label + ' findings only');
  if (q) parts.push(`matching “${q}”`);
  $('prSub').textContent = parts.length ? 'Filtered: ' + parts.join(', ') : 'All findings';
});
boot();
})();

"""Port the five final 3D pages of the Corridor Twin Studio app (project1 final, :8000) into the PMC website (public/twin3d).

  1. existing road (today's structure)    web/existing-road.html?p=existing-road-3d          -> Before work, every phase
  2. dismantling (approved 30-day plan)    web/dismantling.html?p=existing-road-3d            -> phase 7
  3. utilities on today's road (live)      web/existing-road-utility.html?p=existing-road-3d  -> phase 5
  4. construction (contractor's schedule)  /construction?p=baiyyappanahalli-elevated-rotary   -> phase 8 (twin/index.html?construction)
  5. the finished design                   /viewer?p=baiyyappanahalli-elevated-rotary         -> phase 8

View-only (protect.js, static-shim.js blocks server writes, no export / download), the viewers keep their own colours.
Nothing simulated is shipped as a record: the utility site reports and the dismantling site log of the app are demo
data, so the website ships them empty; the construction programme's forecast ("actual" dates after the data date) is
replaced by the planned dates, so the page plays the contractor's planned sequence only.
Run with: python -I port_pmc.py <project1 final> <public dir>
"""
import json, re, shutil, sys
from pathlib import Path

SRC, PUB = Path(sys.argv[1]), Path(sys.argv[2])
INJ = Path(__file__).parent / 'inject'
T = PUB / 'twin3d'
NL = '\n'


def must(s, old, new, count=1):
    if old not in s: raise SystemExit(f'pattern not found: {old[:100]!r}')
    return s.replace(old, new, count)


def paths(s):
    s = re.sub(r'(["\'`(])/web/', r'\1/twin3d/web/', s)
    s = re.sub(r'(["\'`])/projects/', r'\1/twin3d/projects/', s)
    s = s.replace('`/viewer?p=', '`/twin3d/twin/index.html?p=').replace("'/viewer?p=", "'/twin3d/twin/index.html?p=")
    s = s.replace("'/salem-progress/", "'/progress3d/").replace('`/salem-progress/', '`/progress3d/').replace('"/salem-progress/', '"/progress3d/')
    return s


def strip_credit(s):
    """the app developer's credit and logo are not shown on the website (user, 07-12-2026)"""
    s = re.sub(r'\s*<div (?:id="devcredit"|class="dev-credit")>.*?</div>', '', s, flags=re.S)
    # no company logo inside the 3D views either (user, 07-12-2026): the website's own header carries the identity
    return re.sub(r'<div class="co"><img src="[^"]*siddi-mark[^"]*" alt="">[^<]*</div>', '', s)


def head_inject(s, extra_css=''):
    s = re.sub(r'\s*<link rel="manifest"[^>]*>', '', s)
    s = must(s, '<head>', f'<head>{NL}  <script src="/twin3d/web/static-shim.js"></script>')
    if extra_css: s = must(s, '</head>', f'<style>{extra_css}</style>{NL}</head>')
    return re.sub(r'(<body[^>]*>)', r'\1\n<script src="/assets/protect.js"></script>', s, count=1)


(T / 'web').mkdir(parents=True, exist_ok=True); (T / 'twin').mkdir(parents=True, exist_ok=True)
for old in (T / 'web').glob('swifel*'): old.unlink()             # the developer's logo is not shipped

# ------------------------------------------------------------------ shared scripts and images
for f in sorted((SRC / 'web').iterdir()):
    if not f.is_file() or '.bak' in f.name or f.suffix not in ('.js', '.png') or 'swifel' in f.name.lower(): continue
    if f.name in ('live-twin.js',): continue                      # needs the app server; not used on the website
    dst = T / 'web' / f.name
    if f.suffix == '.js':
        s = paths(f.read_text(encoding='utf-8'))
        if f.name == 'construction-twin.js':                     # the planned sequence only: no "actual", no forecast
            s = must(s, 'title="Actual (yellow) and planned (white mark)"', 'title="Planned by this date"')
            s = must(s, '<span class="sp">Completed · as built</span>', '<span class="sp">Planned complete</span>')
            s = must(s, '<span><i></i>Actual / forecast</span><span><i class="pl"></i>Planned</span>', '<span><i></i>Planned (contractor’s programme)</span>')
            s = must(s, "ve.textContent = Math.abs(dv) < 0.05 ? `On plan (${pct(Pl.overall)})` : `${Math.abs(dv).toFixed(1)} pts ${dv < 0 ? 'behind' : 'ahead of'} plan (${pct(Pl.overall)})`;",
                        "ve.textContent = 'planned, not recorded';")
            s = must(s, "$('cAsof').textContent = (DD !== null && day > DD + 0.5 ? 'Forecast for ' : 'As of ') + fmtD(dstr(day));",
                        "$('cAsof').textContent = 'Plan for ' + fmtD(dstr(day));")
            s = must(s, "tip.innerHTML = `<b>${fmtD(f.date)}</b> · actual <b>${pct(f.summary.overall)}</b> · planned ${pct(f.planned.overall)}`;",
                        "tip.innerHTML = `<b>${fmtD(f.date)}</b> · planned <b>${pct(f.planned.overall)}</b>`;")
            s = must(s, "$('cSrc').textContent = REAL ? `Programme: ${tl.source} (data date ${fmtD(tl.data_date)}). ${tl.actual_note} Order of work fronts assumed (drawing order, all arms in parallel).`",
                        "$('cSrc').textContent = REAL ? `The contractor's programme (${tl.source}), played day by day: the planned order of work, not a record of work done. Order of work fronts assumed (drawing order, all arms in parallel).`")
        dst.write_text(s, encoding='utf-8')
    else:
        shutil.copyfile(f, dst)
print('web scripts', len(list((T / 'web').glob('*.js'))))

# ------------------------------------------------------------------ the viewer (also the construction page)
s = paths((SRC / 'twin' / 'index.html').read_text(encoding='utf-8'))
s = head_inject(s, '#progbtn,#livebtn,#prog,#livep,#livec,#updform,#embchip,#embnav{display:none!important}')
s = must(s, '<div class="row" title="Hide all panels, bars and tips for screen recording',
         '<div class="row" style="display:none" title="Hide all panels, bars and tips for screen recording')
i = s.index('<h3 style="margin-top:10px">Export 3D</h3>'); j = s.index('<div class="acts"><button class="btn" id="exGo">', i); j = s.index('</div>', j) + len('</div>')
s = s[:i] + '<div style="display:none">' + s[i:j] + '</div>' + s[j:]                    # Export 3D (GLB / DXF / PDF): hidden
# the top-view PDF rows that follow it: hidden as well (no downloads on the website)
i = s.index('<div class="row" style="font-size:11.5px"><span>PDF extent</span>'); j = s.index('id="pdfGo"', i); j = s.index('</div>', j) + len('</div>')
s = s[:i] + '<div style="display:none">' + s[i:j] + '</div>' + s[j:]
s = strip_credit(s)
s = must(s, "function setStudio(on) { document.body", "function setStudio(on) { on = false; document.body")
# no vehicles on the website's 3D views (user, 07-12-2026): the Traffic switch starts off (it can still be turned on in View)
s = must(s, '<input type="checkbox" id="tTraffic" checked>', '<input type="checkbox" id="tTraffic">')
s = must(s, "function download(name, blob) {", "function download(name, blob) { return; /* downloads disabled on the website */")
s = must(s, "if (PID) import('/twin3d/web/live-twin.js')", "if (false) import('/twin3d/web/live-twin.js')")
# the construction page: same viewer, opened with ?construction (the app serves it at /construction)
s = must(s, "location.pathname.replace(/\\/$/, '') === '/construction'",
            "(location.pathname.replace(/\\/$/, '') === '/construction' || new URLSearchParams(location.search).has('construction'))")
# website deep links: a close view of the rotary, and the two-circle build-up round the rotary (#seq, inject/twin_seq.js)
s = must(s, "    const hp = new URLSearchParams(location.hash.slice(1));", NL.join([
    "    const hp = new URLSearchParams(location.hash.slice(1));",
    "    if (hp.has('rotary')) { finishBuild(true); const k = rotaryCentre(); orbitAnim = null; controls.target.set(k.x, 6, k.z); camera.position.set(k.x + 150, 125, k.z + 190); controls.update(); }",
    "    if (hp.has('seq')) { finishBuild(true); seqStart(); }"]))
s = must(s, "function loop() {", (INJ / 'twin_seq.js').read_text(encoding='utf-8') + NL + "function loop() {")
s = must(s, "  const dt = Math.min(0.05, clock.getDelta());" + NL, "  const dt = Math.min(0.05, clock.getDelta());" + NL + "  if (SEQ.on) seqTick(dt);" + NL)
(T / 'twin' / 'index.html').write_text(s, encoding='utf-8')
print('twin/index.html', len(s))

# ------------------------------------------------------------------ the three pages built on today's structure
HIDE = '#devcredit{display:none!important}'
for name in ['existing-road.html', 'dismantling.html', 'existing-road-utility.html']:
    s = paths((SRC / 'web' / name).read_text(encoding='utf-8'))
    extra = HIDE
    # no vehicles: the cars this page runs on today's flyover routes are hidden as well
    s = must(s, "carIM.count = cars.length; G('today').add(carIM);", "carIM.count = cars.length; carIM.visible = false; G('today').add(carIM);")
    if name == 'existing-road-utility.html':
        extra += '#repLink,section:has(> #feed),section:has(> #survey){display:none!important}'   # site reports and surveys are entered in the app, not here
        s = must(s, "fetch(`/api/projects/${encodeURIComponent(UPID)}/obstacles`, { cache",
                    "fetch(`/twin3d/projects/${encodeURIComponent(UPID)}/obstacles.json`, { cache")   # the website's record (none yet)
        s = must(s, "function connectLive() {", "function connectLive() { $('liveTx').textContent = 'website record'; return;")   # no live push without the app server
        # the latest drawing uploaded to the website (?data=<url>), else the one published with the site
        # ?only=<dept> (the Tree cutting page uses only=tree): that department alone, everything else in the panels and layers hidden
        s = must(s, "$('ttl').textContent = 'Utility shifting · live progress';",
                    "const ONLY = (q => ['tree', 'bescom', 'bwssb', 'other'].includes(q) ? q : null)(new URLSearchParams(location.search).get('only'));" + NL +
                    "if (ONLY) document.documentElement.dataset.only = ONLY;" + NL +
                    "$('ttl').textContent = ONLY === 'tree' ? 'Tree cutting · live progress' : 'Utility shifting · live progress';")
        s = must(s, "  const obs = U.util.filter(u => u.row); let done = 0, prog = 0, blk = 0;",
                    "  const obs = U.util.filter(u => u.row && (!ONLY || DEPTS[ONLY].kinds.includes(u.k))); let done = 0, prog = 0, blk = 0;")
        s = must(s, "of ${obs.length} obstacles inside the barricades cleared",
                    "of ${obs.length} ${ONLY === 'tree' ? 'trees' : ONLY ? DEPTS[ONLY].short + ' items' : 'obstacles'} inside the barricades ${ONLY === 'tree' ? 'cut or transplanted' : 'cleared'}")
        s = must(s, "  if (ao) { const i = DATES.findLastIndex(d => d <= ao); if (i >= 0) setAsOf(i); } if (dq && DEPTS[dq]) setDept(dq); }",
                    "  if (ao) { const i = DATES.findLastIndex(d => d <= ao); if (i >= 0) setAsOf(i); } if (dq && DEPTS[dq]) setDept(dq); }" + NL +
                    "if (ONLY) { setDept(ONLY); for (const k of ['pipe', 'survey', 'piles', 'barricades']) { const el = $('ly-' + k); if (el) { el.checked = false; el.closest('.row').style.display = 'none'; } if (groups[k]) groups[k].visible = false; } $('q').oninput(); $('views').querySelector('[data-v=\"BWSSB line\"]')?.remove(); const hh = $('liveDot')?.parentElement; if (hh?.firstChild) hh.firstChild.textContent = ONLY === 'tree' ? 'Tree clearance' : DEPTS[ONLY].short + ' clearance'; }")
        extra += ('html[data-only] #depts .dp:not(.on),html[data-only] #deptAll{display:none!important}'
                  'html[data-only] #depts .dp{pointer-events:none}')
        s = re.sub(r"fetch\(`/twin3d/projects/\$\{encodeURIComponent\(UPID\)\}/utility\.json`",
                   "fetch(new URLSearchParams(location.search).get('data') || `/twin3d/projects/${encodeURIComponent(UPID)}/utility.json`", s, count=1)
    if name == 'dismantling.html':
        # the website has no dismantling record yet and utility shifting is not complete: no "late" verdict, no such claim
        s = must(s, "Utility shifting completed Dec 2026 (Sl. 29): poles &amp; 11 kV line near the structure already shifted",
                    "Shown after utility shifting (Sl. 29, planned Dec 2026): poles &amp; 11 kV line near the structure moved")
        s = must(s, "<b class=\"num\" style=\"color:${behind ? '#c0392b' : '#2e7d4f'}\">${behind ? behind + ' late' : 'On track'}</b><small>${ahead} ahead · vs plan</small>",
                    "${(LOG?.entries || []).length ? `<b class=\"num\" style=\"color:${behind ? '#c0392b' : '#2e7d4f'}\">${behind ? behind + ' late' : 'On track'}</b><small>${ahead} ahead · vs plan</small>` : `<b class=\"num\">${dMode === 'plan' ? 'Plan' : 'Not started'}</b><small>no dismantling recorded yet</small>`}")
    s = strip_credit(head_inject(s, extra))
    (T / 'web' / name).write_text(s, encoding='utf-8')
    print('web/' + name, len(s))

# ------------------------------------------------------------------ project data (live files only, no backups)
def copy(pid, files, empty=None, transform=None):
    d = T / 'projects' / pid; d.mkdir(parents=True, exist_ok=True)
    for f in files:
        src = SRC / 'projects' / pid / f
        if not src.exists(): print('   missing', pid, f); continue
        if transform and f in transform:
            (d / f).write_text(json.dumps(transform[f](json.loads(src.read_text(encoding='utf-8'))), ensure_ascii=False), encoding='utf-8')
        else: shutil.copyfile(src, d / f)
    for f, v in (empty or {}).items():
        (d / f).write_text(json.dumps(v), encoding='utf-8'); print('  ', pid, f, '(no site record yet)')


def plan_only(tl):
    for c in (tl.get('schedule') or {}).values():
        for k in ('actual_start', 'actual_finish'): c.pop(k, None)
    for iv in (tl.get('intervals') or {}).values():
        for f in iv.get('frames', []): f['summary'] = dict(f.get('planned') or {})
    tl['data_date'] = None; tl['actual_note'] = ''; tl['slip_days'] = 0
    return tl


copy('baiyyappanahalli-elevated-rotary', ['data.json', 'labels.json', 'overrides.json', 'project.json', 'roadmarks_math.json', 'osm_rail.json',
     'components.json', 'baseline.json', 'schedule.json', 'construction_timeline.json'], {'roadmath.json': None}, {'construction_timeline.json': plan_only})
copy('existing-road-atgrade', ['data.json', 'labels.json', 'overrides.json', 'project.json', 'osm_rail.json', 'components.json', 'baseline.json'], {'roadmath.json': None})
copy('existing-road-3d', ['existing_road.json', 'barricades.json', 'demolition_plan.json', 'osm_buildings.json', 'osm_ground.json', 'osm_roads.json', 'project.json'],
     {'demolition_log.json': {'entries': []}})               # the app's log is simulated (dated 2027)
copy('utility-shifting-omr', ['utility.json', 'schedule_rotary.json', 'project.json', 'utility_summary.json'],
     {'obstacles.json': {'reports': []}})                    # the app's reports are marked DEMO DATA
print('projects', sum(f.stat().st_size for f in (T / 'projects').rglob('*') if f.is_file()) // 1024, 'KB')

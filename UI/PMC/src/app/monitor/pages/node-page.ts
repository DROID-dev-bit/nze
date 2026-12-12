import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Title } from '@angular/platform-browser';
import { map } from 'rxjs';
import { Auth, Drawing, GanttRow, Issue, MonitorApi, NodeDetail, NodeRow, SiteDoc, errorText } from '../api';
import { CalChip, ChartCanvas, PBar, PeriodState, RAG_COLOR, RagBadge, Ring, figNonZero, figTone, figText, fmt, heat, periodFig, qtyCols, rowTone, sCurveConfig, scheduleText, today, upfrontDefault } from '../ui';
import { ViewTabs } from './view-tabs';
import { StageLadder } from '../stage-ladder';
import { ActTable } from '../act-table';
import { MoneyPanel } from './money-panel';
import { NgTemplateOutlet } from '@angular/common';
import { Month, MonthBoard } from '../schedule';
import { PlanImage, SecureView } from '../secure-view';
import { ContentStore, clone, openPdfViewer } from '../content';
import { ActionPlan } from '../action-plan';
import { ItemEditor } from '../item-editor';

type Tab = 'abstract' | 'plan' | '3d' | 'progress' | 'docs';
/** the documents of a phase (public/assets/content/phase-docs.json): file names of the register, and an optional progress link */
interface PhaseDocCfg { lead?: string; docs: string[]; progressLink?: { label: string; url: string } | null }
/** one row of a phase's Documents tab */
interface PhaseDoc { title: string; sub: string; date: string | null; size: string | null; url: string; doc: SiteDoc | null }
interface PhaseText { lead: string; sections: { title: string; body: string[] }[] }
interface Twin3d { src: string; title: string; note: string; preview: string; help: string }
interface SiteCfg { planTab: string; progressTab: string; plans: PlanImage[]; twin: Twin3d; content: string; no2d?: boolean }

// the five 3D pages of the Corridor Twin Studio app, ported view-only under /twin3d (see port_pmc.py)
const ROAD = '/twin3d/web/existing-road.html?p=existing-road-3d';                 // today's structure on today's roads
const DISM = '/twin3d/web/dismantling.html?p=existing-road-3d';                   // the approved 30-day dismantling plan
const UTIL = '/twin3d/web/existing-road-utility.html?p=existing-road-3d';         // utilities on today's road
const TW = '/twin3d/twin/index.html?p=baiyyappanahalli-elevated-rotary';           // the finished design
const CON = `${TW}&construction`;
/** the construction progress viewer (rotary-live-progress-monitoring), fed by the progress recorded on this website */
const PG = '/progress3d/index.html';                                                 // the design built up by the contractor's programme
/** the real ground from the GTI bore logs (public/assets/data/soil/borelogs.json, tools/soil/borelog_to_json.py), in the utility drawing's frame */
const SOIL = '/soil3d/index.html';
const TWIN: Record<'utility' | 'demolition' | 'final', Twin3d> = {
  utility: { src: UTIL, preview: 'assets/plans/utility-today.jpg', title: 'Utilities on today’s road', note: 'Every pole, transformer, board, tree and the BWSSB line of the utility drawing, at true size on the road as it is today.', help: 'Drag to turn, right-drag to move, scroll to zoom · Underground view (U) shows the buried lines' },
  demolition: { src: ROAD, preview: 'assets/plans/existing-3d.jpg', title: 'The flyover today', note: 'The present flyover, ramps and loop on today’s roads.', help: 'Drag to turn, scroll to zoom · Walk at road level · Drive along the existing routes' },
  final: { src: `${TW}#skip&rotary`, preview: 'assets/plans/twin-aerial.jpg', title: 'The finished flyover', note: 'A design model of the proposed structure in its setting, not a record of work done.', help: 'Orbit: drag to turn, scroll to zoom · Walk, Drone, Aerial tour and Flyover ride from the bar at the bottom · keys 1 to 5 switch modes' },
};
const PLAN = {
  utility: { title: 'Existing utility map', src: 'assets/plans/utility-map.jpg', thumb: 'assets/plans/utility-map-thumb.jpg', card: 'assets/plans/utility-map-card.jpg', note: 'Existing services surveyed along the corridor, drawn over the at-grade plan.' },
  existing: { title: 'Existing plan (at grade)', src: 'assets/plans/existing-at-grade.jpg', thumb: 'assets/plans/existing-at-grade-thumb.jpg', card: 'assets/plans/existing-at-grade-card.jpg', note: 'The junction as it stands today: the present flyover, roads, footpaths, medians and buildings.' },
  concept: { title: 'Concept and alignment plan', src: 'assets/plans/concept-alignment.jpg', thumb: 'assets/plans/concept-alignment-thumb.jpg', card: 'assets/plans/concept-alignment-card.jpg', note: 'The proposed elevated rotary, its arms and ramps, drawn over the existing junction.' },
};
/** The existing ROB at IOC junction, from "IOC Junction Photos with Structure Details" (12-11-2026): what phase 7 removes. */
const IOC_ROWS = [
  { no: '1', name: 'ROB including approaches and obligatory span', len: 445, parts: ['Approach from Maruthi Sevanagara 169.00 m', 'Approach from Banasawadi 216.00 m', 'Obligatory span over the railway 60.00 m'], width: 'Structure 8.50 m · carriageway 7.50 m' },
  { no: '2', name: 'Loop towards Kammanahalli', len: 150, parts: [], width: 'Structure 6.50 m · carriageway 5.50 m' },
  { no: '3', name: 'Loop towards Baiyyappanahalli', len: 275, parts: [], width: 'Structure 6.50 m · carriageway 5.50 m' },
];
const IOC_PHOTOS: PlanImage[] = [
  [2, 'Aerial view of IOC junction'], [3, 'Aerial view of IOC junction, close-up of the loop'],
  [4, 'Approach from IOC junction towards Maruthi Sevanagara'], [5, 'Approach from IOC junction towards Maruthi Sevanagara'], [6, 'Approach from IOC junction towards Maruthi Sevanagara'],
  [7, 'Down ramp towards Kammanahalli (Banasawadi to the left, Maruthi Sevanagara to the right)'], [8, 'Down ramp towards Baiyyappanahalli'],
  [9, 'IOC junction'], [10, 'ROB at IOC junction, the arch span over the railway'], [11, 'ROB at IOC junction (Baiyyappanahalli to the left, Kammanahalli to the right)'],
  [12, 'Approach to IOC junction from Banasawadi'],
].map(([n, t]) => { const f = `assets/img/ioc-existing/p${String(n).padStart(2, '0')}`; return { title: t as string, src: f + '.jpg', thumb: f + '-t.jpg', note: 'Existing structure before dismantling · photo record of 12-11-2026' }; });

/** One view on the 3D tab: a drawing (img) or a 3D scene (src). */
interface View3d { key: string; group: string; short: string; title: string; sub: string; note: string; help: string; preview: string; icon: string; src?: string; img?: PlanImage; play?: boolean }
const STAGE = ['Before work', 'Today', 'How it is done', 'When finished', ''];
const HELP3D = 'Drag to turn, right-drag to move, scroll to zoom';
const HELP2D = 'Scroll or pinch to zoom · drag to move · double-click to zoom in';

/** Phases that carry drawings and the 3D model (the user's layout: abstract · existing plan · 3D view · progress). */
const SITE: Record<string, SiteCfg> = {
  '5': { planTab: 'Existing utility map', progressTab: 'Utility shifting progress', plans: [PLAN.utility, PLAN.existing], twin: TWIN.utility, content: 'phase-5' },
  '6': { planTab: '', progressTab: 'Tree cutting progress', plans: [], twin: TWIN.utility, content: 'phase-6', no2d: true },
  '7': { planTab: 'Existing plan', progressTab: 'Dismantling progress', plans: [PLAN.existing, PLAN.concept], twin: TWIN.demolition, content: 'phase-7' },
  '8': { planTab: 'Plans', progressTab: 'Work progress', plans: [PLAN.concept, PLAN.existing], twin: TWIN.final, content: 'phase-8' },
};

type SortKey = 'code' | 'name' | 'ev' | 'pv' | 'delay' | 'finish' | 'weight';

/** The page for any node of the tree: phase, sub-item or measurable activity. Clicking a sub-item opens the same page one level down. */
@Component({
  selector: 'm-node-page',
  imports: [RouterLink, FormsModule, NgTemplateOutlet, Ring, RagBadge, PBar, ChartCanvas, ViewTabs, MoneyPanel, StageLadder, MonthBoard, SecureView, ActTable, ActionPlan, CalChip],
  templateUrl: './node-page.html',
  host: { class: 'mon-page', '(document:keydown.escape)': 'photo.set(null); closeView()', '[class.fs-open]': '!!cur() || photo() !== null' },
})
export class NodePage {
  protected readonly fmt = fmt;
  protected readonly RAG_COLOR = RAG_COLOR;
  protected readonly steps = ['Not started', 'In progress', 'Submitted', 'Under review', 'Completed'];
  protected readonly auth = inject(Auth);
  protected readonly api = inject(MonitorApi);
  /** admin: the activity editor drawer */
  protected readonly editor = inject(ItemEditor);
  private readonly router = inject(Router);
  private readonly title = inject(Title);

  private readonly route = inject(ActivatedRoute);
  private readonly store = inject(ContentStore);
  private readonly id = toSignal(this.route.paramMap.pipe(map(p => +p.get('id')!)), { initialValue: 0 });
  private readonly tabQ = toSignal(this.route.queryParamMap.pipe(map(p => p.get('tab') as Tab | null)), { initialValue: null });
  protected readonly ganttRows = signal<GanttRow[]>([]);
  /** drawings and 3D for this phase, when it has them */
  protected readonly site = computed<SiteCfg | null>(() => { const d = this.d(); return d && d.breadcrumb.length === 1 ? SITE[d.node.code] ?? null : null; });
  protected readonly tab = computed<Tab>(() => {
    const t = this.tabQ();
    if (t === 'docs' && this.docCfg()) return 'docs';
    // every page opens on Progress (figures, activities, schedule); a phase with drawings also has Abstract, 2D and 3D
    return this.site() && t && ['abstract', 'plan', '3d'].includes(t) && !(t === 'plan' && this.site()!.no2d) ? t : 'progress';
  });
  /** documents of each phase, and the register they are read from */
  private readonly docMap = signal<Record<string, PhaseDocCfg>>({});
  private readonly register = signal<SiteDoc[] | null>(null);
  /** this phase's documents, when it has any (phase pages only) */
  protected readonly docCfg = computed<PhaseDocCfg | null>(() => { const d = this.d(); const c = d && d.breadcrumb.length === 1 ? this.docMap()[d.node.code] : null; return c?.docs?.length ? c : null; });
  /** the progress link of this phase, shown only when a url is set */
  protected readonly docLink = computed(() => { const l = this.docCfg()?.progressLink; return l?.url ? l : null; });
  protected readonly docRows = computed<PhaseDoc[]>(() => {
    const c = this.docCfg(), reg = this.register() ?? []; if (!c) return [];
    const norm = (x: string) => decodeURIComponent(x).toLowerCase().replace(/^.*\//, '');
    const seen = new Set<string>();
    return c.docs.filter(f => !seen.has(norm(f)) && !!seen.add(norm(f))).map(f => {
      const d = reg.find(x => norm(x.fileName) === norm(f) || norm(x.url) === norm(f)) ?? null;
      return d ? { title: d.title, sub: this.docSub(d), date: d.docDate, size: d.printSize, url: this.api.docUrl(d), doc: d }
               : { title: f.replace(/\.[^.]+$/, ''), sub: '', date: null, size: null, url: encodeURI('assets/docfiles/' + f), doc: null };
    });
  });
  protected readonly text = signal<PhaseText | null>(null);
  protected readonly textEdit = signal<PhaseText | null>(null);
  /** the 3D models are heavy: pictures first, a model loads only when its view is opened */
  private readonly qp = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  /** the view open full screen (?view=): a step in the browser history, so Back closes it */
  protected readonly view = computed(() => this.qp().get('view'));
  private openedHere = false;
  /** every drawing read by the website, newest first, and the one chosen with the date picker (?dw=<id>, else the latest) */
  protected readonly drawings = signal<Drawing[]>([]);
  protected readonly shown = computed(() => { const id = +(this.qp().get('dw') ?? 0); return (id && this.drawings().find(x => x.id === id)) || this.drawing(); });
  /** the views of this phase: before work, today (from the recorded progress), how the work is done, the finished design */
  protected readonly views = computed<View3d[]>(() => {
    const c = this.site(), d = this.d(); if (!c || !d) return [];
    const g = (code: string) => this.ganttRows().find(r => r.code === code);
    const asOf = fmt.date(d.asOf);
    const existing3d = (title: string, sub: string): View3d => ({ key: 'e3', group: 'Before work', short: 'Existing 3D', title, sub, note: 'The present rail over-bridge, ramps, loop and box underpass from the Utility Details drawing, on today\u2019s roads from the at-grade plan. Deck level and arch heights are typical values, not surveyed levels.', help: HELP3D + ' · Walk at road level · Drive along the existing routes', preview: 'assets/plans/existing-3d.jpg', icon: 'bi-box', src: `${ROAD}&view=Bird%20view` });
    const existingTop: View3d = { key: 'et', group: 'Before work', short: 'From above', title: 'Today from above', sub: 'The junction straight down, north up', note: 'Today\u2019s structure and roads seen straight down.', help: HELP3D, preview: 'assets/plans/existing-top.jpg', icon: 'bi-grid', src: `${ROAD}&view=Top` };
    const utilViews = (why: string): View3d[] => this.utilFor(why);
    if (d.node.code === '7') {
      const r = g('7.2'), f = r?.ev ?? 0, plan = r?.baselineStart ? `planned ${fmt.date(r.baselineStart)} to ${fmt.date(r.baselineFinish)}` : 'not yet scheduled';
      const recorded = f > 0 ? `${fmt.pct(f)} of the 6,545 m\u00b2 recorded as dismantled up to ${asOf}.` : `No dismantling has been recorded yet (${plan}): the structure stands as it is.`;
      return [
        f > 0
          ? { key: 'e3', group: 'Today', short: 'Today 3D', title: 'The flyover today', sub: recorded, note: `${recorded} Parts are shown removed in the order of the approved plan (day ${Math.round(f * 30)} of 30); it is not a survey of which span is down.`, help: HELP3D, preview: 'assets/plans/dismantling-plan.jpg', icon: 'bi-box', src: `${DISM}&mode=plan&day=${Math.round(f * 30)}&view=Bird%20view` }
          : { ...existing3d('The flyover today', recorded), group: 'Today' },
        { key: 'dp', group: 'How it is done', short: 'Dismantling plan', title: 'Dismantling plan, day by day', sub: `The approved 30-day plan · ${plan}`, note: 'The approved plan played day by day: barriers lifted out by truck crane, arches, hangers and deck saw-cut and craned onto trailers off the railway, piers, ramps, loop and box broken top-first by excavators, inside 3 m safety barricades. An illustration of the method, not a record of work done.', help: 'Play, pause or step a day on the timeline · drag to look around at any time', preview: 'assets/plans/dismantling-plan.jpg', icon: 'bi-play-circle', src: `${DISM}&mode=plan&view=Bird%20view`, play: true },
      ];
    }
    if (d.node.code === '8') {
      return [
        existing3d('The junction today', 'The present flyover, before the new rotary'),
        this.soilView(),
        { key: 'cs', group: 'How it is done', short: 'Construction plan', title: 'Construction plan, day by day', sub: 'The contractor\u2019s programme on the design model', note: 'The finished design built up in the order of the contractor\u2019s programme: piles and caps, piers, girders lifted by crane, deck slab, barriers and surfacing, with the cranes and plant at each work front. The planned order of work, not a record of work done.', help: 'Play, pause or drag the timeline · drag to look around at any time', preview: 'assets/plans/construction-plan.jpg', icon: 'bi-play-circle', src: CON, play: true },
        { key: 'fd', group: 'When finished', short: 'Finished', title: 'The finished flyover', sub: 'Walk, drive or fly round the completed design', note: TWIN.final.note, help: TWIN.final.help, preview: TWIN.final.preview, icon: 'bi-stars', src: `${TW}&v=fd#skip&rotary` },
      ];
    }
    if (d.node.code === '5') return [...utilViews(''), this.soilView()];
    if (d.node.code === '6') return this.treesFor();
    const t = c.twin;
    return [{ key: 'tw', group: '', short: '3D', title: t.title, sub: '', note: t.note, help: t.help, preview: t.preview, icon: 'bi-box', src: t.src }];
  });
  /** what the latest site drawing says about this phase, in plain words */
  protected readonly siteFacts = computed<string[]>(() => {
    const w = this.drawing(), s = w?.summary, code = this.d()?.node.code; if (!s) return [];
    const ch = w!.change, since = ch ? ` since ${fmt.date(ch.previous)}` : '';
    if (code === '5') return [
      `${s.utilities.inRow} of the ${s.utilities.total} utilities mapped stand inside the construction barricades and must be shifted or removed.`,
      ...(s.pipeline.totalM ? [`The BWSSB line runs ${fmt.num(s.pipeline.totalM)} m along the corridor, ${fmt.num(s.pipeline.inRowM ?? 0)} m of it inside the construction barricades, crossing ${s.pipeline.capsCrossed ?? 0} pile caps.`] : []),
      `${s.piles.blocked} piles cannot be done yet; ${s.blockedNearPipe.within1m ?? 0} of them are within 1 m of the BWSSB line.`,
      ...(ch && ch.utilitiesInRow ? [`${ch.utilitiesInRow < 0 ? Math.abs(ch.utilitiesInRow) + ' fewer' : ch.utilitiesInRow + ' more'} utilities inside the barricades${since}.`] : []),
    ];
    if (code === '8') return [
      `${s.statusTable.totalCompleted ?? s.piles.finished} piles finished${ch && ch.pilesFinished ? ` (${ch.pilesFinished > 0 ? '+' : ''}${ch.pilesFinished}${since})` : ''}, as per the drawing's status table.`,
      `${s.piles.blocked} piles cannot be done yet, mostly where the BWSSB line still runs (${s.blockedNearPipe.within1m ?? 0} within 1 m of it).`,
      ...(s.statusTable.workFront != null ? [`Work front towards SMVT: ${s.statusTable.workFront} piles.`] : []),
      ...(ch?.piersWithNewPiles.length ? [`New piles at ${ch.piersWithNewPiles.join(', ')}.`] : []),
    ];
    return [];
  });
    // utilities on the road (the drawing chosen with the date picker, else the latest uploaded; else the one published with the site) (the latest drawing uploaded to this website, else the one published with the site)
  protected utilFor(why: string): View3d[] {
    const dw = this.shown(), dwDate = dw ? fmt.date(dw.date) : null, latest = !!dw && dw.id === this.drawing()?.id;
    const data = dw?.summary ? `&data=${encodeURIComponent(this.api.drawingFile(dw.id, 'utility.json'))}` : '';
    const u = dw?.summary?.utilities, when = dwDate ? `drawing of ${dwDate}` : 'drawing of 04-12-2026';
    const note = `${u ? `${u.inRow} of the ${u.total} utilities of the ${when} stand inside the construction barricades. ` : ''}${why}No clearance has been reported on this website yet, so every utility is shown where the drawing places it today.`;
    return [
      { key: 'u3', group: 'Today', short: 'Utilities 3D', title: latest || !dw ? 'Utilities on today’s road' : `Utilities on ${dwDate}`, sub: when, note, help: TWIN.utility.help, preview: TWIN.utility.preview, icon: 'bi-box', src: `${UTIL}${data}&view=Junction` },
      { key: 'u2', group: 'Today', short: 'Utilities from above', title: 'Utilities from above', sub: when, note, help: TWIN.utility.help, preview: 'assets/plans/utility-top.jpg', icon: 'bi-grid', src: `${UTIL}${data}&view=Top` },
    ];
  }
  /** the real ground under the works: the bore logs of the GTI report, with the utilities of the chosen drawing in the same co-ordinates */
  protected soilView(): View3d {
    const dw = this.shown(), data = dw?.summary ? `&data=${encodeURIComponent(this.api.drawingFile(dw.id, 'utility.json'))}` : '';
    return { key: 'sp', group: 'Before work', short: 'Soil profile 3D', title: 'Soil profile (bore logs)', sub: 'GTI report · 90 boreholes at their true position and level',
      note: 'Every borehole of the GTI report at its surveyed position and top RL, coloured by stratum: filled up, soil / clay, weathered rock, hard rock. Between boreholes the top of weathered rock and of hard rock are interpolated, a guide rather than a survey. Show utilities lays the BWSSB line, culverts and poles of the utility drawing in the same co-ordinates.',
      help: HELP3D + ' · Hover a borehole for its log, click for the full log · Vertical scale 1× to 5×', preview: 'assets/plans/soil-profile.jpg', icon: 'bi-layers', src: `${SOIL}?view=Junction${data}` };
  }
  /** the Tree cutting page: the trees of the utility drawing alone on today's road, nothing else */
  protected treesFor(): View3d[] {
    const dw = this.shown(), dwDate = dw ? fmt.date(dw.date) : null, latest = !!dw && dw.id === this.drawing()?.id;
    const data = dw?.summary ? `&data=${encodeURIComponent(this.api.drawingFile(dw.id, 'utility.json'))}` : '';
    const when = dwDate ? `drawing of ${dwDate}` : 'drawing of 04-12-2026';
    const note = `Only the trees of the utility ${when} are shown: poles, lines, the BWSSB line and other services are hidden. No tree cutting has been reported on this website yet, so every tree is shown where the drawing places it today.`;
    return [{ key: 't3', group: 'Today', short: 'Trees 3D', title: latest || !dw ? 'Trees on today’s road' : `Trees on ${dwDate}`, sub: when, note, help: TWIN.utility.help, preview: 'assets/plans/trees-today.jpg', icon: 'bi-tree', src: `${UTIL}${data}&only=tree&view=Junction` }];
  }
  /** the latest daily drawing (utility sheet, piles) when one has been read */
  protected readonly drawing = signal<Drawing | null>(null);
  protected readonly sheet = computed<PlanImage | null>(() => {
    const dw = this.shown(); if (!dw?.summary?.hasSheet) return null;
    const f = (n: 'sheet.jpg' | 'sheet-thumb.jpg' | 'sheet-card.jpg') => this.api.drawingFile(dw.id, n);
    return { title: `Drawing of ${fmt.date(dw.date)}`, src: f('sheet.jpg'), thumb: f('sheet-thumb.jpg'), card: f('sheet-card.jpg'), note: `The utility drawing from site of ${fmt.date(dw.date)}, uploaded ${fmt.dateTime(dw.uploadedAt)}: pile status, utilities and the BWSSB line.` };
  });
  /** the drawings of the 2D tab, led by the latest sheet from site */
  protected readonly plans = computed<PlanImage[]>(() => {
    const c = this.site(); if (!c) return [];
    const sh = this.sheet(); return sh ? [sh, ...c.plans] : c.plans;   // the day's drawing sheet leads every phase's 2D tab
  });
  /** a stage or activity in plain words: done, behind, in progress, or not started yet (with its planned start) */
  protected st(r: GanttRow): { k: 'done' | 'behind' | 'ok' | 'later'; t: string; sub: string; short: string } {
    const m = r.baselineStart ? fmt.month(r.baselineStart) : '';
    if (r.ev >= 0.9999) return { k: 'done', t: 'Done', sub: 'complete', short: 'Done' };
    if (r.ev <= 0 && r.pv <= 0) return { k: 'later', t: 'Not started', sub: m ? `planned to start ${m}` : 'not started', short: m };
    const plan = `plan ${fmt.pct(r.pv)} by today`;
    return r.rag === 'Red' || r.rag === 'Amber' ? { k: 'behind', t: 'Behind', sub: plan, short: '' } : { k: 'ok', t: 'On track', sub: plan, short: '' };
  }
  /** the schedule (Excel) stage by stage, shown under the views: done against planned by today, every activity of the phase */
  // sub-items table: unit, total, completed (23 / 492), target % and achieved % for the chosen period, whole-row colour
  private readonly period = inject(PeriodState);
  protected fig(r: NodeRow) { return periodFig(r, this.period.key()); }
  protected readonly qty = qtyCols;
  protected readonly tone = rowTone;
  protected readonly fv = figTone;
  protected readonly hc = heat;
  protected readonly fp = figText;
  protected readonly fz = figNonZero;
  protected readonly sched = scheduleText;
  protected round(v: number): number { return Math.round(v * 1000) / 1000; }
  protected readonly schedule = computed(() => {
    const d = this.d(); if (!d || !this.site()) return [];
    const rs = this.ganttRows().filter(r => r.code.startsWith(d.node.code + '.'));
    return rs.filter(r => r.depth === 1).map(r => ({ r, kids: rs.filter(x => x.parentId === r.id) }));
  });
  /** the 2D tab: the drawings, then today seen from straight above; the 3D tab: everything else */
  protected readonly list2d = computed<View3d[]>(() => {
    const sh = this.sheet();
    const plans = this.plans().map((p, i): View3d => {
      const [group, short] = p === sh ? ['Today', 'Site drawing'] : p === PLAN.concept ? ['When finished', 'Proposed plan'] : p === PLAN.utility ? ['Before work', 'Utility map'] : ['Before work', 'Existing plan'];
      return { key: 'p' + i, group, short, title: p.title, sub: '', note: p.note ?? '', help: HELP2D, preview: p.thumb, icon: 'bi-map', img: p };
    });
    const all = [...plans, ...this.views().filter(v => !v.img && v.icon === 'bi-grid')];
    return all.sort((x, y) => STAGE.indexOf(x.group) - STAGE.indexOf(y.group));
  });
  protected readonly list3d = computed(() => this.views().filter(v => !v.img && v.icon !== 'bi-grid'));
  /** the 3D tab opens on today when there is a today */
  protected readonly def3d = computed(() => this.list3d().find(v => v.group === 'Today') ?? this.list3d()[0]);
  /** the Progress tab: today's state as recorded on this website, in 3D and seen from above */
  protected readonly progressViews = computed<View3d[]>(() => {
    const d = this.d(); if (!d || !this.site()) return [];
    if (d.node.code === '8') return this.utilFor('Piles near utilities still in place cannot be bored: the pile status layer shows which. ').filter(v => v.key === 'u3');   // the one live utilities page
    if (d.node.code === '6') return this.treesFor();
    if (d.node.code === '7') return this.utilFor('Poles, lines and trees round the structure must be shifted before dismantling starts. ').filter(v => v.key === 'u3');   // the one live utilities page
    return [];
  });
  protected readonly list = computed(() => this.tab() === 'progress' ? this.progressViews() : this.tab() === '3d' ? this.list3d() : this.list2d());
  /** the view open full screen, if any */
  protected readonly cur = computed(() => this.list().find(v => v.key === this.view()) ?? null);
  protected readonly d = signal<NodeDetail | null>(null);
  /** Construction page: the dismantling activities (phase 7), shown first as DISMANTLING PROGRESS */
  protected readonly dismantle = signal<NodeDetail['children'] | null>(null);
  /** Construction page: the dismantling photos too (dismantling is the first row of its PROGRESS table) */
  private readonly dismantlePhotos = signal<NodeDetail['photos']>([]);
  protected readonly sitePhotos = computed(() => {
    const d = this.d(); if (!d) return [];
    const extra = d.node.code === '8' && d.breadcrumb.length === 1 ? this.dismantlePhotos() : [];
    const seen = new Set<number>(), out = [...d.photos, ...extra].filter(p => !seen.has(p.id) && !!seen.add(p.id));
    return out.sort((a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''));
  });
  private readonly loadDismantle = effect(() => {
    const d = this.d(); this.api.version();
    if (!d || d.node.code !== '8' || d.breadcrumb.length !== 1) { untracked(() => { this.dismantle.set(null); this.dismantlePhotos.set([]); }); return; }
    untracked(async () => {
      try {
        const s = await this.api.summary(), p = s.phases.find(x => x.code === '7'); if (!p) return;
        const n = await this.api.node(p.id); this.dismantle.set(n.children); this.dismantlePhotos.set(n.photos ?? []);
      } catch { this.dismantle.set(null); }
    });
  });
  /** Land Acquisition: its PROGRESS table ends with a TOTAL row (12-12-2026) */
  protected readonly isLand = computed(() => { const d = this.d(); return !!d && d.node.code === '4' && /land/i.test(d.node.name); });
  /** Utility Shifting: the PROGRESS table split by department (12-12-2026): BWSSB lines, BESCOM electrical items, and the general work */
  private isUtil(d: NodeDetail | null): boolean { return !!d && d.node.code === '5' && /utility/i.test(d.node.name); }
  private readonly utilGroup = (rows: NodeRow[]) => rows.find(r => r.childCount > 0 && /bescom/i.test(r.name) && !/map|inspection/i.test(r.name));
  /** the BESCOM group's own items (transformers, poles, lamp posts, 11 kV line), shown as the rows of the BESCOM table */
  private readonly utilKids = signal<{ id: number; rows: NodeRow[] } | null>(null);
  private readonly loadUtilKids = effect(() => {
    const d = this.d(); this.api.version();
    const g = this.isUtil(d) ? this.utilGroup(d!.children) : undefined;
    if (!g) { untracked(() => this.utilKids.set(null)); return; }
    untracked(async () => {
      try { const n = await this.api.node(g.id); this.utilKids.set({ id: g.id, rows: n.children }); } catch { this.utilKids.set(null); }
    });
  });
  protected readonly utilTables = computed(() => {
    const d = this.d(); if (!this.isUtil(d)) return null;
    const rows = this.rows(), g = this.utilGroup(rows), k = this.utilKids();
    const general = (r: NodeRow) => /map|inspection|survey/i.test(r.name);
    const bwssb = rows.filter(r => !general(r) && /water|sewage|sewer|bwssb|drain/i.test(r.name));
    const bescom = rows.filter(r => !general(r) && !bwssb.includes(r) && /bescom|transformer|pole|lamp|\bkv\b|electric|cable/i.test(r.name))
      .flatMap(r => r === g && k?.id === r.id && k.rows.length ? k.rows : [r]);
    const rest = rows.filter(r => !bwssb.includes(r) && !bescom.includes(r) && !(r === g && k?.id === r.id));
    return [
      { key: 'bwssb', title: 'BWSSB – Utility shifting progress', rows: bwssb },
      { key: 'bescom', title: 'BESCOM – Utility shifting progress', rows: bescom },
      { key: 'general', title: 'General – Utility mapping & joint inspection', rows: rest },
    ].filter(t => t.rows.length);
  });
  protected readonly error = signal<string | null>(null);
  protected readonly msg = signal<string | null>(null);
  protected readonly busy = signal(false);

  // table sorting
  protected readonly sort = signal<{ key: SortKey; dir: 1 | -1 }>({ key: 'code', dir: 1 });
  /** Total / Done / Balance columns only make sense when some row is a measured quantity. */
  protected readonly hasQty = computed(() => (this.d()?.children ?? []).some(r => r.total != null));
  protected readonly rows = computed(() => {
    const d = this.d(); if (!d) return [];
    const { key, dir } = this.sort();
    const v = (r: NodeRow): number | string => {
      switch (key) {
        case 'name': return r.name.toLowerCase();
        case 'ev': return r.ev; case 'pv': return r.pv; case 'weight': return r.weightPct;
        case 'delay': return r.status === 'Completed' ? -1e6 : (r.overdueDays * 1000 + (r.delayDays ?? 0));
        case 'finish': return r.plannedFinish ?? '9999';
        default: return r.sortOrder;
      }
    };
    return [...d.children].sort((a, b) => (v(a) < v(b) ? -1 : v(a) > v(b) ? 1 : 0) * dir);
  });
  /**
   * Work upfront (user request 13-12-2026: a "Work upfront" column after Total on the construction pages, e.g. Piles).
   * The activity's own figure from the activity master when set; else the defaults of the construction progress table
   * (piles 46; pile caps, piers and pier caps 6);
   * else the activity's total. Only on construction (phase 8) pages with measured rows.
   */
  protected readonly upfront = computed(() => {
    const d = this.d(); const out: Record<number, number> = {};
    if (!d || !/^8(\.|$)/.test(d.node.code) || !this.hasQty()) return out;
    for (const r of d.children) {
      const total = r.headline?.total ?? r.total ?? null;
      // a group row (e.g. "Piles (1000 mm dia)" = 11 steps) is not a quantity: only its own figure, never a default
      const v = r.workUpfront != null ? r.workUpfront : r.childCount > 0 ? null : upfrontDefault(r.name) ?? total;
      if (v != null) out[r.id] = v;
    }
    return out;
  });
  /** the same Work Upfront on an element's own page (e.g. Pile caps: 6), whose table is the element itself */
  protected readonly leafUpfront = computed(() => {
    const d = this.d(); const out: Record<number, number> = {};
    const n = d?.node;
    if (!n || !/^8(\.|$)/.test(n.code) || n.childCount > 0 || n.total == null) return out;
    const v = n.workUpfront != null ? n.workUpfront : upfrontDefault(n.name) ?? n.total;
    out[n.id] = v;
    return out;
  });
  protected sortBy(key: SortKey): void { this.sort.update(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 })); }

  protected readonly isLeaf = computed(() => (this.d()?.node.childCount ?? 1) === 0 && this.d()?.node.kind !== 'Summary');
  protected readonly isSummary = computed(() => this.d()?.node.kind === 'Summary');
  protected readonly scurve = computed(() => {
    const d = this.d(); if (!d || d.series.length < 2) return null;
    return sCurveConfig(d.series, d.asOf, { onPick: date => this.router.navigate(['/day', date > d.asOf ? d.asOf : date]) });
  });
  /** the month board shows when this item (or its sub-items) has planned dates */
  protected readonly hasPlan = computed(() => { const d = this.d(); return !!d && this.ganttRows().some(r => r.id === d.node.id); });

  // ---- progress entry (engineers)
  protected entry = { date: today(), qty: null as number | null, step: 1, remarks: '', file: null as File | null, caption: '', geo: false };
  // ---- item editor (admin)
  protected readonly editing = signal<'add' | 'edit' | null>(null);
  protected form: any = {};

  constructor() {
    effect(() => { const id = this.id(); this.api.version(); if (id) this.load(id); });
    effect(() => { this.api.version(); this.api.gantt(10).then(r => this.ganttRows.set(r), () => this.ganttRows.set([])); });
    effect(() => { this.api.version(); this.api.latestDrawing().then(x => this.drawing.set(x?.state === 'Ready' ? x : null), () => this.drawing.set(null)); });
    effect(() => { this.api.version(); this.api.drawings().then(l => this.drawings.set(l.filter(x => x.state === 'Ready').sort((a, b) => b.date.localeCompare(a.date))), () => this.drawings.set([])); });
    this.store.published<{ phases: Record<string, PhaseDocCfg> }>('phase-docs').then(f => this.docMap.set(f.phases ?? {}), () => {});
    effect(() => { if (this.docCfg()) { this.api.version(); untracked(() => this.api.docs().then(l => this.register.set(l), () => this.register.set([]))); } });
    effect(() => {
      const c = this.site(); this.api.version(); this.text.set(null); this.textEdit.set(null);
      if (c) this.store.load<PhaseText>(c.content).then(t => { if (this.site() === c) this.text.set(t.data); }, () => {});
    });
  }

  /** every tab is a step in the browser history: Back returns to the previous tab, then to the page before */
  protected setTab(t: Tab): void { if (t === this.tab()) return; this.router.navigate([], { queryParams: { tab: t === 'progress' ? null : t, view: null }, queryParamsHandling: 'merge' }); }
  /** the line under a document's title: its description (unless it repeats the title) and reference */
  private docSub(d: SiteDoc): string {
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const desc = d.description && norm(d.description) !== norm(d.title) ? d.description : '';
    const cat = ({ contract: 'Contract', drawings: 'Drawings', land: 'Land acquisition', epcscope: 'EPC scope', kride: 'K-RIDE', swr: 'South Western Railway', defence: 'Defence', bescom: 'BESCOM', bwssb: 'BWSSB' } as Record<string, string>)[d.section] ?? '';
    return [cat, desc, d.reference ? 'Ref. ' + d.reference : ''].filter(Boolean).join(' · ');
  }
  /** PDFs open in the site's viewer, as on the Documents page */
  protected openDoc(x: PhaseDoc): void { openPdfViewer(x.url, x.title); }
  /** the progress link: '?tab=…' opens a tab of this page, '/…' another page of the site */
  protected followLink(url: string): void {
    if (url.startsWith('?')) { const q = Object.fromEntries(new URLSearchParams(url.slice(1))); this.router.navigate([], { queryParams: { tab: null, view: null, ...q } }); }
    else this.router.navigateByUrl(url);
  }
  protected openView(key: string): void {
    const switching = !!this.view(); if (!switching) this.openedHere = true;
    this.bare.set(false); clearInterval(this.bareTimer);
    this.router.navigate([], { queryParams: { view: key }, queryParamsHandling: 'merge', replaceUrl: switching });
  }
  /** Hide panels: every panel, legend and label inside the 3D page (and the viewer inside it) is hidden, leaving the 3D only */
  protected readonly bare = signal(false);
  protected readonly iocRows = IOC_ROWS;
  protected readonly iocPhotos = IOC_PHOTOS;
  protected readonly iocTotal = IOC_ROWS.reduce((t, r) => t + r.len, 0);
  protected readonly photo = signal<number | null>(null);
  protected stepPhoto(d: number): void { const i = this.photo(); if (i !== null) this.photo.set((i + d + IOC_PHOTOS.length) % IOC_PHOTOS.length); }
  private bareTimer: ReturnType<typeof setInterval> | undefined;
  protected toggleBare(): void {
    this.bare.update(b => !b); this.applyBare();
    clearInterval(this.bareTimer); if (this.bare()) this.bareTimer = setInterval(() => this.applyBare(), 1500);   // panels a page adds later
  }
  private applyBare(): void {
    const on = this.bare(), skip = new Set(['SCRIPT', 'STYLE', 'LINK']);
    const walk = (doc: Document | null | undefined) => {
      if (!doc?.body || !doc.head) return;
      if (!doc.getElementById('pmc-bare-css')) { const st = doc.createElement('style'); st.id = 'pmc-bare-css'; st.textContent = 'html.pmc-bare [data-pmc-bare]{visibility:hidden!important}'; doc.head.appendChild(st); }
      doc.documentElement.classList.toggle('pmc-bare', on);
      if (on) {
        // keep each canvas (and frame) and the elements that hold it; hide everything beside them
        const keep = new Set<Element>();
        doc.querySelectorAll('canvas, iframe').forEach(c => { for (let e: Element | null = c; e && e !== doc.body; e = e.parentElement) keep.add(e); });
        const hide = (par: Element) => { for (const x of Array.from(par.children)) if (!keep.has(x) && !skip.has(x.tagName)) x.setAttribute('data-pmc-bare', ''); };
        hide(doc.body); keep.forEach(e => { if (e.parentElement) hide(e.parentElement); });
      }
      doc.querySelectorAll('iframe').forEach(f => { try { walk(f.contentDocument); } catch { /* another site */ } });
    };
    try { walk(document.querySelector<HTMLIFrameElement>('.fs iframe')?.contentDocument); } catch { /* not loaded yet */ }
  }
  protected closeView(): void {
    if (!this.view()) return;
    this.bare.set(false); clearInterval(this.bareTimer);
    if (this.openedHere) { this.openedHere = false; history.back(); }
    else this.router.navigate([], { queryParams: { view: null }, queryParamsHandling: 'merge', replaceUrl: true });
  }
  /** the date picker: which day's drawing the sheet and the utility views show */
  protected pickDrawing(id: number): void { this.router.navigate([], { queryParams: { dw: id === this.drawing()?.id ? null : id }, queryParamsHandling: 'merge', replaceUrl: true }); }
  /** the views that change with the chosen drawing */
  protected byDrawing(v: View3d): boolean { return v.key === 'u2' || v.key === 'u3' || v.key === 'sp' || (!!v.img && v.img === this.sheet()); }
  protected openCal(m: Pick<Month, 'key'> & { later?: boolean }): void { const d = this.d()!; this.router.navigate(['/gantt'], { queryParams: { month: m.later ? null : m.key, phase: d.breadcrumb[0].id } }); }
  protected editText(): void { this.textEdit.set(clone(this.text()!)); }
  protected paras(b: string[]): string { return b.join('\n\n'); }
  protected setParas(sec: { body: string[] }, v: string): void { sec.body = v.split(/\n\s*\n/).map(x => x.trim()).filter(Boolean); }
  protected async saveText(): Promise<void> {
    const t = this.textEdit(), c = this.site(); if (!t || !c) return;
    this.busy.set(true);
    try { await this.store.save(c.content, t); this.text.set(t); this.textEdit.set(null); } catch (e) { alert(errorText(e)); } finally { this.busy.set(false); }
  }

  private async load(id: number): Promise<void> {
    try {
      const d = await this.api.node(id);
      this.d.set(d);
      this.error.set(null);
      this.title.setTitle(`${d.node.name} | SSP Project Monitoring System`);
    } catch (e) {
      this.error.set(errorText(e));
    }
  }

  protected open(r: NodeRow): void { this.router.navigate(['/phase', r.id]); }


  // ---------------------------------------------------------------- engineer: record progress

  protected async saveEntry(): Promise<void> {
    const n = this.d()!.node;
    this.busy.set(true); this.msg.set(null);
    try {
      const r = await this.api.addEntry({
        workItemId: n.id, date: this.entry.date, remarks: this.entry.remarks,
        qty: n.kind === 'Quantity' ? this.entry.qty : null, statusStep: n.kind === 'Status' ? +this.entry.step : null,
      });
      if (this.entry.file) {
        let lat: number | undefined, lng: number | undefined;
        if (this.entry.geo && navigator.geolocation) {
          try {
            const pos = await new Promise<GeolocationPosition>((ok, ko) => navigator.geolocation.getCurrentPosition(ok, ko, { timeout: 8000 }));
            lat = pos.coords.latitude; lng = pos.coords.longitude;
          } catch { /* location refused: upload without it */ }
        }
        await this.api.upload(r.id, this.entry.file, this.entry.caption, lat, lng);
      }
      this.msg.set('Saved as a draft. It will count in the public figures once a PMC engineer verifies it.');
      this.entry = { date: today(), qty: null, step: 1, remarks: '', file: null, caption: '', geo: false };
      this.api.changed();
    } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }

  protected pickFile(ev: Event): void { this.entry.file = (ev.target as HTMLInputElement).files?.[0] ?? null; }

  protected async verify(id: number, ok: boolean): Promise<void> {
    try {
      if (ok) await this.api.verify(id);
      else { const why = prompt('Reason for rejecting (the engineer will see this):'); if (!why) return; await this.api.reject(id, why); }
      this.api.changed();
    } catch (e) { alert(errorText(e)); }
  }

  protected async withdraw(id: number): Promise<void> {
    const why = prompt('Reason for deleting this entry (kept in the audit trail):')?.trim(); if (!why) return;
    try { await this.api.deleteEntry(id, why); this.api.changed(); } catch (e) { alert(errorText(e)); }
  }

  /** closes an issue today (the rest of it unchanged) */
  protected async closeIssue(i: Issue): Promise<void> {
    if (!confirm(`Close the issue "${i.title}" today?`)) return;
    try {
      await this.api.updateIssue(i.id, { workItemId: i.workItemId, title: i.title, details: i.details, owner: i.owner, severity: i.severity,
        raisedOn: i.raisedOn, dueOn: i.dueOn, closedOn: today(), escalatedTo: i.escalatedTo });
      this.api.changed();
    } catch (e) { alert(errorText(e)); }
  }

  // ---------------------------------------------------------------- admin: edit the tree

  protected startAdd(): void {
    const n = this.d()!.node;
    this.form = { name: '', kind: 'Quantity', unit: 'Acres', totalQty: null, weight: null, plannedStart: n.plannedStart, plannedFinish: n.plannedFinish, description: '', code: '' };
    this.editing.set('add');
  }

  protected async startEdit(): Promise<void> {
    const n = this.d()!.node;
    const all = await this.api.items();
    const w = all.find(x => x.id === n.id)!;
    this.form = { ...w, totalQty: w.totalQty, weight: w.weight };
    this.editing.set('edit');
  }

  protected async saveItem(): Promise<void> {
    const n = this.d()!.node;
    const f = this.form;
    const body = {
      parentId: this.editing() === 'add' ? n.id : f.parentId, name: f.name, code: f.code || null, kind: f.kind, unit: f.unit || null,
      totalQty: f.totalQty === '' ? null : f.totalQty, weight: f.weight === '' || f.weight == null ? null : +f.weight,
      plannedStart: f.plannedStart || null, plannedFinish: f.plannedFinish || null, description: f.description || null,
    };
    this.busy.set(true);
    try {
      if (this.editing() === 'add') await this.api.createItem(body as any);
      else await this.api.updateItem(n.id, body as any);
      this.editing.set(null);
      this.api.changed();
    } catch (e) { alert(errorText(e)); } finally { this.busy.set(false); }
  }

  protected async remove(r: NodeRow | null): Promise<void> {
    const t = r ?? this.d()!.node;
    if (!confirm(`Remove "${t.code} ${t.name}"${t.childCount ? ' and its ' + t.leafCount + ' activities' : ''} from the progress figures?\nNothing is erased: an admin can restore it from the Workspace.`)) return;
    try {
      await this.api.deleteItem(t.id);
      if (!r) this.router.navigate(t.parentId ? ['/phase', t.parentId] : ['/']);
      this.api.changed();
    } catch (e) { alert(errorText(e)); }
  }

  protected async moveBy(r: NodeRow, delta: number): Promise<void> {
    const list = [...this.d()!.children].sort((a, b) => a.sortOrder - b.sortOrder);
    const i = list.findIndex(x => x.id === r.id) + delta;
    if (i < 0 || i >= list.length) return;
    try { await this.api.moveItem(r.id, r.parentId, i); this.api.changed(); } catch (e) { alert(errorText(e)); }
  }
}

import { ApplicationRef, Component, DestroyRef, ElementRef, HostListener, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Entry, GanttRow, HOSTED, MonitorApi, SeriesPoint } from './api';
import { dayNum, fmt, heat, isoOf } from './ui';

/*
 * The work calendar: the approved plan read month by month and day by day, and only facts — what was due, what was
 * done, what is still open. Nothing here projects a finish date. Dates are the frozen baseline, the same plan every
 * other page measures delay against.
 */

export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface Month { key: string; y: number; m: number; s: number; f: number; label: string; title: string; now: boolean; past: boolean; later?: boolean }
/** A measurable activity with its planned window as day numbers; af = the day it was completed, when the record shows it. */
export interface Act { r: GanttRow; s: number; f: number; done: boolean; af: number | null }
export type CellState = 'none' | 'met' | 'missed' | 'run' | 'plan';
export interface Cell { state: CellState; active: Act[]; due: Act[]; done: Act[]; late: Act[]; dueLater: Act[]; running: Act[]; starting: Act[]; finished: Act[]; overdue: Act[]; lateDone: Act[] }

const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function monthOf(y: number, m: number, t: number): Month {
  const s = dayNum(iso(y, m, 1)), f = dayNum(m === 11 ? iso(y + 1, 0, 1) : iso(y, m + 1, 1)) - 1;
  return { key: iso(y, m, 1).slice(0, 7), y, m, s, f, label: MON[m], title: `${MONTH[m]} ${y}`, now: t >= s && t <= f, past: f < t };
}
export function monthKeyOf(day: number): string { return isoOf(day).slice(0, 7); }

/** Leaves of the tree that carry a planned window. */
export function activities(rows: GanttRow[]): Act[] {
  return rows.filter(r => r.isLeaf && r.baselineStart && r.baselineFinish)
    .map(r => ({ r, s: dayNum(r.baselineStart!), f: dayNum(r.baselineFinish!), done: r.ev >= 0.9999, af: r.ev >= 0.9999 && r.actualFinish ? dayNum(r.actualFinish) : null }));
}

/** What a month holds for a set of activities, and the one word that sums it up. */
export function cellOf(acts: Act[], m: Month, t: number): Cell {
  // complete by the end of this period (an activity finished later counts as open in the periods before)
  const doneBy = (a: Act) => a.done && (a.af == null || a.af <= m.f);
  // an unfinished activity stays on the calendar after its planned finish, up to today, as overdue work;
  // one finished after its planned finish stays up to the day it was finished
  const end = (a: Act) => a.done ? Math.max(a.f, a.af ?? a.f) : a.s <= t ? Math.max(a.f, t) : a.f;
  const active = acts.filter(a => a.s <= m.f && end(a) >= m.s);
  const due = active.filter(a => a.f >= m.s && a.f <= m.f);
  const done = due.filter(doneBy);
  const late = due.filter(a => !doneBy(a) && a.f < t);
  const dueLater = due.filter(a => !doneBy(a) && a.f >= t);
  const overdue = active.filter(a => a.f < m.s && !doneBy(a));
  const lateDone = active.filter(a => a.f < m.s && doneBy(a));
  const running = active.filter(a => a.f > m.f);
  const starting = active.filter(a => a.s >= m.s);
  // the tile reads "finished / planned": of the activities on the calendar in this period, how many are complete by its end
  const finished = active.filter(doneBy);
  let state: CellState = 'none';
  if (active.length) {
    if (finished.length === active.length) state = 'met';                                   // green: all complete
    else if (late.length || overdue.length || (m.now && active.some(a => !a.done && a.s <= t && a.r.rag === 'Red'))) state = 'missed';   // red: delayed
    else if (m.s > t) state = 'plan';                                                       // white: not started yet (future)
    else state = 'run';                                                                     // orange: in progress
  }
  return { state, active, due, done, late, dueLater, running, starting, finished, overdue, lateDone };
}

/**
 * The weeks of a month as the action plan counts them (Action Plan 04-12-2026, ActionPlanImporter):
 * W1 = days 1-7, W2 = 8-14, W3 = 15-21, W4 = 22 to the end of the month.
 */
export function planWeeks(y: number, m: number): { wk: number; s: number; f: number }[] {
  const mo = monthOf(y, m, 0);
  return [1, 2, 3, 4].map(k => ({ wk: k, s: mo.s + (k - 1) * 7, f: k === 4 ? mo.f : mo.s + k * 7 - 1 }));
}

/** A day of an activity (or of a group of activities): 0 = no work, 1 = planned, 2 = overdue (past its planned finish, unfinished), 3 = progress achieved. */
export type DayMark = 0 | 1 | 2 | 3;
/** Recorded work: activity id → day → quantity recorded that day (0 when the record carries no quantity). */
export type Worked = Map<number, Map<number, number>>;

/** The days work records show progress on: verified site entries (opening balances left out) and the day an activity was completed. */
export function workedDays(entries: Entry[], acts: Act[]): Worked {
  const w: Worked = new Map();
  const put = (id: number, d: number, q: number) => { let m = w.get(id); if (!m) w.set(id, m = new Map()); m.set(d, (m.get(d) ?? 0) + q); };
  for (const e of entries) if (!e.opening && e.state === 'Verified') put(e.workItemId, dayNum(e.date.slice(0, 10)), e.qty ?? 0);
  for (const a of acts) if (a.af != null) put(a.r.id, a.af, 0);
  return w;
}

/** The last day an activity stays on the calendar: its completion day; or, while unfinished and started, today (overdue work carried forward). */
export function carryEnd(a: Act, t: number): number { return a.done ? (a.af ?? a.f) : a.s <= t ? Math.max(a.f, t) : a.f; }

/** Day marks of a set of activities from day `from` to day `to`: achieved beats overdue, overdue beats planned. */
export function dayMarks(acts: Act[], from: number, to: number, t: number, worked: Worked): Uint8Array {
  const out = new Uint8Array(Math.max(0, to - from + 1));
  for (const a of acts) {
    const e = Math.min(carryEnd(a, t), to);
    for (let d = Math.max(a.s, from); d <= e; d++) { const k = d > a.f ? 2 : 1; if (out[d - from] < k) out[d - from] = k; }
    const wd = worked.get(a.r.id);
    if (wd) for (const d of wd.keys()) if (d >= from && d <= to) out[d - from] = 3;
  }
  return out;
}

/** Tree helpers over the schedule rows. */
export class Tree {
  readonly byId: Map<number, GanttRow>;
  readonly kids = new Map<number | null, GanttRow[]>();
  private readonly leafCache = new Map<number, Act[]>();
  readonly acts: Act[];
  constructor(readonly rows: GanttRow[]) {
    this.byId = new Map(rows.map(r => [r.id, r]));
    for (const r of rows) { const k = r.parentId ?? null; if (!this.kids.has(k)) this.kids.set(k, []); this.kids.get(k)!.push(r); }
    this.acts = activities(rows);
  }
  children(id: number | null): GanttRow[] { return this.kids.get(id) ?? []; }
  actsOf(id: number): Act[] {
    let v = this.leafCache.get(id); if (v) return v;
    const r = this.byId.get(id); if (!r) return [];
    v = r.isLeaf ? this.acts.filter(a => a.r.id === id) : this.children(id).flatMap(k => this.actsOf(k.id));
    this.leafCache.set(id, v); return v;
  }
  phaseOf(r: GanttRow): GanttRow { let p = r; while (p.parentId != null && this.byId.has(p.parentId)) p = this.byId.get(p.parentId)!; return p; }
}

export function sortRows(rows: GanttRow[]): GanttRow[] {
  const key = (c: string) => c.split('.').map(p => p.padStart(3, '0')).join('.');
  return [...rows].sort((a, b) => key(a.code).localeCompare(key(b.code)));
}

/** "1 Nov – 30 Nov 2026" */
export function windowText(a: Act): string {
  const s = isoOf(a.s), f = isoOf(a.f);
  return s.slice(0, 4) === f.slice(0, 4) ? `${+s.slice(8)} ${MON[+s.slice(5, 7) - 1]} – ${fmt.long(f)}` : `${fmt.long(s)} – ${fmt.long(f)}`;
}

const STATE_TEXT: Record<CellState, string> = {
  none: '', met: 'Completed: every activity planned this month is done', missed: 'Delayed: work due is still unfinished',
  run: 'In progress', plan: 'Planned for later: not started yet',
};

type Scale = 'day' | 'week' | 'month';
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** a column: a month, a week or a day (top = the band label that starts a new year or month) */
interface Period extends Month { top: string; we: boolean; /** month view: the action-plan week of the month (1-4) */ wk?: number; /** day view: the weekday */ dw?: string }
/** month view: a month heading over its four weeks */
interface MonthHead { key: string; label: string; year: string; title: string; now: boolean; later: boolean; span: number; mo: Month | null }
interface BoardRow { r: GanttRow | null; level: number; acts: Act[]; canOpen: boolean }
/** month view: one week of a row, as day strips and a figure */
interface WeekCell { marks: DayMark[]; any: boolean; future: boolean; check: boolean; tip: string;
  /** done and target of the week: quantities of a measured activity (qty), else activities progressed / scheduled (act) */
  done: number; target: number; kind: 'qty' | 'act'; pct: number | null }
/** month view, a month heading's figures for the top row */
interface MonthFig { done: number; target: number; unit: string; pct: number | null }
/** planned quantity of a measured activity, from its item page (total and planned-progress curve) */
interface QtyPlan { total: number; unit: string; s: number; fin: number; pts: [number, number][]; /** week start → planned quantity */ weeks: Map<number, number> }
/** planned share of a measured activity done by the end of day d, read off its planned-progress curve (straight between the points) */
function pvAt(q: QtyPlan, d: number): number {
  const p = q.pts; if (d < q.s || !p.length) return 0;
  let a: [number, number] = [q.s - 1, 0];
  for (const b of p) { if (b[0] <= a[0]) { a = b; continue; } if (d <= b[0]) return a[1] + (b[1] - a[1]) * (d - a[0]) / (b[0] - a[0]); a = b; }
  return a[1];
}
/**
 * The quantity the plan sets for each action-plan week. The planned curve is straight inside a week (weekly targets are
 * spread evenly over their days; without targets the whole span is straight), and every week holds at least one point
 * of the curve, so each week's quantity is read exactly from the point inside it.
 */
function weekTargets(q: QtyPlan): Map<number, number> {
  const out = new Map<number, number>(); let C = 0;
  const d0 = new Date(q.s * 86400000); let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
  for (let guard = 0; guard < 240; guard++) {
    for (const w of planWeeks(y, m)) {
      if (w.f < q.s || w.s > q.fin) continue;
      const a = Math.max(w.s, q.s), e = Math.min(w.f, q.fin);
      const ps = q.pts.filter(x => x[0] >= a && x[0] <= e), p = ps[ps.length - 1];
      const plan = Math.max(0, p ? (p[1] * q.total - C) / (p[0] - a + 1) * (e - a + 1) : pvAt(q, e) * q.total - C);
      out.set(w.s, plan); C += plan;
    }
    if (monthOf(y, m, 0).f >= q.fin) break;
    m++; if (m > 11) { m = 0; y++; }
  }
  return out;
}
/** quantities: up to 3 decimals, Indian grouping (the website's rule; the Excel keeps full precision) */
const qn = (v: number) => (Math.round(v * 1000) / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/**
 * Month board: rows are phases (or a phase's sub-items), columns are months, weeks or days. A large planner: it fills
 * the width of the page and the height of the window, scrolls both ways inside itself with the dates, the names and the
 * total row held in place, and can go full screen. Click a tile for the activities behind it; click a month for its calendar.
 */
@Component({
  selector: 'm-month-board',
  imports: [FormsModule],
  host: { class: 'wc-host' },
  template: `
    <div class="wc-wrap" #wrap [class.fs]="fs()">
    @if (grid(); as g) {
      <div class="wc-bar no-print">
        @if (fs()) { <b class="wc-fs-t" [title]="totalLabel()">{{ totalLabel() }}</b> }
        <div class="seg" role="group" aria-label="Scale">
          @for (k of SCALES; track k[0]) { <button type="button" [class.on]="scale() === k[0]" (click)="setScale(k[0])">{{ k[1] }}</button> }
        </div>
        <div class="wc-nav">
          <button type="button" class="ico" (click)="page(-1)" title="Earlier" aria-label="Earlier"><i class="bi bi-chevron-left"></i></button>
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="toToday()">Today</button>
          <button type="button" class="ico" (click)="page(1)" title="Later" aria-label="Later"><i class="bi bi-chevron-right"></i></button>
        </div>
        <label class="wc-jump">Jump to
          <select [ngModel]="pos().m" (ngModelChange)="jumpTo(pos().y, +$event)" aria-label="Month">
            @for (n of MONTHS; track $index) { <option [ngValue]="$index">{{ n }}</option> }
          </select>
          <select [ngModel]="pos().y" (ngModelChange)="jumpTo(+$event, pos().m)" aria-label="Year">
            @for (y of g.years; track y) { <option [ngValue]="y">{{ y }}</option> }
          </select>
        </label>
        <div class="wc-tools">
          @if (expandable().length) {
            <button type="button" class="wc-tb" (click)="toggleAll()" [title]="allOpen() ? 'Hide every sub-item' : 'Show every sub-item'">
              <i class="bi" [class]="allOpen() ? 'bi-arrows-collapse' : 'bi-arrows-expand'"></i><span class="lb">{{ allOpen() ? 'Collapse all' : 'Expand all' }}</span></button>
          }
          <button type="button" class="wc-tb" [class.on]="fs()" (click)="toggleFs()" [attr.aria-pressed]="fs()" [title]="fs() ? 'Exit full screen (Esc)' : 'Show the schedule full screen'">
            <i class="bi" [class]="fs() ? 'bi-fullscreen-exit' : 'bi-arrows-fullscreen'"></i><span class="lb">{{ fs() ? 'Exit full screen' : 'Full screen' }}</span></button>
        </div>
        <span class="wc-range">{{ rangeText() }}</span>
      </div>
      <div class="wc-board" #board role="grid" tabindex="0" [attr.aria-label]="'Work by ' + scale() + '. Arrow keys move sideways, Shift and the mouse wheel scroll sideways.'"
           [style.--cols]="g.months.length" [style.--cw.px]="CW[scale()]" [class]="'wc-board sc-' + scale()"
           (scroll)="onScroll()" (scrollend)="onScroll()" (wheel)="onWheel($event)" (keydown)="onKey($event)">
        <div class="wc-r wc-hd" role="row">
          <div class="wc-n" role="columnheader">{{ root() == null ? 'Phase' : 'Item' }}</div>
          @for (m of shown().cols; track m.key; let first = $first) {
            <button type="button" class="wc-m" role="columnheader" [class.now]="m.now" [class.yr]="m.top" [class.we]="m.we"
                    [style.grid-column-start]="first ? shown().a + 2 : null" (click)="head(m)" [title]="headTip(m)">
              @if (m.top) { <small>{{ m.top }}</small> }
              @if (m.dw) { <em class="dw">{{ m.dw }}</em> }
              <span>{{ m.label }}</span>
            </button>
          }
        </div>
        @for (b of visible(); track b.r?.id ?? 0) {
          <div class="wc-r" role="row" [class.tot]="!b.r" [class.l1]="b.level === 1" [class.l2]="b.level >= 2">
            <div [class]="'wc-n ' + rowTone(b)" role="rowheader" [style.--lv]="b.level">
              @if (b.canOpen) {
                <button type="button" class="tg" (click)="toggle(b.r!.id)" [attr.aria-expanded]="open().has(b.r!.id)" [title]="open().has(b.r!.id) ? 'Hide sub-items' : 'Show sub-items'">
                  <i class="bi" [class]="open().has(b.r!.id) ? 'bi-chevron-down' : 'bi-chevron-right'"></i></button>
              } @else { <span class="tg"></span> }
              @if (b.r) {
                <button type="button" class="nm" (click)="go(b.r.id)" [title]="'Open ' + b.r.code + ' ' + b.r.name"><span class="cd">{{ b.r.code }}</span><span class="tx">{{ b.r.name }}</span>@if (scale() === 'month' && unitOf(b)) { <span class="un">{{ unitOf(b) }}</span> }</button>
              } @else { <span class="nm"><b class="tx" [title]="totalLabel()">{{ totalLabel() }}</b></span> }
            </div>
            @for (m of shown().cols; track m.key; let first = $first) {
              @if (scale() === 'month' && !m.later) {
                @let w = week(b, m);
                <button type="button" class="wc-t wc-w wc-mo" role="gridcell" [class.nowc]="m.now" [style.grid-column-start]="first ? shown().a + 2 : null"
                        [disabled]="!w.any" (click)="pick(b, m)" [title]="w.tip" [attr.aria-label]="w.tip">
                  @if (w.any) {
                    @if (w.target > 0 || w.done > 0) {
                      @if (!w.future) { <span class="wb" aria-hidden="true"><i [style.width.%]="w.target > 0 ? (w.done / w.target * 100 > 100 ? 100 : w.done / w.target * 100) : 100"></i></span> }
                      <span class="wq" [class.fut]="w.future">
                        @if (w.check) { <i class="bi bi-check2"></i> }
                        @if (w.future) { <span class="tg">Target {{ qn(w.target) }}</span> }
                        @else { <b>{{ qn(w.done) }}</b><span class="tg">/{{ qn(w.target) }}</span>@if (w.pct != null) { <em [class.ok]="w.pct >= 100">{{ w.pct }}%</em> } }
                      </span>
                    } @else if (w.check) { <span class="wq"><i class="bi bi-check2"></i></span> }
                  }
                </button>
              } @else {
                @let x = cellAt(b, m);
                <button type="button" class="wc-t" role="gridcell" [class]="'wc-t s-' + x.c.state" [class.nowc]="m.now" [class.we]="m.we"
                        [style.grid-column-start]="first ? shown().a + 2 : null"
                        [disabled]="x.c.state === 'none'" (click)="pick(b, m)" [title]="x.tip">
                  @if (x.c.state !== 'none') { <span>{{ x.c.finished.length }}/{{ x.c.active.length }}</span> }
                </button>
              }
            }
          </div>
        }
      </div>
      @if (scale() === 'month') {
        <div class="wc-legend wc-lg-wk">
          <span class="wc-lg-k"><span class="wq"><b>24</b><span class="tg">/24</span><em class="ok">100%</em></span> Completed / Target for the month, as in the action plan (month total of W1–W4)</span>
          <span class="wc-lg-k"><span class="wb"><i style="width:60%"></i></span>Bar: completed against target</span>
          <span class="wc-lg-k"><span class="wq fut"><span class="tg">Target 24</span></span> Later months: target only</span>
          <span class="wc-lg-n">Measured activities: quantities in their unit. Groups: activities with progress recorded / activities scheduled that month.
            <span class="wc-keys">Scroll sideways with Shift + mouse wheel or the ← → keys.</span></span>
        </div>
      } @else {
        <div class="wc-legend">
          <span class="wc-lg-t">Each box: activities completed / activities planned that {{ unit() }} (click a box for what is pending)</span>
          <span><i class="s-met">4/4</i>Completed in time</span>
          <span><i class="s-run">2/5</i>In progress</span>
          <span><i class="s-missed">1/3</i>Delayed (work due still unfinished)</span>
          <span><i class="s-plan">0/6</i>Not started yet (later)</span>
          <span class="wc-lg-n wc-keys">Scroll sideways with Shift + mouse wheel or the ← → keys.</span>
        </div>
      }
    } @else { <div class="empty">No planned dates for this part of the work yet.</div> }

    @if (sel(); as s) {
      @let c = cell(s.b, s.m);
      <div class="rm-scrim" (click)="close()"></div>
      <aside class="rm-drawer" role="dialog" aria-modal="true" [attr.aria-label]="s.m.title">
        <header>
          <div class="min-w-0">
            <div class="eyebrow">{{ s.b.r ? s.b.r.code + ' ' + s.b.r.name : totalLabel() }}</div>
            <h2>{{ s.m.title }}</h2>
          </div>
          <button type="button" class="x" (click)="close()" aria-label="Close"><i class="bi bi-x-lg"></i></button>
        </header>
        <div class="dbody">
          <div class="wc-sum" [class]="'wc-sum s-' + c.state">
            <div><b>{{ c.finished.length }}/{{ c.active.length }}</b><span>completed / target</span></div>
            <div><b>{{ c.done.length }}/{{ c.due.length }}</b><span>due this {{ unit() }}, done</span></div>
            <div class="bad"><b>{{ c.late.length + c.overdue.length }}</b><span>unfinished</span></div>
            <div><b>{{ c.running.length }}</b><span>continuing</span></div>
          </div>
          <p class="wc-state">{{ stateText(c.state, unit()) }}</p>
          @if (c.late.length) {
            <h3>Due this {{ unit() }}, still unfinished</h3>
            <ul class="dkids">@for (a of c.late; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-behind">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>due {{ fmtLong(a.f) }} · {{ a.done && a.af ? 'completed ' + fmtLong(a.af) : fmt.days(today() - a.f) + ' ago' }}</small></span>
              <span class="mini"><i [style.width.%]="a.r.ev * 100" [style.background]="hc(a.r.ev)"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
          }
          @if (c.dueLater.length) {
            <h3>Due later this {{ unit() }}</h3>
            <ul class="dkids">@for (a of c.dueLater; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-ontrack">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>due {{ fmtLong(a.f) }}</small></span>
              <span class="mini"><i [style.width.%]="a.r.ev * 100" [style.background]="hc(a.r.ev)"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
          }
          @if (c.overdue.length) {
            <h3>Overdue from earlier, still unfinished {{ s.m.f < today() ? 'at the end of this ' + unit() : '' }}</h3>
            <ul class="dkids">@for (a of c.overdue; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-behind">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>was due {{ fmtLong(a.f) }}{{ a.done && a.af ? ' · completed ' + fmtLong(a.af) : '' }}</small></span>
              <span class="mini"><i [style.width.%]="a.r.ev * 100" [style.background]="hc(a.r.ev)"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
          }
          @if (c.lateDone.length) {
            <h3>Overdue work completed this {{ unit() }}</h3>
            <ul class="dkids">@for (a of c.lateDone; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-done">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>was due {{ fmtLong(a.f) }} · completed {{ fmtLong(a.af!) }}</small></span>
              <i class="bi bi-check-circle-fill ok"></i></button></li> }</ul>
          }
          @if (c.done.length) {
            <h3>Due this {{ unit() }}, completed</h3>
            <ul class="dkids">@for (a of c.done; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-done">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>due {{ fmtLong(a.f) }}</small></span>
              <i class="bi bi-check-circle-fill ok"></i></button></li> }</ul>
          }
          @if (c.running.length) {
            <h3>Continuing after this {{ unit() }}</h3>
            <ul class="dkids">@for (a of c.running; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" [class]="a.done ? 'st-done' : a.s > today() ? 'st-notdue' : 'st-ontrack'">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>{{ window(a) }}</small></span>
              <span class="mini"><i [style.width.%]="a.r.ev * 100" [style.background]="hc(a.r.ev)"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
          }
        </div>
        <footer>
          @if (!s.m.later && scale() === 'month') { <button type="button" class="btn btn-outline-secondary" (click)="dayByDay(s.m)">Day by day</button> }
          @if (s.b.r) { <button type="button" class="btn btn-primary" (click)="go(s.b.r.id)">Open {{ s.b.r.code }} <i class="bi bi-arrow-right"></i></button> }
        </footer>
      </aside>
    }
    </div>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .wc-wrap { min-width: 0; }
    /* the planner: full width, as tall as the window allows (never under 520px), scrolling both ways inside itself */
    .wc-board { --nw: 300px; --hh: 54px; --rh: 48px; overflow-x: auto; overflow-y: hidden;
      border-top: 1px solid var(--line); padding: 0; font-size: .86rem; scrollbar-width: auto; scroll-padding-left: var(--nw); scroll-padding-top: calc(var(--hh) + var(--rh)); outline: 0; }
    .wc-board:focus-visible { box-shadow: inset 0 0 0 2px #6f9ad6; }
    .wc-r { min-height: var(--rh); }
    .wc-hd { position: sticky; top: 0; z-index: 6; background: var(--th-bg); box-shadow: 0 1px 0 var(--line-2); }
    .wc-hd .wc-n { height: var(--hh); z-index: 7; font-size: .74rem; padding-left: 38px; }
    .wc-m { height: var(--hh); padding: 0 0 7px; font-size: .8rem; gap: 1px; border-left: 1px solid rgba(22, 35, 46, .05); }
    .wc-m span { font-variant-numeric: tabular-nums; line-height: 1.2; }
    .wc-m small { top: 5px; left: 7px; font-size: .7rem; }
    .wc-m .dw { font-style: normal; font-size: .62rem; font-weight: 600; text-transform: uppercase; letter-spacing: .03em; color: #8a96a6; line-height: 1; }
    .wc-m.now .dw { color: #c8443a; }
    .sc-month .wc-m span { font-size: .86rem; font-weight: 600; color: var(--ink-2); }
    .sc-month .wc-m.now span { color: #fff; }
    /* the total row stays under the dates */
    .wc-r.tot { position: sticky; top: var(--hh); z-index: 5; background: #f4f7fb; box-shadow: 0 2px 0 #dfe7f2; }
    .wc-r.tot > * { background-color: #f4f7fb; }
    /* names: 300px, the full name over up to two lines */
    .wc-n { height: var(--rh); gap: 4px; padding-right: 12px; padding-left: calc(8px + var(--lv, 0) * 16px); }
    .wc-n .tg { width: 26px; height: 26px; font-size: .78rem; }
    .wc-n .nm { white-space: normal; overflow: hidden; font-size: .88rem; line-height: 1.25; gap: 8px; align-items: center; }
    .wc-n .nm .tx { flex: 1 1 auto; min-width: 0; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: break-word; }
    .wc-n .nm .cd { font-size: .76rem; min-width: 26px; }
    .wc-n .nm .un { flex: none; font-size: .68rem; font-weight: 600; color: #4d6a92; background: #eef3fb; border-radius: 5px; padding: 1px 6px; }
    .wc-r.tot .wc-n .nm { font-size: .9rem; }
    .wc-r.l1 .wc-n .nm, .wc-r.l2 .wc-n .nm { font-size: .84rem; }
    /* tiles */
    .wc-t { height: var(--rh); padding: 4px 3px; border-left: 1px solid rgba(22, 35, 46, .04); }
    .wc-t::before { inset: 7px 6px; border-radius: 8px; }
    .wc-t span, .wc-t b { font-size: .84rem; }
    .wc-t.s-none::before { inset: 21px calc(50% - 9px); border-radius: 3px; height: 5px; }
    .sc-day .wc-t::before { inset: 7px 4px; border-radius: 7px; }
    .sc-day .wc-t span, .sc-day .wc-t b { font-size: .8rem; }
    .sc-day .wc-t.s-none::before { inset: 21px calc(50% - 8px); }
    .wc-t:not(:disabled):hover::before { transform: scale(1.05); }
    /* month view: Done / Target with the percentage, a slim bar under it */
    .wc-w { gap: 5px; padding: 6px 10px; }
    .wc-w .wq { height: auto !important; font-size: .9rem !important; gap: 3px; order: 1; line-height: 1.15; }
    .wc-w .wq b { font-size: .92rem; font-weight: 700; color: var(--navy); }
    .wq .tg { font-size: .8rem; font-weight: 500; color: #6b7a8c; }
    .wq.fut .tg { font-size: .84rem; color: #8a96a6; }
    .wq em { font-style: normal; margin-left: 4px; padding: 1px 6px; border-radius: 999px; font-size: .72rem; font-weight: 700; background: #e3edfb; color: #1f4f8f; }
    .wq em.ok { background: #2a6fc9; color: #fff; }
    .wc-w .wq .bi { font-size: .95rem; }
    .wb { display: block; order: 2; height: 5px; margin: 0 2px; border-radius: 999px; background: #e3eaf4; overflow: hidden; }
    .wb > i { display: block; height: 100%; border-radius: 999px; background: #2a6fc9; }
    /* toolbar */
    .wc-bar { padding: 10px 18px 12px; }
    .wc-tools { display: inline-flex; gap: 6px; }
    .wc-tb { display: inline-flex; align-items: center; gap: 7px; height: 34px; padding: 0 12px; border: 1px solid var(--line-2); border-radius: var(--r-sm); background: var(--surface); color: var(--ink-2); font-size: .8rem; font-weight: 600; white-space: nowrap; }
    .wc-tb:hover { background: #eef3fb; color: #1f4f8f; border-color: #c6d6ec; }
    .wc-tb.on { background: #1f4f8f; border-color: #1f4f8f; color: #fff; }
    .wc-tb .bi { font-size: .9rem; }
    .wc-fs-t { font-size: 1rem; font-weight: 700; color: var(--navy); max-width: 32ch; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    /* legend */
    .wc-lg-k { display: inline-flex; align-items: center; gap: 8px; }
    .wc-lg-k .wq { display: inline-flex; align-items: center; gap: 2px; font-size: .84rem; }
    .wc-lg-k .wq b { color: var(--navy); }
    .wc-lg-k .wb { width: 40px; margin: 0; }
    .wc-keys { color: #8a96a6; }
    .wc-lg-wk .wc-keys { margin-left: 8px; }
    /* full screen (the Fullscreen API, or a fixed overlay where the browser has none) */
    .wc-wrap.fs { position: fixed; inset: 0; z-index: 1035; display: flex; flex-direction: column; width: 100%; height: 100%; background: var(--surface); padding: 6px 6px 0; }
    .wc-wrap.fs .wc-board { flex: 1 1 auto; min-height: 0; max-height: none; overflow-y: auto; }
    .wc-wrap.fs .wc-legend { flex: none; }
    @media (max-width: 767px) { .wc-board { --nw: 190px; } }
    @media (max-width: 575px) {
      .wc-board { --nw: 156px; --rh: 46px; font-size: .8rem; }
      /* phones: the name takes the room (the code stays in the name's tooltip) */
      .wc-n { padding-left: calc(4px + var(--lv, 0) * 8px); padding-right: 6px; }
      .wc-n .nm { font-size: .78rem; gap: 5px; } .wc-n .nm .cd, .wc-n .nm .un { display: none; }
      .wc-wrap.fs .wc-legend { display: none; }
      .wc-r.tot .wc-n .nm, .wc-r.l1 .wc-n .nm, .wc-r.l2 .wc-n .nm { font-size: .78rem; }
      .wc-n .tg { width: 20px; }
      .wc-hd .wc-n { padding-left: 30px; }
      .wc-bar { padding: 8px 12px 10px; gap: 8px 10px; }
      .wc-tb { padding: 0 10px; } .wc-tb .lb { display: none; }
      .wc-wrap.fs .wc-board { max-height: none; }
      .wc-keys { display: none; }
    }
    @media print { .wc-r.tot { position: static; box-shadow: none; } .wc-board { max-height: none; } .wc-wrap.fs { position: static; } }
  `],
})
export class MonthBoard {
  protected readonly fmt = fmt;
  protected readonly hc = heat;
  private readonly router = inject(Router);
  private readonly appRef = inject(ApplicationRef);
  /** every schedule row (the whole tree) */
  readonly rows = input.required<GanttRow[]>();
  /** show the children of this item; null = the phases */
  readonly root = input<number | null>(null);
  readonly asOf = input.required<string>();
  readonly month = output<Month>();

  protected readonly SCALES: [Scale, string][] = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];
  /** column widths in px (CW record): every scroll position on the board is counted with these */
  protected readonly CW: Record<Scale, number> = { day: 56, week: 84, month: 120 };
  protected readonly MONTHS = MONTH;
  /** Day / Week / Month, like a calendar's views; kept for the session */
  protected readonly scale = signal<Scale>((sessionStorage.getItem('wc-scale-v2') as Scale) || 'day');
  protected readonly unit = computed(() => this.sel()?.m.wk ? 'week' : this.scale());
  private readonly board = viewChild<ElementRef<HTMLElement>>('board');
  private readonly wrap = viewChild<ElementRef<HTMLElement>>('wrap');
  /** the year and month at the left edge of the board (follows the scroll; drives the jump pickers) */
  protected readonly pos = signal<{ y: number; m: number }>({ y: 2026, m: 0 });
  protected readonly open = signal<Set<number>>(new Set());
  protected readonly sel = signal<{ b: BoardRow; m: Period } | null>(null);
  protected readonly today = computed(() => dayNum(this.asOf()));
  private readonly tree = computed(() => new Tree(sortRows(this.rows())));
  /** full screen: the browser's, or a fixed overlay (pseudo) where the browser cannot */
  protected readonly fs = signal(false);
  private pseudoFs = false;

  protected readonly totalLabel = computed(() => {
    const id = this.root(); const r = id == null ? null : this.tree().byId.get(id);
    return r ? (r.isLeaf ? r.name : 'All of ' + r.name) : 'Whole project';
  });

  private readonly scope = computed<Act[]>(() => { const id = this.root(); return id == null ? this.tree().acts : this.tree().actsOf(id); });

  protected readonly grid = computed(() => {
    const acts = this.scope(); if (!acts.length) return null;
    const t = this.today(), sc = this.scale();
    const s0 = Math.min(...acts.map(a => a.s));
    // the whole project: the contract period; maintenance years after it fold into one column
    const cap = this.root() == null ? Math.max(...acts.filter(a => a.f <= s0 + 3 * 365 + 31).map(a => a.f)) : Infinity;
    const f1 = Math.max(...acts.map(a => a.f));
    // unfinished work past its planned finish is carried forward to today, so the board always reaches today
    const carry = acts.some(a => !a.done && a.s <= t && a.f < t) ? t : -Infinity;
    const end = Math.max(Math.min(f1, cap), carry);
    const months: Period[] = [], heads: MonthHead[] = [];
    const d0 = new Date(s0 * 86400000);
    if (sc === 'month') {
      let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
      // one column per month: the month's totals, as in the action plan
      for (; ;) {
        const mo = monthOf(y, m, t); if (mo.s > end) break;
        months.push({ ...mo, top: months.length === 0 || m === 0 ? String(y) : '', we: false, label: MON[m] });
        m++; if (m > 11) { m = 0; y++; }
      }
    } else if (sc === 'week') {
      // the action plan's weeks of the month (W1 1-7, W2 8-14, W3 15-21, W4 22 to the end), as "This week" on the activity
      // tables and the work calendar count them (13-12-2026; they were Monday to Sunday, so the week figures did not agree)
      let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
      for (; ;) {
        const mo = monthOf(y, m, t); if (mo.s > end) break;
        for (const w of planWeeks(y, m)) {
          if (w.s > end) break;
          months.push({ key: isoOf(w.s), y, m, s: w.s, f: w.f, now: t >= w.s && t <= w.f, past: w.f < t, we: false,
            label: 'W' + w.wk, top: w.wk === 1 ? `${MON[m]} ${y}` : '',
            title: `W${w.wk} ${MON[m]} ${y}: ${fmt.long(isoOf(w.s))} – ${fmt.long(isoOf(w.f))}` });
        }
        m++; if (m > 11) { m = 0; y++; }
      }
    } else {
      // days run from the first of the first month
      let s = dayNum(iso(d0.getUTCFullYear(), d0.getUTCMonth(), 1));
      let lastMonth = -1;
      for (; s <= end;) {
        const f = s, d = new Date(s * 86400000), y = d.getUTCFullYear(), m = d.getUTCMonth(), dd = d.getUTCDate();
        const newMonth = y * 12 + m !== lastMonth; lastMonth = y * 12 + m;
        months.push({ key: isoOf(s), y, m, s, f, now: t >= s && t <= f, past: f < t, we: d.getUTCDay() === 0,
          label: String(dd), top: newMonth ? `${MON[m]} ${y}` : '', dw: WD[d.getUTCDay()],
          title: `${WD[d.getUTCDay()]} ${fmt.long(isoOf(s))}` });
        s = f + 1;
      }
    }
    if (f1 > end) {
      const s = months[months.length - 1].f + 1;
      months.push({ key: 'later', y: 0, m: 0, s, f: f1, label: 'Later', top: '', we: false, title: `${fmt.long(isoOf(s))} – ${fmt.long(isoOf(f1))}`, now: t >= s && t <= f1, past: f1 < t, later: true });
    }
    if (sc === 'month' && months[months.length - 1].later) { const l = months[months.length - 1]; heads.push({ key: 'later', label: 'Later', year: '', title: l.title, now: l.now, later: true, span: 1, mo: null }); }
    const years = [...new Set(months.filter(m => !m.later).map(m => m.y))];
    return { months, years, heads };
  });

  protected readonly visible = computed<BoardRow[]>(() => {
    const tr = this.tree(), id = this.root(), open = this.open();
    const node = id == null ? null : tr.byId.get(id) ?? null;
    const out: BoardRow[] = [{ r: null, level: 0, acts: this.scope(), canOpen: false }];
    const add = (r: GanttRow, level: number) => {
      const acts = tr.actsOf(r.id); if (!acts.length) return;
      const kids = tr.children(r.id).filter(k => tr.actsOf(k.id).length);
      out.push({ r, level, acts, canOpen: kids.length > 0 });
      if (open.has(r.id)) kids.forEach(k => add(k, level + 1));
    };
    if (node?.isLeaf) return out;
    tr.children(id).forEach(r => add(r, 0));
    return out.length === 2 ? out.slice(1) : out;
  });

  /** every row under the root that has sub-items (what "Expand all" opens) */
  protected readonly expandable = computed<number[]>(() => {
    const tr = this.tree(), id = this.root(), out: number[] = [];
    if (id != null && tr.byId.get(id)?.isLeaf) return out;
    const walk = (pid: number | null) => {
      for (const r of tr.children(pid)) {
        if (!tr.actsOf(r.id).length) continue;
        if (tr.children(r.id).some(k => tr.actsOf(k.id).length)) { out.push(r.id); walk(r.id); }
      }
    };
    walk(id);
    return out;
  });
  protected readonly allOpen = computed(() => { const e = this.expandable(), o = this.open(); return e.length > 0 && e.every(id => o.has(id)); });
  protected toggleAll(): void { this.open.set(this.allOpen() ? new Set() : new Set(this.expandable())); }

  // ---- columns drawn: day and week views draw only the columns near the scroll position (plus a margin on each side),
  // so a fully expanded board of several years of days stays quick; the grid itself always holds every column
  private static readonly CHUNK = 12;
  /** scroll position in chunks of CHUNK columns */
  private readonly sx = signal(0);
  /** width of the columns' part of the board, px */
  private readonly vw = signal(1400);
  private readonly printing = signal(false);
  protected readonly shown = computed<{ cols: Period[]; a: number }>(() => {
    const g = this.grid(); if (!g) return { cols: [], a: 0 };
    const n = g.months.length, sc = this.scale();
    if (sc === 'month' || this.printing() || n <= 72) return { cols: g.months, a: 0 };
    const C = MonthBoard.CHUNK, vis = Math.ceil(this.vw() / this.CW[sc]);
    const a = Math.min(Math.max(0, (this.sx() - 1) * C), Math.max(0, n - vis - 2 * C)), b = Math.min(n, a + vis + 3 * C);
    return { cols: g.months.slice(a, b), a };
  });

  protected cell(b: BoardRow, m: Period): Cell { return cellOf(b.acts, m, this.today()); }
  /** day and week tiles (and the month view's "Later" column), worked out once per drawn column */
  private readonly cells = computed(() => {
    const out = new Map<number, Map<string, { c: Cell; tip: string }>>();
    const sc = this.scale(), cols = this.shown().cols.filter(m => sc !== 'month' || m.later), t = this.today();
    for (const b of this.visible()) {
      const row = new Map<string, { c: Cell; tip: string }>();
      for (const m of cols) { const c = cellOf(b.acts, m, t); row.set(m.key, { c, tip: this.tip(b, m, c) }); }
      out.set(b.r?.id ?? 0, row);
    }
    return out;
  });
  protected cellAt(b: BoardRow, m: Period): { c: Cell; tip: string } {
    const hit = this.cells().get(b.r?.id ?? 0)?.get(m.key); if (hit) return hit;
    const c = this.cell(b, m); return { c, tip: this.tip(b, m, c) };
  }

  // ---- month view: recorded work day by day, and the planned quantity of measured activities
  private readonly api = inject(MonitorApi);
  /** verified site entries (the website copy carries the last 26 weeks, as the home page's activity calendar asks for them) */
  private readonly entries = signal<Entry[]>([]);
  /** planned quantity curve of measured activities, by activity id (null = not measured by quantity) */
  private readonly qty = signal<Map<number, QtyPlan | null>>(new Map());
  private readonly asking = new Set<number>();
  private readonly worked = computed(() => workedDays(this.entries(), this.tree().acts));
  private static readonly NO_WEEK: WeekCell = { marks: [], any: false, future: false, check: false, tip: '', done: 0, target: 0, kind: 'act', pct: null };

  /** every visible row, week by week: day strips and the week's figure */
  private readonly weeks = computed(() => {
    const out = new Map<number, Map<string, WeekCell>>();
    const g = this.grid(); if (!g || this.scale() !== 'month') return out;
    const ws = g.months.filter(m => !m.later); if (!ws.length) return out;
    const t = this.today(), worked = this.worked(), qty = this.qty(), from = ws[0].s, to = ws[ws.length - 1].f;
    const workedIn = (a: Act, s: number, f: number) => { let n = 0, q = 0; const wd = worked.get(a.r.id); if (wd) for (const [d, v] of wd) if (d >= s && d <= f) { n++; q += v; } return { n, q }; };
    for (const b of this.visible()) {
      const marks = dayMarks(b.acts, from, to, t, worked);
      const one = b.acts.length === 1 ? b.acts[0] : null, q = one ? qty.get(one.r.id) ?? null : null;
      const name = b.r ? `${b.r.code} ${b.r.name}` : this.totalLabel();
      const row = new Map<string, WeekCell>();
      for (const w of ws) {
        const mk = Array.from(marks.subarray(w.s - from, w.f - from + 1)) as DayMark[];
        const future = w.s > t, tip = [`${name} · ${w.title}`];
        let done = 0, target = 0, kind: 'qty' | 'act' = 'act', check = false;
        if (one?.af != null && one.af >= w.s && one.af <= w.f) check = true;
        if (q) {
          // measured activity: quantity achieved in the week against the quantity its plan sets for the week
          let plan = 0; for (const pw of planWeeks(w.y, w.m)) plan += q.weeks.get(pw.s) ?? 0;
          const got = workedIn(one!, w.s, w.f).q, u = fmt.unit(q.unit);
          kind = 'qty'; target = plan >= 0.05 ? plan : 0; done = future ? 0 : got;
          tip.push(`Target for the month: ${qn(target)} ${u} (action plan, W1–W4)`);
          if (!future) tip.push(`Completed in the month: ${qn(got)} ${u}`);
        } else {
          // activities on the calendar in the week (overdue work carried forward to today) and those with progress recorded in it
          let sched = 0, prog = 0;
          for (const a of b.acts) {
            const did = workedIn(a, w.s, w.f).n > 0;
            if (did || (a.s <= w.f && carryEnd(a, t) >= w.s)) sched++;
            if (did) prog++;
          }
          target = sched; done = future ? 0 : prog;
          if (sched) tip.push(future ? `${sched} ${sched === 1 ? 'activity' : 'activities'} scheduled` : `${prog} of ${sched} scheduled ${sched === 1 ? 'activity' : 'activities'} with progress recorded`);
        }
        const nA = mk.filter(k => k === 3).length, nO = mk.filter(k => k === 2).length, nP = mk.filter(k => k === 1).length;
        const days = [nA && `${nA} day${nA === 1 ? '' : 's'} with progress`, nP && `${nP} planned day${nP === 1 ? '' : 's'} without progress`, nO && `${nO} overdue day${nO === 1 ? '' : 's'}`].filter(Boolean);
        if (days.length) tip.push(days.join(' · '));
        if (check) tip.push('Completed on ' + fmt.long(isoOf(one!.af!)));
        const pct = !future && target > 0 ? Math.min(999, Math.round(done / target * 100)) : null;
        row.set(w.key, { marks: mk, any: mk.some(k => k > 0) || target > 0 || done > 0 || check, future, check, tip: tip.join('\n'), done, target, kind, pct });
      }
      out.set(b.r?.id ?? 0, row);
    }
    return out;
  });
  /** the month a column belongs to (a week of the month view opens its month's calendar) */
  protected monthOfPeriod(p: Period): Month { return p.wk ? monthOf(p.y, p.m, this.today()) : p; }
  /** the unit of a row of one measured activity */
  protected unitOf(b: BoardRow): string { const q = b.acts.length === 1 ? this.qty().get(b.acts[0].r.id) : null; return q ? fmt.unit(q.unit) : ''; }
  protected readonly qn = qn;
  protected week(b: BoardRow, m: Period): WeekCell { return this.weeks().get(b.r?.id ?? 0)?.get(m.key) ?? MonthBoard.NO_WEEK; }
  /** the whole row's colour, as in the progress tables: green done, red delayed, orange in progress, white not started */
  protected rowTone(b: BoardRow): string {
    const t = this.today(), a = b.acts;
    if (!a.length) return '';
    if (a.every(x => x.done)) return 'tone-done';
    if (a.some(x => !x.done && x.f < t)) return 'tone-pend';
    if (a.some(x => x.s <= t || x.r.ev > 0)) return 'tone-run';
    return '';
  }
  /** a tile's tooltip: target (activities on the calendar), completed and pending, then what fell due */
  protected tip(b: BoardRow, m: Period, c: Cell): string {
    if (c.state === 'none') return '';
    const parts = [`${b.r ? b.r.name : this.totalLabel()} · ${m.title}`];
    parts.push(`Target ${c.active.length} · completed ${c.finished.length} · pending ${c.active.length - c.finished.length}`);
    if (c.due.length) parts.push(`${c.due.length} due · ${c.done.length} done` + (c.late.length ? ` · ${c.late.length} unfinished` : ''));
    if (c.overdue.length) parts.push(`${c.overdue.length} overdue from earlier, unfinished`);
    if (c.running.length) parts.push(`${c.running.length} continuing`);
    return parts.join('\n');
  }
  protected stateText(s: CellState, unit: string): string { return STATE_TEXT[s].replace('month', unit); }
  protected headTip(m: Period): string { return m.later ? m.title : this.scale() === 'month' ? 'Open the calendar of ' + m.title : m.title + ' · what is planned, due and done'; }
  /** a column heading: a month opens its day-by-day calendar; a day or a week opens what it holds for the whole view */
  protected head(m: Period): void {
    if (this.scale() === 'month' && !m.later && !m.wk) { this.exitFs(); this.month.emit(m); return; }
    const top = this.visible()[0]; if (top) this.pick(top, m);
  }
  protected dayByDay(m: Period): void { this.close(); this.exitFs(); this.month.emit(this.monthOfPeriod(m)); }

  constructor() {
    // open on today (like a calendar), and again whenever the scale changes
    effect(() => { const g = this.grid(), el = this.board(); this.scale(); if (!g || !el) return; untracked(() => setTimeout(() => this.toToday(false), 0)); });
    // recorded work for the day strips; the website copy has the last 26 weeks captured (the home page's request)
    effect(() => {
      this.api.version(); const asOf = this.asOf().slice(0, 10), end = dayNum(asOf), start = end - 26 * 7 + 1 - ((end + 4) % 7);
      (HOSTED ? this.api.updates(isoOf(start), asOf, 2000) : this.api.updates(undefined, asOf, 2000))
        .then(es => this.entries.set(es), () => this.entries.set([]));
    });
    // measured activities shown as their own row: their planned quantity per week, from the item page (captured on the website copy too)
    effect(() => {
      if (this.scale() !== 'month') return;
      const ids = this.visible().filter(b => b.acts.length === 1).map(b => b.acts[0].r.id).filter(id => !this.asking.has(id));
      for (const id of ids) {
        this.asking.add(id);
        this.api.node(id).then(d => {
          const n = d.node, s = n.plannedStart ?? n.revisedStart;
          const ok = n.kind === 'Quantity' && (n.total ?? 0) > 0 && !!s && d.series?.length;
          const f = n.plannedFinish ?? n.revisedFinish;
          const plan: QtyPlan | null = ok && f ? { total: n.total!, unit: n.unit ?? '', s: dayNum(s!.slice(0, 10)), fin: dayNum(f.slice(0, 10)), weeks: new Map(),
            pts: (d.series as SeriesPoint[]).map(p => [dayNum(p.date.slice(0, 10)), p.pv] as [number, number]).sort((a, b) => a[0] - b[0]) } : null;
          if (plan) plan.weeks = weekTargets(plan);
          this.qty.update(m => new Map(m).set(id, plan));
        }, () => this.qty.update(m => new Map(m).set(id, null)));
      }
    });
    inject(DestroyRef).onDestroy(() => { cancelAnimationFrame(this.raf); if (this.fs() && document.fullscreenElement === this.wrap()?.nativeElement) document.exitFullscreen().catch(() => {}); });
  }
  protected setScale(s: Scale): void { this.scale.set(s); sessionStorage.setItem('wc-scale-v2', s); }
  private cols(): Period[] { return this.grid()?.months ?? []; }
  /** width of the sticky name column as drawn (300px on a desktop, less on a phone) */
  private nameW(): number { return this.board()?.nativeElement.querySelector<HTMLElement>('.wc-hd .wc-n')?.offsetWidth ?? 300; }
  private scrollToIndex(i: number, smooth = true, lead = 0): void {
    const el = this.board()?.nativeElement; if (!el) return;
    el.scrollTo({ left: Math.max(0, i * this.CW[this.scale()] - lead), behavior: smooth ? 'smooth' : 'auto' });
  }
  protected toToday(smooth = true): void {
    const c = this.cols(), t = this.today(); let i = c.findIndex(m => t >= m.s && t <= m.f); if (i < 0) i = t < (c[0]?.s ?? 0) ? 0 : c.length - 1;
    const el = this.board()?.nativeElement, vis = el ? el.clientWidth - this.nameW() : 600;
    // today about a third of the way in, on a column boundary
    const cw = this.CW[this.scale()];
    this.scrollToIndex(i, smooth, Math.floor(vis / 3 / cw) * cw); this.onScroll();
  }
  protected jumpTo(y: number, m: number): void {
    const c = this.cols(), k = dayNum(iso(y, m, 1)); let i = c.findIndex(p => p.f >= k); if (i < 0) i = c.length - 1;
    this.pos.set({ y, m }); this.scrollToIndex(i);
  }
  /** Earlier / Later: most of a screen of whole columns */
  protected page(dir: number): void {
    const el = this.board()?.nativeElement; if (!el) return;
    const cw = this.CW[this.scale()], n = Math.max(1, Math.floor((el.clientWidth - this.nameW()) * 0.85 / cw));
    el.scrollBy({ left: dir * n * cw, behavior: 'smooth' });
  }
  /** Shift + wheel scrolls sideways (where the browser does not already) */
  protected onWheel(e: WheelEvent): void {
    if (!e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    const el = this.board()?.nativeElement; if (!el) return;
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientWidth : 1;
    el.scrollLeft += e.deltaY * k; e.preventDefault();
  }
  /** ← → one column (Shift: a screen), Home / End: the start and end of the plan */
  protected onKey(e: KeyboardEvent): void {
    const el = this.board()?.nativeElement; if (!el || e.altKey || e.ctrlKey || e.metaKey) return;
    const cw = this.CW[this.scale()], pg = Math.max(1, Math.floor((el.clientWidth - this.nameW()) * 0.85 / cw)) * cw, how: ScrollBehavior = e.repeat ? 'auto' : 'smooth';
    switch (e.key) {
      case 'ArrowLeft': el.scrollBy({ left: e.shiftKey ? -pg : -cw, behavior: how }); break;
      case 'ArrowRight': el.scrollBy({ left: e.shiftKey ? pg : cw, behavior: how }); break;
      case 'Home': el.scrollTo({ left: 0, behavior: 'smooth' }); break;
      case 'End': el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' }); break;
      default: return;
    }
    e.preventDefault();
  }
  private raf = 0;
  protected onScroll(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => {
      const el = this.board()?.nativeElement, c = this.cols(); if (!el || !c.length) return;
      const cw = this.CW[this.scale()];
      this.vw.set(Math.max(cw, el.clientWidth - this.nameW()));
      this.sx.set(Math.floor(el.scrollLeft / (cw * MonthBoard.CHUNK)));
      const p = c[Math.min(c.length - 1, Math.max(0, Math.floor(el.scrollLeft / cw)))];
      if (p && !p.later) { const d = new Date(p.f * 86400000); this.pos.set({ y: d.getUTCFullYear(), m: d.getUTCMonth() }); }
    });
  }
  @HostListener('window:resize') protected onResize(): void { this.onScroll(); }
  /** print every column, not only those near the scroll position */
  @HostListener('window:beforeprint') protected beforePrint(): void { this.printing.set(true); this.appRef.tick(); }
  @HostListener('window:afterprint') protected afterPrint(): void { this.printing.set(false); this.onScroll(); }

  // ---- full screen
  protected async toggleFs(): Promise<void> {
    const el = this.wrap()?.nativeElement; if (!el) return;
    if (this.fs()) { this.exitFs(); return; }
    if (el.requestFullscreen && document.fullscreenEnabled !== false) {
      try { await el.requestFullscreen({ navigationUI: 'hide' }); return; } catch { /* fall back to the overlay */ }
    }
    this.pseudoFs = true; this.fs.set(true); setTimeout(() => this.onScroll(), 30);
  }
  private exitFs(): void {
    if (!this.fs()) return;
    if (this.pseudoFs) { this.pseudoFs = false; this.fs.set(false); setTimeout(() => this.onScroll(), 30); return; }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else this.fs.set(false);
  }
  @HostListener('document:fullscreenchange') protected onFsChange(): void {
    if (this.pseudoFs) return;
    this.fs.set(!!document.fullscreenElement && document.fullscreenElement === this.wrap()?.nativeElement);
    setTimeout(() => this.onScroll(), 30);
  }

  protected readonly rangeText = computed(() => { const p = this.pos(); return `${MONTH[p.m]} ${p.y}`; });
  protected fmtLong(d: number): string { return fmt.long(isoOf(d)); }
  protected window(a: Act): string { return windowText(a); }
  protected toggle(id: number): void { this.open.update(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); }
  protected pick(b: BoardRow, m: Period): void { this.sel.set({ b, m }); }
  protected close(): void { this.sel.set(null); }
  /** Esc: closes the drawer first, then the full-screen overlay (the browser's own full screen exits by itself) */
  @HostListener('document:keydown.escape') protected onEsc(): void { if (this.sel()) this.close(); else if (this.pseudoFs) this.exitFs(); }
  protected go(id: number): void { this.close(); this.exitFs(); this.router.navigate(['/phase', id]); }
}

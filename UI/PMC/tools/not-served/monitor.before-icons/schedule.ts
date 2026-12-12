import { Component, ElementRef, HostListener, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { GanttRow } from './api';
import { dayNum, fmt, isoOf } from './ui';

/*
 * The work calendar: the approved plan read month by month and day by day, and only facts — what was due, what was
 * done, what is still open. Nothing here projects a finish date. Dates are the frozen baseline, the same plan every
 * other page measures delay against.
 */

export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface Month { key: string; y: number; m: number; s: number; f: number; label: string; title: string; now: boolean; past: boolean; later?: boolean }
/** A measurable activity with its planned window as day numbers. */
export interface Act { r: GanttRow; s: number; f: number; done: boolean }
export type CellState = 'none' | 'met' | 'missed' | 'behind' | 'run' | 'now' | 'plan';
export interface Cell { state: CellState; active: Act[]; due: Act[]; done: Act[]; late: Act[]; dueLater: Act[]; running: Act[]; starting: Act[] }

const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function monthOf(y: number, m: number, t: number): Month {
  const s = dayNum(iso(y, m, 1)), f = dayNum(m === 11 ? iso(y + 1, 0, 1) : iso(y, m + 1, 1)) - 1;
  return { key: iso(y, m, 1).slice(0, 7), y, m, s, f, label: MON[m], title: `${MONTH[m]} ${y}`, now: t >= s && t <= f, past: f < t };
}
export function monthKeyOf(day: number): string { return isoOf(day).slice(0, 7); }

/** Leaves of the tree that carry a planned window. */
export function activities(rows: GanttRow[]): Act[] {
  return rows.filter(r => r.isLeaf && r.baselineStart && r.baselineFinish)
    .map(r => ({ r, s: dayNum(r.baselineStart!), f: dayNum(r.baselineFinish!), done: r.ev >= 0.9999 }));
}

/** What a month holds for a set of activities, and the one word that sums it up. */
export function cellOf(acts: Act[], m: Month, t: number): Cell {
  const active = acts.filter(a => a.s <= m.f && a.f >= m.s);
  const due = active.filter(a => a.f >= m.s && a.f <= m.f);
  const done = due.filter(a => a.done);
  const late = due.filter(a => !a.done && a.f < t);
  const dueLater = due.filter(a => !a.done && a.f >= t);
  const running = active.filter(a => a.f > m.f);
  const starting = active.filter(a => a.s >= m.s);
  let state: CellState = 'none';
  if (active.length) {
    if (late.length) state = 'missed';
    else if (m.past) state = due.length ? 'met' : 'run';
    else if (m.now) state = active.some(a => !a.done && a.s <= t && (a.r.rag === 'Red' || a.r.rag === 'Amber')) ? 'behind' : 'now';
    else state = 'plan';
  }
  return { state, active, due, done, late, dueLater, running, starting };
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
  none: '', met: 'Everything due was completed', missed: 'Work due is still unfinished', behind: 'Running behind the plan',
  run: 'Work in progress, nothing due', now: 'This month', plan: 'Planned',
};

type Scale = 'day' | 'week' | 'month';
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** a column: a month, a week or a day (top = the band label that starts a new year or month) */
interface Period extends Month { top: string; we: boolean }
interface BoardRow { r: GanttRow | null; level: number; acts: Act[]; canOpen: boolean }

/**
 * Month board: rows are phases (or a phase's sub-items), columns are months. Each tile says what that month held:
 * green tick = everything due that month is done; red number = activities due that month still unfinished;
 * blue = work running; outlined = planned. Click a tile for the activities behind it; click a month for its calendar.
 */
@Component({
  selector: 'm-month-board',
  imports: [FormsModule],
  template: `
    @if (grid(); as g) {
      <div class="wc-bar no-print">
        <div class="seg" role="group" aria-label="Scale">
          @for (k of SCALES; track k[0]) { <button type="button" [class.on]="scale() === k[0]" (click)="setScale(k[0])">{{ k[1] }}</button> }
        </div>
        <div class="wc-nav">
          <button type="button" class="ico" (click)="page(-1)" title="Earlier" aria-label="Earlier"><i class="bi bi-chevron-left"></i></button>
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="toToday()">Today</button>
          <button type="button" class="ico" (click)="page(1)" title="Later" aria-label="Later"><i class="bi bi-chevron-right"></i></button>
        </div>
        <label class="wc-jump"><i class="bi bi-calendar3"></i> Jump to
          <select [ngModel]="pos().m" (ngModelChange)="jumpTo(pos().y, +$event)" aria-label="Month">
            @for (n of MONTHS; track $index) { <option [ngValue]="$index">{{ n }}</option> }
          </select>
          <select [ngModel]="pos().y" (ngModelChange)="jumpTo(+$event, pos().m)" aria-label="Year">
            @for (y of g.years; track y) { <option [ngValue]="y">{{ y }}</option> }
          </select>
        </label>
        <span class="wc-range">{{ rangeText() }}</span>
      </div>
      <div class="wc-board" #board role="grid" [attr.aria-label]="'Work by ' + scale()" [style.--cols]="g.months.length" [style.--cw.px]="CW[scale()]" [class]="'wc-board sc-' + scale()" (scroll)="onScroll()" (scrollend)="onScroll()">
        <div class="wc-r wc-hd" role="row">
          <div class="wc-n" role="columnheader">{{ root() == null ? 'Phase' : 'Item' }}</div>
          @for (m of g.months; track m.key; let i = $index) {
            <button type="button" class="wc-m" role="columnheader" [class.now]="m.now" [class.yr]="m.top" [class.we]="m.we"
                    (click)="head(m)" [title]="headTip(m)">
              @if (m.top) { <small>{{ m.top }}</small> }
              <span>{{ m.label }}</span>
            </button>
          }
        </div>
        @for (b of visible(); track b.r?.id ?? 0) {
          <div class="wc-r" role="row" [class.tot]="!b.r" [class.l1]="b.level === 1" [class.l2]="b.level >= 2">
            <div class="wc-n" role="rowheader" [style.padding-left.px]="10 + b.level * 16">
              @if (b.canOpen) {
                <button type="button" class="tg" (click)="toggle(b.r!.id)" [attr.aria-expanded]="open().has(b.r!.id)" [title]="open().has(b.r!.id) ? 'Hide sub-items' : 'Show sub-items'">
                  <i class="bi" [class]="open().has(b.r!.id) ? 'bi-chevron-down' : 'bi-chevron-right'"></i></button>
              } @else { <span class="tg"></span> }
              @if (b.r) {
                <button type="button" class="nm" (click)="go(b.r.id)" [title]="'Open ' + b.r.code + ' ' + b.r.name"><span class="cd">{{ b.r.code }}</span>{{ b.r.name }}</button>
              } @else { <span class="nm"><b>{{ totalLabel() }}</b></span> }
            </div>
            @for (m of g.months; track m.key) {
              @let c = cell(b, m);
              <button type="button" class="wc-t" role="gridcell" [class]="'wc-t s-' + c.state" [class.nowc]="m.now" [class.we]="m.we"
                      [disabled]="c.state === 'none'" (click)="pick(b, m)" [title]="tip(b, m, c)">
                @switch (c.state) {
                  @case ('met') { <i class="bi bi-check-lg"></i> }
                  @case ('missed') { <b>{{ c.late.length }}</b> }
                  @case ('none') { }
                  @default { <span>{{ c.active.length }}</span> }
                }
              </button>
            }
          </div>
        }
      </div>
      <div class="wc-legend">
        <span><i class="s-met"><i class="bi bi-check-lg"></i></i>All work due that {{ unit() }} done</span>
        <span><i class="s-missed"><b>2</b></i>Activities due that {{ unit() }} still unfinished</span>
        <span><i class="s-behind"><span>3</span></i>Running behind ({{ unit() === 'day' ? 'today' : 'this ' + unit() }})</span>
        <span><i class="s-run"><span>3</span></i>Activities in progress</span>
        <span><i class="s-plan"><span>4</span></i>Activities planned</span>
      </div>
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
            <div><b>{{ c.due.length }}</b><span>due this {{ unit() }}</span></div>
            <div><b>{{ c.done.length }}</b><span>done</span></div>
            <div class="bad"><b>{{ c.late.length }}</b><span>unfinished</span></div>
            <div><b>{{ c.running.length }}</b><span>continuing</span></div>
          </div>
          <p class="wc-state">{{ stateText(c.state, unit()) }}</p>
          @if (c.late.length) {
            <h3>Due this {{ unit() }}, still unfinished</h3>
            <ul class="dkids">@for (a of c.late; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-behind">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>due {{ fmtLong(a.f) }} · {{ fmt.days(today() - a.f) }} ago</small></span>
              <span class="mini"><i [style.width.%]="a.r.ev * 100"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
          }
          @if (c.dueLater.length) {
            <h3>Due later this {{ unit() }}</h3>
            <ul class="dkids">@for (a of c.dueLater; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-ontrack">
              <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>due {{ fmtLong(a.f) }}</small></span>
              <span class="mini"><i [style.width.%]="a.r.ev * 100"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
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
              <span class="mini"><i [style.width.%]="a.r.ev * 100"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
          }
        </div>
        <footer>
          @if (!s.m.later && scale() === 'month') { <button type="button" class="btn btn-outline-secondary" (click)="month.emit(s.m); close()"><i class="bi bi-calendar3"></i> Day by day</button> }
          @if (s.b.r) { <button type="button" class="btn btn-primary" (click)="go(s.b.r.id)">Open {{ s.b.r.code }} <i class="bi bi-arrow-right"></i></button> }
        </footer>
      </aside>
    }
  `,
})
export class MonthBoard {
  protected readonly fmt = fmt;
  private readonly router = inject(Router);
  /** every schedule row (the whole tree) */
  readonly rows = input.required<GanttRow[]>();
  /** show the children of this item; null = the phases */
  readonly root = input<number | null>(null);
  readonly asOf = input.required<string>();
  readonly month = output<Month>();

  protected readonly SCALES: [Scale, string][] = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];
  protected readonly CW: Record<Scale, number> = { day: 30, week: 36, month: 44 };
  protected readonly MONTHS = MONTH;
  /** Day / Week / Month, like a calendar's views; kept for the session */
  protected readonly scale = signal<Scale>((sessionStorage.getItem('wc-scale') as Scale) || 'month');
  protected readonly unit = computed(() => this.scale());
  private readonly board = viewChild<ElementRef<HTMLElement>>('board');
  /** the year and month at the left edge of the board (follows the scroll; drives the jump pickers) */
  protected readonly pos = signal<{ y: number; m: number }>({ y: 2026, m: 0 });
  protected readonly open = signal<Set<number>>(new Set());
  protected readonly sel = signal<{ b: BoardRow; m: Period } | null>(null);
  protected readonly today = computed(() => dayNum(this.asOf()));
  private readonly tree = computed(() => new Tree(sortRows(this.rows())));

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
    const end = Math.min(f1, cap);
    const months: Period[] = [];
    const d0 = new Date(s0 * 86400000);
    if (sc === 'month') {
      let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
      for (; ;) { const mo = monthOf(y, m, t); if (mo.s > end) break; months.push({ ...mo, top: months.length === 0 || m === 0 ? String(y) : '', we: false }); m++; if (m > 11) { m = 0; y++; } }
    } else {
      // weeks start on Monday; days run from the first of the first month
      let s = sc === 'week' ? s0 - ((d0.getUTCDay() + 6) % 7) : dayNum(iso(d0.getUTCFullYear(), d0.getUTCMonth(), 1));
      let lastMonth = -1;
      for (; s <= end;) {
        const f = sc === 'week' ? s + 6 : s, d = new Date(s * 86400000), y = d.getUTCFullYear(), m = d.getUTCMonth(), dd = d.getUTCDate();
        const newMonth = y * 12 + m !== lastMonth; lastMonth = y * 12 + m;
        months.push({ key: isoOf(s), y, m, s, f, now: t >= s && t <= f, past: f < t, we: sc === 'day' && (d.getUTCDay() === 0),
          label: String(dd), top: newMonth ? `${MON[m]} ${y}` : '',
          title: sc === 'week' ? `Week of ${fmt.long(isoOf(s))} – ${fmt.long(isoOf(f))}` : `${WD[d.getUTCDay()]} ${fmt.long(isoOf(s))}` });
        s = f + 1;
      }
    }
    if (f1 > end) {
      const s = months[months.length - 1].f + 1;
      months.push({ key: 'later', y: 0, m: 0, s, f: f1, label: 'Later', top: '', we: false, title: `${fmt.long(isoOf(s))} – ${fmt.long(isoOf(f1))}`, now: t >= s && t <= f1, past: f1 < t, later: true });
    }
    const years = [...new Set(months.filter(m => !m.later).map(m => m.y))];
    return { months, years };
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

  protected cell(b: BoardRow, m: Period): Cell { return cellOf(b.acts, m, this.today()); }
  protected tip(b: BoardRow, m: Period, c: Cell): string {
    if (c.state === 'none') return '';
    const parts = [`${b.r ? b.r.name : this.totalLabel()} · ${m.title}`];
    if (c.due.length) parts.push(`${c.due.length} due · ${c.done.length} done` + (c.late.length ? ` · ${c.late.length} unfinished` : ''));
    if (c.running.length) parts.push(`${c.running.length} continuing`);
    return parts.join('\n');
  }
  protected stateText(s: CellState, unit: string): string { return s === 'now' && unit === 'day' ? 'Today' : STATE_TEXT[s].replace('month', unit); }
  protected headTip(m: Period): string { return m.later ? m.title : this.scale() === 'month' ? 'Open the calendar of ' + m.title : m.title + ' · what is planned, due and done'; }
  /** a column heading: a month opens its day-by-day calendar; a day or a week opens what it holds for the whole view */
  protected head(m: Period): void {
    if (this.scale() === 'month' && !m.later) { this.month.emit(m); return; }
    const top = this.visible()[0]; if (top) this.pick(top, m);
  }

  constructor() {
    // open on today (like a calendar), and again whenever the scale changes
    effect(() => { const g = this.grid(), el = this.board(); this.scale(); if (!g || !el) return; untracked(() => setTimeout(() => this.toToday(false), 0)); });
  }
  protected setScale(s: Scale): void { this.scale.set(s); sessionStorage.setItem('wc-scale', s); }
  private cols(): Period[] { return this.grid()?.months ?? []; }
  private scrollToIndex(i: number, smooth = true, lead = 0): void {
    const el = this.board()?.nativeElement; if (!el) return;
    el.scrollTo({ left: Math.max(0, i * this.CW[this.scale()] - lead), behavior: smooth ? 'smooth' : 'auto' });
  }
  protected toToday(smooth = true): void {
    const c = this.cols(), t = this.today(); let i = c.findIndex(m => t >= m.s && t <= m.f); if (i < 0) i = t < (c[0]?.s ?? 0) ? 0 : c.length - 1;
    const el = this.board()?.nativeElement, vis = el ? el.clientWidth - 270 : 600;
    this.scrollToIndex(i, smooth, vis / 3); this.onScroll();
  }
  protected jumpTo(y: number, m: number): void {
    const c = this.cols(), k = dayNum(iso(y, m, 1)); let i = c.findIndex(p => p.f >= k); if (i < 0) i = c.length - 1;
    this.pos.set({ y, m }); this.scrollToIndex(i);
  }
  protected page(dir: number): void { const el = this.board()?.nativeElement; if (el) el.scrollBy({ left: dir * (el.clientWidth - 270) * 0.85, behavior: 'smooth' }); }
  private raf = 0;
  protected onScroll(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => {
      const el = this.board()?.nativeElement, c = this.cols(); if (!el || !c.length) return;
      const p = c[Math.min(c.length - 1, Math.max(0, Math.floor(el.scrollLeft / this.CW[this.scale()])))];
      if (p && !p.later) { const d = new Date(p.f * 86400000); this.pos.set({ y: d.getUTCFullYear(), m: d.getUTCMonth() }); }
    });
  }
  protected readonly rangeText = computed(() => { const p = this.pos(); return `${MONTH[p.m]} ${p.y}`; });
  protected fmtLong(d: number): string { return fmt.long(isoOf(d)); }
  protected window(a: Act): string { return windowText(a); }
  protected toggle(id: number): void { this.open.update(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); }
  protected pick(b: BoardRow, m: Period): void { this.sel.set({ b, m }); }
  @HostListener('document:keydown.escape') protected close(): void { this.sel.set(null); }
  protected go(id: number): void { this.close(); this.router.navigate(['/phase', id]); }
}

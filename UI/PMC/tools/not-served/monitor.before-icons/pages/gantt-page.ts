import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { DailyPoint, DayView, GanttRow, MonitorApi, errorText } from '../api';
import { Act, MONTH, Month, MonthBoard, Tree, monthOf, sortRows, windowText } from '../schedule';
import { dayNum, fmt, isoOf, today } from '../ui';
import { ViewTabs } from './view-tabs';

const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
interface Day { n: number; iso: string; dn: number; out: boolean; past: boolean; today: boolean; due: Act[]; late: Act[]; starts: Act[]; p: DailyPoint | null }
interface Lane { key: string; label: string; note: string; acts: { a: Act; days: number }[] }

/**
 * Work calendar: the approved plan month by month (board), day by day (calendar), and every unfinished activity
 * sorted by how late it is. Only facts: what was due, what was done, what is still open. No projected dates.
 */
@Component({
  selector: 'm-gantt-page',
  imports: [RouterLink, FormsModule, ViewTabs, MonthBoard],
  template: `
    <m-view-tabs />
    <section class="mcard rm-head">
      <div class="rm-top">
        <div>
          <h1>Work calendar</h1>
          <p>The approved plan, month by month and day by day · progress as on {{ fmt.long(asOf) }}</p>
        </div>
        <div class="rm-tools no-print">
          <label class="wc-filter"><i class="bi bi-funnel"></i>
            <select [ngModel]="phase()" (ngModelChange)="setPhase($event)" aria-label="Phase">
              <option [ngValue]="null">All phases</option>
              @for (p of phases(); track p.id) { <option [ngValue]="p.id">{{ p.code }} {{ p.name }}</option> }
            </select></label>
          <button type="button" class="ico" data-print title="Print"><i class="bi bi-printer"></i></button>
        </div>
      </div>
      @if (facts(); as f) {
        <div class="wc-facts">
          <button type="button" (click)="jump(curMonth())"><span>Due in {{ f.monthTitle }}</span><b>{{ f.dueNow }}</b><small>{{ f.doneNow }} done · {{ f.lateNow }} unfinished</small></button>
          <button type="button" class="bad" (click)="toLanes()"><span>Unfinished, past due</span><b>{{ f.late }}</b><small>{{ f.lateBehind }} more running behind</small></button>
          <button type="button" (click)="jump(curMonth())"><span>Due in the next 30 days</span><b>{{ f.next30 }}</b><small>{{ f.next ? 'next: ' + f.next.r.name + ', ' + fmt.long(f.next.r.baselineFinish) : 'nothing due' }}</small></button>
          <div><span>Activities completed</span><b>{{ f.done }} <em>of {{ f.total }}</em></b><small>{{ f.running }} in progress · {{ f.notStarted }} not started</small></div>
        </div>
      }
    </section>

    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (!rows().length && !error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }

    @if (rows().length) {
      <section class="mcard flush">
        <h2><i class="bi bi-grid-3x3-gap"></i> Schedule by day, week and month</h2>
        <m-month-board [rows]="rows()" [root]="phase()" [asOf]="asOf" (month)="jump($event)" />
      </section>

      <section class="mcard flush" id="calendar">
        <div class="wc-cal-h">
          <h2><i class="bi bi-calendar3"></i> {{ cal().title }}</h2>
          <div class="wc-nav no-print">
            <button type="button" class="ico" (click)="shift(-1)" title="Previous month" aria-label="Previous month"><i class="bi bi-chevron-left"></i></button>
            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="jump(curMonth())">Today</button>
            <button type="button" class="ico" (click)="shift(1)" title="Next month" aria-label="Next month"><i class="bi bi-chevron-right"></i></button>
          </div>
        </div>
        <div class="wc-cal-wrap">
          <div class="wc-cal">
            @for (w of wd; track w) { <div class="wd">{{ w }}</div> }
            @for (d of days(); track d.iso) {
              <button type="button" class="wc-day" [class.out]="d.out" [class.past]="d.past" [class.today]="d.today" [class.sel]="d.iso === day()"
                      [style.--heat]="heat(d)" (click)="pickDay(d.iso)" [attr.aria-label]="dayLabel(d)" [attr.aria-pressed]="d.iso === day()">
                <span class="dn">{{ d.n }}</span>
                @if (d.p?.entries) { <span class="rec" title="Progress updates recorded"><i class="bi bi-pencil-square"></i>{{ d.p!.entries }}</span> }
                @if (d.p?.manpower) { <span class="crew" title="Workers on site"><i class="bi bi-people"></i>{{ d.p!.manpower }}</span> }
                <span class="mk">
                  @if (d.starts.length) { <i class="st" [title]="d.starts.length + ' starting'">{{ d.starts.length }}<i class="bi bi-play-fill"></i></i> }
                  @if (d.late.length) { <i class="ln" [title]="d.late.length + ' due, still unfinished'">{{ d.late.length }}<i class="bi bi-flag-fill"></i></i> }
                  @else if (d.due.length) { <i class="du" [class.ok]="allDone(d)" [title]="d.due.length + ' due'">{{ d.due.length }}<i class="bi bi-flag-fill"></i></i> }
                </span>
              </button>
            }
          </div>

          <aside class="wc-dayp" aria-live="polite">
            @if (selDay(); as d) {
              <div class="eyebrow">{{ weekday(d.iso) }}</div>
              <h3>{{ fmt.long(d.iso) }}</h3>
              @if (d.past || d.today) {
                @if (dayView(); as v) {
                  <div class="wc-dk">
                    <div><b>{{ v.entries.length }}</b><span>updates</span></div>
                    <div><b>{{ crew(v) || '-' }}</b><span>workers</span></div>
                    <div><b>{{ v.gainPct > 0 ? '+' + fmt.pct(v.gainPct, 2) : '-' }}</b><span>progress</span></div>
                  </div>
                  @if (v.entries.length) {
                    <ul class="wc-ent">
                      @for (e of v.entries.slice(0, 8); track e.id) {
                        <li><a [routerLink]="['/phase', e.workItemId]"><b>{{ e.itemCode }}</b> {{ e.itemName }}</a>
                          <span>{{ e.qty != null ? fmt.num(e.qty) + ' ' + fmt.unit(e.unit) : e.step }}{{ e.remarks ? ' · ' + e.remarks : '' }}</span></li>
                      }
                    </ul>
                    @if (v.entries.length > 8) { <small class="text-muted">and {{ v.entries.length - 8 }} more</small> }
                  } @else { <p class="wc-none">No progress recorded on this day.</p> }
                } @else { <p class="wc-none"><span class="spinner-border spinner-border-sm"></span></p> }
              }
              @if (d.late.length || d.due.length) {
                <h4>Due on this day</h4>
                <ul class="dkids">@for (a of d.due; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" [class]="a.done ? 'st-done' : d.past ? 'st-behind' : 'st-ontrack'">
                  <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}</span>
                  @if (a.done) { <i class="bi bi-check-circle-fill ok"></i> } @else { <b>{{ fmt.pct(a.r.ev, 0) }}</b> }</button></li> }</ul>
              }
              @if (d.starts.length) {
                <h4>Starting on this day</h4>
                <ul class="dkids">@for (a of d.starts; track a.r.id) { <li><button type="button" (click)="go(a.r.id)" class="st-ontrack">
                  <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}</span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
              }
              @let run = runningOn(d);
              @if (run.length) {
                <h4>Planned to be in progress ({{ run.length }})</h4>
                <ul class="dkids">@for (a of run.slice(0, showAll() ? 999 : 6); track a.r.id) { <li><button type="button" (click)="go(a.r.id)" [class]="a.done ? 'st-done' : 'st-ontrack'">
                  <span class="cd">{{ a.r.code }}</span><span class="n">{{ a.r.name }}<small>{{ win(a) }}</small></span>
                  <span class="mini"><i [style.width.%]="a.r.ev * 100"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li> }</ul>
                @if (run.length > 6 && !showAll()) { <button type="button" class="wc-more" (click)="showAll.set(true)">Show all {{ run.length }}</button> }
              }
              @if (d.past || d.today) { <a class="btn btn-sm btn-primary mt-3 w-100" [routerLink]="['/day', d.iso]">Full report for this day <i class="bi bi-arrow-right"></i></a> }
            }
          </aside>
        </div>
        <div class="wc-legend cal">
          <span><i class="k rec"><i class="bi bi-pencil-square"></i></i>Progress updates recorded</span>
          <span><i class="k crew"><i class="bi bi-people"></i></i>Workers on site</span>
          <span><i class="k st"><i class="bi bi-play-fill"></i></i>Activity starts</span>
          <span><i class="k du"><i class="bi bi-flag-fill"></i></i>Activity due</span>
          <span><i class="k ln"><i class="bi bi-flag-fill"></i></i>Due, still unfinished</span>
        </div>
      </section>

      <section class="mcard flush" id="unfinished">
        <h2><i class="bi bi-hourglass-split"></i> Unfinished work, by how late it is</h2>
        <div class="wc-lanes">
          @for (l of lanes(); track l.key) {
            <div class="wc-lane" [class]="'wc-lane k-' + l.key">
              <header><b>{{ l.acts.length }}</b><div><span>{{ l.label }}</span><small>{{ l.note }}</small></div></header>
              @for (x of l.acts.slice(0, lanesOpen().has(l.key) ? 999 : 5); track x.a.r.id) {
                <button type="button" class="wc-card" (click)="go(x.a.r.id)" [title]="'Open ' + x.a.r.code + ' ' + x.a.r.name">
                  <span class="ph">{{ phaseName(x.a.r) }}</span>
                  <span class="t"><b>{{ x.a.r.code }}</b> {{ x.a.r.name }}</span>
                  <span class="left" [style.--done.%]="x.a.r.ev * 100"><i></i></span>
                  <span class="f"><span>{{ fmt.pct(1 - x.a.r.ev, 0) }} to do</span><span>{{ l.key === 'run' ? 'due ' + fmt.long(x.a.r.baselineFinish) : fmt.days(x.days) + ' late' }}</span></span>
                </button>
              } @empty { <p class="wc-none">None</p> }
              @if (l.acts.length > 5) {
                <button type="button" class="wc-more" (click)="toggleLane(l.key)">{{ lanesOpen().has(l.key) ? 'Show fewer' : 'Show all ' + l.acts.length }}</button>
              }
            </div>
          }
        </div>
      </section>
    }
  `,
  host: { class: 'mon-page' },
})
export class GanttPage {
  protected readonly fmt = fmt;
  protected readonly wd = WD;
  private readonly api = inject(MonitorApi);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly asOf = today();
  private readonly t = dayNum(this.asOf);

  protected readonly rows = signal<GanttRow[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly phase = signal<number | null>(null);
  protected readonly ym = signal<string>(this.asOf.slice(0, 7));
  protected readonly day = signal<string>(this.asOf);
  protected readonly daily = signal<Map<string, DailyPoint>>(new Map());
  protected readonly dayView = signal<DayView | null>(null);
  protected readonly showAll = signal(false);
  protected readonly lanesOpen = signal<Set<string>>(new Set());

  private readonly tree = computed(() => new Tree(sortRows(this.rows())));
  protected readonly phases = computed(() => this.tree().children(null).filter(p => this.tree().actsOf(p.id).length));
  /** activities in the chosen phase (or all) */
  private readonly acts = computed(() => { const p = this.phase(); return p == null ? this.tree().acts : this.tree().actsOf(p); });

  protected readonly curMonth = computed(() => monthOf(+this.asOf.slice(0, 4), +this.asOf.slice(5, 7) - 1, this.t));
  protected readonly cal = computed(() => monthOf(+this.ym().slice(0, 4), +this.ym().slice(5, 7) - 1, this.t));

  protected readonly facts = computed(() => {
    const acts = this.acts(); if (!acts.length) return null;
    const m = this.curMonth(), t = this.t;
    const dueNow = acts.filter(a => a.f >= m.s && a.f <= m.f);
    const upcoming = acts.filter(a => !a.done && a.f >= t && a.f <= t + 30).sort((a, b) => a.f - b.f);
    const lanes = this.lanes();
    return {
      monthTitle: MONTH[m.m], dueNow: dueNow.length, doneNow: dueNow.filter(a => a.done).length, lateNow: dueNow.filter(a => !a.done && a.f < t).length,
      late: lanes.filter(l => l.key !== 'run').reduce((n, l) => n + l.acts.length, 0), lateBehind: lanes.find(l => l.key === 'run')?.acts.length ?? 0,
      next30: upcoming.length, next: upcoming[0] ?? null,
      done: acts.filter(a => a.done).length, total: acts.length,
      running: acts.filter(a => !a.done && a.r.ev > 0).length, notStarted: acts.filter(a => !a.done && a.r.ev <= 0).length,
    };
  });

  protected readonly days = computed<Day[]>(() => {
    const m = this.cal(), acts = this.acts(), daily = this.daily(), t = this.t;
    const first = m.s - ((new Date(m.s * 86400000).getUTCDay() + 6) % 7);
    const last = m.f + (6 - ((new Date(m.f * 86400000).getUTCDay() + 6) % 7));
    const out: Day[] = [];
    for (let dn = first; dn <= last; dn++) {
      const iso = isoOf(dn), due = acts.filter(a => a.f === dn);
      out.push({ n: +iso.slice(8), iso, dn, out: dn < m.s || dn > m.f, past: dn < t, today: dn === t, due, late: due.filter(a => !a.done && dn < t), starts: acts.filter(a => a.s === dn), p: daily.get(iso) ?? null });
    }
    return out;
  });
  protected readonly selDay = computed(() => this.days().find(d => d.iso === this.day()) ?? null);
  private readonly maxEntries = computed(() => Math.max(1, ...[...this.daily().values()].map(p => p.entries)));

  /** unfinished activities, oldest debt last; the last lane holds those not yet due but already behind */
  protected readonly lanes = computed<Lane[]>(() => {
    const t = this.t, open = this.acts().filter(a => !a.done);
    const late = open.filter(a => a.f < t).map(a => ({ a, days: t - a.f }));
    const pick = (lo: number, hi: number) => late.filter(x => x.days >= lo && x.days <= hi).sort((x, y) => y.days - x.days);
    return [
      { key: 'run', label: 'Not yet due, already behind', note: 'running slower than the plan', acts: open.filter(a => a.f >= t && a.s <= t && a.r.rag === 'Red').sort((a, b) => a.f - b.f).map(a => ({ a, days: 0 })) },
      { key: 'a', label: 'Up to 30 days late', note: 'past the planned finish', acts: pick(1, 30) },
      { key: 'b', label: '31 to 90 days late', note: 'one to three months', acts: pick(31, 90) },
      { key: 'c', label: '91 to 180 days late', note: 'three to six months', acts: pick(91, 180) },
      { key: 'd', label: 'Over 180 days late', note: 'more than six months', acts: pick(181, 1e6) },
    ];
  });

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    if (/^\d{4}-\d\d$/.test(q.get('month') ?? '')) { this.ym.set(q.get('month')!); this.day.set(q.get('month') === this.asOf.slice(0, 7) ? this.asOf : q.get('month') + '-01'); }
    if (q.get('phase')) this.phase.set(+q.get('phase')!);
    effect(() => {
      this.api.version();
      this.api.gantt(10).then(r => { this.rows.set(r); this.error.set(null); }, e => this.error.set(errorText(e)));
    });
    // a month's recorded work, for the calendar
    effect(() => {
      const m = this.cal(); this.api.version();
      if (m.s > this.t) { this.daily.set(new Map()); return; }
      this.api.daily(isoOf(m.s), isoOf(Math.min(m.f, this.t))).then(ps => this.daily.set(new Map(ps.map(p => [p.date.slice(0, 10), p]))), () => this.daily.set(new Map()));
    });
    // the chosen day's record
    effect(() => {
      const d = this.day(); this.api.version(); this.dayView.set(null); untracked(() => this.showAll.set(false));
      if (dayNum(d) <= this.t) this.api.day(d).then(v => { if (this.day() === d) this.dayView.set(v); }, () => {});
    });
    if (q.get('month')) setTimeout(() => document.getElementById('calendar')?.scrollIntoView({ block: 'start' }), 300);
  }

  protected setPhase(p: number | null): void { this.phase.set(p); this.router.navigate([], { queryParams: { phase: p, month: this.ym() }, replaceUrl: true }); }
  protected jump(m: Month): void {
    if (m.later) return;
    this.ym.set(m.key); this.day.set(m.now ? this.asOf : m.key + '-01');
    this.router.navigate([], { queryParams: { phase: this.phase(), month: m.key }, replaceUrl: true });
    setTimeout(() => document.getElementById('calendar')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  protected shift(k: number): void {
    const c = this.cal(); let y = c.y, m = c.m + k; if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
    this.jump(monthOf(y, m, this.t));
  }
  protected toggleLane(k: string): void { this.lanesOpen.update(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; }); }
  protected toLanes(): void { document.getElementById('unfinished')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  protected pickDay(iso: string): void {
    if (iso.slice(0, 7) !== this.ym()) { this.ym.set(iso.slice(0, 7)); }
    this.day.set(iso);
  }
  protected heat(d: Day): number { return d.p?.entries ? 0.15 + 0.6 * (d.p.entries / this.maxEntries()) : 0; }
  protected allDone(d: Day): boolean { return d.due.every(a => a.done); }
  protected runningOn(d: Day): Act[] { return this.acts().filter(a => a.s < d.dn && a.f > d.dn); }
  protected crew(v: DayView): number { return v.diaries.reduce((n, x) => n + x.totalManpower, 0); }
  protected weekday(iso: string): string { return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' }); }
  protected dayLabel(d: Day): string {
    return `${fmt.long(d.iso)}` + (d.p?.entries ? `, ${d.p.entries} updates` : '') + (d.due.length ? `, ${d.due.length} due` : '') + (d.starts.length ? `, ${d.starts.length} starting` : '');
  }
  protected win(a: Act): string { return windowText(a); }
  protected phaseName(r: GanttRow): string { const p = this.tree().phaseOf(r); return p.id === r.id ? '' : p.name; }
  protected go(id: number): void { this.router.navigate(['/phase', id]); }

}


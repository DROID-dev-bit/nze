import { Component, computed, effect, inject, signal } from '@angular/core';
import { GanttRow, MonitorApi } from './api';
import { PLAN, PLAN_DATE, PlanAct } from './schedule-plan';
import { CalChip, dayNum, fmt, heat, spanText, today } from './ui';

/** Every department that holds activities of the project (Defence: a stakeholder with no scheduled activity). */
const DEPTS: { key: string; name: string; logo?: string }[] = [
  { key: 'epc', name: 'EPC contractor', logo: 'DRA_emblem.png' },
  { key: 'bsmile', name: 'B-SMILE (Employer)', logo: 'BSmile_emblem.png' },
  { key: 'pmc', name: 'PMC', logo: 'SSP_emblem.png' },
  { key: 'proof', name: 'Proof consultant' },
  { key: 'iit', name: 'IIT Bombay (design verification)' },
  { key: 'kride', name: 'K-RIDE', logo: 'KRIDE_emblem.png' },
  { key: 'swr', name: 'South Western Railway', logo: 'SWR_emblem.png' },
  { key: 'bwssb', name: 'BWSSB', logo: 'BWSSB_emblem.png' },
  { key: 'bescom', name: 'BESCOM', logo: 'BESCOM_emblem.png' },
  { key: 'forest', name: 'Tree Committee / Forest' },
  { key: 'traffic', name: 'Traffic Police' },
  { key: 'land', name: 'Land acquisition (Revenue)' },
  { key: 'defence', name: 'Defence', logo: 'Defence_emblem.png' },
];
/** Actual starts on site that differ from the schedule. */
const ACTUAL_START: Record<number, string> = { 33: '2026-12-02' };

type Per = 'all' | 'day' | 'week' | 'month' | 'year';
const PERS: { key: Per; label: string }[] = [
  { key: 'all', label: 'Cumulative' }, { key: 'day', label: 'Today' }, { key: 'week', label: 'This week' }, { key: 'month', label: 'This month' }, { key: 'year', label: 'This year' },
];
type St = 'done' | 'late' | 'run' | 'soon' | 'new';
interface Act { a: PlanAct; dept: string; start: string | null; due: string | null; pct: number; st: St; days: number }
interface DeptCard { key: string; name: string; logo?: string; total: number; done: number; open: number; late: number; worst: number; next: string | null }

/** Department-wise status of the activities of the contractor's Work Plan Schedule, for the period chosen in the panel. */
@Component({
  selector: 'm-dept-dues',
  imports: [CalChip],
  template: `
    <section class="mcard dd" aria-labelledby="dd-h">
      <header class="dd-h">
        <div>
          <h2 id="dd-h">Department-wise activity status</h2>
        </div>
        <div class="dd-tools">
          <div class="dd-sw" role="group" aria-label="Period">
            @for (p of PERS; track p.key) { <button type="button" [class.on]="per() === p.key" (click)="per.set(p.key)">{{ p.label }}</button> }
          </div>
          <m-cal [day]="asOf" [label]="perLabel()" [range]="rangeText()" />
          <div class="dd-sw" role="group" aria-label="Show">
            <button type="button" [class.on]="show() === 'late'" (click)="show.set('late')">Overdue ({{ lateN() }})</button>
            <button type="button" [class.on]="show() === 'all'" (click)="show.set('all')">All in period ({{ inPer().length }})</button>
          </div>
        </div>
      </header>

      <div class="dd-g">
        @for (d of cards(); track d.key) {
          <button type="button" class="dd-k" [class.on]="dept() === d.key" [class.late]="d.late > 0" [class.run]="!d.late && d.open > 0" [class.done]="d.total > 0 && !d.open" [class.nil]="!d.total"
                  (click)="dept.set(dept() === d.key ? null : d.key)" [attr.aria-pressed]="dept() === d.key" [title]="note(d)">
            <span class="dk-l">@if (d.logo) { <img [src]="d.logo" alt=""> } @else { <i class="bi bi-building"></i> }</span>
            <span class="dk-m">
              <span class="dk-h"><b>{{ d.name }}</b>
                <em class="dk-s">{{ !d.total ? 'None' : d.late ? d.late + ' overdue' : d.open ? d.open + ' open' : 'Completed' }}</em></span>
              <span class="dk-b">
                <span class="dk-bar"><i [style.width.%]="d.total ? d.done / d.total * 100 : 0" [style.background]="hc(d.total ? d.done / d.total : 0)"></i></span>
                <small><b>{{ d.done }}</b> / {{ d.total }} completed</small>
              </span>
              <small class="dk-n">{{ note(d) }}</small>
            </span>
          </button>
        }
      </div>

      <div class="tscroll dd-t">
        <table class="mt">
          <thead><tr>
            <th class="num" rowspan="2">Sl. No.</th><th rowspan="2">Activities</th><th rowspan="2">Department</th><th rowspan="2">Unit</th><th class="grp" colspan="3">Quantity</th>
            <th class="num" rowspan="2">Start</th><th class="num" rowspan="2">Targeted date<br>of completion</th><th rowspan="2">Completed %</th><th rowspan="2">Status</th>
          </tr><tr class="sub"><th class="num">Total</th><th class="num">Completed</th><th class="num">Balance</th></tr></thead>
          <tbody>
            @for (x of shown(); track x.a.sl) {
              <tr [class]="'is-' + x.st">
                <td class="num code">{{ x.a.sl }}</td>
                <td class="nm">{{ x.a.name }}</td>
                <td>{{ x.dept }}</td>
                <td>{{ x.a.unit ?? '-' }}</td>
                <td class="num">{{ x.a.qty != null ? fmt.num(x.a.qty) : '-' }}</td>
                <td class="num">{{ x.a.qty != null ? fmt.num(+(x.a.qty * x.pct).toFixed(3)) : '-' }}</td>
                <td class="num">{{ x.a.qty != null ? fmt.num(+Math.max(0, x.a.qty - x.a.qty * x.pct).toFixed(3)) : '-' }}</td>
                <td class="num">{{ x.start ? fmt.date(x.start) : '-' }}</td>
                <td class="num">{{ x.due ? fmt.date(x.due) : '-' }}</td>
                <td><span class="dd-p"><i><i [style.width.%]="x.pct * 100" [class.full]="x.pct >= 1" [style.background]="hc(x.pct)"></i></i><b>{{ fmt.pct1(x.pct) }}</b></span></td>
                <td><span [class]="'dd-s ' + x.st">{{ statusText(x) }}</span></td>
              </tr>
            } @empty {
              <tr><td colspan="11" class="empty">{{ show() === 'late' ? 'No overdue activities' : 'No activities due' }}{{ dept() ? ' for this department' : '' }} in this period.</td></tr>
            }
          </tbody>
        </table>
      </div>
    </section>`,
})
export class DeptDues {
  protected readonly Math = Math;
  protected readonly fmt = fmt;
  /** bar colour by value (blue · amber · green) */
  protected readonly hc = heat;
  protected readonly PERS = PERS;
  protected readonly PLAN_DATE = PLAN_DATE;
  private readonly api = inject(MonitorApi);
  protected readonly asOf = today();
  private readonly rows = signal<GanttRow[]>([]);
  protected readonly per = signal<Per>('all');
  protected readonly show = signal<'late' | 'all'>('late');
  protected readonly dept = signal<string | null>(null);

  /** the period's first and last day (week: the action plan's week of the month, W1 1-7, W2 8-14, W3 15-21, W4 22 to the end,
   *  as the server's "This week" and the work calendar count it) */
  protected readonly range = computed<[string, string]>(() => {
    const t = this.asOf, y = t.slice(0, 4), m = t.slice(5, 7);
    switch (this.per()) {
      case 'day': return [t, t];
      case 'week': { const w = Math.min(3, Math.floor((+t.slice(8, 10) - 1) / 7)), last = new Date(Date.UTC(+y, +m, 0)).getUTCDate();
        const a = 1 + 7 * w, b = w === 3 ? last : a + 6; return [`${y}-${m}-${String(a).padStart(2, '0')}`, `${y}-${m}-${String(b).padStart(2, '0')}`]; }
      case 'month': { const last = new Date(Date.UTC(+y, +m, 0)).getUTCDate(); return [`${y}-${m}-01`, `${y}-${m}-${String(last).padStart(2, '0')}`]; }
      case 'year': return [`${y}-01-01`, `${y}-12-31`];
      default: return ['0000-01-01', t];
    }
  });
  protected readonly perLabel = computed(() => PERS.find(p => p.key === this.per())!.label);
  protected readonly rangeText = computed(() => {
    const [a, b] = this.range();
    if (this.per() === 'all') return 'Up to ' + fmt.long(b);
    return spanText(this.per(), a, b);
  });

  /** every activity of the schedule with its progress and status today */
  protected readonly acts = computed<Act[]>(() => {
    const by = new Map(this.rows().map(r => [r.code, r])), t = this.asOf, tn = dayNum(t);
    return PLAN.map(a => {
      const w = a.code ? by.get(a.code) : undefined;
      const pct = a.xlDone ? 1 : w ? w.ev : a.xlQty != null && a.qty ? a.xlQty / a.qty : 0;
      const start = ACTUAL_START[a.sl] ?? a.from;
      const due = a.to, started = pct > 0 || (!!ACTUAL_START[a.sl] && ACTUAL_START[a.sl] <= t);
      let st: St, days = 0;
      if (pct >= 1 - 1e-9) st = 'done';
      else if (due && due < t) { st = 'late'; days = tn - dayNum(due); }
      else if (started) st = 'run';
      else if (due && dayNum(due) - tn <= 30) { st = 'soon'; days = dayNum(due) - tn; }
      else st = 'new';
      return { a, dept: DEPTS.find(d => d.key === a.dept)?.name ?? a.dept, start, due, pct: Math.min(1, pct), st, days };
    });
  });
  /** the activities the period covers: cumulative = the whole schedule; otherwise those whose targeted date of completion falls in it */
  protected readonly inPer = computed(() => {
    if (this.per() === 'all') return this.acts();
    const [a, b] = this.range(); return this.acts().filter(x => x.due && x.due >= a && x.due <= b);
  });
  protected readonly lateN = computed(() => this.inPer().filter(x => x.st === 'late').length);
  protected readonly caption = computed(() => {
    const n = this.inPer(), done = n.filter(x => x.st === 'done').length;
    const what = this.per() === 'all' ? `${n.length} scheduled activities` : `${n.length} of ${PLAN.length} activities due in ${this.rangeText()}`;
    return `${what}: ${done} completed, ${n.length - done} open, of which`;
  });

  protected readonly cards = computed<DeptCard[]>(() => {
    const inPer = this.inPer(), all = this.acts(), t = this.asOf;
    return DEPTS.map(d => {
      const mine = inPer.filter(x => x.a.dept === d.key), late = mine.filter(x => x.st === 'late'), done = mine.filter(x => x.st === 'done').length;
      const next = mine.filter(x => x.st !== 'done' && x.due && x.due >= t).map(x => x.due!).sort()[0] ?? null;
      return { key: d.key, name: d.name, logo: d.logo, total: mine.length, done, open: mine.length - done,
               late: late.length, worst: Math.max(0, ...late.map(x => x.days)), next };
    }).sort((a, b) => b.late - a.late || b.worst - a.worst || Number(!a.total) - Number(!b.total) || b.open - a.open || b.total - a.total);
  });

  protected readonly shown = computed(() => {
    const k = this.dept(), rank: Record<St, number> = { late: 0, run: 1, soon: 2, new: 3, done: 4 };
    return this.inPer().filter(x => (this.show() === 'all' || x.st === 'late') && (!k || x.a.dept === k))
      .sort((a, b) => rank[a.st] - rank[b.st] || b.days - a.days || (a.due ?? '').localeCompare(b.due ?? '') || a.a.sl - b.a.sl);
  });

  protected note(d: DeptCard): string {
    if (!d.total) return this.per() === 'all' ? 'No scheduled activity' : 'No activity due in this period';
    if (d.late) return 'Longest overdue: ' + fmt.days(d.worst);
    if (!d.open) return 'All activities completed';
    return d.next ? 'Next due ' + fmt.date(d.next) : 'In progress';
  }

  protected statusText(x: Act): string {
    switch (x.st) {
      case 'done': return 'Completed';
      case 'late': return 'Overdue by ' + fmt.days(x.days);
      case 'run': return 'In progress';
      case 'soon': return x.days === 0 ? 'Due today' : 'Due in ' + fmt.days(x.days);
      default: return 'Not commenced';
    }
  }

  constructor() {
    effect(() => { this.api.version(); this.api.gantt(10).then(r => this.rows.set(r), () => this.rows.set([])); });
  }
}

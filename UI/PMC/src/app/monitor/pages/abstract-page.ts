import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Auth, Entry, MonitorApi, NodeRow, Summary, errorText } from '../api';
import { PeriodFig, PeriodState, PeriodSwitch, RAG_COLOR, RagBadge, Ring, dayNum, figNonZero, figTone, figText, fmt, heat, heatDark, isoOf, periodFig, rowTone, scheduleText } from '../ui';
import { ViewTabs, homeScroll, scrollToId } from './view-tabs';
import { DeptDues } from '../dept-dues';
import { Notices } from '../notices';

/** Home: the abstract of the whole project, the 11 phases and what needs attention. Everything comes from the API. */
@Component({
  selector: 'm-abstract-page',
  imports: [RouterLink, Ring, RagBadge, ViewTabs, PeriodSwitch, DeptDues, Notices],
  templateUrl: './abstract-page.html',
})
export class AbstractPage {
  protected readonly fmt = fmt;
  protected readonly RAG_COLOR = RAG_COLOR;
  protected readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly api = inject(MonitorApi);

  protected readonly data = signal<Summary | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly heat = signal<{ date: string; n: number; l: number }[]>([]);

  protected readonly stakeholders = [
    { s: 'bwssb', name: 'BWSSB', role: 'Utility Shifting', img: 'assets/img/image5.png' },
    { s: 'bescom', name: 'BESCOM', role: 'Utility Shifting', img: 'assets/img/image6.jpg' },
    { s: 'kride', name: 'K-RIDE', role: 'NOC', img: 'assets/img/image7.png' },
    { s: 'swr', name: 'SWR', role: 'GAD Approvals', img: 'assets/img/image8.jpg' },
    { s: 'defence', name: 'DEFENCE', role: 'Land', img: 'assets/img/image9.png' },
  ];
  /** the PMC and EPC contracts: value, period, appointment and days left (counted from today, the data date) */
  protected readonly parties = computed(() => {
    const d = this.data(), p = d?.project ?? {}, t = dayNum(d?.asOf ?? new Date().toISOString().slice(0, 10));
    const crore = (v: string | undefined) => v ? `${(+v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 1 })} Cr` : '-';
    const one = (role: string, name: string, logo: string, link: string, start: string, finish: string | null, days: number) => {
      const s = dayNum(start), f = finish ? dayNum(finish) : s + days, n = f - s, left = Math.max(0, f - t);
      return { role, name, logo, link, value: crore(p['ContractValue']), period: `${Math.round(n / 30.4)} months`, days: `(${n} days)`, start: fmt.date(start), left: `${left.toLocaleString('en-IN')} days` };
    };
    return [
      one('Project management consultant', p['Pmc'] || 'M/s. Siddi Shakthi Projects', 'assets/img/image3.png', '/pmc', '2026-07-24', null, 730),
      one('EPC contractor', p['Epc'] || 'M/s. Dineshchandra R Agrawal Infracon Pvt. Ltd.', 'assets/img/image4.png', '/epc', p['ContractStart'] || '2026-06-03', p['ContractFinish'] || '2028-06-02', 730),
    ];
  });
  /** all 11 phases in their numbered order; 9 and 10 are the summary rows */
  // row 9 (Physical Progress) hidden on the home table for now (09-12-2026): construction row carries it
  protected readonly ordered = computed(() => [...(this.data()?.phases ?? [])].filter(p => p.code !== '9').sort((a, b) => +a.code - +b.code));
  /** real site entries only (the opening balances loaded from the old system are not news) */

  protected open(id: number): void { this.router.navigate(['/phase', id]); }
  protected readonly schedule = scheduleText;
  protected readonly hc = heat;
  protected readonly hd = heatDark;
  protected readonly fv = figTone;
  protected readonly fp = figText;
  protected readonly fz = figNonZero;
  /** "Construction Progress (Physical Progress)": the part in brackets is shown small and faded */
  protected mainName(n: string): string { return n.replace(/\s*\(Physical Progress\)$/i, '').replace(/\s+and\s+/gi, ' & '); }
  protected subName(n: string): string { return /\(Physical Progress\)$/i.test(n) ? '(Physical Progress)' : ''; }
  private readonly period = inject(PeriodState);

  /** Unit, total, completed and progress of a phase row (9 = value of work done, 10 = value billed, else the phase's own measure). */
  protected cols(d: Summary, p: NodeRow): { unit: string; total: string; done: string; bal: string; ev: number; tone: string } {
    if (p.code === '10') return { unit: '₹ Cr', total: this.cr(d.overall.budgetRs), done: this.cr(d.money.billedRs), bal: this.cr(Math.max(0, d.overall.budgetRs - d.money.billedRs)), ev: d.money.billedPct, tone: rowTone({ ev: d.money.billedPct }) };
    if (p.code === '9') return { unit: '₹ Cr', total: this.cr(d.overall.budgetRs), done: this.cr(d.overall.earnedRs), bal: this.cr(Math.max(0, d.overall.budgetRs - d.overall.earnedRs)), ev: d.overall.ev, tone: rowTone(d.overall) };
    const h = p.headline;
    // rupee crores always with two decimals (351.90)
    const qc = (v: number) => h && h.unit === 'Rs Cr' ? this.cr(v * 1e7) : this.qn(v);
    return h ? { unit: this.unitLabel(h.unit), total: qc(h.total), done: qc(h.done), bal: qc(Math.max(0, h.total - h.done)), ev: p.ev, tone: rowTone(p) }
             : { unit: '-', total: '-', done: '-', bal: '-', ev: p.ev, tone: rowTone(p) };
  }

  /** Target % and achieved % of a phase for the chosen period. Bills (phase 10) count by bill date against the planned value of work. */
  protected phaseFig(d: Summary, p: NodeRow): PeriodFig | null {
    const k = this.period.key(), crTotal = d.overall.budgetRs / 1e7;
    // the works (not the maintenance period) set the timeline of physical and financial progress
    const works = { ...d.overall, plannedFinish: d.worksPlannedFinish ?? d.overall.plannedFinish, revisedFinish: null };
    if (p.code === '9') return periodFig(works, k, crTotal);
    if (p.code === '10') {
      const plan = periodFig(works, k, crTotal); if (!plan) return null;
      const per = d.overall.periods?.find(x => x.key === k);
      const billed = k === 'all' ? d.money.billedRs : d.money.payments.filter(b => per && b.billDate >= per.from && b.billDate <= per.to && b.billDate <= d.asOf).reduce((a, b) => a + b.amount, 0);
      return { target: plan.target, targetQty: plan.targetQty, achieved: billed / d.overall.budgetRs, achievedQty: billed / 1e7 };
    }
    return periodFig(p, k, p.headline?.total ?? null);
  }
  /** shortcuts on the home page: 2D, 3D and live progress of dismantling (7) and construction (8) */
  protected readonly siteViews = [
    { code: '7', tiles: [
      { tab: 'plan', label: '2D drawings', sub: 'Existing plan and site drawings', img: 'assets/plans/existing-at-grade-card.jpg' },
      { tab: '3d', label: '3D View', sub: 'The flyover today and the dismantling plan', img: 'assets/plans/dismantling-plan.jpg' },
      { tab: 'progress', label: 'Live progress', sub: 'Dismantling progress on site', img: 'assets/plans/utility-today.jpg' },
    ] },
    { code: '8', tiles: [
      { tab: 'plan', label: '2D drawings', sub: 'Concept, alignment and site drawings', img: 'assets/plans/concept-alignment-card.jpg' },
      { tab: '3d', label: '3D View', sub: 'Construction plan and the finished flyover', img: 'assets/plans/twin-aerial.jpg' },
      { tab: 'progress', label: 'Live progress', sub: 'Work progress on site', img: 'assets/plans/utility-today.jpg' },
    ] },
  ];
  /** financial progress for the headline's second ring: the PROGRESS table's Financial row (phase 10), billed of the contract value */
  protected readonly fin = computed(() => { const d = this.data(), p = d?.phases.find(x => x.code === '10'); return d && p ? this.cols(d, p) : null; });
  protected phase(code: string) { return this.data()?.phases.find(p => p.code === code); }
  protected phaseId(code: string): number | undefined { return this.data()?.phases.find(p => p.code === code)?.id; }
  protected toTop(): void { document.querySelector('.content')?.scrollTo({ top: 0, behavior: 'smooth' }); }
  /** units as the original site's progress table writes them */
  protected unitLabel(u: string): string { return ({ 'Rs Cr': '₹ Cr', m: 'Mtr', km: 'Km', sqm: 'Sqm', month: 'Months', nos: 'Acres' } as Record<string, string>)[u] ?? u; }
  /** quantities: whole numbers plain, fractions to two places, Indian grouping */
  protected qn(v: number): string { return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(Math.max(0, +v.toFixed(3))); }
  /** rupees → crore, two decimals */
  protected cr(rs: number): string { return new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(rs / 1e7); }
  protected readonly daysLeft = computed(() => {
    const d = this.data(); const f = d?.project['ContractFinish'];
    return d && f ? Math.max(0, dayNum(f) - dayNum(d.asOf)) : null;   // never negative
  });
  protected readonly elapsedPct = computed(() => {
    const d = this.data(); const s = d?.project['ContractStart'], f = d?.project['ContractFinish'];
    if (!d || !s || !f) return null;
    return Math.min(1, Math.max(0, (dayNum(d.asOf) - dayNum(s)) / (dayNum(f) - dayNum(s))));
  });

  constructor() {
    effect(() => { this.api.version(); this.load(); });
  }

  private async load(): Promise<void> {
    try {
      const d = await this.api.summary();
      this.data.set(d);
      if (homeScroll.toTable) { homeScroll.toTable = false; setTimeout(() => scrollToId('progress'), 80); }
      this.error.set(null);
      // activity calendar: verified entries per day over the last 26 weeks
      const end = dayNum(d.asOf), start = end - 26 * 7 + 1 - ((end + 4) % 7);
      const ups: Entry[] = await this.api.updates(isoOf(start), d.asOf, 2000);
      const count = new Map<string, number>();
      for (const u of ups) count.set(u.date, (count.get(u.date) ?? 0) + 1);
      const max = Math.max(1, ...count.values());
      const cells = [];
      for (let k = start; k <= end; k++) {
        const iso = isoOf(k), n = count.get(iso) ?? 0;
        cells.push({ date: iso, n, l: n === 0 ? 0 : Math.ceil((n / max) * 4) });
      }
      this.heat.set(cells);
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
}

import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Auth, Entry, MonitorApi, NodeRow, Summary, errorText } from '../api';
import { RAG_COLOR, RagBadge, Ring, dayNum, fmt, isoOf, scheduleText } from '../ui';
import { ViewTabs, homeScroll, scrollToId } from './view-tabs';

/** Home: the abstract of the whole project, the 11 phases and what needs attention. Everything comes from the API. */
@Component({
  selector: 'm-abstract-page',
  imports: [RouterLink, Ring, RagBadge, ViewTabs],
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
    { s: 'swr', name: 'SWR', role: 'GAD Approvals/Permissions', img: 'assets/img/image8.jpg' },
    { s: 'defence', name: 'DEFENCE', role: 'Land/Permissions', img: 'assets/img/image9.png' },
  ];
  /** the PMC and EPC contracts: value, period, appointment and days left (counted from today, the data date) */
  protected readonly parties = computed(() => {
    const d = this.data(), p = d?.project ?? {}, t = dayNum(d?.asOf ?? new Date().toISOString().slice(0, 10));
    const crore = (v: string | undefined) => v ? `${(+v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 1 })} Cr` : '-';
    const one = (role: string, name: string, logo: string, link: string, start: string, finish: string | null, days: number) => {
      const s = dayNum(start), f = finish ? dayNum(finish) : s + days, n = f - s, left = Math.max(0, f - t);
      return { role, name, logo, link, value: crore(p['ContractValue']), period: `${Math.round(n / 30.4)} months (${n} days)`, start: fmt.date(start), left: `${left.toLocaleString('en-IN')} days` };
    };
    return [
      one('Project management consultant', p['Pmc'] || 'M/s. Siddi Shakthi Projects', 'assets/img/image3.png', '/pmc', '2026-07-24', null, 730),
      one('EPC contractor', p['Epc'] || 'M/s. Dineshchandra R Agrawal Infracon Pvt. Ltd.', 'assets/img/image4.png', '/epc', p['ContractStart'] || '2026-06-03', p['ContractFinish'] || '2028-06-02', 730),
    ];
  });
  /** all 11 phases in their numbered order; 9 and 10 are the summary rows */
  protected readonly ordered = computed(() => [...(this.data()?.phases ?? [])].sort((a, b) => +a.code - +b.code));
  /** real site entries only (the opening balances loaded from the old system are not news) */

  protected open(id: number): void { this.router.navigate(['/phase', id]); }
  protected readonly schedule = scheduleText;
  protected phaseId(code: string): number | undefined { return this.data()?.phases.find(p => p.code === code)?.id; }
  protected toTop(): void { document.querySelector('.content')?.scrollTo({ top: 0, behavior: 'smooth' }); }
  /** units as the original site's progress table writes them */
  protected unitLabel(u: string): string { return ({ 'Rs Cr': '₹ Cr', m: 'Mtr', km: 'Km', sqm: 'Sqm', month: 'Months', nos: 'Nos' } as Record<string, string>)[u] ?? u; }
  /** quantities: whole numbers plain, fractions to two places, Indian grouping */
  protected qn(v: number): string { return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Math.max(0, +v.toFixed(2))); }
  /** rupees → crore, two decimals */
  protected cr(rs: number): string { return new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(rs / 1e7); }
  protected readonly daysLeft = computed(() => {
    const d = this.data(); const f = d?.project['ContractFinish'];
    return d && f ? dayNum(f) - dayNum(d.asOf) : null;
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

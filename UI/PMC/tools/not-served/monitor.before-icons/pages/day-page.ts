import { Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { ChartConfiguration } from 'chart.js';
import { map } from 'rxjs';
import { Auth, DailyPoint, DayView, MonitorApi, errorText } from '../api';
import { ChartCanvas, dayNum, fmt, isoOf, today } from '../ui';
import { ViewTabs } from './view-tabs';

/** One day on site: the diaries, progress entries, value added, issues and photos, with daily trends around it. */
@Component({
  selector: 'm-day-page',
  imports: [RouterLink, FormsModule, ChartCanvas, ViewTabs],
  templateUrl: './day-page.html',
  host: { class: 'mon-page' },
})
export class DayPage {
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  protected readonly api = inject(MonitorApi);
  private readonly router = inject(Router);

  protected readonly date = toSignal(inject(ActivatedRoute).paramMap.pipe(map(p => p.get('date') ?? today())), { initialValue: today() });
  protected readonly todayIso = today();
  protected readonly span = signal(60);
  protected readonly d = signal<DayView | null>(null);
  protected readonly series = signal<DailyPoint[]>([]);
  protected readonly error = signal<string | null>(null);

  protected readonly totals = computed(() => {
    const d = this.d(); if (!d) return null;
    return {
      crew: d.diaries.reduce((a, x) => a + x.totalManpower, 0),
      machines: d.diaries.reduce((a, x) => a + x.totalMachines, 0),
      rain: d.diaries.length ? Math.max(...d.diaries.map(x => x.rainMm ?? 0)) : null,
      lost: d.diaries.reduce((a, x) => a + (x.hoursLost ?? 0), 0),
      incidents: d.diaries.reduce((a, x) => a + x.safetyIncidents, 0),
      near: d.diaries.reduce((a, x) => a + x.nearMisses, 0),
      entries: d.entries.filter(e => !e.opening).length,
    };
  });

  /** Daily trend: labour (bars) and machines (bars) against progress added (line); click a day to open it. */
  protected readonly trend = computed<ChartConfiguration<'bar' | 'line'> | null>(() => {
    const s = this.series(); if (!s.length) return null;
    const sel = this.date();
    return {
      type: 'bar',
      data: {
        labels: s.map(p => p.date),
        datasets: [
          { type: 'bar', label: 'Workers', data: s.map(p => p.manpower), backgroundColor: s.map(p => p.date === sel ? '#16232e' : 'rgba(47,93,124,.45)'), yAxisID: 'y', order: 2 },
          { type: 'bar', label: 'Machines', data: s.map(p => p.machines), backgroundColor: 'rgba(22,35,46,.3)', yAxisID: 'y', order: 3 },
          { type: 'line', label: 'Progress added (% of contract)', data: s.map(p => +(p.gainPct * 100).toFixed(3)), borderColor: '#a86b12', backgroundColor: '#a86b12', yAxisID: 'y2', pointRadius: 2, tension: .2, order: 1 },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        onClick: (_e, els) => { if (els.length) this.go(s[els[0].index].date); },
        scales: {
          x: { ticks: { maxTicksLimit: 14, callback: (_v, i) => fmt.date(s[i].date).slice(0, 5) }, grid: { display: false } },
          y: { beginAtZero: true, title: { display: true, text: 'workers / machines' } },
          y2: { position: 'right', beginAtZero: true, grid: { display: false }, title: { display: true, text: '% added' } },
        },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { title: it => fmt.long(s[it[0].dataIndex].date) } } },
      },
    };
  });
  protected readonly weather = computed<ChartConfiguration<'bar'> | null>(() => {
    const s = this.series(); if (!s.length) return null;
    return {
      type: 'bar',
      data: {
        labels: s.map(p => p.date),
        datasets: [
          { label: 'Rain (mm)', data: s.map(p => p.rainMm ?? 0), backgroundColor: '#6aa6dc' },
          { label: 'Hours lost', data: s.map(p => p.hoursLost), backgroundColor: '#e0a100' },
          { label: 'Machine idle hours', data: s.map(p => p.idleHours), backgroundColor: '#8a97ab' },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        onClick: (_e, els) => { if (els.length) this.go(s[els[0].index].date); },
        scales: { x: { stacked: false, ticks: { maxTicksLimit: 14, callback: (_v, i) => fmt.date(s[i].date).slice(0, 5) }, grid: { display: false } }, y: { beginAtZero: true } },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { title: it => fmt.long(s[it[0].dataIndex].date) } } },
      },
    };
  });
  /** Output per 100 workers per day over the period: a simple labour productivity indicator. */
  protected readonly productivity = computed(() => {
    const s = this.series().filter(p => p.manpower > 0);
    const man = s.reduce((a, p) => a + p.manpower, 0), gain = s.reduce((a, p) => a + p.gainRs, 0);
    const days = this.series().length, diaryDays = this.series().filter(p => p.hasDiary).length;
    return { perWorkerDay: man ? gain / man : null, diaryDays, days, avgCrew: s.length ? man / s.length : 0 };
  });

  constructor() {
    effect(() => {
      const date = this.date(); this.api.version();
      this.api.day(date).then(d => { this.d.set(d); this.error.set(null); }, e => this.error.set(errorText(e)));
    });
    effect(() => {
      const date = this.date(), span = this.span(); this.api.version();
      const end = Math.min(dayNum(today()), dayNum(date) + Math.floor(span / 4));
      this.api.daily(isoOf(end - span + 1), isoOf(end)).then(s => this.series.set(s), () => {});
    });
  }

  protected go(date: string | null): void { if (date) this.router.navigate(['/day', date]); }
  protected shift(days: number): void { this.go(isoOf(dayNum(this.date()) + days)); }

  protected async verifyDiary(id: number, ok: boolean): Promise<void> {
    try {
      if (ok) await this.api.verifyDiary(id);
      else { const why = prompt('Reason for rejecting this diary:'); if (!why) return; await this.api.rejectDiary(id, why); }
      this.api.changed();
    } catch (e) { alert(errorText(e)); }
  }

}

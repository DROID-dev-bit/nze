import { Component, Directive, ElementRef, Injectable, OnDestroy, computed, effect, inject, input, signal } from '@angular/core';
import Chart from 'chart.js/auto';
import type { ChartConfiguration } from 'chart.js';
import { Period, Rag } from './api';

// ---------------------------------------------------------------- formatting

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }); // 3 decimals on the website (user, 13-12-2026); the DPR sheets keep Excel's full values

/**
 * The default work upfront of a construction element when the activity master has none (given 10-12-2026):
 * piles 46; pile caps, piers and pier caps 6; null for anything else (the page then uses the activity's total).
 * The element itself only ("Pile caps", "Piles (1000 mm dia)"), not its steps such as "Pile cap: Excavation".
 */
export function upfrontDefault(name: string): number | null {
  const n = name.toLowerCase().replace(/\(.*?\)/g, '').trim();
  return /^piles?$/.test(n) ? 46 : /^(pile ?caps?|piers?|pier ?caps?)$/.test(n) ? 6 : null;
}

export const fmt = {
  pct(f: number | null | undefined, digits = 1): string {
    if (f == null || isNaN(f)) return '-';
    const v = f * 100;
    let t = v > 0 && v < 0.1 ? v.toFixed(2) : v.toFixed(digits);
    // rounding must not make unfinished work look complete, or started work look untouched
    if (+t >= 100 && v < 100) { t = v.toFixed(1); if (+t >= 100) t = (Math.floor(v * 10) / 10).toFixed(1); }
    else if (+t === 0 && v > 0) t = v < 0.1 ? v.toFixed(2) : v.toFixed(1);
    return t.replace(/\.0+$/, '') + '%';
  },
  /** Fixed one decimal, for table columns where figures must line up. */
  pct1(f: number | null | undefined): string { const t = fmt.pct(f); return /^\d+%$/.test(t) ? t.replace('%', '.0%') : t; },
  num(v: number | null | undefined): string { return v == null ? '-' : inr.format(v); },
  crore(rs: number | null | undefined): string { return rs == null ? '-' : '₹' + new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(rs / 1e7) + ' Cr'; },
  /** "2026-12-06" → "06-12-2026" */
  date(iso: string | null | undefined): string { if (!iso) return '-'; const [y, m, d] = iso.slice(0, 10).split('-'); return `${d}-${m}-${y}`; },
  /** "2026-12-06" → "6 Dec 2026" */
  long(iso: string | null | undefined): string { if (!iso) return '-'; const [y, m, d] = iso.slice(0, 10).split('-'); return `${+d} ${MONTHS[+m - 1]} ${y}`; },
  /** "01-09-2026" (as report rows carry it) → "1 Sep 2026" */
  dmyLong(dmy: string | null | undefined): string { const m = /^(\d\d)-(\d\d)-(\d{4})$/.exec(dmy ?? ''); return m ? `${+m[1]} ${MONTHS[+m[2] - 1]} ${m[3]}` : (dmy || '-'); },
  /** Date and time in India (dd-mm-yyyy, hh:mm) of an ISO timestamp. */
  dateTime(iso: string | null | undefined): string { if (!iso) return '-'; return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(/\//g, '-'); },
  month(iso: string): string { const [y, m] = iso.split('-'); return `${MONTHS[+m - 1]} ${y.slice(2)}`; },
  days(n: number | null | undefined): string { if (n == null) return '-'; const a = Math.abs(n); return `${a.toLocaleString('en-IN')} day${a === 1 ? '' : 's'}`; },
  unit(u: string | null | undefined): string { return !u || u === 'Acres' || u === 'Acre' || u === 'Nos' ? 'Acres' : u; },
  delay(d: number | null | undefined, status?: string): string {
    if (status === 'Completed') return 'Done';
    if (d == null) return '-';
    if (d > 3) return `${fmt.days(d)} behind`;
    if (d < 0) return `${fmt.days(-d)} ahead`;   // never a negative number of days (user, 13-12-2026)
    return 'On time';
  },
};

export const RAG_LABEL: Record<Rag, string> = { NotDue: 'Not started', Green: 'On track', Amber: 'At risk', Red: 'Delayed', Complete: 'Completed' };
/** Health colours: muted, used only for small status pills and text (progress itself is always brand blue). */
export const RAG_COLOR: Record<Rag, string> = { NotDue: '#7d8aa0', Green: '#2f7d55', Amber: '#a86b12', Red: '#b03a3a', Complete: '#2f5d7c' };
/** The original site's progress blue. */
export const BRAND = '#2f5d7c';
export const RAG_ICON: Record<Rag, string> = { NotDue: 'bi-hourglass', Green: 'bi-check-circle-fill', Amber: 'bi-exclamation-circle-fill', Red: 'bi-x-octagon-fill', Complete: 'bi-patch-check-fill' };

/** Progress colour by value (requested 12-12-2026), for every bar and ring: below 50% blue, 50% to 99.9% amber, 100% green. */
export const PROGRESS_BLUE = '#2a6fc9';
export const PROGRESS_AMBER = '#e0a800';
export const PROGRESS_GREEN = '#2e9e5b';
export function heat(f?: number | null): string {
  const v = Math.round((f ?? 0) * 1000);   // as shown, to 0.1%
  return v >= 1000 ? PROGRESS_GREEN : v >= 500 ? PROGRESS_AMBER : PROGRESS_BLUE;
}
/** True where the bar is amber: a percentage written on it needs dark text. */
export function heatDark(f?: number | null): boolean { const v = Math.round((f ?? 0) * 1000); return v >= 500 && v < 1000; }

/** The hosted copy is a picture of one day: its "today" is the day the figures were captured (pinTodayTo), so every
 *  date-dependent question the pages ask matches an answer that was captured. */
let pinnedToday: string | null = null;
export function pinTodayTo(iso: string | null | undefined): void { pinnedToday = iso && /^\d{4}-\d\d-\d\d/.test(iso) ? iso.slice(0, 10) : null; }
export const today = (): string => {
  if (pinnedToday) return pinnedToday;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const dayNum = (iso: string): number => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
export const isoOf = (day: number): string => new Date(day * 86400000).toISOString().slice(0, 10);

/** Downloads rows as a CSV file Excel opens directly. */
export function downloadCsv(name: string, columns: string[], rows: (string | number | null)[][]): void {
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = '﻿' + [columns, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name.endsWith('.csv') ? name : name + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- small components

/** Progress ring: filled arc = done, tick = planned by today. */
@Component({
  selector: 'm-ring',
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 120 120" role="img" [attr.aria-label]="label()">
      <circle cx="60" cy="60" r="50" fill="none" stroke="#e3e8ed" [attr.stroke-width]="thick()" />
      <circle cx="60" cy="60" r="50" fill="none" [attr.stroke]="color()" [attr.stroke-width]="thick()" stroke-linecap="round"
              [attr.stroke-dasharray]="dash()" transform="rotate(-90 60 60)" />
      @if (planned() != null) {
        <line x1="60" y1="2" x2="60" y2="20" stroke="#16232e" stroke-width="3" [attr.transform]="'rotate(' + planned()! * 360 + ' 60 60)'" />
      }
      <text x="60" [attr.y]="caption() ? 58 : 60 + font() * 0.36" text-anchor="middle" class="ring-v" [attr.font-size]="font()">{{ text() }}</text>
      @if (caption()) { <text x="60" y="80" text-anchor="middle" class="ring-l">{{ caption() }}</text> }
    </svg>`,
  styles: [`:host{display:inline-block;line-height:0} .ring-v{font-family:Inter,system-ui,sans-serif;font-weight:700;fill:#16232e} .ring-l{font:600 10px Inter,system-ui,sans-serif;fill:#5b6b82;text-transform:uppercase;letter-spacing:.05em}`],
})
export class Ring {
  readonly value = input.required<number>();
  readonly planned = input<number | null>(null);
  readonly size = input(110);
  readonly thick = input(12);
  readonly caption = input('done');
  readonly rag = input<Rag>('Green');
  protected readonly color = computed(() => heat(this.value()));
  protected readonly text = computed(() => fmt.pct(this.value()));
  /** fits inside the inner circle: long texts (99.6%) and thick small rings get a smaller font */
  protected readonly font = computed(() => { const inner = 100 - this.thick(); return Math.min(26, inner * 0.84 / (this.text().length * 0.62)); });
  protected readonly label = computed(() => `${this.text()} done` + (this.planned() != null ? `, ${fmt.pct(this.planned())} planned` : ''));
  protected readonly dash = computed(() => { const c = 2 * Math.PI * 50; const v = Math.max(0, Math.min(1, this.value())); return `${v * c} ${c}`; });
}

@Component({
  selector: 'm-rag',
  template: `<span [class]="'rag r-' + rag()" [style.--rc]="color()">{{ text() }}</span>
    @if (start() || finish()) { <small class="rag-d">({{ fmt.date(start()) }} – {{ fmt.date(finish()) }})</small> }`,
  host: { class: 'rag-w' },
})
export class RagBadge {
  protected readonly fmt = fmt;
  readonly rag = input.required<Rag>();
  readonly label = input<string | null>(null);
  /** planned start and finish, shown in brackets under the status */
  readonly start = input<string | null | undefined>(null);
  readonly finish = input<string | null | undefined>(null);
  protected readonly color = computed(() => RAG_COLOR[this.rag()]);
  protected readonly icon = computed(() => RAG_ICON[this.rag()]);
  protected readonly text = computed(() => this.label() ?? (this.rag() === 'NotDue' && this.start() && this.start()!.slice(0, 10) > today() ? 'Scheduled start ' + fmt.long(this.start()) : RAG_LABEL[this.rag()]));
}

/** Bar with the done share filled and a marker where the plan says it should be today. */
@Component({
  selector: 'm-pbar',
  template: `
    <div class="pbar" [title]="'Done ' + fmt.pct(ev()) + (pv() > 0 ? ' · Target by today ' + fmt.pct(pv()) : '')">
      <i [style.width.%]="ev() * 100" [style.background]="color()"></i>
      @if (pv() > 0 && pv() < 1.0001) { <b [style.left.%]="pv() * 100"></b> }
    </div>
    @if (showText()) { <small class="pbar-t"><strong>{{ fmt.pct(ev()) }}</strong>&ngsp;<span>of {{ fmt.pct(pv()) }} target</span></small> }`,
})
export class PBar {
  protected readonly fmt = fmt;
  readonly ev = input.required<number>();
  readonly pv = input<number>(0);
  readonly rag = input<Rag>('Green');
  readonly showText = input(true);
  protected readonly color = computed(() => heat(this.ev()));
}

/** Draws a Chart.js chart from a config signal and rebuilds it when the config changes. */
@Directive({ selector: 'canvas[mChart]' })
export class ChartCanvas implements OnDestroy {
  readonly mChart = input.required<ChartConfiguration<any, any, any> | null>();
  private chart: Chart<any, any, any> | null = null;
  constructor(el: ElementRef<HTMLCanvasElement>) {
    effect(() => {
      const cfg = this.mChart();
      this.chart?.destroy();
      this.chart = cfg ? new Chart(el.nativeElement, cfg) : null;
    });
  }
  ngOnDestroy(): void { this.chart?.destroy(); }
}

// ---------------------------------------------------------------- chart configs

export interface Curve { date: string; pv: number; ev: number | null; originalPv?: number | null; billed?: number | null }

/** Cuts a long flat end of the plan (over a year within 3% of its final value) so the active period fills the chart. */
function trimTail(points: Curve[], asOf: string): Curve[] {
  if (points.length < 3) return points;
  const top = Math.max(...points.map(p => p.pv));
  const i = points.findIndex(p => p.pv >= top - 0.03);
  const end = points[points.length - 1].date;
  if (i < 0 || dayNum(end) - dayNum(points[i].date) < 365) return points;
  const cut = Math.max(dayNum(points[i].date) + 90, dayNum(asOf) + 30);
  return points.filter(p => dayNum(p.date) <= cut);
}

/**
 * Unit / Total / Completed / Balance for any row, as on the original site's tables.
 * A group counts its activities; a measured item shows its quantity; an approval shows its stage.
 */
export function qtyCols(r: { childCount: number; leafCount: number; completedLeaves?: number; kind: string; unit: string | null; total: number | null; done: number | null; balance: number | null; step: string | null; ev: number }):
  { unit: string; total: string; done: string; balance: string } {
  if (r.childCount > 0) {
    const c = r.completedLeaves ?? 0;
    return { unit: 'Acres', total: fmt.num(r.leafCount), done: fmt.num(c), balance: fmt.num(Math.max(0, r.leafCount - c)) };
  }
  if (r.total != null) return { unit: fmt.unit(r.unit), total: fmt.num(r.total), done: fmt.num(r.done ?? 0), balance: fmt.num(r.balance ?? 0) };
  if (r.kind === 'Status') return { unit: 'Stage', total: '1', done: r.ev >= 1 ? '1' : '0', balance: r.ev >= 1 ? '0' : '1' };
  return { unit: fmt.unit(r.unit) || '-', total: '-', done: '-', balance: '-' };
}

/** Where an item stands against its plan, in plain words: never a signed number. */
export function scheduleText(p: { status?: string; rag: Rag; plannedStart?: string | null; overdue?: boolean; overdueDays?: number | null; delayDays?: number | null }): string {
  if (p.status === 'Completed' || p.rag === 'Complete') return 'Completed';
  if (p.rag === 'NotDue') return p.plannedStart && p.plannedStart.slice(0, 10) > today() ? 'Scheduled start ' + fmt.long(p.plannedStart) : 'Not commenced';
  if (p.overdue) return 'Overdue by ' + fmt.days(p.overdueDays);
  if (p.delayDays != null && p.delayDays > 3) return 'Delayed by ' + fmt.days(p.delayDays);
  // ahead of the plan (earned schedule after today): a positive count, as the status report says it
  if (p.delayDays != null && p.delayDays < 0) return fmt.days(-p.delayDays) + ' ahead';
  return 'On schedule';
}

/** S-curve: planned (baseline) vs actual, cumulative, with a "today" line. Only recorded facts: no projection of the future. */
export function sCurveConfig(all: Curve[], asOf: string, opts: { billed?: boolean; onPick?: (date: string) => void } = {}): ChartConfiguration<'line'> {
  const points = trimTail(all, asOf);
  const labels = points.map(p => p.date);
  const pct = (v: number | null | undefined) => v == null ? null : +(v * 100).toFixed(2);
  const datasets: any[] = [
    { label: 'Planned (baseline)', data: points.map(p => pct(p.pv)), borderColor: '#8fb5ee', backgroundColor: 'rgba(143,181,238,.16)', fill: true, borderWidth: 2, pointRadius: 0, tension: .2 },
    { label: 'Actual (earned)', data: points.map(p => pct(p.ev)), borderColor: '#23435a', backgroundColor: '#23435a', borderWidth: 3, pointRadius: 0, tension: .2 },
  ];
  if (points.some(p => p.originalPv != null && Math.abs((p.originalPv ?? 0) - p.pv) > 1e-6))
    datasets.push({ label: 'Original plan', data: points.map(p => pct(p.originalPv)), borderColor: '#8a97ab', borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0 });
  if (opts.billed && points.some(p => p.billed != null))
    datasets.push({ label: 'Billed', data: points.map(p => pct(p.billed)), borderColor: '#2f7d55', stepped: true, borderWidth: 2, pointRadius: 0 });
  const todayIdx = labels.findIndex(l => l >= asOf);
  return {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      // click a point: open that day's record
      onClick: (_e, els) => { if (opts.onPick && els.length) opts.onPick(labels[els[0].index]); },
      onHover: (e, els) => { const t = e.native?.target as HTMLElement | undefined; if (t && opts.onPick) t.style.cursor = els.length ? 'pointer' : 'default'; },
      scales: {
        x: { ticks: { maxTicksLimit: 12, callback: (_v, i) => fmt.month(labels[i]) }, grid: { display: false } },
        y: { min: 0, max: 100, ticks: { callback: v => v + '%' } },
      },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 14, usePointStyle: true } },
        tooltip: { callbacks: { title: it => fmt.long(labels[it[0].dataIndex]), label: c => `${c.dataset.label}: ${c.parsed.y?.toFixed(2)}%` } },
      },
    },
    plugins: [{
      id: 'today',
      afterDatasetsDraw(chart) {
        if (todayIdx < 0) return;
        const x = chart.scales['x'].getPixelForValue(todayIdx), { top, bottom } = chart.chartArea, c = chart.ctx;
        c.save(); c.strokeStyle = '#5b6b82'; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(x, top); c.lineTo(x, bottom); c.stroke();
        c.fillStyle = '#5b6b82'; c.font = '600 11px Public Sans, sans-serif'; c.fillText('Today', x + 4, top + 12); c.restore();
      },
    }],
  };
}

/** Horizontal bars: done vs planned for each row (phases or sub-items). */
export function planVsActualConfig(rows: { name: string; ev: number; pv: number; rag: Rag }[]): ChartConfiguration<'bar'> {
  return {
    type: 'bar',
    data: {
      labels: rows.map(r => r.name.length > 34 ? r.name.slice(0, 33) + '…' : r.name),
      datasets: [
        { label: 'Done', data: rows.map(r => +(r.ev * 100).toFixed(1)), backgroundColor: BRAND, borderRadius: 4, barPercentage: .9, categoryPercentage: .7 },
        { label: 'Target by today', data: rows.map(r => +(r.pv * 100).toFixed(1)), backgroundColor: '#e3e8ed', borderColor: '#8fb5ee', borderWidth: 1, borderRadius: 4, barPercentage: .9, categoryPercentage: .7 },
      ],
    },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      scales: { x: { min: 0, max: 100, ticks: { callback: v => v + '%' } }, y: { grid: { display: false } } },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.x}%` } } },
    },
  };
}

/** Doughnut of each phase's share of the contract value. */
export function weightConfig(rows: { name: string; projectWeightPct: number }[]): ChartConfiguration<'doughnut'> {
  const palette = ['#16232e', '#23435a', '#2f5d7c', '#4a7896', '#6f94ad', '#86a6bb', '#9ab4c6', '#3e5a6e', '#5c7a90', '#8a949d', '#c5d5e0'];
  return {
    type: 'doughnut',
    data: { labels: rows.map(r => r.name), datasets: [{ data: rows.map(r => +r.projectWeightPct.toFixed(2)), backgroundColor: palette, borderWidth: 1 }] },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '62%',
      plugins: { legend: { position: 'right', labels: { boxWidth: 10, font: { size: 11 } } }, tooltip: { callbacks: { label: c => `${c.label}: ${c.parsed}% of contract value` } } },
    },
  };
}


// ---------------------------------------------------------------- target vs achieved, by period

export type PeriodKey = 'all' | 'day' | 'week' | 'month' | 'year';
export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'all', label: 'Cumulative' }, { key: 'day', label: 'Today' }, { key: 'week', label: 'This week' }, { key: 'month', label: 'This month' }, { key: 'year', label: 'This year' },
];

/** The period every progress table shows (one choice for the whole site; Cumulative by default). */
@Injectable({ providedIn: 'root' })
export class PeriodState {
  /** every visit opens on Cumulative; a choice holds only while the site is open */
  readonly key = signal<PeriodKey>('all');
  set(k: PeriodKey): void { this.key.set(k); }
}

export interface PeriodFig { target: number; achieved: number; targetQty: number | null; achievedQty: number | null }

/** Target % and Achieved % of a row for the chosen period ("To date": planned by today and done so far).
 *  Where the plan gives no target, the target follows the row's own timeline (start to targeted completion, evenly);
 *  past its targeted completion, the whole balance outstanding is the target. */
type FigRow = { ev: number; pv: number; total?: number | null; done?: number | null; periods?: Period[] | null; plannedStart?: string | null; plannedFinish?: string | null; revisedStart?: string | null; revisedFinish?: string | null };
export function periodFig(r: FigRow, k: PeriodKey, qtyTotal: number | null = r.total ?? null): PeriodFig | null {
  if (k === 'all') {
    const target = r.pv > 5e-4 ? r.pv : timeline(r, today(), today(), 0, true) ?? r.pv;
    return { target, achieved: r.ev, targetQty: qtyTotal != null ? qtyTotal * target : null, achievedQty: qtyTotal != null ? (r.done ?? qtyTotal * r.ev) : null };
  }
  const p = r.periods?.find(x => x.key === k);
  if (!p) return null;
  if (p.target > 5e-4) return { target: p.target, achieved: p.achieved, targetQty: p.targetQty, achievedQty: p.achievedQty };
  const t = timeline(r, p.from.slice(0, 10), p.to.slice(0, 10), p.achieved, false);
  if (t == null) return { target: p.target, achieved: p.achieved, targetQty: p.targetQty, achievedQty: p.achievedQty };
  return { target: t, achieved: p.achieved, targetQty: qtyTotal != null ? qtyTotal * t : p.targetQty, achievedQty: p.achievedQty };
}
/** Share of a row planned for [from, to] by its dates; null when it has no dates, is complete or the period is before its start. */
function timeline(r: FigRow, from: string, to: string, achievedIn: number, toDate: boolean): number | null {
  const s = (r.revisedStart ?? r.plannedStart)?.slice(0, 10), f = (r.revisedFinish ?? r.plannedFinish)?.slice(0, 10);
  if (!s || !f || r.ev >= 1 - 1e-9 || to < s) return null;
  if (toDate) {                                                            // "to date": planned by today
    if (to >= f) return 1;
    return Math.min(1, (dayNum(to) - dayNum(s) + 1) / (dayNum(f) - dayNum(s) + 1));
  }
  if (from > f) return Math.max(0, 1 - (r.ev - achievedIn));               // past completion: all that was outstanding
  const a = dayNum(from < s ? s : from), b = dayNum(to > f ? f : to);
  const share = Math.max(0, b - a + 1) / (dayNum(f) - dayNum(s) + 1);
  return to > f ? Math.max(share, 1 - (r.ev - achievedIn)) : share;      // completion falls in the period: the balance
}

/** The dates of the chosen period, for the switch's caption. */
export function periodRange(rows: { periods?: Period[] | null }[], k: PeriodKey, asOf?: string | null): string {
  if (k === 'all') return 'Up to ' + fmt.long(asOf || today());
  const p = rows.find(r => r.periods?.length)?.periods?.find(x => x.key === k);
  if (!p) return '';
  return spanText(k, p.from, p.to);
}
/** "Tue, 8 Dec 2026" · "7 – 13 Dec 2026" · "Dec 2026" · "Year 2026": the dates of a period, briefly. */
export function spanText(k: PeriodKey, from: string, to: string): string {
  if (k === 'day') return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(from.slice(0, 10) + 'T00:00:00Z').getUTCDay()] + ', ' + fmt.long(from);
  if (k === 'year') return 'Year ' + from.slice(0, 4);
  if (k === 'month') return MONTHS[+from.slice(5, 7) - 1] + ' ' + from.slice(0, 4);
  const [a, b] = [fmt.long(from).split(' '), fmt.long(to).split(' ')];
  if (a[2] !== b[2]) return fmt.long(from) + ' – ' + fmt.long(to);
  return (a[1] === b[1] ? a[0] : a[0] + ' ' + a[1]) + ' – ' + fmt.long(to);
}

/** "23 / 492": completed against total, in the row's own unit (activities for a group, stage for an approval). */
export function completedOf(r: Parameters<typeof qtyCols>[0]): string {
  const q = qtyCols(r);
  return q.total === '-' ? '-' : `${q.done} / ${q.total}`;
}

/** Colour of the Target % and Achieved % figures: green when the target is met (both), red when achieved is short, plain when nothing was due. */
export function figTone(f: { target: number; achieved: number } | null | undefined, r?: RowLike | null): 'ok' | 'bad' | '' {
  if (!f) return '';
  const t = Math.round(f.target * 1000), a = Math.round(f.achieved * 1000); // as shown, to 0.1%
  if (t <= 0 && a <= 0) return r && rowState(r) === 'done' ? 'ok' : '';
  return a >= t ? 'ok' : 'bad';
}

/** A Target % or Achieved % figure as shown: "Pending" instead of 0.0%: "In progress". */
export function figText(v: number, kind?: 't' | 'a', r?: RowLike | null, f?: { target: number; achieved: number } | null): string {
  if (figNonZero(v)) return fmt.pct1(v);
  if (!r) return 'In progress';
  const st = rowState(r);
  if (st === 'done') return 'Completed';                                   // finished before this period
  if (kind === 'a' && f && figNonZero(f.target)) return 'Not done';        // a target, but nothing done in the period
  if (st === 'new') return 'Not started';
  return kind === 't' ? 'No target' : 'In progress';                       // going on, nothing planned / done in the period
}
/** What a figure's row is doing overall: finished, going on, or not begun. */
export interface RowLike { ev: number; status?: string | null }
export function rowState(r: RowLike): 'done' | 'run' | 'new' {
  if (r.status === 'Completed' || r.ev >= 1 - 1e-9) return 'done';
  return r.ev > 1e-9 ? 'run' : 'new';                                         // nothing recorded yet = not started
}
/** True when the figure shows as more than 0.0%. */
export function figNonZero(v: number): boolean { return Math.round(v * 1000) > 0; }

/** Whole-row colour: green when completed, orange while in progress, red while pending (not started). */
export function rowTone(r: { status?: string | null; ev: number; rag?: Rag }): 'tone-done' | 'tone-run' | 'tone-pend' | '' {
  if (r.status === 'Completed' || r.ev >= 1 - 1e-9) return 'tone-done';
  if (r.ev > 0 || r.status === 'In progress') return 'tone-run';
  // not started and not due yet (starts in the future): plain white
  return r.rag === 'NotDue' ? '' : 'tone-pend';
}

/** A desk-calendar chip beside a period switch: today's date on the page, and the dates the chosen period covers. */
@Component({
  selector: 'm-cal',
  template: `
    <span class="cal" [title]="label() + ': ' + range()">
      <span class="cal-pg"><i>{{ mon() }}</i><b>{{ dd() }}</b><small>{{ dow() }}</small></span>
      <span class="cal-t"><small>{{ label() }}</small><b>{{ range() }}</b></span>
    </span>`,
})
export class CalChip {
  readonly day = input.required<string>();
  readonly label = input('');
  readonly range = input('');
  protected readonly mon = computed(() => MONTHS[+this.day().slice(5, 7) - 1].toUpperCase());
  protected readonly dd = computed(() => +this.day().slice(8, 10));
  protected readonly dow = computed(() => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(this.day().slice(0, 10) + 'T00:00:00Z').getUTCDay()]);
}

/** The period switch shown above every progress table. */
@Component({
  selector: 'm-period',
  imports: [CalChip],
  template: `
    <div class="per no-print" role="group" aria-label="Target and achieved for">
      @for (p of PERIODS; track p.key) {
        <button type="button" [class.on]="state.key() === p.key" [attr.aria-pressed]="state.key() === p.key" (click)="state.set(p.key)">{{ p.label }}</button>
      }
    </div>
    @if (range()) { <m-cal [day]="asOf() || today" [label]="shortLabel()" [range]="range()" /> }
    <span class="per-print">{{ label() }}{{ range() ? ' · ' + range() : '' }}</span>`,
})
export class PeriodSwitch {
  protected readonly PERIODS = PERIODS;
  protected readonly state = inject(PeriodState);
  readonly rows = input<{ periods?: Period[] | null }[]>([]);
  readonly asOf = input<string | null>(null);
  protected readonly range = computed(() => periodRange(this.rows(), this.state.key(), this.asOf()));
  protected readonly label = computed(() => 'Target and achieved: ' + PERIODS.find(p => p.key === this.state.key())!.label.toLowerCase());
  protected readonly today = today();
  protected readonly shortLabel = computed(() => this.state.key() === 'all' ? 'Cumulative' : PERIODS.find(p => p.key === this.state.key())!.label);
}

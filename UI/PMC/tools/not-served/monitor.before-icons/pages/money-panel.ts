import { Component, computed, effect, inject, signal } from '@angular/core';
import type { ChartConfiguration } from 'chart.js';
import { MonitorApi, Money, errorText } from '../api';
import { ChartCanvas, fmt } from '../ui';

/** Financial progress: earned vs billed vs certified, the 9 contract milestones and the bill register. */
@Component({
  selector: 'm-money-panel',
  imports: [ChartCanvas],
  template: `
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (m(); as m) {
      <div class="mgrid c12">
        <section class="mcard">
          <h2><i class="bi bi-cash-stack"></i> Three ways to measure money</h2>
          <div class="chart-h sm"><canvas [mChart]="chart()"></canvas></div>
          <ul class="abstract mt-2">@for (n of m.notes; track $index) { <li>{{ n }}</li> }</ul>
        </section>
        <section class="mcard flush">
          <h2><i class="bi bi-flag"></i> Contract milestones (payment schedule)</h2>
          <div class="tscroll">
            <table class="mt">
              <thead><tr><th>No</th><th>What must be completed</th><th class="num">Share</th><th class="num">Amount</th><th>Target</th><th class="num">Certified</th><th style="min-width:110px">Achieved</th><th>Status</th></tr></thead>
              <tbody>
                @for (x of m.milestones; track x.no) {
                  <tr>
                    <td class="code">M{{ x.no }}</td><td class="nm"><small style="color:#33465f;font-size:.78rem">{{ x.description }}</small></td>
                    <td class="num">{{ fmt.pct(x.percent) }}</td><td class="num">{{ fmt.crore(x.amount) }}</td>
                    <td class="text-nowrap">{{ fmt.date(x.targetDate) }}<br><small class="text-muted">{{ (x.daysToTarget ?? 0) >= 0 ? 'in ' + fmt.days(x.daysToTarget) : fmt.days(x.daysToTarget) + ' ago' }}</small></td>
                    <td class="num">{{ fmt.crore(x.achievedAmount) }}</td>
                    <td><div class="pbar"><i [style.width.%]="x.achievedPct * 100" [style.background]="x.status === 'Overdue' ? '#b03a3a' : '#2f5d7c'"></i></div><small class="pbar-t">{{ fmt.pct(x.achievedPct) }}</small></td>
                    <td><span class="pill" [class.rejected]="x.status === 'Overdue'" [class.verified]="x.status === 'Achieved'">{{ x.status }}</span></td>
                  </tr>
                }
              </tbody>
              <tfoot><tr class="fw-bold"><td></td><td>Total</td><td class="num">100%</td><td class="num">{{ fmt.crore(m.contractValue) }}</td><td></td><td class="num">{{ fmt.crore(m.certifiedRs) }}</td><td>{{ fmt.pct(m.certifiedPct) }}</td><td></td></tr></tfoot>
            </table>
          </div>
        </section>
      </div>
      <section class="mcard flush">
        <h2><i class="bi bi-receipt"></i> Bills raised ({{ m.payments.length }})</h2>
        <table class="mt">
          <thead><tr><th>Bill no.</th><th>Date</th><th>Description</th><th class="num">Amount</th><th>Paid on</th><th class="num">Paid</th></tr></thead>
          <tbody>
            @for (p of m.payments; track p.id) {
              <tr><td class="code">{{ p.billNo }}</td><td>{{ fmt.date(p.billDate) }}</td><td>{{ p.description }}</td><td class="num">{{ fmt.crore(p.amount) }}</td><td>{{ fmt.date(p.paidOn) }}</td><td class="num">{{ p.paidAmount != null ? fmt.crore(p.paidAmount) : '-' }}</td></tr>
            } @empty { <tr><td colspan="6" class="empty">No bills yet.</td></tr> }
          </tbody>
        </table>
      </section>
    }`,
})
export class MoneyPanel {
  protected readonly fmt = fmt;
  private readonly api = inject(MonitorApi);
  protected readonly m = signal<Money | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly chart = computed<ChartConfiguration<'bar'> | null>(() => {
    const m = this.m(); if (!m) return null;
    const v = [m.plannedRs, m.earnedRs, m.billedRs, m.certifiedRs].map(x => +(x / 1e7).toFixed(2));
    return {
      type: 'bar',
      data: { labels: ['Planned by today', 'Work done (earned)', 'Billed', 'Certified'], datasets: [{ data: v, backgroundColor: ['#c5d5e0', '#2f5d7c', '#6f94ad', '#16232e'], borderRadius: 6 }] },
      options: {
        responsive: true, maintainAspectRatio: false,
        scales: { y: { ticks: { callback: x => '₹' + x + ' Cr' } } },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `₹${c.parsed.y} Cr (${fmt.pct((c.parsed.y ?? 0) * 1e7 / m.contractValue)})` } } },
      },
    };
  });
  constructor() {
    effect(() => { this.api.version(); this.api.money().then(m => { this.m.set(m); this.error.set(null); }, e => this.error.set(errorText(e))); });
  }
}

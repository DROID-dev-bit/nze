import { Component, computed, effect, inject, signal } from '@angular/core';
import type { ChartConfiguration } from 'chart.js';
import { Auth, MonitorApi, Money, errorText } from '../api';
import { ChartCanvas, fmt, heat } from '../ui';
import { BillEditor } from '../bill-editor';

/** Financial progress: earned vs billed vs certified, the 9 contract milestones and the bill register. */
@Component({
  selector: 'm-money-panel',
  imports: [ChartCanvas, BillEditor],
  template: `
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (m(); as m) {
      <!-- the money position at a glance -->
      <div class="kpis mn-kpis">
        <div class="kpi2"><span>Contract value</span><b>{{ fmt.crore(m.contractValue) }}</b><small>lump-sum EPC contract</small></div>
        <div class="kpi2"><span>Value of work done</span><b>{{ fmt.crore(m.earnedRs) }}</b><small>{{ fmt.pct(m.earnedPct) }} of contract · planned {{ fmt.crore(m.plannedRs) }}</small></div>
        <div class="kpi2"><span>Billed by EPC</span><b>{{ fmt.crore(m.billedRs) }}</b>
          <small [class.ahead]="m.billedRs > m.earnedRs">{{ fmt.pct(m.billedPct) }} · {{ m.billedRs > m.earnedRs ? 'ahead of work by ' + fmt.crore(m.billedRs - m.earnedRs) : 'within work done' }}</small></div>
        <div class="kpi2"><span>Certified (milestones)</span><b>{{ fmt.crore(m.certifiedRs) }}</b><small>{{ fmt.pct(m.certifiedPct) }}{{ m.certifiedAsOn ? ' · as on ' + fmt.date(m.certifiedAsOn) : '' }}</small></div>
        <div class="kpi2"><span>Paid</span><b>{{ fmt.crore(m.paidRs) }}</b><small>{{ m.billedRs ? fmt.pct(m.paidRs / m.billedRs) + ' of billed' : '-' }}</small></div>
      </div>
      <div class="mgrid c12">
        <section class="mcard">
          <h2>Three ways to measure money</h2>
          <div class="chart-h sm"><canvas [mChart]="chart()"></canvas></div>
          <ul class="abstract mt-2">@for (n of m.notes; track $index) { <li>{{ n }}</li> }</ul>
        </section>
        <section class="mcard flush">
          <h2>Contract milestones (payment schedule)</h2>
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
                    <td><div class="pbar"><i [style.width.%]="x.achievedPct * 100" [style.background]="hc(x.achievedPct)"></i></div><small class="pbar-t">{{ fmt.pct(x.achievedPct) }}</small></td>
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
        <h2 class="mn-bh">Bills raised ({{ m.payments.length }})
          @if (auth.canManage() && editing() === null) { <button type="button" class="btn btn-sm btn-outline-primary no-print" (click)="editing.set(0)"><i class="bi bi-plus-lg"></i> Add bill</button> }</h2>
        @if (editing() === 0) { <div class="mn-be"><m-bill-editor (closed)="editing.set(null)" /></div> }
        <table class="mt">
          <thead><tr><th>Bill no.</th><th>Date</th><th>Description</th><th class="num">Amount</th><th>Paid on</th><th class="num">Paid</th>@if (auth.canManage()) { <th class="no-print" style="width:1%"></th> }</tr></thead>
          <tbody>
            @for (p of m.payments; track p.id) {
              <tr><td class="code">{{ p.billNo }}</td><td>{{ fmt.date(p.billDate) }}</td><td>{{ p.description }}</td><td class="num">{{ fmt.crore(p.amount) }}</td><td>{{ fmt.date(p.paidOn) }}</td><td class="num">{{ p.paidAmount != null ? fmt.crore(p.paidAmount) : '-' }}</td>
                @if (auth.canManage()) { <td class="no-print"><button type="button" class="ia" [title]="'Edit or delete bill ' + p.billNo" [attr.aria-label]="'Edit bill ' + p.billNo" (click)="editing.set(p.id)"><i class="bi bi-pencil"></i></button></td> }</tr>
              @if (editing() === p.id) { <tr class="no-print"><td colspan="7"><m-bill-editor [bill]="p" (closed)="editing.set(null)" /></td></tr> }
            } @empty { <tr><td colspan="6" class="empty">No bills yet.</td></tr> }
          </tbody>
        </table>
      </section>
    }`,
  styles: [`
    .mn-bh .btn { margin-left: auto; padding: 1px 10px; font-size: .76rem; }
    .mn-be { padding: 0 14px 12px; }
  `],
})
export class MoneyPanel {
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  /** the bill being edited (0 = a new bill), admins and PMC engineers */
  protected readonly editing = signal<number | null>(null);
  protected readonly hc = heat;
  private readonly api = inject(MonitorApi);
  protected readonly m = signal<Money | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly chart = computed<ChartConfiguration<'bar'> | null>(() => {
    const m = this.m(); if (!m) return null;
    const v = [m.plannedRs, m.earnedRs, m.billedRs, m.certifiedRs].map(x => +(x / 1e7).toFixed(2));
    return {
      type: 'bar',
      data: { labels: ['Target by today', 'Work done (earned)', 'Billed', 'Certified'], datasets: [{ data: v, backgroundColor: ['#c5d5e0', '#2f5d7c', '#6f94ad', '#16232e'], borderRadius: 6 }] },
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

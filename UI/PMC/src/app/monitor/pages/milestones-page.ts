import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Milestone, Money, MonitorApi, errorText } from '../api';
import { ContentStore, openPdfViewer } from '../content';
import { fmt, heat } from '../ui';
import { PayMilestone, PaySchedule, qty, rupees } from './payment-page';

interface MsDoc { title: string; subtitle: string; pdf: string; durations: Record<string, number> }

/**
 * The nine contract milestones as a live page: value, share, target date and the value certified so far.
 * Click a milestone to see the payment items it is made of; each links on to the full payment schedule.
 */
@Component({
  selector: 'm-milestones-page',
  imports: [RouterLink],
  template: `
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (doc(); as d) {
      <section class="mcard ip-head">
        <div class="ip-top">
          <div class="min-w-0"><h1>{{ d.title }}</h1><p>{{ d.subtitle }}</p></div>
          <div class="ip-tools no-print">
            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="pdf(d)">Original PDF</button>
            <button type="button" class="ico" data-print title="Print"><i class="bi bi-printer"></i></button>
          </div>
        </div>
        @if (money(); as m) {
          <div class="ip-facts mt-3">
            <div><b>{{ fmt.crore(m.contractValue) }}</b><span>Contract value</span></div>
            <div><b>{{ fmt.crore(m.certifiedRs) }}</b><span>Certified so far · {{ fmt.pct(m.certifiedPct) }}</span></div>
            <div><b>{{ done() }} of {{ m.milestones.length }}</b><span>Milestones completed</span></div>
            @if (next(); as n) { <button type="button" (click)="toggle(n.no)"><b>M{{ n.no }} · {{ fmt.long(n.targetDate) }}</b><span>Next target</span></button> }
          </div>
        }
      </section>

      @if (money(); as m) {
        <section class="mcard flush">
          <div class="tscroll">
            <table class="mt ms-t">
              <thead><tr>
                <th>No.</th><th>Work to be completed</th><th class="num ms-opt">Months</th><th>Target date</th><th title="The revised date where one has been approved; otherwise the contract target date">Revised target date</th>
                <th class="num">Value</th><th class="ms-cert">Certified</th><th class="num" title="Milestone value not yet certified">Balance</th><th>Status</th><th></th>
              </tr></thead>
              <tbody>
                @for (x of m.milestones; track x.no) {
                  <tr class="click" [id]="'m-' + x.no" [class.open]="openNo() === x.no" (click)="toggle(x.no)" tabindex="0" (keydown.enter)="toggle(x.no)" [attr.aria-expanded]="openNo() === x.no">
                    <td><span class="ps-no sm">M{{ x.no }}</span></td>
                    <td class="ms-d">{{ x.description }}</td>
                    <td class="num ms-opt">{{ d.durations[x.no] ?? '-' }}</td>
                    <td class="text-nowrap" data-l="Target date">{{ fmt.long(x.targetDate) }}</td>
                    <td class="text-nowrap" data-l="Revised target date">{{ fmt.long(revised(x) ?? x.targetDate) }}@if (revised(x)) { <small class="ms-days">Revised</small> }</td>
                    <td class="num text-nowrap" data-l="Value">{{ fmt.crore(x.amount) }}<small class="ms-days">{{ fmt.pct(x.percent, 0) }} of contract</small></td>
                    <td data-l="Certified"><div class="ms-bar"><i [style.width.%]="x.achievedPct * 100" [style.background]="hc(x.achievedPct)"></i></div>
                      <small class="ms-bt">{{ fmt.pct(x.achievedPct) }} · {{ fmt.crore(x.achievedAmount) }}</small></td>
                    <td class="num text-nowrap" data-l="Balance">{{ fmt.crore(balance(x)) }}<small class="ms-days">{{ fmt.pct(balancePct(x)) }} of milestone</small></td>
                    <td data-l="Status"><span class="stchip" [class]="'stchip ' + st(x)">{{ x.status }}</span>
                      @if (x.daysToTarget != null && x.status !== 'Achieved') { <small class="ms-days">{{ x.daysToTarget < 0 ? fmt.days(-x.daysToTarget) + ' past target' : fmt.days(x.daysToTarget) + ' to go' }}</small> }</td>
                    <td class="chev"><i class="bi" [class]="openNo() === x.no ? 'bi-chevron-up' : 'bi-chevron-down'"></i></td>
                  </tr>
                  @if (openNo() === x.no) {
                    <tr class="ms-x"><td colspan="10">
                      @if (items(x.no); as p) {
                        <div class="ms-xh"><b>{{ countItems(p) }} payment items in milestone {{ x.no }}</b>
                          <a [routerLink]="'/payment-schedule'" [fragment]="'m-' + x.no">Open in payment schedule <i class="bi bi-arrow-right"></i></a></div>
                        <table class="mt ps-t">
                          <thead><tr><th>Item</th><th>Description</th><th class="num">% of milestone</th><th class="num">Qty</th><th>Unit</th><th class="num">Amount (₹)</th></tr></thead>
                          <tbody>
                            @for (it of p.items; track it.no + it.item) {
                              <tr [class.grp]="it.heading"><td class="code">{{ it.no }}</td><td>{{ it.item }}</td><td class="num">{{ it.pctM != null ? it.pctM + '%' : '' }}</td>
                                <td class="num">{{ qty(it.qty) }}</td><td>{{ it.unit }}</td><td class="num">{{ rupees(it.amount) }}</td></tr>
                            }
                          </tbody>
                        </table>
                      }
                    </td></tr>
                  }
                }
              </tbody>
              <tfoot><tr><td></td><td class="ms-tot">Total</td><td class="num ms-opt">{{ months(d) }}</td><td></td><td></td><td class="num text-nowrap" data-l="Contract value">{{ fmt.crore(m.contractValue) }}<small class="ms-days">100%</small></td>
                <td data-l="Certified"><small class="ms-bt">{{ fmt.pct(m.certifiedPct) }} · {{ fmt.crore(m.certifiedRs) }}</small></td>
                <td class="num text-nowrap" data-l="Balance">{{ fmt.crore(m.contractValue - m.certifiedRs) }}<small class="ms-days">{{ fmt.pct(m.contractValue ? 1 - m.certifiedRs / m.contractValue : null) }} of contract</small></td><td colspan="2">@if (m.certifiedAsOn) { <small class="text-muted">as on {{ fmt.long(m.certifiedAsOn) }}</small> }</td></tr></tfoot>
            </table>
          </div>
          @if (!anyRevised()) { <p class="ms-note">Revised target date: no revision of the contract target dates has been recorded, so the contract dates apply.</p> }
        </section>
      }
    } @else if (!error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
  `,
  host: { class: 'mon-page' },
})
export class MilestonesPage {
  protected readonly fmt = fmt;
  protected readonly hc = heat;
  protected readonly rupees = rupees;
  protected readonly qty = qty;
  private readonly api = inject(MonitorApi);
  private readonly store = inject(ContentStore);
  protected readonly doc = signal<MsDoc | null>(null);
  protected readonly money = signal<Money | null>(null);
  protected readonly pay = signal<PaySchedule | null>(null);
  protected readonly openNo = signal<number | null>(null);
  protected readonly error = signal<string | null>(null);

  protected readonly anyRevised = computed(() => this.money()?.milestones.some(m => !!this.revised(m)) ?? false);
  protected readonly done = computed(() => this.money()?.milestones.filter(m => m.achievedPct >= 0.9999).length ?? 0);
  protected readonly next = computed(() => this.money()?.milestones.find(m => m.achievedPct < 0.9999 && (m.daysToTarget ?? -1) >= 0) ?? null);

  constructor() {
    effect(() => {
      this.api.version();
      this.store.load<MsDoc>('milestones').then(c => this.doc.set(c.data), e => this.error.set(errorText(e)));
      this.api.money().then(m => {
        this.money.set(m);
        const h = /^#m-(\d+)$/.exec(location.hash); if (h) { this.openNo.set(+h[1]); setTimeout(() => document.getElementById('m-' + h[1])?.scrollIntoView({ block: 'center' }), 80); }
      }, e => this.error.set(errorText(e)));
      this.store.load<PaySchedule>('payment-schedule').then(c => this.pay.set(c.data), () => {});
    });
  }

  protected toggle(no: number): void { this.openNo.set(this.openNo() === no ? null : no); }
  protected items(no: number): PayMilestone | undefined { return this.pay()?.milestones.find(m => m.no === no); }
  protected countItems(p: PayMilestone): number { return p.items.filter(i => !i.heading).length; }
  /** value of the milestone not yet certified */
  protected balance(m: Milestone): number { return Math.max(0, m.amount - m.achievedAmount); }
  protected balancePct(m: Milestone): number | null { return m.amount ? this.balance(m) / m.amount : null; }
  /** a revised target date, when the data carries one (the contract dates have not been revised so far) */
  protected revised(m: Milestone): string | null {
    const r = m as Milestone & { revisedDate?: string | null; revisedTargetDate?: string | null };
    const v = r.revisedTargetDate ?? r.revisedDate ?? null;
    return v && v.slice(0, 10) !== m.targetDate.slice(0, 10) ? v : null;
  }
  protected months(d: MsDoc): number { return Object.values(d.durations).reduce((a, b) => a + b, 0); }
  protected st(m: Milestone): string {
    return m.achievedPct >= 0.9999 ? 'st-done' : m.status === 'Overdue' ? 'st-behind' : m.status === 'In progress' ? 'st-ontrack' : 'st-notdue';
  }
  protected pdf(d: MsDoc): void { openPdfViewer(d.pdf, d.title); }
}

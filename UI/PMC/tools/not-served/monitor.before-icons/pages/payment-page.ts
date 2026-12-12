import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Auth, Milestone, MonitorApi, errorText } from '../api';
import { ContentStore, clone, openPdfViewer } from '../content';
import { fmt } from '../ui';
import { scrollToId } from './view-tabs';

export interface PayItem { no: string; item: string; heading?: boolean; pct: number | null; pctM: number | null; qty: number | null; unit: string | null; amount?: number | null; rate?: number | null; totalGst?: number | null }
export interface PayMilestone { no: number; title: string; pct: number; amount: number; amountGst: number; items: PayItem[] }
export interface PaySchedule { title: string; subtitle: string; pdf: string; total: number; totalGst: number; notes: string[]; milestones: PayMilestone[] }

const rs = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qn = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
export const rupees = (v: number | null | undefined) => v == null ? '' : rs.format(v);
export const qty = (v: number | null | undefined) => v == null ? '' : qn.format(v);

/**
 * The contract's micro billing payment schedule (Schedule-H) as a searchable web page, grouped by milestone,
 * with each milestone's certified progress alongside. Each milestone has an anchor (#m-3) so other pages can link to it.
 */
@Component({
  selector: 'm-payment-page',
  imports: [FormsModule, RouterLink],
  template: `
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (doc(); as d) {
      <section class="mcard ip-head">
        <div class="ip-top">
          <div class="min-w-0"><h1>{{ d.title }}</h1><p>{{ d.subtitle }}</p></div>
          <div class="ip-tools no-print">
            @if (editing()) {
              <button type="button" class="btn btn-sm btn-outline-secondary" (click)="cancel()">Cancel</button>
              <button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="save()">Save changes</button>
            } @else {
              <label class="dl-search"><i class="bi bi-search"></i><input type="search" [(ngModel)]="q" placeholder="Search items" aria-label="Search items"></label>
              <button type="button" class="btn btn-sm btn-outline-secondary" (click)="pdf(d)"><i class="bi bi-file-earmark-pdf"></i> Original PDF</button>
              <button type="button" class="ico" data-print title="Print"><i class="bi bi-printer"></i></button>
              @if (auth.canEnter()) { <button type="button" class="btn btn-sm btn-primary" (click)="editing.set(true)"><i class="bi bi-pencil"></i> Edit</button> }
            }
          </div>
        </div>
        <div class="ip-facts mt-3">
          <div><b>₹{{ cr(d.total) }} Cr</b><span>Contract amount, without GST</span></div>
          <div><b>₹{{ cr(d.totalGst) }} Cr</b><span>With GST at 18%</span></div>
          <div><b>{{ itemCount() }}</b><span>Payment items</span></div>
          @if (certified(); as c) { <a routerLink="/milestones"><b>₹{{ cr(c.rs) }} Cr</b><span>Certified so far ({{ fmt.pct(c.rs / d.total) }})</span></a> }
        </div>
        <nav class="ip-toc no-print" aria-label="Milestones">
          @for (m of d.milestones; track m.no) { <button type="button" (click)="go(m.no)">M{{ m.no }} <small>{{ m.pct }}%</small></button> }
        </nav>
      </section>

      @for (m of d.milestones; track m.no) {
        @let rows = shownItems(m);
        @if (rows.length || !q) {
          <section class="mcard flush ps-m" [id]="'m-' + m.no">
            <header class="ps-h">
              <span class="ps-no">M{{ m.no }}</span>
              <div class="min-w-0">
                <h2>Milestone {{ m.no }}</h2>
                <p>{{ m.title }}</p>
              </div>
              <div class="ps-amt">
                <b>₹{{ rupees(m.amount) }}</b><span>{{ m.pct }}% of contract</span>
                @if (live(m.no); as l) {
                  <a class="ps-cert" routerLink="/milestones" [fragment]="'m-' + m.no" [title]="'Certified ' + fmt.crore(l.achievedAmount) + ' on ' + fmt.long(l.achievedAsOn)">
                    <i class="mini"><i [style.width.%]="l.achievedPct * 100" [class.bad]="l.status === 'Overdue'"></i></i>{{ fmt.pct(l.achievedPct) }} certified · {{ l.status }}
                  </a>
                }
              </div>
            </header>
            <div class="tscroll">
              <table class="mt ps-t">
                <thead><tr>
                  <th>Item</th><th>Description</th><th class="num">% of contract</th><th class="num">% of milestone</th>
                  <th class="num">Qty</th><th>Unit</th><th class="num">Rate (₹)</th><th class="num">Amount (₹)</th><th class="num">With GST (₹)</th>
                </tr></thead>
                <tbody>
                  @for (it of rows; track it.no + it.item) {
                    @if (editing()) {
                      <tr [class.grp]="it.heading">
                        <td class="code">{{ it.no }}</td>
                        <td><input class="form-control form-control-sm" [(ngModel)]="it.item"></td>
                        <td class="num">{{ it.pct }}%</td><td class="num">{{ it.pctM }}%</td>
                        <td><input type="number" step="any" class="form-control form-control-sm" style="width:90px" [(ngModel)]="it.qty"></td>
                        <td><input class="form-control form-control-sm" style="width:64px" [(ngModel)]="it.unit"></td>
                        @if (!it.heading) {
                          <td><input type="number" step="any" class="form-control form-control-sm" style="width:120px" [(ngModel)]="it.rate"></td>
                          <td><input type="number" step="any" class="form-control form-control-sm" style="width:130px" [(ngModel)]="it.amount"></td>
                          <td><input type="number" step="any" class="form-control form-control-sm" style="width:130px" [(ngModel)]="it.totalGst"></td>
                        } @else { <td colspan="3"></td> }
                      </tr>
                    } @else {
                      <tr [class.grp]="it.heading">
                        <td class="code">{{ it.no }}</td>
                        <td>{{ it.item }}</td>
                        <td class="num">{{ it.pct != null ? it.pct + '%' : '' }}</td>
                        <td class="num">{{ it.pctM != null ? it.pctM + '%' : '' }}</td>
                        <td class="num">{{ qty(it.qty) }}</td><td>{{ it.unit }}</td>
                        <td class="num">{{ rupees(it.rate) }}</td><td class="num fw-semibold">{{ rupees(it.amount) }}</td><td class="num">{{ rupees(it.totalGst) }}</td>
                      </tr>
                    }
                  }
                </tbody>
                @if (!q) {
                  <tfoot><tr><td></td><td>Sub-total, milestone {{ m.no }}</td><td class="num">{{ m.pct }}%</td><td class="num">100%</td><td></td><td></td><td></td>
                    <td class="num">{{ rupees(m.amount) }}</td><td class="num">{{ rupees(m.amountGst) }}</td></tr></tfoot>
                }
              </table>
            </div>
          </section>
        }
      }
      @if (!q) {
        <section class="mcard ps-total">
          <div><span>Total contract amount</span><b>₹{{ rupees(d.total) }}</b></div>
          <div><span>Total with GST</span><b>₹{{ rupees(d.totalGst) }}</b></div>
        </section>
        <section class="mcard">
          <h2>Notes</h2>
          @if (editing()) {
            @for (n of d.notes; track $index; let i = $index) { <textarea class="form-control form-control-sm mb-2" rows="2" [ngModel]="n" (ngModelChange)="d.notes[i] = $event"></textarea> }
          } @else { <ol class="ip-notes">@for (n of d.notes; track $index) { <li>{{ n }}</li> }</ol> }
        </section>
      }
    } @else if (!error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
  `,
  host: { class: 'mon-page' },
})
export class PaymentPage {
  protected readonly fmt = fmt;
  protected readonly rupees = rupees;
  protected readonly qty = qty;
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  private readonly store = inject(ContentStore);
  protected readonly doc = signal<PaySchedule | null>(null);
  protected readonly milestones = signal<Milestone[]>([]);
  protected readonly editing = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly qs = signal('');
  protected get q(): string { return this.qs(); }
  protected set q(v: string) { this.qs.set(v ?? ''); }
  private saved: PaySchedule | null = null;

  protected readonly itemCount = computed(() => this.doc()?.milestones.reduce((a, m) => a + m.items.filter(i => !i.heading).length, 0) ?? 0);
  protected readonly certified = computed(() => {
    const ms = this.milestones(); if (!ms.length) return null;
    return { rs: ms.reduce((a, m) => a + m.achievedAmount, 0) };
  });

  constructor() {
    effect(() => {
      this.api.version();
      this.store.load<PaySchedule>('payment-schedule').then(c => {
        this.saved = c.data; this.doc.set(clone(c.data)); this.error.set(null);
        const h = location.hash.slice(1); if (h) setTimeout(() => scrollToId(h), 80);
      }, e => this.error.set(errorText(e)));
      this.api.money().then(m => this.milestones.set(m.milestones ?? []), () => {});
    });
  }

  protected live(no: number): Milestone | undefined { return this.milestones().find(m => m.no === no); }
  protected cr(v: number): string { return (v / 1e7).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  protected shownItems(m: PayMilestone): PayItem[] {
    const words = this.qs().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return m.items;
    return m.items.filter(i => words.every(w => `${i.no} ${i.item} ${i.unit ?? ''}`.toLowerCase().includes(w)));
  }
  protected go(no: number): void { scrollToId('m-' + no); }
  protected pdf(d: PaySchedule): void { openPdfViewer(d.pdf, d.title); }
  protected cancel(): void { this.doc.set(clone(this.saved!)); this.editing.set(false); }
  protected async save(): Promise<void> {
    const d = this.doc(); if (!d) return;
    this.busy.set(true);
    try { await this.store.save('payment-schedule', d); this.saved = clone(d); this.editing.set(false); }
    catch (e) { this.error.set(errorText(e)); } finally { this.busy.set(false); }
  }
}

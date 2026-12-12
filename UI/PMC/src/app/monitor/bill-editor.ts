import { Component, OnInit, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BillInput, BillStatus, MonitorApi, Payment, errorText } from './api';
import { fmt, today } from './ui';

/** the status a bill shows: a stored one, else paid when a paid date is recorded */
export function billStatus(p: Payment): BillStatus { return p.status ?? (p.paidOn ? 'Paid' : 'Submitted'); }

/**
 * Adds, corrects or deletes one bill of the bill register (admins and PMC engineers). Only what was entered is edited:
 * the billed total, Financial Progress and the money panel follow from the register. A deletion needs a reason;
 * the server keeps every change, with the bill as it was, in the audit log.
 */
@Component({
  selector: 'm-bill-editor',
  imports: [FormsModule],
  template: `
    <form class="be no-print" (ngSubmit)="save()" [attr.aria-label]="bill() ? 'Edit bill ' + bill()!.billNo : 'Add a bill'">
      <div class="be-h"><b>{{ bill() ? 'Edit bill ' + bill()!.billNo : 'Add a bill' }}</b><small>Changes are kept in the audit log.</small></div>
      <div class="be-g">
        <label>Bill no.<input class="form-control form-control-sm" name="billNo" [(ngModel)]="v.billNo" required maxlength="40"></label>
        <label>Bill date<input type="date" class="form-control form-control-sm" name="billDate" [(ngModel)]="v.billDate" [max]="todayIso" required></label>
        <label>Amount (₹)<input type="number" class="form-control form-control-sm" name="amount" [(ngModel)]="v.amount" min="1" step="any" required>
          <small>{{ v.amount > 0 ? fmt.crore(+v.amount) : '' }}</small></label>
        <label>Status
          <select class="form-select form-select-sm" name="status" [(ngModel)]="v.status" (ngModelChange)="statusChanged()">
            @for (s of states; track s) { <option [value]="s">{{ s }}</option> }
          </select></label>
        <label class="be-w">Description<input class="form-control form-control-sm" name="description" [(ngModel)]="v.description" maxlength="500" placeholder="e.g. Milestone 1 to 4"></label>
        @if (v.status === 'Paid') {
          <label>Paid date<input type="date" class="form-control form-control-sm" name="paidOn" [(ngModel)]="v.paidOn" [min]="v.billDate" [max]="todayIso" required></label>
          <label>Paid amount (₹)<input type="number" class="form-control form-control-sm" name="paidAmount" [(ngModel)]="v.paidAmount" min="1" step="any" placeholder="the bill amount">
            <small>{{ (v.paidAmount ?? 0) > 0 ? fmt.crore(+v.paidAmount!) : '' }}</small></label>
        }
      </div>
      @if (deleting()) {
        <div class="be-del">
          <label>Reason for deleting this bill<input class="form-control form-control-sm" name="reason" [(ngModel)]="reason" placeholder="e.g. entered twice" maxlength="300"></label>
          <button type="button" class="btn btn-sm btn-danger" [disabled]="busy() || !reason.trim()" (click)="remove()">Delete bill</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="busy()" (click)="deleting.set(false)">Keep it</button>
        </div>
      }
      <div class="be-a">
        @if (bill() && !deleting()) { <button type="button" class="btn btn-sm btn-outline-danger me-auto" [disabled]="busy()" (click)="deleting.set(true)"><i class="bi bi-trash"></i> Delete…</button> }
        @if (msg()) { <span class="be-msg">{{ msg() }}</span> }
        <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="busy()" (click)="closed.emit(false)">Cancel</button>
        <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy() || deleting()">{{ busy() ? 'Saving…' : 'Save' }}</button>
      </div>
    </form>`,
  styles: [`
    .be { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--line-2); border-radius: 10px; background: var(--surface); text-align: left; }
    .be-h { display: flex; align-items: baseline; gap: 10px; font-size: .84rem; color: var(--navy); }
    .be-h small { color: var(--ink-3); font-size: .72rem; }
    .be-g { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px 12px; }
    .be-g label, .be-del label { display: flex; flex-direction: column; gap: 3px; font-size: .72rem; font-weight: 600; color: var(--ink-3); }
    .be-g label small { font-weight: 400; min-height: 1em; }
    .be-w { grid-column: span 2; }
    .be-del { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; padding: 8px; border-radius: 8px; background: var(--bad-bg); }
    .be-del label { flex: 1; min-width: 220px; }
    .be-a { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
    .be-msg { font-size: .78rem; color: var(--bad); }
    @media (max-width: 767px) { .be-g { grid-template-columns: 1fr 1fr; } }
  `],
})
export class BillEditor implements OnInit {
  protected readonly fmt = fmt;
  private readonly api = inject(MonitorApi);
  /** the bill to edit; null to add a new one */
  readonly bill = input<Payment | null>(null);
  /** emitted when the editor closes: true when the register changed */
  readonly closed = output<boolean>();
  protected readonly states: BillStatus[] = ['Submitted', 'Certified', 'Paid'];
  protected readonly todayIso = today();
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly deleting = signal(false);
  protected reason = '';
  protected v: BillInput = { billNo: '', billDate: this.todayIso, description: '', amount: 0, status: 'Submitted', paidOn: null, paidAmount: null };

  ngOnInit(): void {
    const p = this.bill();
    if (p) this.v = { billNo: p.billNo, billDate: p.billDate.slice(0, 10), description: p.description ?? '', amount: p.amount, status: billStatus(p), paidOn: p.paidOn?.slice(0, 10) ?? null, paidAmount: p.paidAmount };
  }
  protected statusChanged(): void { if (this.v.status !== 'Paid') { this.v.paidOn = null; this.v.paidAmount = null; } }

  protected async save(): Promise<void> {
    const v = this.v;
    if (!v.billNo.trim() || !v.billDate || !(+v.amount > 0)) { this.msg.set('Give the bill number, date and amount.'); return; }
    const body: BillInput = { ...v, billNo: v.billNo.trim(), description: v.description.trim(), amount: +v.amount,
      paidOn: v.status === 'Paid' ? v.paidOn || null : null, paidAmount: v.status === 'Paid' && v.paidAmount ? +v.paidAmount : null };
    await this.run(() => { const p = this.bill(); return p ? this.api.updateBill(p.id, body) : this.api.addBill(body); });
  }
  protected async remove(): Promise<void> {
    const p = this.bill(); if (!p || !this.reason.trim()) return;
    await this.run(() => this.api.deleteBill(p.id, this.reason.trim()));
  }
  private async run(fn: () => Promise<unknown>): Promise<void> {
    this.busy.set(true); this.msg.set(null);
    try {
      await fn();
      // read the register once more first: the Financial Progress rows take the new billed total from it
      await this.api.money().catch(() => null);
      this.api.changed();
      this.closed.emit(true);
    } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }
}

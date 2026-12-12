import { Component, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { MonitorApi, Report, errorText } from '../api';
import { fmt } from '../ui';
import { ViewTabs } from './view-tabs';

const TYPES = [
  { key: 'daily', label: 'Daily progress', icon: 'bi-calendar-day' },
  { key: 'weekly', label: 'Weekly progress', icon: 'bi-calendar-week' },
  { key: 'monthly', label: 'Monthly progress', icon: 'bi-calendar-month' },
  { key: 'lookahead', label: '3-week look-ahead', icon: 'bi-binoculars' },
  { key: 'delayed', label: 'Delayed activities', icon: 'bi-hourglass-split' },
  { key: 'milestones', label: 'Milestones & payments', icon: 'bi-flag' },
  { key: 'status', label: 'Status of all activities', icon: 'bi-list-columns' },
];

/** Generated reports: every figure is calculated from the database for the dates chosen; print or export to Excel (CSV). */
@Component({
  selector: 'm-reports-page',
  imports: [RouterLink, FormsModule, ViewTabs],
  template: `
    <m-view-tabs />
    <section class="mcard no-print">
      <h1 class="mb-2"><i class="bi bi-file-earmark-bar-graph"></i> Reports</h1>
      <div class="views">
        @for (t of types; track t.key) { <a [routerLink]="[]" [queryParams]="{ type: t.key }" [class.on]="type() === t.key"><i class="bi" [class]="t.icon"></i>{{ t.label }}</a> }
      </div>
      @if (['daily', 'weekly', 'monthly'].includes(type())) {
        <form class="mform mt-3" (ngSubmit)="load()">
          <div><label for="rf">From</label><input id="rf" type="date" class="form-control form-control-sm" name="from" [(ngModel)]="from"></div>
          <div><label for="rt">To</label><input id="rt" type="date" class="form-control form-control-sm" name="to" [(ngModel)]="to"></div>
          <div><button class="btn btn-sm btn-primary">Show</button> <small class="text-muted ms-2">Leave blank for the latest period.</small></div>
        </form>
      }
    </section>
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (r(); as r) {
      <section class="mcard flush">
        <div class="d-flex flex-wrap align-items-center gap-2 px-3 pt-3">
          <div class="me-auto"><h2 class="mb-0">{{ r.title }}</h2><small class="text-muted">{{ fmt.date(r.from) }} to {{ fmt.date(r.to) }} · {{ r.rows.length }} rows · generated {{ fmt.long(r.to) }}</small></div>
          <button class="btn btn-sm btn-outline-secondary no-print" data-print><i class="bi bi-printer"></i> Print</button>
        </div>
        <div class="tscroll mt-2" style="max-height:none">
          <table class="mt">
            <thead><tr>@for (c of r.columns; track $index) { <th>{{ c }}</th> }</tr></thead>
            <tbody>
              @for (row of r.rows; track $index) {
                <tr>@for (v of row; track $index; let i = $index) {
                  <td [class.code]="i === 0" [class.num]="isNum(v)" [style.white-space]="i === 0 ? 'pre' : null">{{ v }}</td> }</tr>
              } @empty { <tr><td [attr.colspan]="r.columns.length" class="empty px-3">Nothing to report for this period.</td></tr> }
            </tbody>
          </table>
        </div>
        @if (r.notes.length) { <ul class="abstract p-3">@for (n of r.notes; track $index) { <li>{{ n }}</li> }</ul> }
      </section>
    }`,
  host: { class: 'mon-page' },
})
export class ReportsPage {
  protected readonly fmt = fmt;
  protected readonly types = TYPES;
  private readonly api = inject(MonitorApi);
  protected readonly type = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map(q => q.get('type') ?? 'weekly')), { initialValue: 'weekly' });
  protected readonly r = signal<Report | null>(null);
  protected readonly error = signal<string | null>(null);
  protected from = '';
  protected to = '';

  constructor() {
    inject(Router);
    effect(() => { this.type(); this.api.version(); this.from = ''; this.to = ''; this.load(); });
  }

  protected async load(): Promise<void> {
    try { this.r.set(await this.api.report(this.type(), { from: this.from || undefined, to: this.to || undefined })); this.error.set(null); }
    catch (e) { this.error.set(errorText(e)); }
  }
  protected isNum(v: unknown): boolean { return typeof v === 'number' || /^[\d,.\-]+%?$/.test(String(v)); }
}

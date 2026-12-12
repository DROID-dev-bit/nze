import { Component, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { MonitorApi, Report, errorText } from '../api';
import { downloadCsv, fmt } from '../ui';
import { ViewTabs } from './view-tabs';
import { ORIGINAL_FILES, OriginalFile, original } from '../originals';
import { openPdfViewer } from '../content';

const TYPES = [
  { key: 'daily', label: 'Daily progress', icon: 'bi-calendar-day' },
  { key: 'weekly', label: 'Weekly progress', icon: 'bi-calendar-week' },
  { key: 'monthly', label: 'Monthly progress', icon: 'bi-calendar-month' },
  { key: 'lookahead', label: '3-week look-ahead', icon: 'bi-binoculars' },
  { key: 'delayed', label: 'Delayed activities', icon: 'bi-hourglass-split' },
  { key: 'milestones', label: 'Milestones & payments', icon: 'bi-flag' },
  { key: 'status', label: 'Status of all activities', icon: 'bi-list-columns' },
];

/** Generated reports: every figure is calculated from the database for the dates chosen; print or export to Excel (CSV). The original files issued by the project team are listed below. */
@Component({
  selector: 'm-reports-page',
  imports: [RouterLink, FormsModule, ViewTabs],
  template: `
    <m-view-tabs />
    <section class="mcard no-print">
      <h1 class="mb-2">Reports</h1>
      <div class="views">
        @for (t of types; track t.key) { <a [routerLink]="[]" [queryParams]="{ type: t.key }" [class.on]="type() === t.key">{{ t.label }}</a> }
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
          @if (type() === 'milestones') { <button type="button" class="btn btn-sm btn-outline-secondary no-print" (click)="view(msOriginal)"><i class="bi bi-file-earmark-pdf"></i> Original PDF</button> }
          <button type="button" class="btn btn-sm btn-outline-secondary no-print" (click)="csv(r)" [disabled]="!r.rows.length" title="Download this report as a CSV file that opens in Excel"><i class="bi bi-filetype-csv"></i> Excel (CSV)</button>
          <button type="button" class="btn btn-sm btn-outline-secondary no-print" data-print><i class="bi bi-printer"></i> Print</button>
        </div>
        <!-- the table scrolls in its own box so its header row stays in view (user, 13-12-2026); print shows it whole -->
        <div class="tscroll mt-2 rep-scroll">
          <table class="mt">
            <thead><tr>@for (c of r.columns; track $index) { @if (c !== 'Code') { <th>{{ c }}</th> } }</tr></thead>
            <tbody>
              @for (row of r.rows; track $index) {
                <tr [class]="tone(r, row)">@for (v of row; track $index; let i = $index) { @if (r.columns[i] !== 'Code') {
                  <td [class.num]="isNum(v)" [style.white-space]="i === 0 ? 'pre' : null">{{ v }}</td> } }</tr>
              } @empty { <tr><td [attr.colspan]="r.columns.length" class="empty px-3">Nothing to report for this period.</td></tr> }
            </tbody>
          </table>
        </div>
        @if (r.notes.length) { <ul class="abstract p-3">@for (n of r.notes; track $index) { <li>{{ n }}</li> }</ul> }
      </section>
    }
    <section class="mcard no-print">
      <h2><i class="bi bi-folder2-open"></i> Original files <span class="hint">as issued by the project team</span></h2>
      <div class="of-list">
        @for (f of originals; track f.file) {
          <div class="of-i">
            <i class="bi" [class]="f.kind === 'Excel' ? 'bi-file-earmark-spreadsheet xl' : 'bi-file-earmark-pdf'" aria-hidden="true"></i>
            <div class="tx"><b>{{ f.title }}</b><small>{{ f.note }}</small><small class="of-m">{{ fmt.long(f.date) }} · {{ f.kind }} · {{ f.size }}</small></div>
            <div class="ac">
              @if (f.kind === 'PDF') { <button type="button" (click)="view(f)" [title]="'Open ' + f.title" [attr.aria-label]="'Open ' + f.title"><i class="bi bi-eye"></i></button> }
              <a [href]="f.file" [attr.download]="f.file.split('/').pop()" [title]="'Download ' + f.title" [attr.aria-label]="'Download ' + f.title"><i class="bi bi-download"></i></a>
            </div>
          </div>
        }
      </div>
    </section>`,
  host: { class: 'mon-page' },
})
export class ReportsPage {
  protected readonly fmt = fmt;
  /**
   * "Project Progress" (status of all activities, user 13-12-2026): the whole row coloured by the work done:
   * green = completed (100%), orange = in progress (above 0%), grey = not started (0%). Other reports stay plain.
   */
  protected tone(r: Report, row: unknown[]): string | null {
    if ((r.type || this.type()) !== 'status') return null;
    const i = r.columns.indexOf('Done'); if (i < 0) return null;
    const done = parseFloat(String(row[i] ?? '').replace('%', ''));
    if (isNaN(done)) return null;
    return done >= 100 ? 'st-done' : done > 0 ? 'st-prog' : 'st-none';
  }
  protected readonly types = TYPES;
  protected readonly originals = ORIGINAL_FILES;
  protected readonly msOriginal = original('progress-as-per-milestone.pdf');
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
  protected view(f: OriginalFile): void { openPdfViewer(f.file, f.title); }
  /** the report on screen as a CSV file (UTF-8 with BOM, so Excel shows ₹ and other symbols correctly) */
  protected csv(r: Report): void {
    const safe = (v: string) => (v || '').replace(/[^A-Za-z0-9-]+/g, '-');
    downloadCsv(`pmc_${safe(r.type || this.type())}_${safe(r.from?.slice(0, 10))}_${safe(r.to?.slice(0, 10))}.csv`, r.columns, r.rows);
  }
  protected isNum(v: unknown): boolean { return typeof v === 'number' || /^[\d,.\-]+%?$/.test(String(v)); }
}

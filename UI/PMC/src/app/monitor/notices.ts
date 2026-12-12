import { Component, Injectable, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MonitorApi } from './api';
import { ContentStore } from './content';
import { fmt } from './ui';

/** One letter, notification or set of minutes of the project. */
export interface Notice { date: string; from: string; to: string; subject: string; ref?: string; doc?: string }
interface NoticeFile { note?: string; parties: Record<string, string>; items: Notice[] }

/**
 * The project's correspondence, newest first: the site content "notices" once PMC has changed it, until then the file
 * published with the website (public/assets/content/notices.json), which is also where the first saved copy starts from.
 * The hosted copy reads the captured answer the same way.
 */
@Injectable({ providedIn: 'root' })
export class NoticeStore {
  private readonly store = inject(ContentStore);
  private readonly api = inject(MonitorApi);
  /** the whole register as loaded (kept as it is when saving: note, parties, items) */
  private file: NoticeFile | null = null;
  readonly items = signal<Notice[]>([]);
  readonly parties = signal<Record<string, string>>({});
  readonly loaded = signal(false);
  readonly error = signal(false);
  private started = false;

  load(force = false): void {
    if (this.started && !force) return;
    this.started = true;
    this.store.load<NoticeFile>('notices').then(({ data: f }) => {
      this.file = f;
      this.items.set(sorted(f.items ?? []));
      this.parties.set(f.parties ?? {});
      this.error.set(false);
      this.loaded.set(true);
    }, () => { this.error.set(true); this.loaded.set(true); this.started = false; });
  }
  /** PMC / admin: saves the whole register (`reason` when a notice is removed); the server keeps the old copy in the audit log */
  async save(items: Notice[], reason?: string): Promise<void> {
    const f: NoticeFile = { ...(this.file ?? { parties: this.parties() }), parties: this.parties(), items: sorted(items) };
    await this.store.save('notices', f, reason);
    this.file = f;
    this.items.set(f.items);
    this.api.changed();
  }
  /** the full name of a party, for the tooltip of its chip */
  full(p: string): string { return this.parties()[p] ?? p; }
  /** a document path as a link (the file names hold spaces) */
  href(n: Notice): string | null {
    if (!n.doc) return null;
    // a file uploaded through the site is served by the API; one published with the website by the website
    return n.doc.startsWith('/api/') ? this.api.base.replace(/\/api$/, '') + n.doc : encodeURI(n.doc);
  }
}
const sorted = (items: Notice[]) => [...items].sort((a, b) => b.date.localeCompare(a.date));

/** The correspondence as rows: date, from, to, subject and the document. Shared by the home panel and the full page. */
@Component({
  selector: 'm-notice-rows',
  template: `
    <div class="nt-rows" [class.nt-ed]="editable()" role="table" [attr.aria-label]="label()">
      <div class="nt-row nt-head" role="row">
        @if (numbered()) { <span role="columnheader" class="c-sl">Sl. No.</span> }
        <span role="columnheader" class="c-date">Date</span>
        <span role="columnheader" class="c-from">From</span>
        <span role="columnheader" class="c-to">To</span>
        <span role="columnheader" class="c-sub">Subject</span>
        <span role="columnheader" class="c-doc">Document</span>
        @if (editable()) { <span class="c-ed no-print" aria-hidden="true"></span> }
      </div>
      @for (n of rows(); track n.doc ?? n.subject; let i = $index) {
        <div class="nt-row" role="row">
          @if (numbered()) { <span role="cell" class="c-sl">{{ i + 1 }}</span> }
          <span role="cell" class="c-date">{{ fmt.date(n.date) }}</span>
          <span class="c-ft">
            <span role="cell" class="c-from"><span class="nt-chip" [title]="ns.full(n.from)">{{ n.from }}</span></span>
            <span role="cell" class="c-to"><i class="bi bi-arrow-right nt-arrow" aria-hidden="true"></i><span class="nt-chip to" [title]="ns.full(n.to)">{{ n.to }}</span></span>
          </span>
          <span role="cell" class="c-sub"><b>{{ n.subject }}</b>@if (n.ref) { <small>Ref. {{ n.ref }}</small> }</span>
          <span role="cell" class="c-doc">
            @if (ns.href(n); as h) {
              <a class="nt-pdf" [href]="h" target="_blank" rel="noopener" [title]="'Open the document in a new tab'" [attr.aria-label]="'Open document: ' + n.subject"><i class="bi bi-file-earmark-pdf"></i><span>PDF</span></a>
            } @else { <span class="nt-nil">-</span> }
          </span>
          @if (editable()) { <span class="c-ed no-print"><button type="button" class="ia" title="Edit or remove" [attr.aria-label]="'Edit notice: ' + n.subject" (click)="edit.emit(n)"><i class="bi bi-pencil"></i></button></span> }
        </div>
      }
    </div>
  `,
  styles: [`
    /* PMC / admin only: one more narrow column for the pencil (visitors see the register unchanged) */
    .nt-rows.nt-ed .nt-row { grid-template-columns: 104px 150px 200px minmax(0, 1fr) 86px 34px; }
    .nt-rows.nt-ed:has(.c-sl) .nt-row { grid-template-columns: 52px 104px 150px 200px minmax(0, 1fr) 86px 34px; }
    .c-ed { text-align: center; }
    @media (max-width: 1299px) and (min-width: 768px) {
      .nt-rows.nt-ed .nt-row { grid-template-columns: 96px 170px minmax(0, 1fr) 76px 34px; }
      .nt-rows.nt-ed:has(.c-sl) .nt-row { grid-template-columns: 44px 96px 170px minmax(0, 1fr) 76px 34px; }
    }
    @media (max-width: 767px) { .nt-rows.nt-ed .nt-row { position: relative; } .c-ed { position: absolute; right: 8px; bottom: 6px; } }
    @media print { .c-ed { display: none; } }
  `],
})
export class NoticeRows {
  protected readonly fmt = fmt;
  protected readonly ns = inject(NoticeStore);
  readonly rows = input.required<Notice[]>();
  readonly numbered = input(false);
  readonly label = input('Notices and correspondence');
  /** PMC / admin: a pencil on each row (never on the hosted copy or in print) */
  readonly editable = input(false);
  readonly edit = output<Notice>();
}

/** Home page panel: the latest letters and notifications, with a link to the full register. */
@Component({
  selector: 'm-notices',
  imports: [RouterLink, NoticeRows],
  template: `
    <section class="mcard nt" aria-labelledby="nt-h">
      <header class="nt-h">
        <div>
          <h2 id="nt-h">Notices and correspondence</h2>
          <p>Latest letters, notifications and minutes of the project.</p>
        </div>
        <a class="nt-all" routerLink="/notices">View all @if (ns.items().length) { <b>{{ ns.items().length }}</b> } <i class="bi bi-arrow-right"></i></a>
      </header>
      @if (latest().length) {
        <m-notice-rows [rows]="latest()" label="Latest notices and correspondence" />
      } @else if (ns.loaded()) {
        <div class="nt-empty">{{ ns.error() ? 'The correspondence register could not be loaded.' : 'No correspondence has been published yet.' }}</div>
      } @else {
        <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div>
      }
    </section>
  `,
})
export class Notices {
  protected readonly ns = inject(NoticeStore);
  readonly count = input(6);
  protected readonly latest = computed(() => this.ns.items().slice(0, this.count()));
  constructor() { this.ns.load(); }
}

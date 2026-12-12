import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Auth, MonitorApi, errorText } from '../api';
import { Notice, NoticeRows, NoticeStore } from '../notices';
import { fmt, today } from '../ui';

/** the notice being written: a copy of the one edited (null = a new notice) */
interface NoticeDraft { of: Notice | null; date: string; from: string; to: string; subject: string; ref: string; doc: string }

/**
 * Every letter, notification and set of minutes of the project, newest first, with search and a from / to filter.
 * Admins and PMC engineers add, correct and remove notices here (with the letter as a PDF or picture); a removal needs a reason.
 */
@Component({
  selector: 'm-notices-page',
  imports: [FormsModule, NoticeRows],
  template: `
    <section class="mcard dl-head">
      <div class="dl-top">
        <div>
          <h1>Notices and correspondence</h1>
          <p>Letters, notifications and minutes exchanged between B-SMILE, the EPC contractor, the railways, K-RIDE and the other authorities, latest first. Click the PDF to read a document.</p>
        </div>
        <div class="dl-tools nt-tools">
          <label class="dl-search"><i class="bi bi-search"></i>
            <input type="search" [ngModel]="q()" (ngModelChange)="q.set($event ?? '')" name="q" placeholder="Search subject or reference" aria-label="Search correspondence"></label>
          <label class="nt-sel"><span>From</span>
            <select class="form-select form-select-sm" [ngModel]="from()" (ngModelChange)="from.set($event)" name="from" aria-label="From">
              <option value="">All</option>@for (p of froms(); track p) { <option [value]="p">{{ p }}</option> }
            </select></label>
          <label class="nt-sel"><span>To</span>
            <select class="form-select form-select-sm" [ngModel]="to()" (ngModelChange)="to.set($event)" name="to" aria-label="To">
              <option value="">All</option>@for (p of tos(); track p) { <option [value]="p">{{ p }}</option> }
            </select></label>
          @if (q() || from() || to()) { <button type="button" class="btn btn-sm btn-outline-secondary" (click)="clear()">Clear</button> }
          @if (auth.canManage() && !draft()) { <button type="button" class="btn btn-sm btn-primary no-print" (click)="startNew()">Add notice</button> }
        </div>
      </div>
    </section>

    @if (draft(); as d) {
      <section class="mcard ne no-print">
        <h2>{{ d.of ? 'Edit notice' : 'Add a notice' }} <small>Changes are kept in the audit log.</small></h2>
        <form (ngSubmit)="save()">
          <div class="ne-g">
            <label>Date<input type="date" class="form-control form-control-sm" name="date" [(ngModel)]="d.date" [max]="todayIso" required></label>
            <label>From<input class="form-control form-control-sm" name="nfrom" [(ngModel)]="d.from" list="ne-parties" required placeholder="e.g. B-SMILE"></label>
            <label>To<input class="form-control form-control-sm" name="nto" [(ngModel)]="d.to" list="ne-parties" required placeholder="e.g. EPC contractor"></label>
            <label>Reference no.<input class="form-control form-control-sm" name="ref" [(ngModel)]="d.ref" maxlength="200"></label>
            <label class="ne-w">Subject<input class="form-control form-control-sm" name="subject" [(ngModel)]="d.subject" required maxlength="600"></label>
            <label class="ne-w">Document (PDF or picture{{ d.doc ? '; choose a file only to replace the current one' : '' }})
              <span class="ne-doc">
                @if (d.doc) { <a [href]="ns.href(d)" target="_blank" rel="noopener"><i class="bi bi-file-earmark-pdf"></i> current document</a> }
                <input type="file" class="form-control form-control-sm" accept="application/pdf,image/jpeg,image/png,image/webp" (change)="pick($event)">
              </span></label>
          </div>
          <datalist id="ne-parties">@for (p of parties(); track p) { <option [value]="p"></option> }</datalist>
          @if (removing()) {
            <div class="ne-del">
              <label>Reason for removing this notice<input class="form-control form-control-sm" name="why" [(ngModel)]="why" maxlength="300" placeholder="e.g. entered twice"></label>
              <button type="button" class="btn btn-sm btn-danger" [disabled]="busy() || !why.trim()" (click)="remove()">Remove notice</button>
              <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="busy()" (click)="removing.set(false)">Keep it</button>
            </div>
          }
          <div class="ne-a">
            @if (d.of && !removing()) { <button type="button" class="btn btn-sm btn-outline-danger me-auto" [disabled]="busy()" (click)="removing.set(true)"><i class="bi bi-trash"></i> Remove…</button> }
            @if (msg()) { <span class="ne-msg">{{ msg() }}</span> }
            <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="busy()" (click)="draft.set(null)">Cancel</button>
            <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy() || removing() || !d.date || !d.from.trim() || !d.to.trim() || !d.subject.trim()">{{ busy() ? 'Saving…' : 'Save' }}</button>
          </div>
        </form>
      </section>
    }

    <section class="mcard nt nt-page">
      @if (shown().length) {
        <div class="nt-count">{{ shown().length }} of {{ ns.items().length }} documents</div>
        <m-notice-rows [rows]="shown()" [numbered]="true" [editable]="auth.canManage()" (edit)="startEdit($event)" />
      } @else if (ns.loaded()) {
        <div class="dl-empty"><b>{{ ns.error() ? 'The correspondence register could not be loaded.' : ns.items().length ? 'No correspondence matches the search or filter.' : 'No correspondence has been published yet.' }}</b></div>
      } @else {
        <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div>
      }
    </section>
  `,
  styles: [`
    .ne h2 { font-size: .95rem; display: flex; align-items: baseline; gap: 10px; }
    .ne h2 small { font-size: .72rem; font-weight: 400; color: var(--ink-3); }
    .ne-g { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px 12px; }
    .ne-g label, .ne-del label { display: flex; flex-direction: column; gap: 3px; font-size: .74rem; font-weight: 600; color: var(--ink-3); }
    .ne-w { grid-column: 1 / -1; }
    .ne-doc { display: flex; align-items: center; gap: 12px; font-weight: 400; }
    .ne-doc a { white-space: nowrap; }
    .ne-del { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; margin-top: 10px; padding: 8px; border-radius: 8px; background: var(--bad-bg); }
    .ne-del label { flex: 1; min-width: 240px; }
    .ne-a { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
    .ne-msg { font-size: .78rem; color: var(--bad); }
    @media (max-width: 767px) { .ne-g { grid-template-columns: 1fr 1fr; } }
  `],
  host: { class: 'mon-page' },
})
export class NoticesPage {
  protected readonly ns = inject(NoticeStore);
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  protected readonly todayIso = today();
  protected readonly q = signal('');
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly froms = computed(() => [...new Set(this.ns.items().map(n => n.from))].sort());
  protected readonly tos = computed(() => [...new Set(this.ns.items().map(n => n.to))].sort());
  protected readonly shown = computed(() => {
    const words = this.q().toLowerCase().split(/\s+/).filter(Boolean), f = this.from(), t = this.to();
    return this.ns.items().filter(n => (!f || n.from === f) && (!t || n.to === t) &&
      words.every(w => `${n.subject} ${n.ref ?? ''} ${n.from} ${n.to} ${this.ns.full(n.from)} ${this.ns.full(n.to)} ${fmt.date(n.date)}`.toLowerCase().includes(w)));
  });
  /** every party named so far, for the From / To suggestions */
  protected readonly parties = computed(() => [...new Set([...Object.keys(this.ns.parties()), ...this.froms(), ...this.tos()])].sort());
  // ---- PMC / admin editing
  protected readonly draft = signal<NoticeDraft | null>(null);
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly removing = signal(false);
  protected why = '';
  private file: File | null = null;

  constructor() { this.ns.load(); }
  protected clear(): void { this.q.set(''); this.from.set(''); this.to.set(''); }

  private open(d: NoticeDraft): void { this.file = null; this.why = ''; this.msg.set(null); this.removing.set(false); this.draft.set(d); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  protected startNew(): void { this.open({ of: null, date: this.todayIso, from: '', to: '', subject: '', ref: '', doc: '' }); }
  protected startEdit(n: Notice): void { this.open({ of: n, date: n.date, from: n.from, to: n.to, subject: n.subject, ref: n.ref ?? '', doc: n.doc ?? '' }); }
  protected pick(e: Event): void { this.file = (e.target as HTMLInputElement).files?.[0] ?? null; }

  protected async save(): Promise<void> {
    const d = this.draft(); if (!d) return;
    await this.run(async () => {
      let doc = d.doc || undefined;
      if (this.file) {
        // the letter is kept with the site's documents (section "notices"), and the notice links to it
        const up = await this.api.addDoc(this.file, { section: 'notices', title: d.subject.trim().slice(0, 300), reference: d.ref.trim(), docDate: d.date });
        doc = up.url;
      }
      const n: Notice = { date: d.date, from: d.from.trim(), to: d.to.trim(), subject: d.subject.trim(), ...(d.ref.trim() ? { ref: d.ref.trim() } : {}), ...(doc ? { doc } : {}) };
      const items = this.ns.items();
      await this.ns.save(d.of ? items.map(x => x === d.of ? n : x) : [n, ...items]);
    });
  }
  protected async remove(): Promise<void> {
    const d = this.draft(); if (!d?.of || !this.why.trim()) return;
    await this.run(() => this.ns.save(this.ns.items().filter(x => x !== d.of), this.why.trim()));
  }
  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true); this.msg.set(null);
    try { await fn(); this.draft.set(null); } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }
}

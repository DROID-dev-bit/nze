import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Title } from '@angular/platform-browser';
import { toSignal } from '@angular/core/rxjs-interop';
import { Auth, MonitorApi, NodeRow, Payment, SiteDoc, errorText } from '../api';
import { fmt } from '../ui';
import { ActTable } from '../act-table';
import { BillEditor, billStatus } from '../bill-editor';

const SECTIONS: { key: string; label: string; icon: string }[] = [
  { key: 'contract', label: 'Contract', icon: 'bi-file-earmark-text' },
  { key: 'drawings', label: 'Drawings', icon: 'bi-vector-pen' },
  { key: 'land', label: 'Land acquisition', icon: 'bi-geo-alt' },
  { key: 'bills', label: 'Bills', icon: 'bi-receipt' },
  { key: 'asbuilt', label: 'As-built drawings', icon: 'bi-rulers' },
  { key: 'epcscope', label: 'EPC scope', icon: 'bi-briefcase' },
  { key: 'kride', label: 'K-RIDE', icon: 'bi-folder2' },
  { key: 'swr', label: 'South Western Railway', icon: 'bi-folder2' },
  { key: 'defence', label: 'Defence', icon: 'bi-folder2' },
  { key: 'bescom', label: 'BESCOM', icon: 'bi-folder2' },
  { key: 'bwssb', label: 'BWSSB', icon: 'bi-folder2' },
  { key: 'other', label: 'Other', icon: 'bi-folder2' },
];
/** the stakeholder pages (/stakeholder?s=…): one register each, as on the original site */
const STAKEHOLDERS: Record<string, { heading: string; lead: string }> = {
  bwssb: { heading: 'BWSSB', lead: 'Bangalore Water Supply and Sewerage Board · utility shifting · documents, latest first.' },
  bescom: { heading: 'BESCOM', lead: 'Bangalore Electricity Supply Company · utility shifting · documents, latest first.' },
  kride: { heading: 'K-RIDE', lead: 'Rail Infrastructure Development Company (Karnataka) · NOC · documents, latest first.' },
  swr: { heading: 'South Western Railway', lead: 'GAD approvals and permissions · documents, latest first.' },
  defence: { heading: 'Defence', lead: 'Land and permissions · documents, latest first.' },
};
const SIZES = ['A0', 'A1', 'A2', 'A3', 'A4'];

/** what an empty register will hold and who publishes it */
const EMPTY: Record<string, { icon: string; title: string; text: string }> = {
  contract: { icon: 'bi-file-earmark-text', title: 'No contract documents have been published yet', text: 'The agreement, letters of award and other contract papers are published here by the PMC team.' },
  drawings: { icon: 'bi-vector-pen', title: 'No construction drawings have been published yet', text: 'Construction drawings are published by the EPC contractor once they are approved for construction.' },
  land: { icon: 'bi-geo-alt', title: 'No land acquisition papers have been published yet', text: 'Land acquisition plans and papers are published here by the PMC team.' },
  bills: { icon: 'bi-receipt', title: 'No bill documents have been published yet', text: 'Copies of the running bills submitted by the EPC contractor are published here once PMC has checked them.' },
  asbuilt: { icon: 'bi-rulers', title: 'No as-built drawings have been published yet', text: 'As-built drawings are published by the EPC contractor as each part of the work is completed.' },
  epcscope: { icon: 'bi-briefcase', title: 'No scope documents have been published yet', text: 'The bid document, technical specification and scope of the work are published here by the PMC team.' },
  stakeholder: { icon: 'bi-folder2-open', title: 'No documents have been published yet', text: 'Letters, approvals and minutes of meetings with {name} are published here by the PMC team as they are received.' },
  all: { icon: 'bi-folder2-open', title: 'No documents have been published yet', text: 'Project documents are published here by the PMC team.' },
};

/** the utility activities each agency's work is tracked under (codes of the work breakdown) */
const STAKE_WORK: Record<string, { parent: string; codes: string[] | null; lead: string }> = {
  bwssb: { parent: '5', codes: ['5.3', '5.4'], lead: 'Shifting of the water supply and sewage lines, as recorded from site.' },
  bescom: { parent: '5.2', codes: null, lead: 'Shifting of the transformers, poles, lamp posts and 11 kV line, as recorded from site.' },
};

interface Draft { title: string; section: string; docDate: string; reference: string; printSize: string; description: string }

/**
 * Document register. One page serves every register of the original site (contract documents, construction drawings,
 * bill status, as-built drawings): route data names the section. A document opens in the viewer only when it is clicked.
 * Admin and Engineer users add, edit and remove documents here; every change is kept in the audit log.
 */
@Component({
  selector: 'm-doc-library',
  imports: [FormsModule, ActTable, BillEditor],
  template: `
    <section class="mcard dl-head">
      <div class="dl-top">
        <div>
          <h1>{{ title() }}</h1>
          <p>{{ lead() }}</p>
        </div>
        <div class="dl-tools">
          <label class="dl-search"><i class="bi bi-search"></i>
            <input type="search" [(ngModel)]="q" name="q" placeholder="Search documents" aria-label="Search documents"></label>
          @if (auth.canManage()) {
            <button type="button" class="btn btn-primary btn-sm" (click)="startAdd()">Add document</button>
          }
        </div>
      </div>
      @if (!fixed()) {
        <div class="dl-chips" role="group" aria-label="Category">
          <button type="button" class="chip" [class.on]="!cat()" (click)="cat.set(null)">All <b>{{ docs().length }}</b></button>
          @for (s of usedSections(); track s.key) {
            <button type="button" class="chip" [class.on]="cat() === s.key" (click)="cat.set(cat() === s.key ? null : s.key)">{{ s.label }} <b>{{ count(s.key) }}</b></button>
          }
        </div>
      }
    </section>

    @if (adding()) {
      <section class="mcard dl-form">
        <h2>Add a document</h2>
        <form (ngSubmit)="upload()" #f="ngForm">
          <div class="dl-grid">
            <div class="wide">
              <label for="dFile">File (PDF, image, Excel, Word or drawing, up to 50 MB)</label>
              <input id="dFile" type="file" class="form-control form-control-sm" (change)="pickFile($event)" required>
            </div>
            <div class="wide"><label for="dTitle">Title</label><input id="dTitle" class="form-control form-control-sm" name="title" [(ngModel)]="draft.title" placeholder="As it should appear in the register"></div>
            <div><label for="dSec">Category</label>
              <select id="dSec" class="form-select form-select-sm" name="section" [(ngModel)]="draft.section">@for (s of sections; track s.key) { <option [value]="s.key">{{ s.label }}</option> }</select></div>
            <div><label for="dDate">Document date</label><input id="dDate" type="date" class="form-control form-control-sm" name="docDate" [(ngModel)]="draft.docDate"></div>
            <div><label for="dRef">Reference no.</label><input id="dRef" class="form-control form-control-sm" name="reference" [(ngModel)]="draft.reference"></div>
            <div><label for="dSize">Print size</label>
              <select id="dSize" class="form-select form-select-sm" name="printSize" [(ngModel)]="draft.printSize"><option value="">-</option>@for (z of sizes; track z) { <option>{{ z }}</option> }</select></div>
            <div class="wide"><label for="dDesc">Description</label><textarea id="dDesc" rows="2" class="form-control form-control-sm" name="description" [(ngModel)]="draft.description"></textarea></div>
          </div>
          @if (formError()) { <div class="err mt-2">{{ formError() }}</div> }
          <div class="d-flex gap-2 justify-content-end mt-3">
            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="adding.set(false)">Cancel</button>
            <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy() || !file">@if (busy()) { <span class="spinner-border spinner-border-sm"></span> } Upload</button>
          </div>
        </form>
      </section>
    }

    @if (fixed() === 'bills' && bills(); as b) {
      <section class="mcard flush">
        <h2 class="bl-h"><i class="bi bi-receipt"></i> Bills submitted <span class="hint">from the payment register</span>
          @if (auth.canManage() && billEdit() === null) { <button type="button" class="btn btn-sm btn-outline-primary no-print" (click)="billEdit.set(0)"><i class="bi bi-plus-lg"></i> Add bill</button> }</h2>
        @if (billEdit() === 0) { <div class="bl-be"><m-bill-editor (closed)="billEdit.set(null)" /></div> }
        @if (b.length) {
          <div class="tscroll mt-2">
            <table class="mt bl-t">
              <thead><tr><th>Bill no.</th><th>Bill date</th><th>Description</th><th class="num">Amount claimed</th><th>Paid on</th><th class="num">Amount paid</th><th>Status</th>@if (auth.canManage()) { <th class="no-print" style="width:1%"></th> }</tr></thead>
              <tbody>
                @for (p of b; track p.id) {
                  <tr>
                    <td class="code" data-l="Bill no.">{{ p.billNo }}</td>
                    <td class="text-nowrap" data-l="Bill date">{{ fmt.long(p.billDate) }}</td>
                    <td class="nm" data-l="Description">{{ p.description }}</td>
                    <td class="num" data-l="Amount claimed">{{ fmt.crore(p.amount) }}</td>
                    <td class="text-nowrap" data-l="Paid on">{{ p.paidOn ? fmt.long(p.paidOn) : '-' }}</td>
                    <td class="num" data-l="Amount paid">{{ p.paidAmount != null ? fmt.crore(p.paidAmount) : '-' }}</td>
                    <td data-l="Status"><span class="sk-st">{{ statusText(p) }}</span></td>
                    @if (auth.canManage()) { <td class="no-print"><button type="button" class="ia" [title]="'Edit or delete bill ' + p.billNo" [attr.aria-label]="'Edit bill ' + p.billNo" (click)="billEdit.set(p.id)"><i class="bi bi-pencil"></i></button></td> }
                  </tr>
                  @if (billEdit() === p.id) { <tr class="no-print"><td colspan="8"><m-bill-editor [bill]="p" (closed)="billEdit.set(null)" /></td></tr> }
                }
              </tbody>
              @if (b.length > 1) {
                <tfoot><tr><td colspan="3">Total</td><td class="num">{{ fmt.crore(billTotal(b, 'amount')) }}</td><td></td><td class="num">{{ fmt.crore(billTotal(b, 'paidAmount')) }}</td><td></td></tr></tfoot>
              }
            </table>
          </div>
        } @else {
          <div class="empty-st sm"><span class="es-ic"><i class="bi bi-receipt"></i></span><b>No bills have been submitted yet</b>
            <p>Running bills are submitted by the EPC contractor and entered in the payment register by the PMC team.</p></div>
        }
      </section>
    }

    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (loaded()) {
      @if (fixed() === 'bills' && docs().length) { <h2 class="dl-sub">Bill documents</h2> }
      <section class="mcard flush">
        @if (shown().length) {
          <div class="tscroll">
            <table class="mt dl">
              <thead><tr>
                <th class="num" style="width:56px">Sl. No.</th><th>Document</th>
                @if (!fixed()) { <th>Category</th> }
                <th>Date</th><th>Print size</th><th class="no-print" style="width:1%"></th>
              </tr></thead>
              <tbody>
                @for (d of shown(); track d.id; let i = $index) {
                  @if (editId() === d.id) {
                    <tr class="editing">
                      <td class="num">{{ i + 1 }}</td>
                      <td colspan="99">
                        <div class="dl-grid">
                          <div class="wide"><label>Title</label><input class="form-control form-control-sm" [(ngModel)]="edit.title" name="eT"></div>
                          <div><label>Category</label><select class="form-select form-select-sm" [(ngModel)]="edit.section" name="eS">@for (s of sections; track s.key) { <option [value]="s.key">{{ s.label }}</option> }</select></div>
                          <div><label>Document date</label><input type="date" class="form-control form-control-sm" [(ngModel)]="edit.docDate" name="eD"></div>
                          <div><label>Reference no.</label><input class="form-control form-control-sm" [(ngModel)]="edit.reference" name="eR"></div>
                          <div><label>Print size</label><select class="form-select form-select-sm" [(ngModel)]="edit.printSize" name="eZ"><option value="">-</option>@for (z of sizes; track z) { <option>{{ z }}</option> }</select></div>
                          <div class="wide"><label>Description</label><textarea rows="2" class="form-control form-control-sm" [(ngModel)]="edit.description" name="eX"></textarea></div>
                        </div>
                        <div class="d-flex gap-2 justify-content-end mt-2">
                          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="editId.set(null)">Cancel</button>
                          <button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="save(d)">Save</button>
                        </div>
                      </td>
                    </tr>
                  } @else {
                    <tr class="click" (click)="openDoc(d)" tabindex="0" (keydown.enter)="openDoc(d)">
                      <td class="num">{{ i + 1 }}</td>
                      <td class="dn"><div class="dn-in">
                        <i class="bi ftype" [class]="icon(d)"></i>
                        <div><b>{{ d.title }}</b>
                          @if (sub(d); as t) { <small>{{ t }}</small> }</div></div>
                      </td>
                      @if (!fixed()) { <td><span class="pill">{{ label(d.section) }}</span></td> }
                      <td class="text-nowrap">{{ d.docDate ? fmt.date(d.docDate) : '-' }}</td>
                      <td>{{ d.printSize || '-' }}</td>
                      <td class="no-print text-nowrap acts" (click)="$event.stopPropagation()">
                        <button type="button" class="ia" title="View" (click)="openDoc(d)"><i class="bi bi-eye"></i></button>
                        @if (auth.canManage()) {
                          <button type="button" class="ia" title="Rename or edit" (click)="startEdit(d)"><i class="bi bi-pencil"></i></button>
                          <button type="button" class="ia bad" title="Remove" (click)="askRemove(d)"><i class="bi bi-trash"></i></button>
                        }
                      </td>
                    </tr>
                    @if (removing() === d.id) {
                      <tr class="no-print dl-rm"><td colspan="99">
                        <form class="dl-rm-f" (ngSubmit)="remove(d)">
                          <label>Reason for removing "{{ d.title }}"<input class="form-control form-control-sm" name="why" [(ngModel)]="why" maxlength="300" placeholder="e.g. superseded by a newer revision"></label>
                          <button type="submit" class="btn btn-sm btn-danger" [disabled]="busy() || !why.trim()">Remove</button>
                          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="removing.set(null)">Cancel</button>
                          <small>The file and its record are kept in the audit log.</small>
                        </form>
                      </td></tr>
                    }
                  }
                }
              </tbody>
            </table>
          </div>
        } @else {
          @if (q) {
            <div class="empty-st sm"><span class="es-ic"><i class="bi bi-search"></i></span><b>No document matches "{{ q }}"</b><p>Try another word, or clear the search to see every document.</p></div>
          } @else {
            <div class="empty-st" [class.sm]="!!work()">
              <span class="es-ic"><i class="bi" [class]="empty().icon"></i></span>
              <b>{{ empty().title }}</b>
              <p>{{ empty().text }}</p>
              @if (auth.canManage()) { <button type="button" class="btn btn-sm btn-primary" (click)="startAdd()">Add the first document</button> }
            </div>
          }
        }
      </section>
    } @else if (!error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }

    @if (work(); as w) {
      <m-act-table [rows]="w" [asOf]="workAsOf()" heading="Related work on site" [hint]="workLead()" />
    }
  `,
  styles: [`
    .bl-h .btn { padding: 1px 10px; font-size: .76rem; }
    .bl-be { padding: 0 14px 12px; }
    .dl-rm td { background: var(--bad-bg); }
    .dl-rm-f { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
    .dl-rm-f label { flex: 1; min-width: 240px; display: flex; flex-direction: column; gap: 3px; font-size: .74rem; font-weight: 600; color: var(--ink-2); }
    .dl-rm-f small { color: var(--ink-3); flex-basis: 100%; }
  `],
  host: { class: 'mon-page' },
})
export class DocLibraryPage {
  protected readonly fmt = fmt;
  protected readonly api = inject(MonitorApi);
  protected readonly auth = inject(Auth);
  private readonly route = inject(ActivatedRoute);
  private readonly data = toSignal(this.route.data);
  private readonly qp = toSignal(this.route.queryParamMap);
  /** on /stakeholder the register is chosen by ?s= */
  private readonly stake = computed(() => this.data()?.['stakeholder'] ? (STAKEHOLDERS[(this.qp()?.get('s') ?? '').toLowerCase()] ? (this.qp()!.get('s') ?? '').toLowerCase() : 'bwssb') : null);
  protected readonly sections = SECTIONS;
  protected readonly sizes = SIZES;

  /** the section this page is fixed to (e.g. "drawings"), or null for the full register */
  protected readonly fixed = computed<string | null>(() => this.stake() ?? this.data()?.['section'] ?? null);
  protected readonly title = computed(() => { const k = this.stake(); return k ? STAKEHOLDERS[k].heading : this.data()?.['heading'] ?? 'Documents'; });
  protected readonly lead = computed(() => { const k = this.stake(); return k ? STAKEHOLDERS[k].lead : this.data()?.['lead'] ?? ''; });

  /** bill status page: the bills in the payment register */
  protected readonly bills = signal<Payment[] | null>(null);
  /** BWSSB / BESCOM pages: the utility activities their work is tracked under */
  protected readonly work = signal<NodeRow[] | null>(null);
  /** the date those figures are measured on */
  protected readonly workAsOf = signal<string | null>(null);
  protected readonly workLead = computed(() => STAKE_WORK[this.stake() ?? '']?.lead ?? '');
  protected readonly empty = computed(() => {
    const k = this.stake();
    if (k) { const e = EMPTY['stakeholder']; return { ...e, text: e.text.replace('{name}', STAKEHOLDERS[k].heading) }; }
    return EMPTY[this.fixed() ?? 'all'] ?? EMPTY['all'];
  });
  protected readonly docs = signal<SiteDoc[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly cat = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly busy = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly editId = signal<number | null>(null);
  /** the document being removed (a reason is asked first) */
  protected readonly removing = signal<number | null>(null);
  protected why = '';
  /** the bill being edited on the bill status page (0 = a new bill) */
  protected readonly billEdit = signal<number | null>(null);
  protected readonly qs = signal('');
  protected get q(): string { return this.qs(); }
  protected set q(v: string) { this.qs.set(v ?? ''); }
  protected file: File | null = null;
  protected draft: Draft = this.blank();
  protected edit: Draft = this.blank();

  protected readonly usedSections = computed(() => SECTIONS.filter(s => this.docs().some(d => d.section === s.key)));
  protected readonly shown = computed(() => {
    const words = this.qs().toLowerCase().split(/\s+/).filter(Boolean), c = this.cat();
    return this.docs().filter(d => (!c || d.section === c) &&
      words.every(w => `${d.title} ${d.description ?? ''} ${d.reference ?? ''} ${this.label(d.section)} ${d.docDate ? fmt.date(d.docDate) : ''}`.toLowerCase().includes(w)));
  });

  private readonly titles = inject(Title);

  constructor() {
    effect(() => { this.api.version(); this.load(this.fixed()); });
    effect(() => {
      this.api.version();
      const f = this.fixed(), k = this.stake();
      if (k) this.titles.setTitle(`${STAKEHOLDERS[k].heading} Documents | SSP Project Monitoring System`);
      this.bills.set(null);
      if (f === 'bills') this.api.money().then(m => this.bills.set(m.payments ?? []), () => this.bills.set(null));
      this.loadWork(k);
    });
  }

  /** the agency's activities: found by code in the schedule tree, figures from the item pages */
  private async loadWork(k: string | null): Promise<void> {
    this.work.set(null);
    const cfg = k ? STAKE_WORK[k] : null;
    if (!cfg) return;
    try {
      const parent = (await this.api.gantt(10)).find(r => r.code === cfg.parent);
      if (!parent) return;
      const d = await this.api.node(parent.id);
      const rows = cfg.codes ? d.children.filter(c => cfg.codes!.includes(c.code)) : [d.node, ...d.children];
      if (this.stake() === k) { this.workAsOf.set(d.asOf); this.work.set(rows.length ? rows : null); }
    } catch { /* figures not available: the section stays hidden */ }
  }
  protected billTotal(b: Payment[], k: 'amount' | 'paidAmount'): number { return b.reduce((a, p) => a + (p[k] ?? 0), 0); }
  protected statusText(p: Payment): string { const s = billStatus(p); return s === 'Paid' ? 'Paid' : s === 'Certified' ? 'Certified, awaiting payment' : 'Awaiting payment'; }

  private load(section: string | null): void {
    this.api.docs(section ?? undefined).then(d => { this.docs.set(d); this.loaded.set(true); this.error.set(null); },
      e => { this.error.set(errorText(e)); this.loaded.set(true); });
  }

  /** the line under a title: its description (unless it only repeats the title) and reference */
  protected sub(d: SiteDoc): string {
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const desc = d.description && norm(d.description) !== norm(d.title) ? d.description : '';
    return [desc, d.reference ? 'Ref. ' + d.reference : ''].filter(Boolean).join(' · ');
  }
  protected count(s: string): number { return this.docs().filter(d => d.section === s).length; }
  protected label(s: string): string { return SECTIONS.find(x => x.key === s)?.label ?? s; }
  protected icon(d: SiteDoc): string {
    const t = d.contentType ?? '', n = d.fileName.toLowerCase();
    return t.includes('pdf') || n.endsWith('.pdf') ? 'bi-file-earmark-pdf' : t.startsWith('image/') ? 'bi-file-earmark-image'
      : /sheet|excel/.test(t) || /\.xlsx?$/.test(n) ? 'bi-file-earmark-spreadsheet' : /word/.test(t) || /\.docx?$/.test(n) ? 'bi-file-earmark-word' : 'bi-file-earmark';
  }

  /** PDFs and pictures open in the site's viewer; other files download */
  protected openDoc(d: SiteDoc): void {
    const url = this.api.docUrl(d);
    const isPdf = (d.contentType ?? '').includes('pdf') || d.fileName.toLowerCase().endsWith('.pdf');
    if (!isPdf && !(d.contentType ?? '').startsWith('image/')) { window.open(url, '_blank', 'noopener'); return; }
    const a = document.createElement('a'); a.dataset['pdf'] = url; a.dataset['title'] = d.title;
    document.body.appendChild(a); a.click(); a.remove();
  }

  private blank(): Draft { return { title: '', section: this.fixed?.() ?? 'contract', docDate: '', reference: '', printSize: '', description: '' }; }
  protected startAdd(): void { this.draft = this.blank(); if (this.cat()) this.draft.section = this.cat()!; this.file = null; this.formError.set(null); this.adding.set(true); }
  protected pickFile(e: Event): void {
    this.file = (e.target as HTMLInputElement).files?.[0] ?? null;
    if (this.file && !this.draft.title) this.draft.title = this.file.name.replace(/\.[^.]+$/, '');
  }
  protected async upload(): Promise<void> {
    if (!this.file) return;
    this.busy.set(true); this.formError.set(null);
    try {
      await this.api.addDoc(this.file, { ...this.draft });
      this.adding.set(false); this.load(this.fixed());
    } catch (e) { this.formError.set(errorText(e)); } finally { this.busy.set(false); }
  }
  protected startEdit(d: SiteDoc): void {
    this.edit = { title: d.title, section: d.section, docDate: d.docDate ?? '', reference: d.reference ?? '', printSize: d.printSize ?? '', description: d.description ?? '' };
    this.editId.set(d.id);
  }
  protected async save(d: SiteDoc): Promise<void> {
    this.busy.set(true);
    try {
      await this.api.editDoc(d.id, { ...this.edit, docDate: this.edit.docDate || null, sortOrder: d.sortOrder } as Partial<SiteDoc>);
      this.editId.set(null); this.load(this.fixed());
    } catch (e) { this.error.set(errorText(e)); } finally { this.busy.set(false); }
  }
  protected askRemove(d: SiteDoc): void { this.why = ''; this.editId.set(null); this.removing.set(d.id); }
  protected async remove(d: SiteDoc): Promise<void> {
    if (!this.why.trim()) return;
    this.busy.set(true);
    try { await this.api.removeDoc(d.id, this.why.trim()); this.removing.set(null); this.load(this.fixed()); this.api.changed(); }
    catch (e) { this.error.set(errorText(e)); } finally { this.busy.set(false); }
  }
}

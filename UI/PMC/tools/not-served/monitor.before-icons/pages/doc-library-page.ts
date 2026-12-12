import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { Auth, MonitorApi, SiteDoc, errorText } from '../api';
import { fmt } from '../ui';

const SECTIONS: { key: string; label: string; icon: string }[] = [
  { key: 'contract', label: 'Contract', icon: 'bi-file-earmark-text' },
  { key: 'drawings', label: 'Drawings', icon: 'bi-vector-pen' },
  { key: 'land', label: 'Land acquisition', icon: 'bi-geo-alt' },
  { key: 'bills', label: 'Bills', icon: 'bi-receipt' },
  { key: 'asbuilt', label: 'As-built drawings', icon: 'bi-rulers' },
  { key: 'other', label: 'Other', icon: 'bi-folder2' },
];
const SIZES = ['A0', 'A1', 'A2', 'A3', 'A4'];

interface Draft { title: string; section: string; docDate: string; reference: string; printSize: string; description: string }

/**
 * Document register. One page serves every register of the original site (contract documents, construction drawings,
 * bill status, as-built drawings): route data names the section. A document opens in the viewer only when it is clicked.
 * Admin and Engineer users add, edit and remove documents here; every change is kept in the audit log.
 */
@Component({
  selector: 'm-doc-library',
  imports: [FormsModule],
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
          @if (auth.canEnter()) {
            <button type="button" class="btn btn-primary btn-sm" (click)="startAdd()"><i class="bi bi-plus-lg"></i> Add document</button>
          }
        </div>
      </div>
      @if (!fixed()) {
        <div class="dl-chips" role="group" aria-label="Category">
          <button type="button" class="chip" [class.on]="!cat()" (click)="cat.set(null)">All <b>{{ docs().length }}</b></button>
          @for (s of usedSections(); track s.key) {
            <button type="button" class="chip" [class.on]="cat() === s.key" (click)="cat.set(cat() === s.key ? null : s.key)"><i class="bi" [class]="s.icon"></i>{{ s.label }} <b>{{ count(s.key) }}</b></button>
          }
        </div>
      }
    </section>

    @if (adding()) {
      <section class="mcard dl-form">
        <h2><i class="bi bi-cloud-arrow-up"></i> Add a document</h2>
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

    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (loaded()) {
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
                      <td class="dn">
                        <i class="bi ftype" [class]="icon(d)"></i>
                        <div><b>{{ d.title }}</b>
                          @if (sub(d); as t) { <small>{{ t }}</small> }</div>
                      </td>
                      @if (!fixed()) { <td><span class="pill">{{ label(d.section) }}</span></td> }
                      <td class="text-nowrap">{{ d.docDate ? fmt.date(d.docDate) : '-' }}</td>
                      <td>{{ d.printSize || '-' }}</td>
                      <td class="no-print text-nowrap acts" (click)="$event.stopPropagation()">
                        <button type="button" class="ia" title="View" (click)="openDoc(d)"><i class="bi bi-eye"></i></button>
                        @if (auth.canEnter()) {
                          <button type="button" class="ia" title="Edit" (click)="startEdit(d)"><i class="bi bi-pencil"></i></button>
                          <button type="button" class="ia bad" title="Remove" (click)="remove(d)"><i class="bi bi-trash"></i></button>
                        }
                      </td>
                    </tr>
                  }
                }
              </tbody>
            </table>
          </div>
        } @else {
          <div class="dl-empty">
            <i class="bi bi-folder2-open"></i>
            <b>{{ q ? 'No document matches "' + q + '"' : 'No documents published yet' }}</b>
            @if (!q && auth.canEnter()) { <button type="button" class="btn btn-sm btn-primary mt-2" (click)="startAdd()"><i class="bi bi-plus-lg"></i> Add the first document</button> }
          </div>
        }
      </section>
    } @else if (!error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
  `,
  host: { class: 'mon-page' },
})
export class DocLibraryPage {
  protected readonly fmt = fmt;
  protected readonly api = inject(MonitorApi);
  protected readonly auth = inject(Auth);
  private readonly data = toSignal(inject(ActivatedRoute).data);
  protected readonly sections = SECTIONS;
  protected readonly sizes = SIZES;

  /** the section this page is fixed to (e.g. "drawings"), or null for the full register */
  protected readonly fixed = computed<string | null>(() => this.data()?.['section'] ?? null);
  protected readonly title = computed(() => this.data()?.['heading'] ?? 'Documents');
  protected readonly lead = computed(() => this.data()?.['lead'] ?? '');

  protected readonly docs = signal<SiteDoc[]>([]);
  protected readonly loaded = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly cat = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly busy = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly editId = signal<number | null>(null);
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

  constructor() {
    effect(() => { this.api.version(); this.load(this.fixed()); });
  }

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
  protected async remove(d: SiteDoc): Promise<void> {
    if (!confirm(`Remove "${d.title}" from the site? The file is kept in the records.`)) return;
    try { await this.api.removeDoc(d.id); this.load(this.fixed()); } catch (e) { this.error.set(errorText(e)); }
  }
}

import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { Auth, errorText } from '../api';
import { ContentStore, clone, openPdfViewer } from '../content';
import { fmt } from '../ui';
import { scrollToId } from './view-tabs';
import { PlanImage, SecureView } from '../secure-view';

interface Item { label?: string; value?: string; date?: string; text?: string; title?: string; name?: string; lines?: string[]; link?: string; logo?: string }
interface Section {
  id: string; type: 'facts' | 'cards' | 'list' | 'table' | 'timeline' | 'text'; title: string; intro?: string; note?: string;
  items?: (Item | string)[]; columns?: string[] | number; rows?: string[][]; num?: number[]; total?: string[]; paras?: string[];
}
/** the parties' own logos, matched to the page each card opens */
const LOGOS: Record<string, string> = { '/authority': 'assets/logos/bsmile.png', '/epc': 'assets/logos/dra.png', '/pmc': 'assets/logos/siddi.png' };

interface Page { title: string; subtitle?: string; pdf?: string; sections: Section[] }

/**
 * An information page built from structured content (facts, cards, lists, tables, a timeline) instead of a scanned PDF.
 * The original PDF stays one click away. Admin and Engineer users edit the page in place; every save is audited.
 */
@Component({
  selector: 'm-info-page',
  imports: [FormsModule, RouterLink, SecureView],
  template: `
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (page(); as p) {
      <section class="mcard ip-head">
        <div class="ip-top">
          <div class="min-w-0">
            @if (editing()) { <input class="form-control ip-h1" [(ngModel)]="p.title" aria-label="Page title">
              <textarea class="form-control form-control-sm mt-2" rows="2" [(ngModel)]="p.subtitle" aria-label="Subtitle"></textarea> }
            @else { <h1>{{ p.title }}</h1>@if (p.subtitle) { <p>{{ p.subtitle }}</p> } }
          </div>
          <div class="ip-tools no-print">
            @if (editing()) {
              <button type="button" class="btn btn-sm btn-outline-secondary" (click)="cancel()">Cancel</button>
              <button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="save()">@if (busy()) { <span class="spinner-border spinner-border-sm"></span> } Save changes</button>
            } @else {
              @if (p.pdf) { <button type="button" class="btn btn-sm btn-outline-secondary" (click)="pdf(p)">Original PDF</button> }
              <button type="button" class="ico" data-print title="Print"><i class="bi bi-printer"></i></button>
              @if (auth.canEnter()) { <button type="button" class="btn btn-sm btn-primary" (click)="edit()">Edit page</button> }
            }
          </div>
        </div>
        @if (!editing()) {
          <nav class="ip-toc no-print" aria-label="On this page">
            @if (twin()) { <button type="button" (click)="go('3d')">3D View</button> }
            @for (s of p.sections; track s.id) { <button type="button" (click)="go(s.id)">{{ s.title }}</button> }
          </nav>
        }
        @if (meta(); as m) { <div class="ip-meta">Last edited by {{ m.by }} on {{ fmt.long(m.at) }}</div> }
      </section>

      @if (twin(); as t) {
        <section class="mcard ip-sec ip-twin" id="s-3d" [class.live]="live()">
          @if (!live()) {
            <div class="ip-3d">
              <div class="tx">
                <h2>The project in 3D</h2>
                <p class="ip-intro">The finished Baiyyappanahalli elevated rotary and rail over-bridge in its setting. Turn and zoom the model, walk the
                  streets, fly a drone over the junction or ride along the flyover.</p>
                <button type="button" class="btn btn-primary btn-sm" (click)="live.set(true)">3D View</button>
                <small>A design model of the proposed structure, not a record of work done.</small>
              </div>
              <button type="button" class="cz-3d" (click)="live.set(true)" title="Open the 3D model" aria-label="Open the 3D model">
                <span class="im" [style.background-image]="'url(' + preview + ')'"></span>
                <span class="cta">3D View</span>
              </button>
            </div>
          } @else {
            <h2>The project in 3D
              <button type="button" class="btn btn-sm btn-outline-secondary ms-auto" (click)="live.set(false)">Close</button></h2>
            <m-secure-view kind="frame" [src]="t" title="3D model of the Baiyyappanahalli elevated rotary" height="min(72vh, 680px)" />
            <p class="ip-note">A design model of the proposed structure, not a record of work done.</p>
          }
        </section>
      }

      @for (s of p.sections; track s.id; let si = $index) {
        <section class="mcard ip-sec" [id]="'s-' + s.id">
          @if (editing()) {
            <div class="ip-edit-h">
              <input class="form-control form-control-sm fw-semibold" [(ngModel)]="s.title" aria-label="Section title">
              <button type="button" class="ia" title="Move up" [disabled]="si === 0" (click)="move(p, si, -1)"><i class="bi bi-arrow-up"></i></button>
              <button type="button" class="ia" title="Move down" [disabled]="si === p.sections.length - 1" (click)="move(p, si, 1)"><i class="bi bi-arrow-down"></i></button>
              <button type="button" class="ia bad" title="Remove section" (click)="p.sections.splice(si, 1)"><i class="bi bi-trash"></i></button>
            </div>
            @if (s.intro != null || s.type === 'list' || s.type === 'facts') { <textarea class="form-control form-control-sm mb-2" rows="2" placeholder="Introduction (optional)" [(ngModel)]="s.intro"></textarea> }
          } @else {
            <h2>{{ s.title }}</h2>
            @if (s.intro) { <p class="ip-intro">{{ s.intro }}</p> }
          }

          @switch (s.type) {
            @case ('facts') {
              @if (editing()) {
                @for (it of objs(s); track $index; let i = $index) {
                  <div class="ip-erow"><input class="form-control form-control-sm" [(ngModel)]="it.label" placeholder="Label"><input class="form-control form-control-sm" [(ngModel)]="it.value" placeholder="Value">
                    <button type="button" class="ia bad" (click)="s.items!.splice(i, 1)" title="Remove"><i class="bi bi-x-lg"></i></button></div>
                }
                <button type="button" class="btn btn-sm btn-link px-0" (click)="s.items!.push({ label: '', value: '' })">Add a figure</button>
              } @else {
                <div class="ip-facts">@for (it of objs(s); track $index) { <div><b>{{ it.value }}</b><span>{{ it.label }}</span></div> }</div>
              }
            }
            @case ('cards') {
              <div class="ip-cards">
                @for (it of objs(s); track $index; let i = $index) {
                  @if (editing()) {
                    <div class="ip-card">
                      <input class="form-control form-control-sm mb-1" [(ngModel)]="it.title" placeholder="Role">
                      <input class="form-control form-control-sm mb-1" [(ngModel)]="it.name" placeholder="Name">
                      <textarea class="form-control form-control-sm" rows="3" [ngModel]="(it.lines ?? []).join('\\n')" (ngModelChange)="it.lines = $event.split('\\n')" placeholder="Address, one line each"></textarea>
                      <button type="button" class="btn btn-sm btn-link text-danger px-0" (click)="s.items!.splice(i, 1)">Remove</button>
                    </div>
                  } @else {
                    @if (it.link) {
                      <a class="ip-card" [routerLink]="it.link">@if (logo(it); as l) { <img class="ip-logo" [src]="l" [alt]="it.name + ' logo'" loading="lazy"> }<small>{{ it.title }}</small><b>{{ it.name }}</b>@for (l of it.lines ?? []; track $index) { <span>{{ l }}</span> }<i class="bi bi-arrow-right"></i></a>
                    } @else {
                      <div class="ip-card">@if (logo(it); as l) { <img class="ip-logo" [src]="l" [alt]="it.name + ' logo'" loading="lazy"> }<small>{{ it.title }}</small><b>{{ it.name }}</b>@for (l of it.lines ?? []; track $index) { <span>{{ l }}</span> }</div>
                    }
                  }
                }
              </div>
              @if (editing()) { <button type="button" class="btn btn-sm btn-link px-0" (click)="s.items!.push({ title: '', name: '', lines: [] })">Add a card</button> }
            }
            @case ('list') {
              @if (editing()) {
                @for (it of s.items; track $index; let i = $index) {
                  <div class="ip-erow"><textarea class="form-control form-control-sm" rows="1" [ngModel]="it" (ngModelChange)="s.items![i] = $event"></textarea>
                    <button type="button" class="ia bad" (click)="s.items!.splice(i, 1)" title="Remove"><i class="bi bi-x-lg"></i></button></div>
                }
                <button type="button" class="btn btn-sm btn-link px-0" (click)="s.items!.push('')">Add a point</button>
              } @else {
                <ul class="ip-list" [class.two]="s.columns === 2">@for (it of s.items; track $index) { <li>{{ it }}</li> }</ul>
              }
            }
            @case ('timeline') {
              @if (editing()) {
                @for (it of objs(s); track $index; let i = $index) {
                  <div class="ip-erow"><input class="form-control form-control-sm" style="max-width:150px" [(ngModel)]="it.date" placeholder="Date"><textarea class="form-control form-control-sm" rows="1" [(ngModel)]="it.text"></textarea>
                    <button type="button" class="ia bad" (click)="s.items!.splice(i, 1)" title="Remove"><i class="bi bi-x-lg"></i></button></div>
                }
                <button type="button" class="btn btn-sm btn-link px-0" (click)="s.items!.push({ date: '', text: '' })">Add an event</button>
              } @else {
                <ol class="ip-tl">@for (it of objs(s); track $index) { <li><time>{{ it.date }}</time><p>{{ it.text }}</p></li> }</ol>
              }
            }
            @case ('table') {
              <div class="tscroll">
                <table class="mt ip-t">
                  <thead><tr>
                    @for (c of cols(s); track $index; let ci = $index) {
                      <th [class.num]="isNum(s, ci)">@if (editing()) { <input class="form-control form-control-sm" [ngModel]="c" (ngModelChange)="setCol(s, ci, $event)"> } @else { {{ c }} }</th>
                    }
                    @if (editing()) { <th></th> }
                  </tr></thead>
                  <tbody>
                    @for (r of s.rows; track $index; let ri = $index) {
                      <tr>
                        @for (c of r; track $index; let ci = $index) {
                          <td [class.num]="isNum(s, ci)">@if (editing()) { <input class="form-control form-control-sm" [ngModel]="c" (ngModelChange)="r[ci] = $event"> } @else { {{ c }} }</td>
                        }
                        @if (editing()) { <td><button type="button" class="ia bad" (click)="s.rows!.splice(ri, 1)" title="Remove row"><i class="bi bi-x-lg"></i></button></td> }
                      </tr>
                    }
                  </tbody>
                  @if (s.total) { <tfoot><tr>@for (c of s.total; track $index; let ci = $index) { <td [class.num]="isNum(s, ci)">{{ c }}</td> }</tr></tfoot> }
                </table>
              </div>
              @if (editing()) { <button type="button" class="btn btn-sm btn-link px-0" (click)="addRow(s)">Add a row</button> }
            }
            @case ('text') {
              @if (editing()) {
                @for (t of s.paras; track $index; let i = $index) { <textarea class="form-control form-control-sm mb-2" rows="3" [ngModel]="t" (ngModelChange)="s.paras![i] = $event"></textarea> }
                <button type="button" class="btn btn-sm btn-link px-0" (click)="s.paras!.push('')">Add a paragraph</button>
              } @else { @for (t of s.paras; track $index) { <p class="ip-intro">{{ t }}</p> } }
            }
          }
          @if (editing()) { <textarea class="form-control form-control-sm mt-2" rows="1" placeholder="Note under the section (optional)" [(ngModel)]="s.note"></textarea> }
          @else if (s.note) { <p class="ip-note">{{ s.note }}</p> }
        </section>
      }
      @if (key() === 'about' && !editing()) {
        <section class="mcard ip-sec ioc" id="s-sheets">
          <div class="ioc-h"><h2>Maps and sheets</h2><p>The 11 sheets of the original About page. Click one to open it full screen.</p></div>
          <div class="ioc-ph">
            @for (x of sheets; track x.src; let i = $index) {
              <button type="button" class="ioc-t" (click)="sheet.set(i)" (contextmenu)="$event.preventDefault()">
                <span class="im" [style.background-image]="'url(' + x.thumb + ')'"></span><span class="tx">{{ i + 1 }}. {{ x.title }}</span>
              </button>
            }
          </div>
        </section>
      }
      @if (sheet() !== null) {
        @let x = sheets[sheet()!];
        <div class="fs" role="dialog" aria-modal="true" [attr.aria-label]="x.title">
          <div class="fs-bar">
            <div class="fs-t"><b>{{ x.title }}</b><small>Sheet {{ sheet()! + 1 }} of {{ sheets.length }}</small></div>
            <div class="fs-chips" role="group" aria-label="Sheets"><button type="button" (click)="step(-1)">Previous</button><button type="button" (click)="step(1)">Next</button></div>
            <button type="button" class="fs-x" (click)="sheet.set(null)" aria-label="Close" title="Close (Esc)"><i class="bi bi-x-lg"></i></button>
          </div>
          <div class="fs-body"><m-secure-view kind="image" [img]="x" [title]="x.title" height="100%" /></div>
          <div class="fs-foot"><span>{{ x.note }}</span><span class="h"></span></div>
        </div>
      }
      @if (editing()) {
        <div class="ip-add no-print">
          <span>Add a section:</span>
          @for (t of types; track t.key) { <button type="button" class="btn btn-sm btn-outline-secondary" (click)="addSection(p, t.key)">{{ t.label }}</button> }
        </div>
      }
    } @else if (!error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
  `,
  host: { class: 'mon-page', '(document:keydown.escape)': 'sheet.set(null)' },
})
export class InfoPage {
  /** the 11 picture sheets of the original About page (about_img.php 1 to 11) */
  protected readonly sheets: PlanImage[] = ['Location and vicinity map', 'Jurisdiction map', 'RMP-2015 showing the project location', 'About the project: events and approvals',
    'Existing ROB at IOC junction', 'Traffic on the existing ROB at IOC junction', 'The existing IOC junction from above and the loop towards Kammanahalli',
    'The existing ROB over the railway', 'The existing ROB and its approaches', 'About Sir M. Visvesvaraya Terminal (3rd terminal railway station)', 'Images of the 3rd terminal railway station',
  ].map((t, i) => { const f = `assets/img/about-sheets/s${String(i + 1).padStart(2, '0')}`; return { title: t, src: f + '.jpg', thumb: f + '-t.jpg', note: 'About the project · sheet ' + (i + 1) }; });
  protected readonly sheet = signal<number | null>(null);
  protected step(d: number): void { const i = this.sheet(); if (i !== null) this.sheet.set((i + d + this.sheets.length) % this.sheets.length); }
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  private readonly store = inject(ContentStore);
  private readonly data = toSignal(inject(ActivatedRoute).data);
  protected readonly key = computed<string>(() => this.data()?.['content'] ?? 'about');
  protected readonly twin = computed<string | null>(() => this.data()?.['twin'] ?? null);
  /** the 3D model loads only when asked for: it is heavy, the picture is light */
  protected readonly live = signal(false);
  protected readonly preview = 'assets/plans/twin-aerial.jpg';
  protected readonly types = [
    { key: 'facts', label: 'Figures' }, { key: 'list', label: 'List' }, { key: 'table', label: 'Table' },
    { key: 'timeline', label: 'Timeline' }, { key: 'cards', label: 'Cards' }, { key: 'text', label: 'Text' },
  ] as const;

  protected readonly page = signal<Page | null>(null);
  protected readonly meta = signal<{ by: string; at: string } | null>(null);
  protected readonly editing = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private saved: Page | null = null;

  constructor() {
    effect(() => { const k = this.key(); this.load(k); });
  }

  private async load(key: string): Promise<void> {
    try {
      const c = await this.store.load<Page>(key);
      this.saved = c.data; this.page.set(clone(c.data)); this.error.set(null);
      this.meta.set(c.updatedBy && c.updatedAt ? { by: c.updatedBy, at: c.updatedAt } : null);
      const h = location.hash.slice(1); if (h) setTimeout(() => this.go(h.replace(/^s-/, '')), 60);
    } catch (e) { this.error.set(errorText(e)); }
  }

  protected logo(it: Item): string | null { return it.logo || (it.link ? LOGOS[it.link] : null) || null; }
  protected objs(s: Section): Item[] { return (s.items ?? []) as Item[]; }
  protected cols(s: Section): string[] { return Array.isArray(s.columns) ? s.columns : []; }
  protected isNum(s: Section, i: number): boolean { return !!s.num?.includes(i); }
  protected setCol(s: Section, i: number, v: string): void { (s.columns as string[])[i] = v; }
  protected addRow(s: Section): void { (s.rows ??= []).push(this.cols(s).map(() => '')); }
  protected move(p: Page, i: number, d: number): void { const [x] = p.sections.splice(i, 1); p.sections.splice(i + d, 0, x); }
  protected addSection(p: Page, type: Section['type']): void {
    const s: Section = { id: type + '-' + Date.now().toString(36), type, title: 'New section' };
    if (type === 'table') { s.columns = ['Column 1', 'Column 2']; s.rows = [['', '']]; }
    else if (type === 'text') s.paras = [''];
    else s.items = [];
    p.sections.push(s);
  }

  protected go(id: string): void { scrollToId('s-' + id); }
  protected pdf(p: Page): void { if (p.pdf) openPdfViewer(p.pdf, p.title); }
  protected edit(): void { this.editing.set(true); }
  protected cancel(): void { this.page.set(clone(this.saved!)); this.editing.set(false); }
  protected async save(): Promise<void> {
    const p = this.page(); if (!p) return;
    this.busy.set(true);
    try {
      const r = await this.store.save(this.key(), p);
      this.saved = clone(p); this.editing.set(false); this.meta.set({ by: r.updatedBy, at: r.updatedAt });
    } catch (e) { this.error.set(errorText(e)); } finally { this.busy.set(false); }
  }
}

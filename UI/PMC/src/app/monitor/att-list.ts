import { Component, OnDestroy, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Attachment, HOSTED, MonitorApi, errorText } from './api';

/** thumbnails already read from the API (object URLs), shared by every list on the page */
const thumbs = new Map<number, string>();

/**
 * The files attached to a register day or a monthly report: a thumbnail for a photo, a PDF icon and the name for a PDF; each
 * opens in a new tab. On this copy the files are read with the login token (the API serves the files of unverified entries to
 * logged-in users only); on the hosted copy they are the files shipped with the site. Its uploader or an admin may remove one,
 * with a reason (kept in the audit log). On paper the file names are listed.
 */
@Component({
  selector: 'm-att-list',
  imports: [FormsModule],
  template: `
    @if (files().length) {
      <ul class="af-list no-print" [attr.aria-label]="'Files (' + files().length + ')'">
        @for (a of files(); track a.id) {
          <li class="af" [class.pdf]="!isImage(a)">
            <a class="af-open" [href]="href(a)" target="_blank" rel="noopener" [title]="'Open ' + a.fileName + ' in a new tab'" (click)="open($event, a)">
              @if (isImage(a)) {
                @if (src(a); as s) { <img [src]="s" [alt]="a.caption || a.fileName" loading="lazy"> } @else { <span class="af-ph"><i class="bi bi-image"></i></span> }
              } @else { <span class="af-ic"><i class="bi bi-file-earmark-pdf-fill"></i></span> }
              <span class="af-n">{{ a.fileName }}</span>
            </a>
            @if (removable(a) && asking() !== a.id) {
              <button type="button" class="af-x" [title]="'Remove ' + a.fileName" [attr.aria-label]="'Remove ' + a.fileName" (click)="ask(a)"><i class="bi bi-x-lg"></i></button>
            }
            @if (asking() === a.id) {
              <div class="af-why">
                <input class="form-control form-control-sm" [(ngModel)]="why" name="why" maxlength="300" placeholder="Reason for removing this file" [attr.aria-label]="'Reason for removing ' + a.fileName">
                <div>
                  <button type="button" class="btn btn-sm btn-danger" [disabled]="busy() || !why.trim()" (click)="remove(a)">{{ busy() ? 'Removing…' : 'Remove' }}</button>
                  <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="busy()" (click)="asking.set(null)">Keep</button>
                </div>
                @if (msg()) { <small class="af-msg">{{ msg() }}</small> }
              </div>
            }
          </li>
        }
      </ul>
      <p class="af-print"><b>Attachments:</b> @for (a of files(); track a.id) { <span>{{ a.fileName }}</span> }</p>
    }`,
  styles: [`
    :host { display: block; }
    .af-list { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
    .af { position: relative; display: flex; flex-direction: column; width: 132px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface); overflow: hidden; }
    .af-open { display: flex; flex-direction: column; color: var(--ink); text-decoration: none; }
    .af-open:hover { color: var(--navy); background: var(--hover); }
    .af-open:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
    .af img, .af-ph, .af-ic { display: flex; align-items: center; justify-content: center; width: 100%; height: 84px; object-fit: cover; background: var(--th-bg); }
    .af-ph i { font-size: 1.4rem; color: var(--ink-3); }
    .af-ic i { font-size: 2rem; color: #c0392b; }
    .af-n { display: block; padding: 4px 7px; font-size: .72rem; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .af-x { position: absolute; top: 4px; right: 4px; width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; border: 0; border-radius: 99px;
            background: rgba(22, 35, 46, .62); color: #fff; font-size: .62rem; opacity: 0; transition: opacity .12s; }
    .af:hover .af-x, .af-x:focus-visible { opacity: 1; }
    @media (hover: none) { .af-x { opacity: 1; } }
    .af-why { display: grid; gap: 5px; padding: 6px; border-top: 1px solid var(--line); background: var(--bad-bg); }
    .af-why > div { display: flex; gap: 5px; }
    .af-why .btn { padding: 1px 8px; font-size: .74rem; }
    .af-msg { font-size: .72rem; color: var(--ink-2); }
    .af:has(.af-why) { width: 220px; }
    .af-print { display: none; }
    @media print {
      .af-print { display: block; margin: 2px 0 0; font-size: 7.8pt; color: #33404d; }
      .af-print b { font-weight: 600; }
      .af-print span + span::before { content: '; '; }
    }
  `],
})
export class AttList implements OnDestroy {
  readonly files = input<Attachment[]>([]);
  /** may the signed-in user remove this file (its uploader or an admin, on this copy) */
  readonly canRemove = input<(a: Attachment) => boolean>(() => false);
  /** removes the file with the reason (the page's API call) */
  readonly remover = input<((a: Attachment, reason: string) => Promise<void>) | null>(null);
  /** emitted after a file was removed */
  readonly removed = output<Attachment>();

  private readonly api = inject(MonitorApi);
  protected readonly asking = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected why = '';
  /** bumped when a thumbnail has arrived */
  private readonly tick = signal(0);
  private alive = true;

  constructor() {
    // read the photos' thumbnails with the login token (not needed on the hosted copy: they are files of the site)
    effect(() => {
      if (HOSTED) return;
      for (const a of this.files()) {
        if (!this.isImage(a) || thumbs.has(a.id)) continue;
        thumbs.set(a.id, '');
        this.api.attachmentBlob(a.id).then(b => { thumbs.set(a.id, URL.createObjectURL(b)); if (this.alive) this.tick.update(v => v + 1); }, () => thumbs.delete(a.id));
      }
    });
  }
  ngOnDestroy(): void { this.alive = false; }

  protected isImage(a: Attachment): boolean { return (a.contentType ?? '').startsWith('image/'); }
  protected href(a: Attachment): string { return this.api.attachmentUrl(a.id, a.contentType); }
  protected src(a: Attachment): string | null { this.tick(); return HOSTED ? this.href(a) : thumbs.get(a.id) || null; }
  protected removable(a: Attachment): boolean { return !HOSTED && !!this.remover() && this.canRemove()(a); }

  /** on this copy: read the file with the login token and show it in a new tab */
  protected async open(e: MouseEvent, a: Attachment): Promise<void> {
    if (HOSTED || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    const w = window.open('', '_blank');
    try {
      const b = await this.api.attachmentBlob(a.id);
      const url = URL.createObjectURL(b);
      if (w) { w.location.href = url; } else { window.open(url, '_blank'); }
      setTimeout(() => URL.revokeObjectURL(url), 120_000);
    } catch (x) { w?.close(); alert(errorText(x)); }
  }

  protected ask(a: Attachment): void { this.why = ''; this.msg.set(null); this.asking.set(a.id); }
  protected async remove(a: Attachment): Promise<void> {
    const fn = this.remover(); if (!fn || !this.why.trim()) return;
    this.busy.set(true); this.msg.set(null);
    try { await fn(a, this.why.trim()); this.asking.set(null); this.removed.emit(a); }
    catch (x) { this.msg.set(errorText(x)); }
    finally { this.busy.set(false); }
  }
}

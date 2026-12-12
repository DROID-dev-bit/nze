import { Component, DestroyRef, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { CanDeactivateFn, RouterLink } from '@angular/router';
import { DprApi, DprHistory, DprSaveResult, DprWorkbook, SheetDto, SyncReport, SyncRow, SyncStatus, dprError } from '../dpr-api';
import { PendingEdit, SheetGrid, addr, parseAddr } from '../sheet-grid';
import { fmt } from '../ui';
import { toast } from '../../site/legacy';

const STORE = 'pmc.dpr';
interface Remember { key?: string; sheets?: Record<string, string>; zoom?: number }
const sidOf = (key: string, name: string) => key + '|' + name;
const splitSid = (sid: string) => { const i = sid.indexOf('|'); return { key: sid.slice(0, i), name: sid.slice(i + 1) }; };

/**
 * The PMC administrator's DPR workbooks, both in one Excel-like window: workbook tabs on top, the sheet in the middle,
 * the sheet tabs at the bottom. Each workbook keeps its own open sheet; each sheet keeps its own unsaved edits, selection
 * and scroll. Save sends every sheet's edits; the server recalculates the workbook and carries the figures to the website.
 */
@Component({
  selector: 'm-dpr-page',
  imports: [RouterLink, SheetGrid],
  templateUrl: './dpr-page.html',
  host: { class: 'mon-page dpr-page', '[class.fs]': 'full()', '(window:keydown)': 'onKey($event)', '(window:beforeunload)': 'onUnload($event)', '(xg-save)': 'save()' },
})
export class DprPage {
  protected readonly fmt = fmt;
  protected readonly addr = addr;
  private readonly dpr = inject(DprApi);
  private readonly grid = viewChild(SheetGrid);
  private readonly findBox = viewChild<ElementRef<HTMLInputElement>>('findBox');
  private readonly fileIn = viewChild<ElementRef<HTMLInputElement>>('fileIn');
  private readonly tabsEl = viewChild<ElementRef<HTMLElement>>('tabs');

  protected readonly books = signal<DprWorkbook[] | null>(null);
  protected readonly bookKey = signal<string | null>(null);
  protected readonly sheetName = signal<string | null>(null);
  protected readonly sheet = signal<SheetDto | null>(null);
  protected readonly sid = computed(() => this.bookKey() && this.sheetName() ? sidOf(this.bookKey()!, this.sheetName()!) : '');
  protected readonly loading = signal(false);
  protected readonly busy = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly conflict = signal<{ message: string; sheet: string; edits: PendingEdit[] } | null>(null);
  protected readonly zoom = signal(1);
  protected readonly full = signal(false);
  protected readonly panel = signal<'sync' | 'history' | null>(null);
  protected readonly sync = signal<SyncReport | null>(null);
  protected readonly syncFilter = signal<SyncStatus | 'all'>('all');
  protected readonly history = signal<DprHistory[] | null>(null);
  protected readonly historyAll = signal(false);
  protected readonly findQ = signal('');
  protected readonly findN = signal<number | null>(null);
  protected readonly zooms = [0.75, 0.9, 1, 1.1, 1.25, 1.5];

  /** sheets read already (by sheet id), and those the server says changed since */
  private readonly cache = new Map<string, SheetDto>();
  private readonly stale = new Set<string>();
  private remember: Remember = (() => { try { return JSON.parse(localStorage.getItem(STORE) ?? '{}') ?? {}; } catch { return {}; } })();

  protected readonly book = computed(() => this.books()?.find(b => b.key === this.bookKey()) ?? null);
  /** unsaved edits per sheet id, per workbook and in all */
  protected readonly pendBySid = computed(() => this.grid()?.pendBySid() ?? {});
  protected readonly pending = computed(() => this.grid()?.totalPending() ?? 0);
  protected readonly here = computed(() => this.pendBySid()[this.sid()] ?? 0);
  protected bookPending(key: string): number { let n = 0; for (const [k, v] of Object.entries(this.pendBySid())) if (k.startsWith(key + '|')) n += v; return n; }
  protected sheetPending(name: string): number { const k = this.bookKey(); return k ? this.pendBySid()[sidOf(k, name)] ?? 0 : 0; }
  protected readonly syncRows = computed(() => {
    const s = this.sync(), f = this.syncFilter();
    return (s?.rows ?? []).filter(r => f === 'all' || r.status === f);
  });
  protected readonly historyRows = computed(() => {
    const h = this.history() ?? [], all = this.historyAll(), sh = this.sheetName();
    return all ? h : h.filter(x => !x.sheet || x.sheet === sh);
  });

  constructor() {
    if (this.remember.zoom) this.zoom.set(this.remember.zoom);
    else if (window.innerWidth < 700) this.zoom.set(0.9);
    this.loadBooks(true);
    inject(DestroyRef).onDestroy(() => this.saveRemember());
  }

  // ---------------------------------------------------------------- loading
  private async loadBooks(first = false): Promise<void> {
    try {
      const list = await this.dpr.workbooks();
      this.books.set(list); this.error.set(null);
      if (first) {
        const k = list.find(b => b.key === this.remember.key)?.key ?? list[0]?.key ?? null;
        if (k) await this.openBook(k, true);
        // the other workbook's sheet is read in the background, so switching is instant
        for (const b of list) if (b.key !== k) { const n = this.sheetOf(b); if (n) this.prefetch(b.key, n); }
        this.dpr.lastSync().then(s => { if (s && !this.sync()) this.sync.set(s); }, () => {});
      }
    } catch (e) { if (first) this.books.set([]); this.error.set(dprError(e)); }
  }
  private sheetOf(b: DprWorkbook): string | undefined { const want = this.remember.sheets?.[b.key]; return b.sheets.find(s => s.name === want)?.name ?? b.sheets[0]?.name; }
  private prefetch(key: string, name: string): void {
    const id = sidOf(key, name);
    if (this.cache.has(id) && !this.stale.has(id)) return;
    this.dpr.sheet(key, name).then(s => this.put(key, s), () => {});
  }
  protected async openBook(key: string, force = false): Promise<void> {
    if (!force && key === this.bookKey()) return;
    this.grid()?.commitEdit();
    this.bookKey.set(key);
    const b = this.book(); if (!b) return;
    await this.openSheet(this.sheetOf(b), true);
  }
  protected async openSheet(name: string | undefined, force = false): Promise<void> {
    const key = this.bookKey(); if (!key || !name) return;
    if (!force && name === this.sheetName()) return;
    this.grid()?.commitEdit();
    this.sheetName.set(name); this.findN.set(null);
    this.remember = { ...this.remember, key, sheets: { ...(this.remember.sheets ?? {}), [key]: name } }; this.saveRemember();
    const id = sidOf(key, name), hit = this.cache.get(id);
    if (hit && !this.stale.has(id)) { this.show(key, hit); setTimeout(() => { this.grid()?.focus(); this.showTab(); }); return; }
    await this.fetchSheet(key, name);
  }
  private async fetchSheet(key: string, name: string): Promise<void> {
    this.loading.set(true);
    try {
      const s = await this.dpr.sheet(key, name);
      this.put(key, s);
      if (this.bookKey() !== key || this.sheetName() !== name) return;   // the user moved on meanwhile
      this.show(key, s); this.error.set(null);
      setTimeout(() => { this.grid()?.focus(); this.showTab(); });
    } catch (e) { this.error.set(dprError(e)); if (this.sid() !== sidOf(key, name) || this.sheet()?.name !== name) this.sheet.set(null); }
    finally { this.loading.set(false); }
  }
  /** the sheet shown and its id change together (the grid keeps each sheet's edits under its id) */
  protected readonly shownSid = signal('');
  private show(key: string, s: SheetDto): void { this.shownSid.set(sidOf(key, s.name)); this.sheet.set(s); }
  private put(key: string, s: SheetDto): void { const id = sidOf(key, s.name); this.cache.set(id, s); this.stale.delete(id); }
  protected async refresh(): Promise<void> {
    this.grid()?.commitEdit();
    this.cache.clear(); this.stale.clear();
    await this.loadBooks();
    const k = this.bookKey(), n = this.sheetName();
    if (k && n) { const b = this.book(); const nn = b?.sheets.some(s => s.name === n) ? n : b?.sheets[0]?.name ?? n; this.sheetName.set(nn); await this.fetchSheet(k, nn); }
    if (this.panel() === 'history') this.loadHistory();
    toast(this.pending() ? 'Workbook read again · your unsaved changes are kept' : 'Workbook read again from the server');
  }

  // ---------------------------------------------------------------- saving (every sheet with unsaved edits)
  async save(): Promise<void> {
    const g = this.grid(); if (!g || this.busy()) return;
    g.commitEdit();
    const sids = Object.entries(g.pendBySid()).filter(([, n]) => n > 0).map(([k]) => k);
    if (!sids.length) { toast('Nothing to save'); return; }
    // the open sheet last, so the page ends on its fresh copy
    sids.sort((a, b) => (a === this.sid() ? 1 : 0) - (b === this.sid() ? 1 : 0));
    let saved = 0, updated = 0; const reports: SyncReport[] = [];
    this.conflict.set(null);
    this.busy.set('Saving…');
    try {
      for (const id of sids) {
        const { key, name } = splitSid(id), edits = g.pendingFor(id);
        if (!edits.length) continue;
        let base = this.cache.get(id);
        if (!base || this.stale.has(id)) { base = await this.dpr.sheet(key, name); this.put(key, base); if (id === this.sid()) this.show(key, base); }
        try {
          const r = await this.dpr.saveCells(key, name, base.version, edits.map(x => ({ r: x.r, c: x.c, value: x.value })));
          g.clearPendingFor(id);
          this.take(key, r, base.version);
          saved += edits.length; if (r.sync) { reports.push(r.sync); updated += r.sync.updated; }
        } catch (e) {
          if (e instanceof HttpErrorResponse && e.status === 409) {
            this.conflict.set({ message: dprError(e), sheet: id, edits });
            if (id !== this.sid()) { this.bookKey.set(key); await this.openSheet(name, true); }
            break;
          }
          throw e;
        }
      }
      if (saved) await this.done(`Saved ${saved} change${saved > 1 ? 's' : ''}`, reports, updated);
    } catch (e) { this.error.set(dprError(e)); toast(dprError(e), true); if (saved) await this.done(`Saved ${saved} change${saved > 1 ? 's' : ''}`, reports, updated); }
    finally { this.busy.set(null); }
  }
  protected discard(): void {
    const n = this.pending(); if (!n) return;
    if (!confirm(`Discard ${n} unsaved change${n > 1 ? 's' : ''} (in every sheet)?`)) return;
    this.grid()?.clearAll(); this.conflict.set(null);
  }
  /** a save / rows answer: the fresh sheet, and the other sheets that changed (read again when opened) */
  private take(key: string, r: DprSaveResult, was: SheetDto['version']): void {
    // a workbook-wide version: the other sheets read at the same version move on with it (so their own edits save without a false conflict)
    for (const [id, sh] of this.cache) if (id.startsWith(key + '|') && sh.name !== r.sheet.name && sh.version === was) this.cache.set(id, { ...sh, version: r.sheet.version });
    const open = this.sheet();
    if (open && this.bookKey() === key && open.name !== r.sheet.name && open.version === was) this.show(key, this.cache.get(sidOf(key, open.name)) ?? { ...open, version: r.sheet.version });
    this.put(key, r.sheet);
    if (this.bookKey() === key && this.sheetName() === r.sheet.name) this.show(key, r.sheet);
    for (const n of r.changedSheets ?? []) if (n !== r.sheet.name) {
      const id = sidOf(key, n); this.stale.add(id);
      if (this.pendBySid()[id]) this.prefetch(key, n);   // its edits are saved against the fresh copy
    }
  }
  /** after any change: the sync report, a note, and every page of the website reads its figures again */
  private async done(what: string, reports: SyncReport[], updated: number): Promise<void> {
    this.error.set(null);
    const rep = reports.length ? reports[reports.length - 1] : null;
    if (rep) {
      // several sheets saved: one report of all their rows
      const merged: SyncReport = reports.length === 1 ? rep : { ...rep, rows: reports.flatMap(x => x.rows), updated: reports.reduce((a, x) => a + x.updated, 0),
        unchanged: reports.reduce((a, x) => a + x.unchanged, 0), unmatched: reports.reduce((a, x) => a + x.unmatched, 0), errors: reports.reduce((a, x) => a + x.errors, 0) };
      this.sync.set(merged); this.syncFilter.set('all'); this.panel.set('sync');
    }
    toast(`${what} · website updated: ${updated} item${updated === 1 ? '' : 's'}`);
    await this.dpr.refreshSite();
    this.loadBooks();
    if (this.panel() === 'history') this.loadHistory();
  }
  /** 409: the sheet changed elsewhere; read it again keeping the pending edits */
  protected async reloadKeep(): Promise<void> {
    const cf = this.conflict(); const id = cf?.sheet ?? this.sid(); if (!id) return;
    const { key, name } = splitSid(id);
    this.stale.add(id);
    if (this.bookKey() !== key) this.bookKey.set(key);
    this.sheetName.set(name);
    await this.fetchSheet(key, name);
    const left = this.grid()?.pendingFor(id) ?? [];
    this.conflict.set(null);
    toast(left.length ? `Sheet read again · your ${left.length} change${left.length > 1 ? 's are' : ' is'} still pending: check and save` : 'Sheet read again');
  }
  protected currentText(r: number, c: number): string { return this.sheet()?.cells.find(x => x.r === r && x.c === c)?.v ?? ''; }

  /** insert / delete rows (toolbar or the grid's right-click menu); saved at once */
  async rows(q: { at: number; count: number; del: boolean }): Promise<void> {
    const s = this.sheet(), key = this.bookKey(); if (!s || !key || this.busy()) return;
    if (this.here()) { toast('Save or discard the changes on this sheet first, then insert or delete rows.', true); return; }
    const what = q.del ? `Delete row${q.count > 1 ? 's' : ''} ${q.at + 1}${q.count > 1 ? '–' + (q.at + q.count) : ''}` : `Insert ${q.count} row${q.count > 1 ? 's' : ''} at row ${q.at + 1}`;
    if (!confirm(`${what} of "${s.name}"? This is saved at once, and formulas are adjusted.`)) return;
    this.busy.set(q.del ? 'Deleting rows…' : 'Inserting rows…');
    try {
      const r = await this.dpr.rows(key, s.name, s.version, q.at, q.count, q.del);
      this.take(key, r, s.version);
      await this.done(q.del ? 'Rows deleted' : 'Rows inserted', r.sync ? [r.sync] : [], r.sync?.updated ?? 0);
    } catch (e) {
      if (e instanceof HttpErrorResponse && e.status === 409) this.conflict.set({ message: dprError(e), sheet: this.sid(), edits: [] });
      else toast(dprError(e), true);
    }
    finally { this.busy.set(null); }
  }
  protected insertRow(below: boolean): void {
    const g = this.grid(); if (!g) return;
    this.rows({ at: below ? g.selTop() + g.selRows() : g.selTop(), count: 1, del: false });
  }
  protected deleteRows(): void { const g = this.grid(); if (g) this.rows({ at: g.selTop(), count: g.selRows(), del: true }); }

  // ---------------------------------------------------------------- files
  protected async download(): Promise<void> {
    const b = this.book(); if (!b) return;
    if (this.bookPending(b.key)) toast('The download holds the saved workbook (your unsaved changes are not in it).');
    this.busy.set('Preparing download…');
    try {
      const r = await this.dpr.download(b.key);
      const cd = r.headers.get('content-disposition') ?? '';
      const m = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(cd);
      const name = m ? decodeURIComponent(m[1] ?? m[2]) : b.fileName || b.title + '.xlsx';
      const url = URL.createObjectURL(r.body!), a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { toast(dprError(e), true); }
    finally { this.busy.set(null); }
  }
  protected pickUpload(): void { this.fileIn()?.nativeElement.click(); }
  protected async upload(ev: Event): Promise<void> {
    const inp = ev.target as HTMLInputElement, f = inp.files?.[0], b = this.book(); inp.value = '';
    if (!f || !b) return;
    if (!/\.xlsx$/i.test(f.name)) { toast('Choose an Excel .xlsx file', true); return; }
    const n = this.bookPending(b.key);
    if (!confirm(`Replace the workbook "${b.fileName || b.title}" with "${f.name}" (the new day's DPR)?\n\nEvery sheet of it is replaced and the website figures are updated from it.${n ? `\n\nYour ${n} unsaved change${n > 1 ? 's' : ''} in this workbook will be lost.` : ''}`)) return;
    this.busy.set('Uploading…');
    try {
      const r = await this.dpr.upload(b.key, f);
      const g = this.grid();
      for (const id of Object.keys(this.pendBySid())) if (id.startsWith(b.key + '|')) g?.clearPendingFor(id);
      for (const k of [...this.cache.keys()]) if (k.startsWith(b.key + '|')) this.cache.delete(k);
      this.books.update(l => (l ?? []).map(x => x.key === b.key ? r.workbook : x));
      const nb = this.book(), cur = this.sheetName();
      if (this.bookKey() === b.key) await this.openSheet(nb?.sheets.some(s => s.name === cur) ? cur! : nb?.sheets[0]?.name, true);
      await this.done('Workbook uploaded', r.sync ? [r.sync] : [], r.sync?.updated ?? 0);
    } catch (e) { this.error.set(dprError(e)); toast(dprError(e), true); }
    finally { this.busy.set(null); }
  }

  // ---------------------------------------------------------------- panels
  protected togglePanel(p: 'sync' | 'history'): void {
    this.panel.set(this.panel() === p ? null : p);
    if (this.panel() === 'history') this.loadHistory();
    if (this.panel() === 'sync' && !this.sync()) this.dpr.lastSync().then(s => this.sync.set(s), e => toast(dprError(e), true));
  }
  protected async loadHistory(): Promise<void> {
    try { this.history.set(await this.dpr.history(this.bookKey() ?? undefined, 200)); }
    catch (e) { this.history.set([]); toast(dprError(e), true); }
  }
  protected async runSync(): Promise<void> {
    if (this.busy()) return;
    this.busy.set('Updating the website…');
    try {
      const s = await this.dpr.runSync(); this.sync.set(s); this.syncFilter.set('all');
      toast(`Website updated: ${s.updated} item${s.updated === 1 ? '' : 's'}`);
      await this.dpr.refreshSite();
    } catch (e) { toast(dprError(e), true); }
    finally { this.busy.set(null); }
  }
  protected async openHist(h: DprHistory): Promise<void> {
    if (!h.sheet) return;
    if (h.key !== this.bookKey()) { await this.openBook(h.key); if (h.key !== this.bookKey()) return; }
    await this.openSheet(h.sheet);
    const p = h.cell ? parseAddr(h.cell.split(':')[0]) : null;
    if (p && this.sheetName() === h.sheet) setTimeout(() => this.grid()?.goTo(p.r, p.c));
  }
  protected itemLink(r: SyncRow): { link: unknown[]; q: Record<string, string> | null } | null {
    if (r.itemId) return { link: ['/phase', r.itemId], q: null };
    if (r.itemCode) return { link: ['/group'], q: { g: r.itemCode } };
    return null;
  }
  protected val(v: unknown): string {
    if (v === null || v === undefined || v === '') return '–';
    return typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : String(v);
  }
  protected when(at: string | null | undefined): string {
    if (!at) return '';
    const d = new Date(at); if (isNaN(+d)) return at;
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  // ---------------------------------------------------------------- sheet tab strip, find, zoom, keys
  protected scrollTabs(dir: number): void { const t = this.tabsEl()?.nativeElement; t?.scrollBy({ left: dir * Math.max(160, t.clientWidth * 0.6), behavior: 'smooth' }); }
  private showTab(): void { this.tabsEl()?.nativeElement.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  protected find(back = false): void {
    const n = this.grid()?.find(this.findQ(), back) ?? 0;
    this.findN.set(this.findQ().trim() ? n : null);
  }
  protected setZoom(z: number): void { this.zoom.set(z); this.remember = { ...this.remember, zoom: z }; this.saveRemember(); }
  protected toggleFull(): void { this.full.update(v => !v); setTimeout(() => this.grid()?.focus()); }
  protected onKey(e: KeyboardEvent): void {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key === 's' || e.key === 'S')) { e.preventDefault(); this.save(); }
    else if (ctrl && (e.key === 'f' || e.key === 'F') && this.sheet()) { e.preventDefault(); const f = this.findBox()?.nativeElement; f?.focus(); f?.select(); }
    else if (e.key === 'Escape' && !(e.target as Element)?.closest?.('.xg')) { if (this.panel()) this.panel.set(null); else if (this.full()) this.full.set(false); }
  }
  protected findKey(e: KeyboardEvent): void {
    if (e.key === 'Enter') { e.preventDefault(); this.find(e.shiftKey); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.grid()?.focus(); }
  }
  protected undo(): void { this.grid()?.undo(); this.grid()?.focus(); }
  protected redo(): void { this.grid()?.redo(); this.grid()?.focus(); }
  protected canUndo(): boolean { return this.grid()?.canUndo() ?? false; }
  protected canRedo(): boolean { return this.grid()?.canRedo() ?? false; }
  protected onUnload(e: BeforeUnloadEvent): void { if (this.pending()) { e.preventDefault(); e.returnValue = ''; } }
  protected note(m: string): void { toast(m); }
  private saveRemember(): void { try { localStorage.setItem(STORE, JSON.stringify(this.remember)); } catch { /* private mode */ } }

  /** route guard: leaving with unsaved edits asks first */
  canLeave(): boolean {
    this.grid()?.commitEdit();
    const n = this.pending(); if (!n) return true;
    return confirm(`You have ${n} unsaved change${n > 1 ? 's' : ''} in the DPR workbooks. Leave without saving?`);
  }
}

export const dprLeaveGuard: CanDeactivateFn<DprPage> = c => c.canLeave();

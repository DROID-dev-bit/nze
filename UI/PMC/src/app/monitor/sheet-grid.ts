import { Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { DprCell, DprMerge, DprStyle, SheetDto } from './dpr-api';

/**
 * An Excel-like grid for one sheet of a DPR workbook (no library): column letters and row numbers, frozen panes,
 * merged cells, cell styles, virtualised rows (only the visible rows plus a buffer are in the page), range selection,
 * keyboard navigation, in-place and formula-bar editing, TSV copy / paste, undo / redo. Edits stay pending here until the
 * page saves them (pendingEdits / clearPending).
 */

export interface PendingEdit { r: number; c: number; value: string }
interface Pos { r: number; c: number }
interface CellView { c: number; rs: number; cs: number; text: string; cls: string; td: string; div: string; title: string | null }
interface RowView { r: number; h: number; top: number | null; cells: CellView[] }
interface Edit { r: number; c: number; text: string; mode: 'enter' | 'edit'; src: 'cell' | 'bar' }
type Change = { k: number; r: number; c: number; prev: string | undefined; next: string | undefined };

const K = 1 << 14;                    // key = r * K + c (sheets are far below 16 384 columns)
const key = (r: number, c: number) => r * K + c;
const BUCKET = 25, BUFFER = 30;       // rendered window moves in steps of 25 rows, with 30 rows either side

export function colName(c: number): string {
  let s = ''; c++;
  while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); }
  return s;
}
export function addr(r: number, c: number): string { return colName(c) + (r + 1); }
export function parseAddr(a: string): Pos | null {
  const m = /^\s*\$?([A-Za-z]{1,3})\$?(\d{1,7})\s*$/.exec(a);
  if (!m) return null;
  let c = 0; for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: +m[2] - 1, c: c - 1 };
}
function color(x: string | null | undefined): string | null {
  if (!x) return null;
  const s = String(x).trim();
  if (/^[0-9a-f]{8}$/i.test(s)) return '#' + s.slice(2);
  if (/^[0-9a-f]{6}$/i.test(s)) return '#' + s;
  return s;
}
/** the cell's border, as inset shadows (they take no room, so row heights stay exact) */
function borderShadow(bd: unknown): string {
  if (!bd) return '';
  const one = (v: unknown): { w: number; c: string } | null => {
    if (!v) return null;
    if (v === true) return { w: 1, c: '#444' };
    if (typeof v === 'string') {
      const w = /thick/i.test(v) ? 3 : /medium|double/i.test(v) ? 2 : 1;
      const c = color(/^#|^[0-9a-f]{6,8}$|^rgb/i.test(v) ? v : null) ?? '#444';
      return /none/i.test(v) ? null : { w, c };
    }
    if (typeof v === 'object') { const o = v as any; const r = one(o.style ?? true); return r ? { w: r.w, c: color(o.color ?? o.c) ?? r.c } : null; }
    return null;
  };
  let t, r, b, l;
  if (bd === true || typeof bd === 'string') {
    const s = String(bd);
    if (typeof bd === 'string' && /^[tlrb]+$/i.test(s)) { const f = (ch: string) => s.toLowerCase().includes(ch) ? one(true) : null; t = f('t'); r = f('r'); b = f('b'); l = f('l'); }
    else t = r = b = l = one(bd);
  } else if (typeof bd === 'object') {
    const o = bd as any; t = one(o.t ?? o.top); r = one(o.r ?? o.right); b = one(o.b ?? o.bottom); l = one(o.l ?? o.left);
  }
  // right / bottom: the cell's own gridline takes the colour; top / left: a shadow over the neighbour's gridline (one line where both cells have it)
  const p: string[] = []; let css = '';
  if (b) { css += `border-bottom-color:${b.c};`; if (b.w > 1) p.push(`inset 0 -${b.w - 1}px 0 ${b.c}`); }
  if (r) { css += `border-right-color:${r.c};`; if (r.w > 1) p.push(`inset -${r.w - 1}px 0 0 ${r.c}`); }
  if (t) p.push(`0 -1px 0 ${t.c}`, ...(t.w > 1 ? [`inset 0 ${t.w - 1}px 0 ${t.c}`] : []));
  if (l) p.push(`-1px 0 0 ${l.c}`, ...(l.w > 1 ? [`inset ${l.w - 1}px 0 0 ${l.c}`] : []));
  return css + (p.length ? `box-shadow:${p.join(',')};` : '');
}
/** the text a cell is edited as: its formula, else its value as typed */
export function editText(x: DprCell | undefined): string {
  if (!x) return '';
  if (x.f) return '=' + x.f;
  if (x.t === 'd' || x.t === 'e') return x.v ?? '';
  if (x.t === 'b') return x.raw === true ? 'TRUE' : x.raw === false ? 'FALSE' : (x.v ?? '');
  if (x.raw === null || x.raw === undefined || typeof x.raw === 'object') return x.v ?? '';
  return String(x.raw);
}
function parseTsv(t: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cur = '', q = false, i = 0;
  t = t.replace(/\r\n?/g, '\n');
  while (i < t.length) {
    const ch = t[i];
    if (q) {
      if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += ch;
    } else if (ch === '"' && cur === '') q = true;
    else if (ch === '\t') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
    i++;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const tsvCell = (s: string) => /[\t\n"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
const num = (s: string | null | undefined) => { if (s == null) return NaN; const v = Number(String(s).replace(/,/g, '').trim()); return String(s).trim() === '' ? NaN : v; };

@Component({
  selector: 'm-sheet-grid',
  host: { class: 'xg' },
  template: `
  <div class="xg-bar">
    <input class="xg-addr" [value]="addrText()" (keydown.enter)="jump($any($event.target).value); $any($event.target).blur()" aria-label="Cell address (type one to go to it)" spellcheck="false">
    <span class="xg-fx" aria-hidden="true"><i>fx</i></span>
    <input #bar class="xg-formula" [value]="barText()" (focus)="barFocus()" (input)="barInput($any($event.target).value)" (keydown)="barKey($event)"
      [readOnly]="!sheet()" aria-label="Formula bar: the selected cell's formula or value" spellcheck="false">
  </div>
  <div #vp class="xg-vp" tabindex="0" role="grid" [attr.aria-label]="'Sheet ' + (sheet()?.name ?? '')" [attr.aria-rowcount]="sheet()?.rows" [attr.aria-colcount]="sheet()?.cols"
       (scroll)="onScroll()" (keydown)="onKey($event)" (mousedown)="onDown($event)" (mouseover)="onOver($event)" (dblclick)="onDbl($event)" (contextmenu)="onCtx($event)">
    @if (sheet(); as s) {
      <table class="xg-t" [style.width.px]="totalW()" [style.font-size.px]="12 * zoom()">
        <colgroup><col [style.width.px]="hdrW()">@for (w of colPx(); track $index) { <col [style.width.px]="w"> }</colgroup>
        <thead><tr [style.height.px]="hdrH()">
          <th class="xg-corner" (mousedown)="selectAll($event)" title="Select the whole sheet"></th>
          @for (w of colPx(); track $index; let c = $index) {
            <th class="xg-ch" [attr.data-ch]="c" [class.hl]="colHl(c)" [class.fz]="c < fc()" [class.wh]="hidC().has(c)" [attr.title]="hidC().has(c) ? hidTip : null" [style.left.px]="c < fc() ? hdrW() + colLeft()[c] : null">{{ letter(c) }}</th>
          }
        </tr></thead>
        <tbody>
          @for (row of view(); track row.r) {
            @if (row.r < 0) {
              <tr class="xg-sp" [style.height.px]="row.h"><td [attr.colspan]="s.cols + 1"></td></tr>
            } @else {
              <tr [style.height.px]="row.h" [class.hid]="row.h < 2" [class.fzr]="row.top !== null">
                <th class="xg-rh" [attr.data-rh]="row.r" [class.hl]="rowHl(row.r)" [class.wh]="hidR().has(row.r)" [attr.title]="hidR().has(row.r) ? hidTip : null" [style.top.px]="row.top">{{ row.r + 1 }}</th>
                @for (x of row.cells; track x.c) {
                  <td [attr.data-r]="row.r" [attr.data-c]="x.c" [attr.rowspan]="x.rs > 1 ? x.rs : null" [attr.colspan]="x.cs > 1 ? x.cs : null"
                      [class]="x.cls" [class.sel]="inSel(row.r, x.c, x.rs, x.cs)" [class.act]="isAct(row.r, x.c)" [style]="x.td" [attr.title]="x.title">
                    <div class="xv" [style]="x.div">{{ x.text }}</div>
                    @if (edit(); as e) { @if (e.src === 'cell' && e.r === row.r && e.c === x.c) {
                      <textarea #ed class="xg-ed" [value]="e.text" (input)="edInput($any($event.target).value)" (keydown)="edKey($event)" (mousedown)="$event.stopPropagation()"
                        (dblclick)="$event.stopPropagation()" aria-label="Edit cell" spellcheck="false"></textarea>
                    } }
                  </td>
                }
              </tr>
            }
          }
        </tbody>
      </table>
    }
  </div>
  @if (menu(); as m) {
    <div class="xg-menu" role="menu" [style.left.px]="m.x" [style.top.px]="m.y" (mousedown)="$event.stopPropagation()">
      <button role="menuitem" (click)="menuDo('copy')"><i class="bi bi-copy"></i> Copy <kbd>Ctrl+C</kbd></button>
      <button role="menuitem" (click)="menuDo('paste')"><i class="bi bi-clipboard"></i> Paste <kbd>Ctrl+V</kbd></button>
      <button role="menuitem" (click)="menuDo('clear')"><i class="bi bi-eraser"></i> Clear contents <kbd>Del</kbd></button>
      <hr>
      <button role="menuitem" (click)="menuDo('above')"><i class="bi bi-arrow-bar-up"></i> Insert {{ selRows() }} row{{ selRows() > 1 ? 's' : '' }} above</button>
      <button role="menuitem" (click)="menuDo('below')"><i class="bi bi-arrow-bar-down"></i> Insert {{ selRows() }} row{{ selRows() > 1 ? 's' : '' }} below</button>
      <button role="menuitem" class="danger" (click)="menuDo('delete')"><i class="bi bi-trash3"></i> Delete row{{ selRows() > 1 ? 's' : '' }} {{ selTop() + 1 }}{{ selRows() > 1 ? '–' + (selTop() + selRows()) : '' }}</button>
    </div>
  }
  <div class="xg-status" aria-live="polite">
    <span>{{ selLabel() }}</span>
    @if (stats(); as st) { <span>Count: {{ st.count }}</span>@if (st.n) { <span>Sum: {{ st.sum }}</span><span>Average: {{ st.avg }}</span> } }
  </div>
  `,
})
export class SheetGrid {
  readonly sheet = input<SheetDto | null>(null);
  /** the sheet's id (workbook key | sheet name): each sheet keeps its own pending edits, undo, selection and scroll */
  readonly sid = input('');
  readonly zoom = input(1);
  /** insert (del false) or delete (del true) rows: at = 0-based first row, count rows */
  readonly rowsRequest = output<{ at: number; count: number; del: boolean }>();
  readonly notify = output<string>();

  private readonly host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
  private readonly vp = viewChild<ElementRef<HTMLDivElement>>('vp');
  private readonly ed = viewChild<ElementRef<HTMLTextAreaElement>>('ed');
  private readonly bar = viewChild<ElementRef<HTMLInputElement>>('bar');

  // ---------------------------------------------------------------- sheet structure
  private readonly cells = computed(() => {
    const m = new Map<number, DprCell>();
    for (const x of this.sheet()?.cells ?? []) m.set(key(x.r, x.c), x);
    return m;
  });
  private readonly mergeIdx = computed(() => {
    const anchor = new Map<number, DprMerge>(), covered = new Map<number, number>();
    const s = this.sheet();
    for (const g of s?.merges ?? []) {
      const rs = Math.max(1, g.rs), cs = Math.max(1, g.cs);
      if (rs === 1 && cs === 1) continue;
      const m = { r: g.r, c: g.c, rs, cs };
      anchor.set(key(g.r, g.c), m);
      for (let r = g.r; r < g.r + rs; r++) for (let c = g.c; c < g.c + cs; c++) if (r !== g.r || c !== g.c) covered.set(key(r, c), key(g.r, g.c));
    }
    return { anchor, covered, list: [...anchor.values()] };
  });
  /** column widths in px: Excel character widths (small numbers) are turned into pixels */
  readonly colPx = computed(() => {
    const s = this.sheet(), z = this.zoom();
    if (!s) return [];
    const w = s.colWidths ?? [], chars = w.length > 0 && Math.max(...w.filter(x => x > 0), 0) <= 60;
    return Array.from({ length: s.cols }, (_, c) => {
      const v = w[c];
      const px = v == null || v < 0 ? 72 : v === 0 ? 0 : chars ? Math.round(v * 7 + 5) : v;
      return Math.round(px * z);
    });
  });
  /** row heights in px: points (Excel's 15 for a plain row) are turned into pixels */
  readonly rowPx = computed(() => {
    const s = this.sheet(), z = this.zoom();
    if (!s) return [] as number[];
    const h = s.rowHeights ?? [];
    const pos = h.filter(x => x > 0).sort((a, b) => a - b), med = pos.length ? pos[pos.length >> 1] : 20;
    const pt = med <= 16.5;
    return Array.from({ length: s.rows }, (_, r) => {
      const v = h[r];
      const px = v == null || v < 0 ? 20 : v === 0 ? 0 : pt ? v * 4 / 3 : v;
      // as in Excel: a row keeps its own height, however low (a spacer row of 0.75 pt stays a thin line)
      return v === 0 ? 0 : Math.max(2, Math.round(px * z));
    });
  });
  /** rows / columns hidden in the Excel file (shown at full size here; only their header is marked) */
  readonly hidR = computed(() => new Set(this.sheet()?.hiddenRows ?? []));
  readonly hidC = computed(() => new Set(this.sheet()?.hiddenCols ?? []));
  readonly hidTip = 'Hidden in the Excel file (shown here)';
  readonly colLeft = computed(() => { const p = this.colPx(), a = [0]; for (const w of p) a.push(a[a.length - 1] + w); return a; });
  private readonly rowTop = computed(() => { const p = this.rowPx(), a = new Float64Array(p.length + 1); for (let i = 0; i < p.length; i++) a[i + 1] = a[i] + p[i]; return a; });
  readonly hdrH = computed(() => Math.round(22 * this.zoom()));
  readonly hdrW = computed(() => Math.round((14 + 8 * String(this.sheet()?.rows ?? 100).length) * Math.max(0.85, this.zoom())));
  readonly totalW = computed(() => this.hdrW() + (this.colLeft().at(-1) ?? 0));
  readonly fr = computed(() => Math.min(this.sheet()?.frozenRows ?? 0, this.sheet()?.rows ?? 0, 30));
  readonly fc = computed(() => Math.min(this.sheet()?.frozenCols ?? 0, this.sheet()?.cols ?? 0, 15));
  private readonly styleCss = computed(() => { const s = this.sheet(), def = s?.fontSize || 11; return (s?.styles ?? []).map(st => this.css(st, def)); });

  // ---------------------------------------------------------------- state
  private readonly pend = signal(new Map<number, PendingEdit>());
  readonly pendingCount = computed(() => this.pend().size);
  /** the other sheets' state, kept while another sheet is open */
  private readonly store = new Map<string, { pend: Map<number, PendingEdit>; undo: Change[][]; redo: Change[][]; act: Pos; anc: Pos; top: number; left: number }>();
  private readonly stashCounts = signal<Record<string, number>>({});
  private readonly cur = signal<string | null>(null);
  /** unsaved edits per sheet id (for the dots on the tabs and Save) */
  readonly pendBySid = computed(() => { const o = { ...this.stashCounts() }, c = this.cur(); if (c) o[c] = this.pend().size; return o; });
  readonly totalPending = computed(() => Object.values(this.pendBySid()).reduce((a, b) => a + b, 0));
  readonly act = signal<Pos>({ r: 0, c: 0 });
  readonly anc = signal<Pos>({ r: 0, c: 0 });
  readonly edit = signal<Edit | null>(null);
  readonly menu = signal<{ x: number; y: number } | null>(null);
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);
  private readonly scrollTop = signal(0);
  private readonly vpH = signal(600);
  private dragging = false;

  /** the selected range (inclusive) */
  readonly sel = computed(() => {
    const a = this.act(), b = this.anc();
    let r0 = Math.min(a.r, b.r), r1 = Math.max(a.r, b.r), c0 = Math.min(a.c, b.c), c1 = Math.max(a.c, b.c);
    // a range takes in every merged block it touches
    const ms = this.mergeIdx().list;
    for (let grew = true, n = 0; grew && n < 10; n++) {
      grew = false;
      for (const m of ms) {
        if (m.r > r1 || m.r + m.rs - 1 < r0 || m.c > c1 || m.c + m.cs - 1 < c0) continue;
        if (m.r < r0) { r0 = m.r; grew = true; } if (m.c < c0) { c0 = m.c; grew = true; }
        if (m.r + m.rs - 1 > r1) { r1 = m.r + m.rs - 1; grew = true; } if (m.c + m.cs - 1 > c1) { c1 = m.c + m.cs - 1; grew = true; }
      }
    }
    return { r0, r1, c0, c1 };
  });
  readonly selTop = computed(() => this.sel().r0);
  readonly selRows = computed(() => this.sel().r1 - this.sel().r0 + 1);
  readonly addrText = computed(() => {
    const s = this.sel(), a = this.act();
    return (s.r0 === s.r1 && s.c0 === s.c1) || this.isOneMerge() ? addr(a.r, a.c) : `${addr(s.r0, s.c0)}:${addr(s.r1, s.c1)}`;
  });
  readonly selLabel = computed(() => {
    const s = this.sel(), n = (s.r1 - s.r0 + 1) * (s.c1 - s.c0 + 1);
    return n > 1 ? `${s.r1 - s.r0 + 1} R × ${s.c1 - s.c0 + 1} C` : addr(this.act().r, this.act().c);
  });
  /** count / sum / average of the numbers in the selection (as Excel's status bar) */
  readonly stats = computed(() => {
    const s = this.sel(); if (s.r0 === s.r1 && s.c0 === s.c1) return null;
    if ((s.r1 - s.r0 + 1) * (s.c1 - s.c0 + 1) > 60000) return null;
    let count = 0, n = 0, sum = 0;
    for (let r = s.r0; r <= s.r1; r++) for (let c = s.c0; c <= s.c1; c++) {
      const t = this.textAt(r, c); if (t === '') continue;
      count++; const v = num(t); if (!isNaN(v)) { n++; sum += v; }
    }
    const f = (x: number) => x.toLocaleString('en-IN', { maximumFractionDigits: 3 });
    return { count, n, sum: f(sum), avg: n ? f(sum / n) : '' };
  });
  /** what the formula bar shows: the edit under way, else the selected cell's formula or value */
  readonly barText = computed(() => {
    const e = this.edit(); if (e) return e.text;
    const a = this.act(); return this.editTextAt(a.r, a.c);
  });

  /** the rendered rows: the frozen rows, a spacer, the visible window (plus buffer), a spacer */
  readonly win = computed(() => {
    const s = this.sheet(); if (!s) return { r0: 0, r1: -1 };
    const top = this.rowTop(), fr = this.fr(), st = this.scrollTop(), h = this.vpH();
    const at = (y: number) => { let lo = fr, hi = s.rows - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (top[m] <= y) lo = m; else hi = m - 1; } return lo; };
    let r0 = Math.max(fr, Math.floor((at(st) - BUFFER) / BUCKET) * BUCKET);
    const r1 = Math.min(s.rows - 1, Math.ceil((at(st + h) + BUFFER) / BUCKET) * BUCKET);
    // a merged block that starts above the window and reaches into it: start the window at its first row
    for (const m of this.mergeIdx().list) if (m.r >= fr && m.r < r0 && m.r + m.rs - 1 >= r0) r0 = m.r;
    return { r0: Math.max(fr, r0), r1 };
  }, { equal: (a, b) => a.r0 === b.r0 && a.r1 === b.r1 });

  readonly view = computed<RowView[]>(() => {
    const s = this.sheet(); if (!s) return [];
    const { r0, r1 } = this.win(), fr = this.fr(), top = this.rowTop(), rp = this.rowPx(), hh = this.hdrH();
    const out: RowView[] = [];
    for (let r = 0; r < fr; r++) out.push({ r, h: rp[r], top: hh + top[r], cells: this.rowCells(r, 0, fr - 1) });
    if (r0 > fr) out.push({ r: -1, h: top[r0] - top[fr], top: null, cells: [] });
    for (let r = r0; r <= r1; r++) out.push({ r, h: rp[r], top: null, cells: this.rowCells(r, r0, r1) });
    const rest = top[s.rows] - top[Math.max(r1 + 1, fr)];
    if (r1 + 1 < s.rows && rest > 0) out.push({ r: -2, h: rest, top: null, cells: [] });
    return out;
  });

  constructor() {
    // a new sheet: pending edits of another sheet go; the same sheet read again (after a save or a reload) keeps the edits still different
    effect(() => {
      const s = this.sheet(), sid = this.sid() || s?.name || '';
      untracked(() => {
        if (!s) return;
        const prev = this.cur(), v = this.vp()?.nativeElement;
        if (sid !== prev) {
          this.edit.set(null);   // the page commits an edit under way before it switches
          // keep the sheet left (its edits, undo, selection, scroll) and take up the one opened
          if (prev) {
            this.store.set(prev, { pend: this.pend(), undo: this.undoStack, redo: this.redoStack, act: this.act(), anc: this.anc(), top: v?.scrollTop ?? 0, left: v?.scrollLeft ?? 0 });
            this.stashCounts.update(o => ({ ...o, [prev]: this.pend().size }));
          }
          const st = this.store.get(sid);
          this.stashCounts.update(o => { const n = { ...o }; delete n[sid]; return n; });
          this.cur.set(sid);
          this.pend.set(st?.pend ?? new Map()); this.undoStack = st?.undo ?? []; this.redoStack = st?.redo ?? []; this.syncUndo();
          this.act.set(st?.act ?? { r: 0, c: 0 }); this.anc.set(st?.anc ?? { r: 0, c: 0 }); this.edit.set(null);
          const top = st?.top ?? 0, left = st?.left ?? 0;
          this.scrollTop.set(top);
          if (v) { v.scrollTop = top; v.scrollLeft = left; setTimeout(() => { v.scrollTop = top; v.scrollLeft = left; this.scrollTop.set(v.scrollTop); }); }
        }
        // the same sheet read again (after a save or a reload) keeps the edits that still differ
        const m = new Map<number, PendingEdit>();
        for (const [k, p] of this.pend()) if (p.r < s.rows && p.c < s.cols && p.value !== editText(this.cells().get(k))) m.set(k, p);
        if (m.size !== this.pend().size) this.pend.set(m);
        const a = this.act(); if (a.r >= s.rows || a.c >= s.cols) { this.act.set({ r: 0, c: 0 }); this.anc.set({ r: 0, c: 0 }); }
      });
    });
    // focus the in-cell editor when it opens
    effect(() => {
      const e = this.ed()?.nativeElement, ed = untracked(() => this.edit());
      if (e && ed?.src === 'cell' && document.activeElement !== e) { e.focus(); const n = e.value.length; e.setSelectionRange(n, n); }
    });
    const destroy = inject(DestroyRef);
    const up = () => (this.dragging = false);
    const closeMenu = (e: MouseEvent) => { if (this.menu() && !(e.target as Element)?.closest?.('.xg-menu')) this.menu.set(null); };
    const onCopy = (e: ClipboardEvent) => this.onClip(e, 'copy');
    const onCut = (e: ClipboardEvent) => this.onClip(e, 'cut');
    const onPaste = (e: ClipboardEvent) => this.onClip(e, 'paste');
    window.addEventListener('mouseup', up);
    document.addEventListener('mousedown', closeMenu, true);
    document.addEventListener('copy', onCopy); document.addEventListener('cut', onCut); document.addEventListener('paste', onPaste);
    let ro: ResizeObserver | null = null;
    afterNextRender(() => {
      const v = this.vp()?.nativeElement; if (!v) return;
      this.vpH.set(v.clientHeight);
      ro = new ResizeObserver(() => this.vpH.set(v.clientHeight)); ro.observe(v);
    });
    destroy.onDestroy(() => {
      window.removeEventListener('mouseup', up); document.removeEventListener('mousedown', closeMenu, true);
      document.removeEventListener('copy', onCopy); document.removeEventListener('cut', onCut); document.removeEventListener('paste', onPaste);
      ro?.disconnect();
    });
  }

  // ---------------------------------------------------------------- public (used by the page)
  pendingEdits(): PendingEdit[] { return [...this.pend().values()].sort((a, b) => a.r - b.r || a.c - b.c); }
  clearPending(): void { this.pend.set(new Map()); this.undoStack = []; this.redoStack = []; this.syncUndo(); this.edit.set(null); }
  /** the unsaved edits of a sheet (open or not) */
  pendingFor(sid: string): PendingEdit[] {
    const m = sid === this.cur() ? this.pend() : this.store.get(sid)?.pend;
    return [...(m?.values() ?? [])].sort((a, b) => a.r - b.r || a.c - b.c);
  }
  clearPendingFor(sid: string): void {
    if (sid === this.cur()) { this.clearPending(); return; }
    const st = this.store.get(sid); if (st) { st.pend = new Map(); st.undo = []; st.redo = []; }
    this.stashCounts.update(o => { const n = { ...o }; delete n[sid]; return n; });
  }
  clearAll(): void { for (const k of [...this.store.keys()]) this.clearPendingFor(k); this.clearPending(); }
  focus(): void { this.vp()?.nativeElement.focus({ preventScroll: true }); }
  /** commits the edit under way (before a save) */
  commitEdit(): void { if (this.edit()) this.commit(0, 0); }
  goTo(r: number, c: number): void { const s = this.sheet(); if (!s) return; r = clamp(r, 0, s.rows - 1); c = clamp(c, 0, s.cols - 1); const p = this.anchorOf(r, c); this.act.set(p); this.anc.set(p); this.reveal(p); this.focus(); }
  undo(): void { const b = this.undoStack.pop(); if (!b) return; this.apply(b.map(x => ({ ...x, next: x.prev })), false); this.redoStack.push(b); this.syncUndo(); this.reveal(b[0]); }
  redo(): void { const b = this.redoStack.pop(); if (!b) return; this.apply(b, false); this.undoStack.push(b); this.syncUndo(); this.reveal(b[0]); }
  /** finds the next cell holding `q` after the selected one; returns the number of matches */
  find(q: string, back = false): number {
    const s = this.sheet(); q = q.trim().toLowerCase(); if (!s || !q) return 0;
    const hits: Pos[] = [], seen = new Set<number>();
    for (const x of s.cells) if ((x.v ?? '').toLowerCase().includes(q) && !this.pend().has(key(x.r, x.c))) { hits.push({ r: x.r, c: x.c }); seen.add(key(x.r, x.c)); }
    for (const p of this.pend().values()) if (p.value.toLowerCase().includes(q)) hits.push({ r: p.r, c: p.c });
    if (!hits.length) return 0;
    hits.sort((a, b) => a.r - b.r || a.c - b.c);
    const a = this.act(), cur = a.r * K + a.c;
    const next = back ? [...hits].reverse().find(h => h.r * K + h.c < cur) ?? hits[hits.length - 1] : hits.find(h => h.r * K + h.c > cur) ?? hits[0];
    this.act.set(next); this.anc.set(next); this.reveal(next);
    return hits.length;
  }

  // ---------------------------------------------------------------- cells
  letter(c: number) { return colName(c); }
  private textAt(r: number, c: number): string {
    const p = this.pend().get(key(r, c)); if (p) return p.value;
    return this.cells().get(key(r, c))?.v ?? '';
  }
  private editTextAt(r: number, c: number): string {
    const p = this.pend().get(key(r, c)); if (p) return p.value;
    return editText(this.cells().get(key(r, c)));
  }
  private isOneMerge(): boolean {
    const s = this.sel(), m = this.mergeIdx().anchor.get(key(s.r0, s.c0));
    return !!m && m.rs === s.r1 - s.r0 + 1 && m.cs === s.c1 - s.c0 + 1;
  }
  private anchorOf(r: number, c: number): Pos {
    const k = this.mergeIdx().covered.get(key(r, c));
    return k === undefined ? { r, c } : { r: Math.floor(k / K), c: k % K };
  }
  /** def: the workbook's default font size (pt); a style carries fs only when it differs. 11 pt is the grid's 12 px. */
  private css(st: DprStyle, def = 11): { td: string; div: string; al: string | null } {
    let td = '', div = '';
    const bg = color(st.bg), fg = color(st.fg);
    if (bg) td += `background:${bg};`;
    if (fg) div += `color:${fg};`;
    if (st.b) div += 'font-weight:700;';
    if (st.i) div += 'font-style:italic;';
    const fs = st.fs || def;
    if (fs !== 11) div += `font-size:${(fs / 11).toFixed(3)}em;`;
    if (st.al) div += `text-align:${st.al};justify-content:${st.al === 'left' ? 'flex-start' : st.al === 'right' ? 'flex-end' : 'center'};`;
    div += `align-items:${st.va === 'top' ? 'flex-start' : st.va === 'middle' ? 'center' : 'flex-end'};`;
    if (st.wrap) div += 'white-space:pre-wrap;overflow-wrap:anywhere;';
    td += borderShadow(st.bd);
    return { td, div, al: st.al ?? null };
  }
  private rowCells(r: number, wr0: number, wr1: number): CellView[] {
    const s = this.sheet()!, mi = this.mergeIdx(), cells = this.cells(), pend = this.pend(), css = this.styleCss();
    const cp = this.colPx(), rp = this.rowPx(), cl = this.colLeft(), fc = this.fc(), fr = this.fr(), hw = this.hdrW(), hh = this.hdrH(), top = this.rowTop();
    const out: CellView[] = [];
    for (let c = 0; c < s.cols; c++) {
      const k = key(r, c);
      if (mi.covered.has(k)) {
        // the block's first row is outside what is rendered (above the window): this row carries the block from here on
        const a = mi.covered.get(k)!, ar = Math.floor(a / K), ac = a % K;
        if (!(ar < wr0 && r === wr0 && ac === c)) continue;
      }
      let m = mi.anchor.get(k) ?? null;
      const cov = mi.covered.get(k);
      if (cov !== undefined) m = mi.anchor.get(cov)!;
      const rs = m ? Math.min(m.r + m.rs - 1, r < fr ? fr - 1 : wr1) - r + 1 : 1;
      const cs = m ? m.c + m.cs - c : 1;
      const x = cells.get(cov ?? k), p = pend.get(cov ?? k);
      const st = x?.s != null ? css[x.s] : undefined;
      let h = 0; for (let i = r; i < r + rs; i++) h += rp[i] ?? 0;
      let w = 0; for (let i = c; i < c + cs; i++) w += cp[i] ?? 0;
      const text = p ? p.value : (x?.v ?? '');
      const isNum = p ? !isNaN(num(p.value)) : x?.t === 'n';
      let cls = 'xc';
      if (p) cls += ' pend';
      if (x?.f && !p) cls += ' fx';
      if (x?.t === 'e' && !p) cls += ' err';
      if (c < fc) cls += ' fzc';
      if (r < fr) cls += ' fzr';
      if (cp[c] === 0) cls += ' hidc';
      let td = st?.td ?? '';
      if (c < fc) td += `left:${hw + cl[c]}px;`;
      if (r < fr) td += `top:${hh + top[r]}px;`;
      let div = `height:${Math.max(0, h - 1)}px;` + (st?.div ?? 'align-items:flex-end;');
      if (!st?.al && isNum) div += 'justify-content:flex-end;text-align:right;';
      // text runs on over empty cells to its right (as in Excel)
      const wraps = st?.div.includes('pre-wrap');
      if (text && !wraps && !isNum && (!st?.al || st.al === 'left') && cs === 1) {
        let free = 0;
        for (let n = c + 1; n < s.cols && free < 2000; n++) {
          const nk = key(r, n);
          if (mi.covered.has(nk) || mi.anchor.has(nk) || pend.has(nk) || (cells.get(nk)?.v ?? '') !== '') break;
          free += cp[n];
        }
        if (free > 0) { cls += ' ov'; div += `width:${w + free - 4}px;`; }
      }
      const title = x?.f && !p ? `=${x.f}` : (text.length > 40 ? text : null);
      out.push({ c, rs, cs, text, cls, td, div, title });
    }
    return out;
  }

  // ---------------------------------------------------------------- selection display
  inSel(r: number, c: number, rs: number, cs: number): boolean {
    const s = this.sel(); if (s.r0 === s.r1 && s.c0 === s.c1 || this.isOneMerge()) return false;
    return r + rs - 1 >= s.r0 && r <= s.r1 && c + cs - 1 >= s.c0 && c <= s.c1;
  }
  isAct(r: number, c: number): boolean { const a = this.act(); return a.r === r && a.c === c; }
  colHl(c: number) { const s = this.sel(); return c >= s.c0 && c <= s.c1; }
  rowHl(r: number) { const s = this.sel(); return r >= s.r0 && r <= s.r1; }

  // ---------------------------------------------------------------- scrolling
  onScroll(): void { const v = this.vp()!.nativeElement; this.scrollTop.set(v.scrollTop); if (this.menu()) this.menu.set(null); }
  private reveal(p: Pos): void {
    const v = this.vp()?.nativeElement; if (!v) return;
    const top = this.rowTop(), cl = this.colLeft(), fr = this.fr(), fc = this.fc(), hh = this.hdrH(), hw = this.hdrW();
    if (p.r >= fr) {
      const y0 = top[p.r] - top[fr], y1 = top[p.r + 1] - top[fr], vis = v.clientHeight - hh - top[fr];
      if (y0 < v.scrollTop) v.scrollTop = y0; else if (y1 > v.scrollTop + vis) v.scrollTop = y1 - vis;
    }
    if (p.c >= fc) {
      const x0 = cl[p.c] - cl[fc], x1 = cl[p.c + 1] - cl[fc], vis = v.clientWidth - hw - cl[fc];
      if (x0 < v.scrollLeft) v.scrollLeft = x0; else if (x1 > v.scrollLeft + vis) v.scrollLeft = Math.min(x0, x1 - vis);
    }
    this.scrollTop.set(v.scrollTop);
  }

  // ---------------------------------------------------------------- mouse
  private posOf(e: Event): Pos | null {
    const td = (e.target as Element).closest?.('td[data-r]') as HTMLElement | null;
    return td ? { r: +td.dataset['r']!, c: +td.dataset['c']! } : null;
  }
  onDown(e: MouseEvent): void {
    const t = e.target as Element, s = this.sheet(); if (!s) return;
    if (t.closest('.xg-ed')) return;
    const ch = t.closest('[data-ch]') as HTMLElement | null, rh = t.closest('[data-rh]') as HTMLElement | null;
    if (e.button === 2) {
      // right click inside the selection keeps it (to act on it); elsewhere it selects the cell / row
      const p = this.posOf(e) ?? (rh ? { r: +rh.dataset['rh']!, c: 0 } : null);
      if (p) { const sl = this.sel(); if (p.r < sl.r0 || p.r > sl.r1 || (!rh && (p.c < sl.c0 || p.c > sl.c1))) this.pick(rh ? { r: p.r, c: s.cols - 1 } : p, rh ? { r: p.r, c: 0 } : null); }
      return;
    }
    if (this.edit()) this.commit(0, 0);
    if (ch) { const c = +ch.dataset['ch']!; e.preventDefault(); if (e.shiftKey) this.anc.set({ r: 0, c: this.anc().c }), this.act.set({ r: s.rows - 1, c }); else { this.anc.set({ r: 0, c }); this.act.set({ r: s.rows - 1, c }); } this.dragging = false; this.focus(); return; }
    if (rh) { const r = +rh.dataset['rh']!; e.preventDefault(); if (e.shiftKey) this.act.set({ r, c: s.cols - 1 }); else { this.anc.set({ r, c: 0 }); this.act.set({ r, c: s.cols - 1 }); } this.focus(); return; }
    const p = this.posOf(e); if (!p) return;
    e.preventDefault();
    if (e.shiftKey) this.act.set(p); else this.pick(p);
    this.dragging = true; this.focus();
  }
  private pick(p: Pos, anc: Pos | null = null): void { p = this.anchorOf(p.r, p.c); this.act.set(p); this.anc.set(anc ?? p); }
  onOver(e: MouseEvent): void { if (!this.dragging || !(e.buttons & 1)) { this.dragging = false; return; } const p = this.posOf(e); if (p) this.act.set(p); }
  onDbl(e: MouseEvent): void { const p = this.posOf(e); if (!p) return; this.pick(p); this.startEdit('edit', null); }
  onCtx(e: MouseEvent): void {
    if ((e.target as Element).closest('.xg-ed')) return;
    e.preventDefault();
    this.menu.set({ x: Math.min(e.clientX, window.innerWidth - 250), y: Math.min(e.clientY, window.innerHeight - 260) });
  }
  async menuDo(a: 'copy' | 'paste' | 'clear' | 'above' | 'below' | 'delete'): Promise<void> {
    this.menu.set(null);
    const s = this.sel();
    if (a === 'copy') { try { await navigator.clipboard.writeText(this.selTsv()); this.notify.emit('Copied'); } catch { this.notify.emit('Use Ctrl+C to copy'); } }
    else if (a === 'paste') { try { this.pasteText(await navigator.clipboard.readText()); } catch { this.notify.emit('The browser blocked reading the clipboard: use Ctrl+V'); } }
    else if (a === 'clear') this.clearSel();
    else if (a === 'above') this.rowsRequest.emit({ at: s.r0, count: s.r1 - s.r0 + 1, del: false });
    else if (a === 'below') this.rowsRequest.emit({ at: s.r1 + 1, count: s.r1 - s.r0 + 1, del: false });
    else this.rowsRequest.emit({ at: s.r0, count: s.r1 - s.r0 + 1, del: true });
    this.focus();
  }
  selectAll(e?: Event): void { e?.preventDefault(); const s = this.sheet(); if (!s) return; this.anc.set({ r: 0, c: 0 }); this.act.set({ r: s.rows - 1, c: s.cols - 1 }); this.focus(); }
  jump(a: string): void { const p = parseAddr(a); if (p) this.goTo(p.r, p.c); else this.notify.emit('Type a cell address such as B12'); }

  // ---------------------------------------------------------------- keyboard
  onKey(e: KeyboardEvent): void {
    const s = this.sheet(); if (!s) return;
    const ctrl = e.ctrlKey || e.metaKey, k = e.key;
    const ed = this.edit();
    if (ed) {
      // keys typed before the in-cell editor took the focus go to the edit under way
      if (ed.src !== 'cell' || e.target !== this.vp()?.nativeElement) return;
      if (k.length === 1 && !ctrl && !e.altKey) { e.preventDefault(); this.edInput(ed.text + k); }
      else if (['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) this.edKey(e);
      else if (k === 'Backspace') { e.preventDefault(); this.edInput(ed.text.slice(0, -1)); }
      return;
    }
    if (ctrl && (k === 'z' || k === 'Z') && !e.shiftKey) { e.preventDefault(); this.undo(); return; }
    if (ctrl && (k === 'y' || k === 'Y' || ((k === 'z' || k === 'Z') && e.shiftKey))) { e.preventDefault(); this.redo(); return; }
    if (ctrl && (k === 'a' || k === 'A')) { e.preventDefault(); this.selectAll(); return; }
    if (ctrl && (k === 'c' || k === 'v' || k === 'x' || k === 'C' || k === 'V' || k === 'X')) return;   // copy / paste events
    const rowsPerPage = Math.max(1, Math.floor((this.vpH() - this.hdrH()) / 21));
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageUp: [-rowsPerPage, 0], PageDown: [rowsPerPage, 0] };
    if (moves[k]) { e.preventDefault(); this.move(moves[k][0], moves[k][1], e.shiftKey, ctrl && k.startsWith('Arrow')); return; }
    if (k === 'Tab') { e.preventDefault(); this.step(0, e.shiftKey ? -1 : 1); return; }
    if (k === 'Enter') { e.preventDefault(); this.step(e.shiftKey ? -1 : 1, 0); return; }
    if (k === 'Home') { e.preventDefault(); this.setPos(ctrl ? { r: 0, c: 0 } : { r: this.act().r, c: 0 }, e.shiftKey); return; }
    if (k === 'End') { e.preventDefault(); this.setPos(ctrl ? this.lastUsed() : { r: this.act().r, c: this.lastInRow(this.act().r) }, e.shiftKey); return; }
    if (k === 'F2') { e.preventDefault(); this.startEdit('edit', null); return; }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); this.clearSel(); return; }
    if (k === 'Escape') { this.anc.set(this.act()); return; }
    if (k.length === 1 && !ctrl && !e.altKey) { e.preventDefault(); this.startEdit('enter', k); }
  }
  private setPos(p: Pos, extend: boolean): void { const q = this.anchorOf(p.r, p.c); this.act.set(q); if (!extend) this.anc.set(q); this.reveal(q); }
  private lastUsed(): Pos { let r = 0, c = 0; for (const x of this.sheet()!.cells) if ((x.v ?? '') !== '') { r = Math.max(r, x.r); c = Math.max(c, x.c); } return { r, c }; }
  private lastInRow(r: number): number { let c = 0; for (const x of this.sheet()!.cells) if (x.r === r && (x.v ?? '') !== '') c = Math.max(c, x.c); return c; }
  private move(dr: number, dc: number, extend: boolean, jump: boolean): void {
    const s = this.sheet()!, a = this.act(), m = this.mergeIdx().anchor.get(key(a.r, a.c));
    let r = a.r, c = a.c;
    if (jump) {
      // Ctrl+arrow: to the edge of the block of filled cells (as in Excel)
      const filled = (rr: number, cc: number) => this.textAt(rr, cc) !== '';
      const inb = (rr: number, cc: number) => rr >= 0 && rr < s.rows && cc >= 0 && cc < s.cols;
      const sr = Math.sign(dr), sc = Math.sign(dc);
      if (inb(r + sr, c + sc) && filled(r, c) && filled(r + sr, c + sc)) { while (inb(r + sr, c + sc) && filled(r + sr, c + sc)) { r += sr; c += sc; } }
      else { r += sr; c += sc; while (inb(r, c) && !filled(r, c) && inb(r + sr, c + sc)) { r += sr; c += sc; } }
    } else {
      r += dr > 0 && m && !extend ? m.rs - 1 + dr : dr;
      c += dc > 0 && m && !extend ? m.cs : dc;
    }
    this.setPos({ r: clamp(r, 0, s.rows - 1), c: clamp(c, 0, s.cols - 1) }, extend);
  }
  /** Enter / Tab: moves inside a selected range, else one cell */
  private step(dr: number, dc: number): void {
    const s = this.sel(), a = this.act(), sheet = this.sheet()!;
    if ((s.r0 !== s.r1 || s.c0 !== s.c1) && !this.isOneMerge()) {
      let r = a.r, c = a.c;
      if (dc) { c += dc; if (c > s.c1) { c = s.c0; r++; } if (c < s.c0) { c = s.c1; r--; } if (r > s.r1) r = s.r0; if (r < s.r0) r = s.r1; }
      else { r += dr; if (r > s.r1) { r = s.r0; c++; } if (r < s.r0) { r = s.r1; c--; } if (c > s.c1) c = s.c0; if (c < s.c0) c = s.c1; }
      this.act.set({ r, c }); this.reveal({ r, c }); return;
    }
    const m = this.mergeIdx().anchor.get(key(a.r, a.c));
    const r = clamp(a.r + (dr > 0 && m ? m.rs : dr), 0, sheet.rows - 1), c = clamp(a.c + (dc > 0 && m ? m.cs : dc), 0, sheet.cols - 1);
    this.setPos({ r, c }, false);
  }

  // ---------------------------------------------------------------- editing
  private startEdit(mode: 'enter' | 'edit', first: string | null, src: 'cell' | 'bar' = 'cell'): void {
    const a = this.anchorOf(this.act().r, this.act().c);
    this.act.set(a); this.anc.set(a); this.reveal(a);
    this.edit.set({ r: a.r, c: a.c, text: first ?? this.editTextAt(a.r, a.c), mode, src });
  }
  edInput(v: string): void { const e = this.edit(); if (e) this.edit.set({ ...e, text: v }); }
  edKey(e: KeyboardEvent): void {
    const ed = this.edit(); if (!ed) return;
    e.stopPropagation();
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); this.edit.set(null); this.focus(); return; }
    if (k === 'Enter' && !e.altKey) { e.preventDefault(); this.commit(e.shiftKey ? -1 : 1, 0); return; }
    if (k === 'Enter' && e.altKey) { e.preventDefault(); const t = e.target as HTMLTextAreaElement, i = t.selectionStart; this.edInput(t.value.slice(0, i) + '\n' + t.value.slice(t.selectionEnd)); setTimeout(() => t.setSelectionRange(i + 1, i + 1)); return; }
    if (k === 'Tab') { e.preventDefault(); this.commit(0, e.shiftKey ? -1 : 1); return; }
    if (ed.mode === 'enter' && k.startsWith('Arrow')) {
      e.preventDefault();
      const d: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      this.commit(0, 0); this.move(d[k][0], d[k][1], false, false); return;
    }
    if ((e.ctrlKey || e.metaKey) && (k === 's' || k === 'S')) { e.preventDefault(); this.commit(0, 0); this.host.dispatchEvent(new CustomEvent('xg-save', { bubbles: true })); }
  }
  barFocus(): void { if (!this.sheet()) return; const e = this.edit(); if (!e) this.startEdit('edit', null, 'bar'); else if (e.src !== 'bar') this.edit.set({ ...e, src: 'bar' }); }
  barInput(v: string): void { const e = this.edit(); if (e) this.edit.set({ ...e, text: v }); else { this.startEdit('edit', v, 'bar'); } }
  barKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') { e.preventDefault(); this.edit.set(null); (e.target as HTMLInputElement).blur(); this.focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); this.commit(1, 0); (e.target as HTMLInputElement).blur(); }
    else if (e.key === 'Tab') { e.preventDefault(); this.commit(0, e.shiftKey ? -1 : 1); (e.target as HTMLInputElement).blur(); }
    else if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); this.commit(0, 0); this.host.dispatchEvent(new CustomEvent('xg-save', { bubbles: true })); }
  }
  /** writes the edit under way into the pending edits, then moves (dr, dc) */
  private commit(dr: number, dc: number): void {
    const e = this.edit(); if (!e) return;
    this.edit.set(null);
    this.setCells([{ r: e.r, c: e.c, value: e.text }]);
    if (dr || dc) this.step(dr, dc);
    this.focus();
  }
  private clearSel(): void {
    const s = this.sel(), list: PendingEdit[] = [];
    for (let r = s.r0; r <= s.r1; r++) for (let c = s.c0; c <= s.c1; c++) {
      if (this.mergeIdx().covered.has(key(r, c))) continue;
      if (this.editTextAt(r, c) !== '') list.push({ r, c, value: '' });
    }
    if (list.length) this.setCells(list);
  }
  /** records edits (one undo step); an edit back to the cell's saved text is no longer pending */
  private setCells(list: PendingEdit[]): void {
    const pend = this.pend(), b: Change[] = [];
    for (const x of list) {
      const k = key(x.r, x.c), prev = pend.get(k)?.value;
      const next = x.value === editText(this.cells().get(k)) ? undefined : x.value;
      if (prev !== next) b.push({ k, r: x.r, c: x.c, prev, next });
    }
    if (!b.length) return;
    this.apply(b, true);
  }
  private apply(b: Change[], record: boolean): void {
    const m = new Map(this.pend());
    for (const x of b) if (x.next === undefined) m.delete(x.k); else m.set(x.k, { r: x.r, c: x.c, value: x.next });
    this.pend.set(m);
    if (record) { this.undoStack.push(b); if (this.undoStack.length > 200) this.undoStack.shift(); this.redoStack.length = 0; this.syncUndo(); }
  }
  private syncUndo(): void { this.canUndo.set(this.undoStack.length > 0); this.canRedo.set(this.redoStack.length > 0); }

  // ---------------------------------------------------------------- clipboard
  private selTsv(): string {
    const s = this.sel(), lines: string[] = [];
    for (let r = s.r0; r <= s.r1; r++) { const l: string[] = []; for (let c = s.c0; c <= s.c1; c++) l.push(tsvCell(this.textAt(r, c))); lines.push(l.join('\t')); }
    return lines.join('\n');
  }
  private onClip(e: ClipboardEvent, kind: 'copy' | 'cut' | 'paste'): void {
    const v = this.vp()?.nativeElement;
    if (!v || !this.sheet() || this.edit() || document.activeElement !== v) return;
    e.preventDefault();
    if (kind === 'paste') { this.pasteText(e.clipboardData?.getData('text/plain') ?? ''); return; }
    e.clipboardData?.setData('text/plain', this.selTsv());
    if (kind === 'cut') this.clearSel();
  }
  private pasteText(t: string): void {
    const s = this.sheet(); if (!s || !t) return;
    let rows = parseTsv(t);
    while (rows.length > 1 && rows[rows.length - 1].every(x => x === '')) rows.pop();
    if (!rows.length) return;
    const sel = this.sel(), list: PendingEdit[] = [];
    if (rows.length === 1 && rows[0].length === 1 && (sel.r0 !== sel.r1 || sel.c0 !== sel.c1)) {
      // one value into a range: every cell takes it
      for (let r = sel.r0; r <= sel.r1; r++) for (let c = sel.c0; c <= sel.c1; c++) if (!this.mergeIdx().covered.has(key(r, c))) list.push({ r, c, value: rows[0][0] });
    } else {
      let cut = false;
      rows.forEach((line, i) => line.forEach((v, j) => {
        const r = sel.r0 + i, c = sel.c0 + j;
        if (r >= s.rows || c >= s.cols) { cut = true; return; }
        if (!this.mergeIdx().covered.has(key(r, c))) list.push({ r, c, value: v });
      }));
      const r1 = Math.min(s.rows - 1, sel.r0 + rows.length - 1), c1 = Math.min(s.cols - 1, sel.c0 + Math.max(...rows.map(x => x.length)) - 1);
      this.anc.set({ r: sel.r0, c: sel.c0 }); this.act.set({ r: r1, c: c1 });
      if (cut) this.notify.emit('Part of the pasted block fell outside the sheet and was left out (insert rows first).');
    }
    this.setCells(list);
  }
}

function clamp(v: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, v)); }

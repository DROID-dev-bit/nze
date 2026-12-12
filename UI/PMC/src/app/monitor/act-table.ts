import { Component, inject, input, output, computed, signal, ElementRef, DestroyRef, afterNextRender } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Auth, MonitorApi, NodeRow, errorText } from './api';
import { ItemEditor } from './item-editor';
import { PeriodFig, PeriodState, PeriodSwitch, RagBadge, figNonZero, figText, fmt, heat, heatDark, periodFig, qtyCols, scheduleText } from './ui';

/** units as the home page's progress table writes them */
const UNIT: Record<string, string> = { 'Rs Cr': '₹ Cr', m: 'Mtr', km: 'Km', sqm: 'Sqm', month: 'Months', nos: 'Acres', cum: 'Cum' };

/**
 * The activity table of the whole site, drawn exactly as the home page's PROGRESS table:
 * # · Activities · Unit · Total Qty. · Completed Qty. · Progress (Completed bar · Target · Achieved) · Status.
 * One blue for progress, one light blue for every row; phones get one card per activity.
 */
@Component({
  selector: 'm-act-table',
  imports: [RouterLink, FormsModule, NgTemplateOutlet, RagBadge, PeriodSwitch],
  template: `
    <section class="plist act" [class.idx]="numbering() === 'index'" [class.wbal]="showBal()" [class.wup]="hasUp()" [attr.aria-label]="heading()">
      @if (!bare()) {
      <header class="plist-h">
        <h2>{{ title() }}</h2>
        @if (hint()) { <p class="plist-hint">{{ hint() }}</p> }
        @if (withPeriod()) { <m-period [rows]="rows()" [asOf]="asOf()" /> }
      </header>
      }
      <div class="prow phead" aria-hidden="true">
        <span class="h2r h-no">#</span><span class="h2r h-act">Activities</span><span class="h2r c-unit">Unit</span><span class="hgrp hq" [class.hq4]="hasUp()">Quantity</span><span class="hgrp">Progress</span><span class="h2r h-st">Status</span><span class="h2r"></span>
        <span class="hsub">Total</span>@if (hasUp()) { <span class="hsub">Work Upfront</span> }<span class="hsub">Completed</span><span class="hsub">Balance</span><span class="hsub">Percentage</span><span class="hsub">Target</span><span class="hsub">Achieved</span>
      </div>
      <!-- one row: an activity, or (indented, under its element) one of its sub-steps -->
      <ng-template #rowT let-r let-no="no" let-kids="kids" let-sub="sub" let-isOpen="isOpen">
        @let c = cols(r); @let f = fig(r);
          <a [class]="'prow' + (link() ? '' : ' still') + (sub ? ' sub' : '') + (isOpen ? ' open' : '')" [routerLink]="link() ? ['/phase', to()[r.id] ?? r.id] : null" [attr.aria-label]="r.code + ' ' + r.name">
            <span class="no">{{ no }}</span>
            <span class="who"><b>@if (kids.length) {<button type="button" class="cx no-print" [attr.aria-expanded]="isOpen" [attr.aria-label]="(isOpen ? 'Hide' : 'Show') + ' the sub-steps of ' + r.name" [title]="(isOpen ? 'Hide' : 'Show') + ' the ' + kids.length + ' sub-steps'" (click)="$event.preventDefault(); $event.stopPropagation(); toggle(r.id)"><i class="bi bi-chevron-right"></i></button>}<span class="nm2" [title]="r.name">{{ short(r.name) }}</span></b>
              @if (kids.length) { <small class="cx-n">{{ kids.length }} sub-steps</small> }
              @if (r.kind === 'Status' && r.step) { <small>Stage: {{ r.step }}</small> }
              @if (auth.canRecord() || admin()) {
                <span class="acts no-print adm-ctl">
                  @if (auth.canRecord() && rec(r)) {
                  <button type="button" title="Add progress (saved as a draft until PMC verifies it)" [attr.aria-label]="'Add progress to ' + r.name" (click)="$event.preventDefault(); $event.stopPropagation(); editor.record(r.id)"><i class="bi bi-plus-lg"></i></button>
                  }
                  @if (auth.canPlan()) {
                  <button type="button" title="Edit total, unit, work upfront and revised dates" [attr.aria-label]="'Edit ' + r.name" (click)="$event.preventDefault(); $event.stopPropagation(); editor.open(r.id, 'master')"><i class="bi bi-pencil"></i></button>
                  }
                  @if (admin() && !editOnly() && !sub) {
                  <button type="button" class="bad" title="Remove" aria-label="Remove" (click)="$event.preventDefault(); $event.stopPropagation(); remove.emit(r)"><i class="bi bi-trash"></i></button>
                  }
                </span>
              }
            </span>
            <span class="q c-unit">{{ c.unit }}</span>
            <span class="q n c-total">{{ c.total }}</span>
            @if (hasUp()) { <span class="q n upf">{{ upfront()[r.id] != null ? fmt.num(upfront()[r.id]) : '-' }}</span> }
            <span class="q n cpl">@if (upfront()[r.id] != null) {<span class="upf-l"><span>{{ c.total === '-' ? '-' : c.done }}</span><small class="upf-of"> / {{ fmt.num(upfront()[r.id]) }}</small></span><small class="upf-bal">Bal: {{ fmt.num(upBal(r)) }}</small>} @else {{{ c.total === '-' ? '-' : c.done }}}</span>
            <span class="q n bal">{{ c.bal }}</span>
            <span class="prog">
              <span class="track tb"><i [style.width.%]="bar(r.ev)" [style.background]="hc(r.ev)"></i><em [class.in]="r.ev >= .45" [class.dk]="hd(r.ev)" [style.left.%]="bar(r.ev)">{{ fmt.pct1(r.ev) }}</em></span>
            </span>
            @if ((!f || (!fz(f.target) && !fz(f.achieved))) && r.ev <= 0 && r.plannedStart) {
              <span class="q n pc tgt ns nsd" title="Not started: planned start"><small class="nsl">Starts</small>{{ fmt.date(r.plannedStart) }}</span>
              <span class="q n pc ach ns nsd" title="Not started: planned finish"><small class="nsl">Ends</small>{{ fmt.date(r.plannedFinish) }}</span>
            } @else {
              <span class="q n pc tgt" [class.ns]="!f || !fz(f.target)">{{ f ? fp(f.target, 't', r, f) : '-' }}</span>
              <span class="q n pc ach" [class.ns]="!f || !fz(f.achieved)">{{ f ? fp(f.achieved, 'a', r, f) : '-' }}</span>
            }
            <span class="st"><m-rag [rag]="r.rag" [label]="sched(r)" [start]="r.plannedStart" [finish]="r.plannedFinish" /></span>
            <i class="bi bi-chevron-right go"></i>
          </a>
      </ng-template>
      @for (r of rows(); track r.id; let i = $index) {
        @let kids = subs()?.[r.id] ?? []; @let no = rowNo(r, i); @let isOpen = kids.length > 0 && open().has(r.id);
        <ng-container *ngTemplateOutlet="rowT; context: { $implicit: r, no: no, kids: kids, sub: false, isOpen: isOpen }" />
        @if (isOpen) {
          @for (k of kids; track k.id; let j = $index) {
            <ng-container *ngTemplateOutlet="rowT; context: { $implicit: k, no: no + '.' + (j + 1), kids: [], sub: true, isOpen: false }" />
          }
        }
      } @empty {
        <div class="empty px-3 pb-3">No activities.</div>
      }
      <!-- TOTAL: the rows summed in their common unit, and the phase's own overall progress (Land Acquisition, 12-12-2026) -->
      @if (tot(); as t) {
        <a class="prow still ptot" aria-label="Total">
          <span class="no"></span>
          <span class="who"><b>TOTAL</b>@if (t.r.headline; as h) { <small>Overall {{ qn(h.done) }} of {{ qn(h.total) }} {{ unit(h.unit) }} ({{ fmt.pct1(t.r.ev) }})</small> }</span>
          <span class="q c-unit">{{ t.unit }}</span>
          <span class="q n c-total">{{ t.total }}</span>
          @if (hasUp()) { <span class="q n upf">-</span> }
          <span class="q n cpl">{{ t.done }}</span>
          <span class="q n bal">{{ t.bal }}</span>
          <span class="prog">
            <span class="track tb"><i [style.width.%]="bar(t.r.ev)" [style.background]="hc(t.r.ev)"></i><em [class.in]="t.r.ev >= .45" [class.dk]="hd(t.r.ev)" [style.left.%]="bar(t.r.ev)">{{ fmt.pct1(t.r.ev) }}</em></span>
          </span>
          <span class="q n pc tgt">{{ t.f ? fp(t.f.target, 't', t.r, t.f) : '-' }}</span>
          <span class="q n pc ach">{{ t.f ? fp(t.f.achieved, 'a', t.r, t.f) : '-' }}</span>
          <span class="st"><m-rag [rag]="t.r.rag" [label]="sched(t.r)" [start]="t.r.plannedStart" [finish]="t.r.plannedFinish" /></span>
          <i class="bi bi-chevron-right go"></i>
        </a>
      }
      @if (admin() && addUnder()) {
        @if (adding()) {
          <form class="prow at-add no-print adm-ctl" (ngSubmit)="add()">
            <span class="no">+</span>
            <span class="who"><input class="form-control form-control-sm" name="n" [(ngModel)]="nw.name" placeholder="Name of the new activity" aria-label="Name" required></span>
            <span class="q c-unit"><input class="form-control form-control-sm" name="u" [(ngModel)]="nw.unit" list="at-units" aria-label="Unit"></span>
            <span class="q n c-total"><input type="number" step="any" min="0" class="form-control form-control-sm" name="t" [(ngModel)]="nw.totalQty" placeholder="Total" aria-label="Total quantity"></span>
            <span class="at-dates"><input type="date" class="form-control form-control-sm" name="s" [(ngModel)]="nw.plannedStart" aria-label="Planned start" title="Planned start">
              <input type="date" class="form-control form-control-sm" name="f" [(ngModel)]="nw.plannedFinish" aria-label="Planned finish" title="Planned finish"></span>
            <span class="at-btn"><button class="btn btn-sm btn-primary" [disabled]="busy()">Add</button><button type="button" class="btn btn-sm btn-link" (click)="adding.set(false)">Cancel</button></span>
            @if (err()) { <small class="at-err">{{ err() }}</small> }
            <datalist id="at-units"><option value="Acres"></option><option value="m"></option><option value="sqm"></option><option value="cum"></option><option value="km"></option><option value="t"></option><option value="month"></option></datalist>
          </form>
        } @else {
          <button type="button" class="at-plus no-print adm-ctl" (click)="startAdd()"><i class="bi bi-plus-lg"></i> Add activity</button>
        }
      }
    </section>
  `,
})
export class ActTable {
  // keeps the column header row just below the sticky view-tabs bar while the page or the table scrolls
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly stickInit = (() => {
    const onScroll = () => {
      const box = this.host.nativeElement.querySelector('.plist.wbal') as HTMLElement | null;
      if (!box) return;
      const bar = document.querySelector('m-view-tabs') as HTMLElement | null;
      const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
      const off = Math.max(0, Math.round(barBottom - box.getBoundingClientRect().top));
      box.style.setProperty('--stick', off + 'px');
      box.classList.toggle('stuck', off > 0 || box.scrollTop > 0);
    };
    afterNextRender(() => { window.addEventListener('scroll', onScroll, true); window.addEventListener('resize', onScroll); onScroll(); });
    inject(DestroyRef).onDestroy(() => { window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onScroll); });
    return true;
  })();
  protected readonly fmt = fmt;
  protected readonly fp = figText;
  protected readonly fz = figNonZero;
  protected readonly sched = scheduleText;
  private readonly period = inject(PeriodState);

  readonly rows = input.required<NodeRow[]>();
  /** Balance Qty. column: tree cutting only (requested 09-12-2026) */
  protected readonly showBal = computed(() => true);   // every table: Quantity = Total / Completed / Balance (09-12-2026)
  readonly asOf = input<string | null>(null);
  readonly heading = input('Activities');
  /** the table's caption (PROGRESS; e.g. DISMANTLING PROGRESS on the Construction page) */
  readonly title = input('PROGRESS');
  /** where a row opens, when not its own page (e.g. Piles opens the pile work with its sub-steps) */
  readonly to = input<Record<number, number>>({});
  /** numbering starts here (a table continuing another one) */
  readonly startNo = input(1);
  /** no caption, hint, period switch or date (a table continuing the one above it) */
  readonly bare = input(false);
  /** work upfront by row id: an extra Quantity column, and Completed shown as "done / upfront" */
  readonly upfront = input<Record<number, number>>({});
  protected readonly hasUp = computed(() => Object.keys(this.upfront()).length > 0);
  /** what is left of the work upfront: upfront − completed (never below 0) */
  /** a name kept short for the table (full name on hover): "and" → "&" */
  protected short(n: string): string {
    // the meaning first, so the first line says what it is: "Casting of I-girders" → "I-girders – casting"
    const lead: [RegExp, string][] = [
      [/^casting of i-girders$/i, 'I-girders – casting'], [/^transport and erection of i-girders$/i, 'I-girders – transport & erection'],
      [/^restoration and improvement of roads?$/i, 'Roads – restoration & improvement'], [/^handing over of site to (.+)$/i, 'Site handover to $1'],
      [/^slip road \(service road\)$/i, 'Slip road (service)'],
    ];
    for (const [re, to] of lead) if (re.test(n)) return n.replace(re, to);
    return n.replace(/\s+and\s+/gi, ' & ').replace(/\s+-\s+/g, ' – ').replace(/\s+/g, ' ').trim();
  }
  protected upBal(r: NodeRow): number { const u = this.upfront()[r.id] ?? 0, d = r.headline?.done ?? r.done ?? 0; return Math.max(0, Math.round((u - d) * 1000) / 1000); }
  readonly hint = input<string | null>(null);
  /** # column: the activity code, a running number (stage lists), or the Sl. No. of the work schedule Excel (falls back to the running number) */
  readonly numbering = input<'code' | 'index' | 'excel'>('index');   // 1, 2, 3 … (no WBS codes in the tables, 10-12-2026)
  /** sub-steps of a row (by the row's id): the row gets a caret that shows them, indented, with the same columns */
  readonly subs = input<Record<number, NodeRow[]> | null>(null);
  /** rows whose sub-steps are shown */
  protected readonly open = signal<ReadonlySet<number>>(new Set());
  protected toggle(id: number): void { const s = new Set(this.open()); if (!s.delete(id)) s.add(id); this.open.set(s); }
  protected rowNo(r: NodeRow, i: number): string | number {
    const n = this.numbering();
    return n === 'index' ? i + this.startNo() : n === 'excel' ? r.excelSl ?? i + 1 : r.code;
  }
  /** show the period switch (Cumulative · Today · This week · …) */
  readonly withPeriod = input(true);
  /** rows open their own page; off for a page's own single row */
  readonly link = input(true);
  /** admin: move and remove buttons on each row */
  readonly admin = input(false);
  /** admin: the item new activities are added under (the page's own item) */
  readonly addUnder = input<NodeRow | null>(null);
  /** admin: only the edit button (a page's own single row) */
  readonly editOnly = input(false);
  readonly move = output<{ row: NodeRow; by: number }>();
  protected readonly editor = inject(ItemEditor);
  protected readonly auth = inject(Auth);
  /** progress is recorded on the lowest-level activities (by quantity or by stage) */
  protected rec(r: NodeRow): boolean { return r.childCount === 0 && (r.kind === 'Quantity' || r.kind === 'Status'); }
  private readonly api = inject(MonitorApi);
  protected readonly adding = signal(false);
  protected readonly busy = signal(false);
  protected readonly err = signal<string | null>(null);
  protected nw: any = {};
  protected startAdd(): void {
    const p = this.addUnder();
    this.nw = { name: '', unit: 'Acres', totalQty: null, plannedStart: p?.plannedStart?.slice(0, 10) ?? null, plannedFinish: p?.plannedFinish?.slice(0, 10) ?? null };
    this.err.set(null); this.adding.set(true);
  }
  protected async add(): Promise<void> {
    const p = this.addUnder(), n = this.nw; if (!p || !(n.name ?? '').trim()) return;
    this.busy.set(true); this.err.set(null);
    try {
      await this.api.createItem({ parentId: p.id, name: n.name.trim(), kind: 'Quantity', unit: n.unit || 'Acres', totalQty: n.totalQty === '' ? null : n.totalQty,
        plannedStart: n.plannedStart || null, plannedFinish: n.plannedFinish || null } as any);
      this.adding.set(false); this.api.changed();
    } catch (e) { this.err.set(errorText(e)); } finally { this.busy.set(false); }
  }
  readonly remove = output<NodeRow>();

  protected bar(ev: number): number { return Math.max(0, Math.min(1, ev || 0)) * 100; }
  /** bar colour by value, and dark text on an amber bar */
  protected readonly hc = heat;
  protected readonly hd = heatDark;

  /** a TOTAL row under the rows (Land Acquisition): the item whose overall progress it shows (the page's own item) */
  readonly totalRow = input<NodeRow | null>(null);
  /** Total / Completed / Balance of a row as numbers, in the unit the table shows */
  private nums(r: NodeRow): { unit: string; total: number; done: number } | null {
    const h = r.headline;
    if (h) return { unit: this.unit(h.unit), total: h.total, done: h.done };
    if (r.childCount > 0) return { unit: 'Acres', total: r.leafCount, done: r.completedLeaves ?? 0 };
    if (r.total != null) return { unit: this.unit(fmt.unit(r.unit)), total: r.total, done: r.done ?? 0 };
    return null;
  }
  /** the rows summed when they share one unit; with mixed units only the area rows (sqm, acres), the rest '-' */
  protected readonly tot = computed(() => {
    const n = this.totalRow(); if (!n) return null;
    const xs = this.rows().map(r => this.nums(r));
    const units = [...new Set(xs.map(x => x?.unit ?? '-'))];
    const area = units.filter(u => /^(sqm|sqmt|sq\.? ?m|acres?|ha)$/i.test(u));
    const unit = units.length === 1 && units[0] !== '-' ? units[0] : area.length === 1 ? area[0] : '-';
    const pick = unit === '-' ? [] : xs.filter((x): x is { unit: string; total: number; done: number } => !!x && x.unit === unit);
    const total = pick.reduce((a, x) => a + x.total, 0), done = pick.reduce((a, x) => a + x.done, 0);
    const q = (v: number) => pick.length ? this.qn(v) : '-';
    return { unit, total: q(total), done: q(done), bal: q(Math.max(0, total - done)), f: this.fig(n), r: n };
  });

  /** Unit, total and completed of a row: a phase's headline measure, else its own quantity, stage or count of activities. */
  protected cols(r: NodeRow): { unit: string; total: string; done: string; bal: string } {
    const h = r.headline;
    const qc = (v: number) => h && h.unit === 'Rs Cr' ? new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v) : this.qn(v);
    if (h) return { unit: this.unit(h.unit), total: qc(h.total), done: qc(h.done), bal: qc(Math.max(0, h.total - h.done)) };
    const q = qtyCols(r);
    return { unit: q.unit === '-' ? '-' : this.unit(q.unit), total: q.total, done: q.done, bal: q.total === '-' ? '-' : q.balance };
  }
  protected fig(r: NodeRow): PeriodFig | null { return periodFig(r, this.period.key(), r.headline?.total ?? r.total ?? null); }
  protected unit(u: string): string { return UNIT[u] ?? u; }
  /** quantities: whole numbers plain, fractions to two places, Indian grouping */
  protected qn(v: number | null | undefined): string { return v == null ? '-' : new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(Math.max(0, +(+v).toFixed(3))); }
}

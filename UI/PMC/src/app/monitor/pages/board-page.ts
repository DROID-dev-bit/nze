import { Component, computed, effect, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { GanttRow, MonitorApi, NodeRow, Summary, errorText } from '../api';
import { fmt } from '../ui';
import { ViewTabs } from './view-tabs';

type Filter = 'all' | 'run' | 'done' | 'new';
interface Qty { unit: string | null; total: number | null; done: number | null }
interface Tile { key: string; id: number; code: string; name: string; ev: number; qty: Qty | null; group?: string }
interface Group { head: GanttRow | null; tiles: Tile[]; label?: string }
interface Section { phase: NodeRow; groups: Group[]; count: number }

/** Phases shown on the board, in order (9 and 10 are the summary rows of the home table). */
const PHASES = ['1', '2', '3', '4', '5', '6', '7', '8', '11'];
/** the home page's PROGRESS table numbers its rows 1-10 (phase 9 hidden): Financial = 9, DLP = 10 */
const ROW_NO: Record<string, number> = { '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '10': 9, '11': 10 };
/** Key items of the "Major progress" row: the activity code and the label it carries on the board. */
const KEY_ITEMS: { code: string; label: string }[] = [
  { code: '8.1.1.1', label: 'Piles' },
  { code: '8.2.1', label: 'Pier' },
  { code: '8.2.2', label: 'Pier cap' },
  { code: '8.4.1', label: 'I-girders casting' },
  { code: '8.4.2', label: 'I-girders erection' },
  { code: '8.4.3', label: 'Deck slab' },
  { code: '8.4.6', label: 'Wearing coat' },
  { code: '8.4.4', label: 'Crash barrier' },
];
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'run', label: 'In progress' }, { key: 'done', label: 'Completed' }, { key: 'new', label: 'Not started' },
];
const DONE = 1 - 1e-6;

/** The original site's tile colour: one blue, deeper as the work advances. */
export function tileBg(x: number): string {
  const f = Math.max(0, Math.min(1, x || 0));
  return `hsl(220, ${(30 + 56 * f).toFixed(1)}%, ${(94 - 63 * f).toFixed(1)}%)`;
}

/**
 * Progress board: every activity of the schedule as a tile, deeper blue for more progress.
 * The top row carries the overall figure, each phase and the key construction items; one section per phase follows.
 * Figures come from the summary and the schedule (gantt); quantities from the items of each group.
 */
@Component({
  selector: 'm-board-page',
  imports: [RouterLink, FormsModule, NgTemplateOutlet, ViewTabs],
  template: `
    <m-view-tabs />
    <section class="mcard pb-head">
      <div class="pb-top">
        <div>
          <h1>Progress board</h1>
          <p>Every activity of the work schedule as a tile: the deeper the blue, the further the work has advanced. @if (sum(); as s) { Measured on {{ fmt.long(s.asOf) }}. } Click a tile to open the activity.</p>
        </div>
        <div class="pb-legend" aria-label="Colour scale from 0% to 100%">
          <span>0%</span><i [style.background]="legend"></i><span>100%</span>
        </div>
      </div>
      <div class="pb-tools">
        <div class="pb-sw" role="group" aria-label="Show">
          @for (f of filters; track f.key) {
            <button type="button" [class.on]="filter() === f.key" [attr.aria-pressed]="filter() === f.key" (click)="filter.set(f.key)">{{ f.label }} <b>{{ counts()[f.key] }}</b></button>
          }
        </div>
        <label class="dl-search"><i class="bi bi-search"></i>
          <input type="search" [ngModel]="q()" (ngModelChange)="q.set($event ?? '')" name="q" placeholder="Search activities" aria-label="Search activities"></label>
      </div>
    </section>

    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (!sum() && !error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }

    @if (sum()) {
      @if (major().length) {
        <section class="mcard pb-sec pb-major" aria-labelledby="pb-major-h">
          <header class="pb-sh"><h2 id="pb-major-h">Major progress</h2></header>
          <div class="pb-grid">
            @for (t of major(); track t.key) { <ng-container [ngTemplateOutlet]="tile" [ngTemplateOutletContext]="{ $implicit: t }" /> }
          </div>
        </section>
      }

      @for (s of sections(); track s.phase.id) {
        <section class="mcard pb-sec" [attr.aria-labelledby]="'pb-s' + s.phase.code">
          <header class="pb-sh">
            <a class="pb-ph" [routerLink]="['/phase', s.phase.id]" [id]="'pb-s' + s.phase.code">
              <span class="pb-no">{{ rowNo(s.phase.code) }}</span><b>{{ s.phase.name }}</b>
            </a>
            <span class="pb-badge" [style.background]="bg(s.phase.ev)" [class.lt]="s.phase.ev >= .55">{{ fmt.pct1(s.phase.ev) }}</span>
            <span class="pb-n">{{ s.count }} {{ s.count === 1 ? 'activity' : 'activities' }}</span>
          </header>
          @for (g of s.groups; track g.head?.id ?? 0) {
            @if (g.head) { <h3 class="pb-gh"><a [routerLink]="['/phase', g.head.id]">{{ g.head.name }}</a><em>{{ fmt.pct1(g.head.ev) }}</em></h3> }
            @else if (g.label) { <h3 class="pb-gh"><span>{{ g.label }}</span></h3> }
            <div class="pb-grid">
              @for (t of g.tiles; track t.key) { <ng-container [ngTemplateOutlet]="tile" [ngTemplateOutletContext]="{ $implicit: t }" /> }
            </div>
          }
        </section>
      } @empty {
        @if (gantt().length) { <div class="mcard dl-empty"><b>No activity matches the search or filter.</b></div> }
      }
    }

    <ng-template #tile let-t>
      <a class="pb-t" [routerLink]="['/phase', t.id]" [style.background]="bg(t.ev)" [class.lt]="t.ev >= .55" [title]="t.code + ' ' + t.name + ' · ' + fmt.pct1(t.ev)">
        <span class="pb-tn">{{ t.name }}</span>
        <span class="pb-tf"><b>{{ fmt.pct1(t.ev) }}</b>
          @if (t.qty?.total != null) { <small>{{ qtyText(t.qty) }}</small> }</span>
        <span class="pb-tb"><i [style.width.%]="t.ev * 100"></i></span>
      </a>
    </ng-template>
  `,
  host: { class: 'mon-page' },
})
export class BoardPage {
  protected readonly fmt = fmt;
  private readonly api = inject(MonitorApi);
  protected readonly filters = FILTERS;
  protected readonly legend = `linear-gradient(90deg, ${[0, .25, .5, .75, 1].map(tileBg).join(', ')})`;

  protected readonly sum = signal<Summary | null>(null);
  protected readonly gantt = signal<GanttRow[]>([]);
  /** quantities of each activity (unit, total, done), read from the items of every group */
  protected readonly qty = signal<Record<number, Qty>>({});
  protected readonly error = signal<string | null>(null);
  protected readonly filter = signal<Filter>('all');
  protected readonly q = signal('');

  protected bg(x: number): string { return tileBg(x); }
  protected rowNo(code: string): number | string { return ROW_NO[code] ?? code; }
  protected round(v: number): number { return Math.round(v * 100) / 100; }
  /** "23 / 492 Nos"; money as "₹22.86 / ₹351.9 Cr" */
  protected qtyText(q: Qty): string {
    const done = fmt.num(this.round(q.done ?? 0)), total = fmt.num(q.total);
    return q.unit === 'Rs Cr' ? `₹${done} / ₹${total} Cr` : `${done} / ${total} ${this.unit(q.unit)}`;
  }
  /** units as the home page's progress table writes them */
  protected unit(u: string | null): string { return ({ 'Rs Cr': '₹ Cr', m: 'Mtr', km: 'Km', sqm: 'Sqm', month: 'Months', cum: 'Cum' } as Record<string, string>)[u ?? ''] ?? fmt.unit(u); }

  private state(ev: number): Filter { return ev >= DONE ? 'done' : ev > 0 ? 'run' : 'new'; }
  private match(t: Tile): boolean {
    const f = this.filter(), words = this.q().toLowerCase().split(/\s+/).filter(Boolean);
    return (f === 'all' || this.state(t.ev) === f) && words.every(w => `${t.code} ${t.name} ${t.group ?? ''}`.toLowerCase().includes(w));
  }

  /** leaf activities of the schedule as tiles */
  private readonly leaves = computed<Tile[]>(() => {
    const q = this.qty(), byId = new Map(this.gantt().map(r => [r.id, r]));
    return this.gantt().filter(r => r.isLeaf).map(r => ({ key: 'a' + r.id, id: r.id, code: r.code, name: r.name, ev: r.ev, qty: q[r.id] ?? null, group: r.parentId ? byId.get(r.parentId)?.name : undefined }));
  });
  protected readonly counts = computed<Record<Filter, number>>(() => {
    const words = this.q().toLowerCase().split(/\s+/).filter(Boolean);
    const ls = this.leaves().filter(t => words.every(w => `${t.code} ${t.name} ${t.group ?? ''}`.toLowerCase().includes(w)));
    return { all: ls.length, run: ls.filter(t => this.state(t.ev) === 'run').length, done: ls.filter(t => this.state(t.ev) === 'done').length, new: ls.filter(t => this.state(t.ev) === 'new').length };
  });

  /** Overall, each phase, then the key items */
  protected readonly major = computed<Tile[]>(() => {
    const s = this.sum(); if (!s) return [];
    const q = this.qty(), rows = new Map(this.gantt().map(r => [r.code, r]));
    const head = (p: NodeRow): Qty | null => p.headline ? { unit: p.headline.unit, total: p.headline.total, done: p.headline.done } : null;
    const tiles: Tile[] = [
      { key: 'overall', id: s.phases.find(p => p.code === '9')?.id ?? s.overall.id, code: 'Project', name: 'Overall progress', ev: s.overall.ev,
        qty: s.overall.budgetRs > 0 ? { unit: 'Rs Cr', total: +(s.overall.budgetRs / 1e7).toFixed(2), done: +(s.overall.earnedRs / 1e7).toFixed(2) } : null },
      // the rows of the home page's PROGRESS table, in its order: 1-8, Financial progress (billed), DLP
      ...['1', '2', '3', '4', '5', '6', '7', '8', '10', '11'].map(c => s.phases.find(p => p.code === c)).filter((p): p is NodeRow => !!p)
        .map(p => p.code === '10'
          ? { key: 'p' + p.id, id: p.id, code: 'Phase 10', name: p.name, ev: s.money.billedPct, qty: s.overall.budgetRs > 0 ? { unit: 'Rs Cr', total: +(s.overall.budgetRs / 1e7).toFixed(2), done: +(s.money.billedRs / 1e7).toFixed(2) } : null }
          : { key: 'p' + p.id, id: p.id, code: 'Phase ' + p.code, name: p.name, ev: p.ev, qty: head(p) }),
      ...KEY_ITEMS.map(k => ({ k, r: rows.get(k.code) })).filter(x => !!x.r)
        .map(({ k, r }) => ({ key: 'k' + r!.id, id: r!.id, code: r!.code, name: k.label, ev: r!.ev, qty: q[r!.id] ?? null })),
    ];
    return tiles.filter(t => this.match(t));
  });

  /** one section per phase: its leaf activities, grouped under their sub-item when they have one */
  protected readonly sections = computed<Section[]>(() => {
    const s = this.sum(); if (!s) return [];
    const g = this.gantt(), byId = new Map(g.map(r => [r.id, r])), leaves = this.leaves();
    const out: Section[] = [];
    for (const c of PHASES) {
      const phase = s.phases.find(p => p.code === c); if (!phase) continue;
      const root = g.find(r => r.code === c && r.depth === 0);
      const mine = leaves.filter(t => t.code.startsWith(c + '.')).filter(t => this.match(t));
      if (!mine.length) continue;
      const groups: Group[] = [];
      for (const t of mine) {
        const parent = byId.get(byId.get(t.id)!.parentId ?? -1) ?? null;
        const head = parent && parent.id !== root?.id ? parent : null;
        const last = groups[groups.length - 1];
        if (last && (last.head?.id ?? 0) === (head?.id ?? 0)) last.tiles.push(t); else groups.push({ head, tiles: [t] });
      }
      // activities straight under the phase, after a titled group, get a title of their own (not read as part of the group above)
      groups.forEach((gr, i) => { if (!gr.head && i > 0) gr.label = gr.tiles.every(t => /water|sewage|sewer/i.test(t.name)) ? 'BWSSB water supply and sewage lines' : 'Other activities'; });
      out.push({ phase, groups, count: mine.length });
    }
    return out;
  });

  constructor() {
    effect(() => { this.api.version(); this.load(); });
  }

  private async load(): Promise<void> {
    try {
      const [s, g] = await Promise.all([this.api.summary(), this.api.gantt(10)]);
      this.sum.set(s); this.gantt.set(g); this.error.set(null);
      // quantities: each group's items carry unit, total and done of its activities (filled in as they arrive)
      const parents = g.filter(r => !r.isLeaf && g.some(x => x.parentId === r.id && x.isLeaf));
      await Promise.all(parents.map(p => this.api.node(p.id).then(d => {
        const add: Record<number, Qty> = {};
        for (const c of d.children) if (c.total != null) add[c.id] = { unit: c.unit, total: c.total, done: c.done };
        if (Object.keys(add).length) this.qty.update(v => ({ ...v, ...add }));
      }, () => { /* a group that cannot be read shows its tiles without quantities */ })));
    } catch (e) {
      this.error.set(errorText(e));
    }
  }
}

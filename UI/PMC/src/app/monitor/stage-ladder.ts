import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { MonitorApi, NodeRow } from './api';
import { ActTable } from './act-table';

/**
 * The Construction page's PROGRESS table: the elements of the work schedule ("Shedule of Rotary project 4-12-26.xlsx",
 * Sl. No. 34 to 62: pile, pile cap, pier … DLP and maintenance) in the schedule's order, numbered with the Excel Sl. No.
 * The elements and their order are the setting "StructureStages" (data update 2026-12-10-schedule-34-62).
 * An element that has sub-steps (the pile: marking, cage, boring, liners … from the Bsmile / Master Data sheets) gets a caret
 * that shows them under it, indented, with the same columns.
 */
@Component({
  selector: 'm-stage-ladder',
  imports: [ActTable],
  template: `
    @if (rows().length) {
      <!-- one table (10-12-2026): dismantling first, then the work schedule items 34-62, each with its work upfront -->
      <m-act-table [rows]="all()" [asOf]="asOf()" numbering="index" [to]="dest()" [upfront]="up()" title="CONSTRUCTION PROGRESS"
        heading="Construction, element by element, with the work upfront" hint="In the order of the work schedule · click an element to open its page" />
    } @else if (loaded()) {
      <p class="empty">No structure stages are set up.</p>
    }`,
})
export class StageLadder {
  private readonly api = inject(MonitorApi);
  /** the date the figures are measured on (shown beside the period switch) */
  readonly asOf = input<string | null>(null);
  protected readonly rows = signal<NodeRow[]>([]);
  /** sub-steps of each element, by the element's id */
  protected readonly subs = signal<Record<number, NodeRow[]>>({});
  protected readonly loaded = signal(false);
  /** the dismantling of the existing flyover (phase 7), listed first */
  protected readonly dismantling = signal<NodeRow | null>(null);
  protected readonly all = computed(() => { const d = this.dismantling(); return d ? [d, ...this.rows()] : this.rows(); });
  /**
   * work upfront: the activity's own figure when set (activity master), else the defaults given 10-12-2026:
   * piles 46; pile caps, piers and pier caps 6; every other element its total
   */
  protected readonly up = computed(() => {
    const out: Record<number, number> = {};
    for (const r of this.all()) {
      const n = r.name.toLowerCase(), total = r.headline?.total ?? r.total ?? null;
      const v = r.workUpfront != null ? r.workUpfront
        : /^piles?$/.test(n) ? 46 : /pile ?caps?/.test(n) || /^piers?$/.test(n) || /pier ?caps?/.test(n) ? 6 : total;
      if (v != null) out[r.id] = v;
    }
    return out;
  });
  /** an element that is one step of a group (Piles in 8.1.1) opens the group's page, where all its sub-steps are listed */
  protected readonly dest = signal<Record<number, number>>({});
  private run = 0;

  constructor() {
    effect(() => {
      this.api.version();
      const run = ++this.run;
      this.api.summary().then(s => this.dismantling.set(s.phases.find(p => p.code === '7') ?? null), () => {});
      this.api.stages().then(r => {
        if (run !== this.run) return;
        this.rows.set(r); this.loaded.set(true);
        this.loadSubs(r, run);
      }, () => this.loaded.set(true));
    });
  }

  /**
   * Sub-steps of an element: its own children; or, when the element is itself one step of an item group
   * (8.1.1.1 Piles inside 8.1.1 Pile 1000 mm dia: a code four levels deep), the group's other steps.
   * Other elements of the table are never repeated as sub-steps.
   */
  private async loadSubs(rows: NodeRow[], run: number): Promise<void> {
    const shown = new Set(rows.map(r => r.id));
    const from = new Map<number, number>();   // element id -> the item whose children are its sub-steps
    for (const r of rows) {
      if (r.childCount > 0) from.set(r.id, r.id);
      else if (r.parentId != null && r.code.split('.').length >= 4) from.set(r.id, r.parentId);
    }
    const dest: Record<number, number> = {};
    for (const [el, src] of from) if (src !== el) dest[el] = src;
    this.dest.set(dest);
    const ids = [...new Set(from.values())];
    const kids = new Map<number, NodeRow[]>();
    await Promise.all(ids.map(id => this.api.node(id).then(d => kids.set(id, d.children), () => {})));
    if (run !== this.run) return;
    const out: Record<number, NodeRow[]> = {};
    for (const [el, src] of from) {
      const list = (kids.get(src) ?? []).filter(k => !shown.has(k.id));
      if (list.length) out[el] = list;
    }
    this.subs.set(out);
  }
}

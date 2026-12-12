import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Attachment, GanttRow, MonitorApi, NodeRow, Summary, errorText } from '../api';
import { MONTH, Tree, monthOf, sortRows } from '../schedule';
import { dayNum, fmt } from '../ui';
import { ViewTabs } from './view-tabs';

interface Step { label: string; icon: string; state: 'done' | 'now' | 'next'; ev: number; id: number | null }

/**
 * The project in plain words for the public: what is being built, how far it has got, what is happening this month,
 * what was done recently, and how to get around the site. Only facts and the approved plan: no guessed dates.
 */
@Component({
  selector: 'm-citizen-page',
  imports: [RouterLink, ViewTabs],
  template: `
    <m-view-tabs />
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (!d() && !error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
    @if (d(); as d) {
      <section class="cz-hero">
        <div class="cz-copy">
          <div class="cz-tag"><i class="bi bi-geo-alt-fill"></i> IOC Junction · Baiyyappanahalli · Bengaluru</div>
          <h1>A new elevated rotary flyover at IOC Junction and a new rail over-bridge at Baiyyappanahalli</h1>
          <p>So that traffic moves over the junction and over the railway crossing instead of waiting at signals and at the level-crossing gate. About {{ d.project['LengthKm'] }} km of new roads and bridges, built for {{ d.project['Client'] }}.</p>
          <a class="cz-prog" [routerLink]="['/phase', phaseId('9')]" title="See progress phase by phase">
            <span class="t"><b>{{ fmt.pct(d.overall.ev) }}</b> of the work is done</span>
            <span class="bar"><i [style.width.%]="d.overall.ev * 100"></i></span>
          </a>
          <div class="cz-facts">
            <div><span>Work started</span><b>{{ fmt.long(d.project['ContractStart']) }}</b></div>
            <div><span>Planned to open</span><b>{{ fmt.long(d.worksPlannedFinish) }}</b></div>
            <div><span>Last updated</span><b>{{ fmt.long(d.asOf) }}</b></div>
          </div>
        </div>
        <a class="cz-3d" [routerLink]="['/phase', phaseId('8')]" [queryParams]="{ tab: '3d' }" title="Explore the flyover in 3D">
          <span class="im" [style.background-image]="'url(' + preview + ')'"></span>
          <span class="cta"><i class="bi bi-box"></i> See it in 3D</span>
        </a>
      </section>

      <section class="cz-what">
        <a [routerLink]="['/phase', phaseId('8')]"><i class="bi bi-arrow-repeat"></i><b>Elevated rotary at IOC Junction</b><span>A flyover loop above the junction, so through traffic no longer stops at the signals.</span></a>
        <a [routerLink]="['/phase', phaseId('8')]"><i class="bi bi-train-front"></i><b>Two-lane rail over-bridge</b><span>An additional bridge over the Baiyyappanahalli railway level crossing, so traffic no longer waits for the gate.</span></a>
        <a [routerLink]="['/phase', phaseId('8')]"><i class="bi bi-signpost-split"></i><b>Roads, footpaths and lights</b><span>Service roads, footpaths, street lights and drainage at ground level, restored and improved.</span></a>
      </section>

      <section class="mcard">
        <h2><i class="bi bi-signpost-2"></i> The journey, step by step</h2>
        <ol class="cz-steps">
          @for (s of steps(); track s.label) {
            <li [class]="s.state">
              <a [routerLink]="s.id ? ['/phase', s.id] : null">
                <span class="dot"><i class="bi" [class]="s.state === 'done' ? 'bi-check-lg' : s.icon"></i></span>
                <b>{{ s.label }}</b>
                <small>{{ s.state === 'done' ? 'Done' : s.state === 'now' ? 'Under way · ' + fmt.pct(s.ev, 0) : 'Coming up' }}</small>
              </a>
            </li>
          }
        </ol>
      </section>

      <div class="mgrid c2">
        <section class="mcard flush">
          <h2><i class="bi bi-calendar3"></i> Planned for {{ monthName() }}
            <a class="ms-auto hlink no-print" routerLink="/gantt" [queryParams]="{ month: d.asOf.slice(0, 7) }">Day by day <i class="bi bi-arrow-right"></i></a></h2>
          <ul class="dkids cz-list">
            @for (a of thisMonth(); track a.r.id) {
              <li><button type="button" (click)="go(a.r.id)" [class]="a.done ? 'st-done' : 'st-ontrack'">
                <span class="n">{{ a.r.name }}<small>{{ phaseName(a.r) }} · {{ fmt.long(a.r.baselineStart) }} to {{ fmt.long(a.r.baselineFinish) }}</small></span>
                @if (a.done) { <i class="bi bi-check-circle-fill ok"></i> } @else { <span class="mini"><i [style.width.%]="a.r.ev * 100"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b> }
              </button></li>
            } @empty { <li class="none">No work is planned for this month.</li> }
          </ul>
        </section>
        <section class="mcard flush">
          <h2><i class="bi bi-clock-history"></i> Done recently on site</h2>
          <ul class="cz-feed">
            @for (e of recent(); track e.id) {
              <li><a [routerLink]="['/day', e.date.slice(0, 10)]">
                <span class="dt"><b>{{ +e.date.slice(8, 10) }}</b>{{ mon(e.date) }}</span>
                <span class="tx"><b>{{ e.itemName }}</b>{{ e.qty != null ? fmt.num(e.qty) + ' ' + fmt.unit(e.unit) + ' done' : e.step }}{{ e.remarks ? ' · ' + e.remarks : '' }}</span>
              </a></li>
            } @empty { <li class="none">No verified work recorded yet.</li> }
          </ul>
          @if (completed().length) {
            <h3 class="cz-sub">Completed so far</h3>
            <ul class="dkids cz-list">
              @for (a of completed(); track a.r.id) {
                <li><button type="button" (click)="go(a.r.id)" class="st-done"><span class="n">{{ a.r.name }}<small>{{ phaseName(a.r) }}</small></span><i class="bi bi-check-circle-fill ok"></i></button></li>
              }
            </ul>
          }
        </section>
      </div>

      <section class="mcard">
        <h2><i class="bi bi-cone-striped"></i> Getting around the work site</h2>
        <div class="cz-advice">
          <div><i class="bi bi-sign-turn-right"></i><p><b>Follow the diversion boards</b>Work is going on around IOC Junction and the Baiyyappanahalli railway crossing. Please follow the signs and the traffic police on site.</p></div>
          <div><i class="bi bi-lightning-charge"></i><p><b>Power and water lines are being moved</b>Utility shifting is {{ fmt.pct(phase('5')?.ev, 0) }} done. For supply complaints call BESCOM on 1912 or BWSSB on 1916.</p></div>
          <div><i class="bi bi-tree"></i><p><b>Trees</b>{{ trees() }}</p></div>
          <div><i class="bi bi-person-walking"></i><p><b>Walking and cycling</b>Use the marked footpaths and crossings; keep clear of barricaded areas and machinery.</p></div>
        </div>
      </section>

      @if (photos().length) {
        <section class="mcard">
          <h2><i class="bi bi-images"></i> Latest photos from site</h2>
          <div class="photos">@for (p of photos(); track p.id) { <a class="lb" [href]="api.attachmentUrl(p.id)" [attr.data-cap]="p.caption ?? ''"><img [src]="api.attachmentUrl(p.id)" [alt]="p.caption ?? 'Site photo'" loading="lazy"></a> }</div>
        </section>
      }

      <section class="mcard cz-ask">
        <div><h2 class="p-0 m-0 border-0"><i class="bi bi-chat-dots"></i> Questions or concerns?</h2><p>Write to the project team, or contact the officers on the contacts page.</p></div>
        <div class="d-flex flex-wrap gap-2">
          <a class="btn btn-primary" routerLink="/comments"><i class="bi bi-chat-left-text"></i> Send a comment</a>
          <a class="btn btn-outline-primary" routerLink="/contacts"><i class="bi bi-person-lines-fill"></i> Contacts</a>
        </div>
      </section>
    }`,
  host: { class: 'mon-page' },
})
export class CitizenPage {
  protected readonly fmt = fmt;
  protected readonly api = inject(MonitorApi);
  private readonly router = inject(Router);
  protected readonly preview = 'assets/plans/twin-aerial.jpg';
  protected readonly d = signal<Summary | null>(null);
  protected readonly construction = signal<NodeRow[]>([]);
  protected readonly rows = signal<GanttRow[]>([]);
  protected readonly photos = signal<Attachment[]>([]);
  protected readonly error = signal<string | null>(null);

  private readonly tree = computed(() => new Tree(sortRows(this.rows())));
  protected phase(code: string): NodeRow | undefined { return this.d()?.phases.find(p => p.code === code); }
  protected phaseId(code: string): number | null { return this.phase(code)?.id ?? null; }
  protected phaseName(r: GanttRow): string { return this.tree().phaseOf(r).name; }
  protected mon(iso: string): string { return MONTH[+iso.slice(5, 7) - 1].slice(0, 3); }
  protected readonly monthName = computed(() => { const a = this.d()?.asOf; return a ? `${MONTH[+a.slice(5, 7) - 1]} ${a.slice(0, 4)}` : ''; });
  protected readonly trees = computed(() => {
    const p = this.phase('6'); if (!p) return 'Trees in the way of the work are cut or transplanted only with the Forest Department\'s permission.';
    const h = p.headline;
    return `Trees in the way of the work are removed only with the Forest Department's permission` + (h ? `: ${fmt.num(h.done)} of ${fmt.num(h.total)} done so far.` : '.');
  });

  /** activities planned to be in progress this month, those under way first */
  protected readonly thisMonth = computed(() => {
    const d = this.d(); if (!d) return [];
    const t = dayNum(d.asOf), m = monthOf(+d.asOf.slice(0, 4), +d.asOf.slice(5, 7) - 1, t);
    return this.tree().acts.filter(a => a.s <= m.f && a.f >= m.s).sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || a.f - b.f).slice(0, 7);
  });
  protected readonly completed = computed(() => this.tree().acts.filter(a => a.done).sort((a, b) => b.f - a.f).slice(0, 5));
  protected readonly recent = computed(() => (this.d()?.recentUpdates ?? []).filter(e => !e.opening).slice(0, 7));

  /** Ordered stages a citizen recognises, built from the phases and the construction sub-items. */
  protected readonly steps = computed<Step[]>(() => {
    const d = this.d(); if (!d) return [];
    const st = (ev: number | undefined): Step['state'] => (ev ?? 0) >= 0.999 ? 'done' : (ev ?? 0) > 0 ? 'now' : 'next';
    const p = (code: string, label: string, icon: string): Step => { const r = this.phase(code); return { label, icon, state: st(r?.ev), ev: r?.ev ?? 0, id: r?.id ?? null }; };
    const c = (code: string, label: string, icon: string): Step => { const r = this.construction().find(x => x.code === code); return { label, icon, state: st(r?.ev), ev: r?.ev ?? 0, id: r?.id ?? null }; };
    return [
      p('1', 'Surveys and site set-up', 'bi-rulers'), p('2', 'Designs', 'bi-pencil'), p('3', 'Approvals', 'bi-patch-check'),
      p('4', 'Land', 'bi-map'), p('5', 'Moving utilities', 'bi-lightning'), p('6', 'Trees', 'bi-tree'), p('7', 'Removing the old flyover', 'bi-cone-striped'),
      c('8.1', 'Foundations', 'bi-arrow-down'), c('8.2', 'Pillars', 'bi-columns'), c('8.4', 'Bridge deck', 'bi-dash-lg'),
      c('8.5', 'Ramps', 'bi-arrow-up-right'), c('8.6', 'Roads below', 'bi-signpost'), c('8.7', 'Lights and finishing', 'bi-lightbulb'),
      c('8.8', 'Open to traffic', 'bi-car-front'),
    ];
  });

  constructor() {
    effect(() => {
      this.api.version();
      this.api.summary().then(async d => {
        this.d.set(d); this.error.set(null);
        const c = d.phases.find(p => p.code === '8');
        if (c) this.construction.set((await this.api.node(c.id)).children);
      }, e => this.error.set(errorText(e)));
      this.api.gantt(10).then(r => this.rows.set(r), () => {});
      this.api.updates(undefined, undefined, 300).then(u => this.photos.set(u.flatMap(e => e.attachments).filter(a => a.contentType?.startsWith('image/')).slice(0, 12)), () => {});
    });
  }

  protected go(id: number): void { this.router.navigate(['/phase', id]); }
}

import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { GanttRow, Issue, Milestone, MonitorApi, NodeRow, Summary, errorText } from '../api';
import { Tree, sortRows } from '../schedule';
import { ChartCanvas, RAG_LABEL, dayNum, fmt, heat, isoOf, sCurveConfig, scheduleText } from '../ui';
import { ViewTabs } from './view-tabs';

/**
 * Executive brief for senior officers: one printable page. Done against planned,
 * then the figures, decisions, phase health,
 * what falls due next, milestones and the S-curve. Every figure opens the page that explains it.
 */
@Component({
  selector: 'm-brief-page',
  imports: [RouterLink, ChartCanvas, ViewTabs],
  template: `
    <m-view-tabs />
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (!d() && !error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
    @if (d(); as d) {
      <article class="bf">
        <header class="mcard bf-head">
          <div class="min-w-0">
            <div class="bf-eyebrow">Executive brief · as on {{ fmt.long(d.asOf) }}</div>
            <h1>{{ d.project['ShortName'] }}</h1>
            <div class="bf-parties">
              <a routerLink="/authority"><span>Client</span>{{ d.project['Client'] }}</a>
              <a routerLink="/epc"><span>EPC contractor</span>{{ d.project['Epc'] }}</a>
              <a routerLink="/pmc"><span>PMC</span>{{ d.project['Pmc'] }}</a>
              <a routerLink="/payment-schedule"><span>Contract value</span>{{ fmt.crore(d.money.contractValue) }}</a>
            </div>
          </div>
          <button class="btn btn-sm btn-outline-secondary no-print" data-print>Print</button>
        </header>

        <section class="mcard bf-verdict">
          <div class="bf-status">
            <a class="bf-bars" [routerLink]="['/phase', phaseId('9')]" title="Progress, phase by phase">
              <span><em>Done</em><i><i [style.width.%]="d.overall.ev * 100" [style.background]="hc(d.overall.ev)"></i></i><b>{{ fmt.pct(d.overall.ev) }}</b></span>
              <span class="pl"><em>Target</em><i><i [style.width.%]="d.overall.pv * 100"></i></i><b>{{ fmt.pct(d.overall.pv) }}</b></span>
            </a>
            <p class="bf-head-line">{{ headline() }}</p>
            @if (behind().length) {
              <div class="bf-chips"><span>Behind:</span>@for (p of behind(); track p.id) { <a [routerLink]="['/phase', p.id]">{{ p.name }}</a> }</div>
            }
          </div>
        </section>

        <div class="bf-kpis">
          <a [routerLink]="['/phase', phaseId('9')]"><span>Value of work done</span><b>{{ fmt.crore(d.overall.earnedRs) }}</b><small>of {{ fmt.crore(d.money.contractValue) }}</small></a>
          <a [routerLink]="['/phase', phaseId('10')]"><span>Billed</span><b>{{ fmt.crore(d.money.billedRs) }}</b><small>certified {{ fmt.crore(d.money.certifiedRs) }}</small></a>
          <a routerLink="/gantt"><span>Contract period elapsed</span><b>{{ fmt.pct(time().used, 0) }}</b><small>{{ fmt.days(time().left) }} to {{ fmt.long(d.project['ContractFinish']) }}</small></a>
          <a routerLink="/reports" [queryParams]="{ type: 'delayed' }"><span>Schedule performance</span><b>SPI {{ spiNow() }}</b><small>{{ fmt.delay(d.overall.delayDays) }} the plan</small></a>
          <a routerLink="/reports" [queryParams]="{ type: 'status' }"><span>Activities completed</span><b>{{ d.counts.completed }} <em>of {{ d.counts.total }}</em></b><small>{{ d.counts.inProgress }} in progress</small></a>
          <a routerLink="/gantt" fragment="unfinished" class="bad"><span>Overdue activities</span><b>{{ d.counts.overdue }}</b><small>beyond targeted completion</small></a>
        </div>

        <div class="mgrid c2">
          <section class="mcard">
            <h2>Decisions and support needed</h2>
            <ol class="bf-list">
              @for (i of issues(); track i.id) {
                <li><a routerLink="/issues"><b>{{ i.title }}</b><span>with {{ i.owner ?? 'owner not set' }} · open {{ fmt.days(i.ageDays) }}{{ i.pastDue ? ' · overdue' : '' }}</span></a></li>
              }
              @for (a of topAlerts(); track $index) {
                <li><a [routerLink]="a.workItemId ? ['/phase', a.workItemId] : '/alerts'"><b>{{ a.title }}</b><span>{{ a.detail }}</span></a></li>
              }
              @if (!issues().length && !topAlerts().length) { <li class="none">Nothing needs a decision this week.</li> }
            </ol>
          </section>
          <section class="mcard flush">
            <h2>Phase health</h2>
            <div class="bf-ph">
              @for (p of phases(); track p.id) {
                <a [routerLink]="['/phase', p.id]">
                  <span class="nm"><b>{{ p.code }}</b> {{ p.name }}</span>
                  <span class="bar"><i [style.width.%]="p.ev * 100" [style.background]="hc(p.ev)"></i>@if (p.pv > 0 && p.pv < 1) { <em [style.left.%]="p.pv * 100"></em> }</span>
                  <span class="pc">{{ fmt.pct(p.ev, 0) }}</span>
                  <span class="rag-w"><span [class]="'stchip ' + st(p)">{{ sched(p) }}</span>@if (p.plannedStart || p.plannedFinish) { <small class="rag-d">({{ fmt.date(p.plannedStart) }} – {{ fmt.date(p.plannedFinish) }})</small> }</span>
                </a>
              }
            </div>
          </section>
        </div>

        <div class="mgrid c2">
          <section class="mcard flush">
            <h2>Falling due in the next 30 days</h2>
            <ul class="dkids bf-due">
              @for (a of dueSoon(); track a.r.id) {
                <li><button type="button" (click)="go(a.r.id)" [class]="a.r.ev > 0 ? 'st-ontrack' : 'st-notdue'">
                  <span class="cd">{{ fmt.long(a.r.baselineFinish).slice(0, -5) }}</span><span class="n">{{ a.r.name }}<small>{{ phaseName(a.r) }}</small></span>
                  <span class="mini"><i [style.width.%]="a.r.ev * 100" [style.background]="hc(a.r.ev)"></i></span><b>{{ fmt.pct(a.r.ev, 0) }}</b></button></li>
              } @empty { <li class="none">Nothing falls due in the next 30 days.</li> }
            </ul>
          </section>
          <section class="mcard flush">
            <h2>Contract milestones <a class="ms-auto hlink no-print" routerLink="/milestones">All details <i class="bi bi-arrow-right"></i></a></h2>
            <table class="mt">
              <thead><tr><th>No.</th><th class="num">Value</th><th>Target</th><th style="min-width:120px">Certified</th><th>Status</th></tr></thead>
              <tbody>
                @for (m of d.money.milestones; track m.no) {
                  <tr class="click" (click)="ms(m)" tabindex="0" (keydown.enter)="ms(m)"><td class="code">M{{ m.no }}</td><td class="num">{{ fmt.crore(m.amount) }}</td><td class="text-nowrap">{{ fmt.long(m.targetDate) }}</td>
                    <td><div class="ms-bar"><i [style.width.%]="m.achievedPct * 100" [style.background]="hc(m.achievedPct)"></i></div><small class="ms-bt">{{ fmt.pct(m.achievedPct) }}</small></td>
                    <td><span [class]="'stchip ' + msSt(m)">{{ m.status }}</span></td></tr>
                }
              </tbody>
            </table>
          </section>
        </div>

        <section class="mcard">
          <h2>Planned and actual progress, cumulative <span class="hint">click a point for that day</span></h2>
          <div class="chart-h"><canvas [mChart]="curve()"></canvas></div>
        </section>
        <p class="bf-method">Progress is the contract value of verified work done; planned % is from the frozen baseline; days behind = today minus the date the plan reached today's progress.</p>
      </article>
    }`,
  host: { class: 'mon-page' },
})
export class BriefPage {
  protected readonly fmt = fmt;
  protected readonly hc = heat;
  private readonly api = inject(MonitorApi);
  private readonly router = inject(Router);
  protected readonly d = signal<Summary | null>(null);
  protected readonly openIssues = signal<Issue[]>([]);
  protected readonly rows = signal<GanttRow[]>([]);
  protected readonly error = signal<string | null>(null);

  private readonly tree = computed(() => new Tree(sortRows(this.rows())));
  protected readonly phases = computed(() => this.d()?.phases.filter(p => p.kind !== 'Summary') ?? []);
  protected readonly behind = computed(() => this.phases().filter(p => p.rag === 'Red'));
  protected readonly issues = computed(() => this.openIssues().filter(i => i.severity === 'High' || i.severity === 'Critical' || i.pastDue).slice(0, 5));
  protected readonly topAlerts = computed(() => (this.d()?.alerts ?? []).filter(a => a.severity === 'High').slice(0, 6 - Math.min(5, this.issues().length)));
  protected readonly curve = computed(() => { const d = this.d(); return d ? sCurveConfig(d.series, d.asOf, { onPick: date => this.router.navigate(['/day', date > d.asOf ? d.asOf : date]) }) : null; });

  protected readonly headline = computed(() => {
    const d = this.d(); if (!d) return '';
    const c = this.phases().find(p => p.code === '8');
    return `${fmt.delay(d.overall.delayDays)} the approved plan (SPI ${d.overall.spi?.toFixed(2) ?? '-'}).` +
      (c ? ` Construction, ${c.projectWeightPct.toFixed(1)}% of the contract value, is ${fmt.pct(c.ev)} done against ${fmt.pct(c.pv)} planned.` : '');
  });
  protected readonly time = computed(() => {
    const p = this.d()?.project; const t = dayNum(this.d()?.asOf ?? isoOf(0));
    if (!p?.['ContractStart'] || !p['ContractFinish']) return { used: 0, left: 0 };
    const s = dayNum(p['ContractStart']), f = dayNum(p['ContractFinish']);
    return { used: Math.min(1, Math.max(0, (t - s) / (f - s))), left: Math.max(0, f - t) };
  });
  protected readonly dueSoon = computed(() => {
    const t = dayNum(this.d()?.asOf ?? '2000-01-01');
    return this.tree().acts.filter(a => !a.done && a.f >= t && a.f <= t + 30).sort((a, b) => a.f - b.f).slice(0, 8);
  });

  protected readonly spiNow = computed(() => this.d()?.overall.spi?.toFixed(2) ?? '-');

  constructor() {
    effect(() => {
      this.api.version();
      this.api.summary().then(d => { this.d.set(d); this.error.set(null); }, e => this.error.set(errorText(e)));
      this.api.issues(true).then(i => this.openIssues.set(i), () => {});
      this.api.gantt(10).then(r => this.rows.set(r), () => {});
    });
  }

  protected phaseId(code: string): number | null { return this.d()?.phases.find(p => p.code === code)?.id ?? null; }
  protected phaseName(r: GanttRow): string { return this.tree().phaseOf(r).name; }
  protected sched(p: NodeRow): string { return p.rag === 'Red' || p.rag === 'Amber' || p.rag === 'NotDue' ? scheduleText(p) : RAG_LABEL[p.rag]; }
  protected st(p: NodeRow): string { return { Complete: 'st-done', Green: 'st-ontrack', Amber: 'st-slip', Red: 'st-behind', NotDue: 'st-notdue' }[p.rag]; }
  protected msSt(m: Milestone): string { return m.achievedPct >= 0.9999 ? 'st-done' : m.status === 'Overdue' ? 'st-behind' : m.status === 'In progress' ? 'st-ontrack' : 'st-notdue'; }
  protected ms(m: Milestone): void { this.router.navigate(['/milestones'], { fragment: 'm-' + m.no }); }
  protected go(id: number): void { this.router.navigate(['/phase', id]); }
}

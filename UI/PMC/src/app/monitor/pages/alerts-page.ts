import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Alert, MonitorApi, errorText } from '../api';
import { fmt } from '../ui';
import { ViewTabs } from './view-tabs';

const RULES: Record<string, string> = {
  overdue: 'Beyond targeted completion', 'not-started': 'Due, not commenced', pace: 'Progress rate below plan', stale: 'No recent progress update',
  verify: 'Waiting for verification', trend: 'Falling behind faster', billing: 'Billing ahead of work', milestone: 'Milestones', issue: 'Issues overdue',
};

/** Every alert the system raised from today's data, grouped and filterable. */
@Component({
  selector: 'm-alerts-page',
  imports: [RouterLink, ViewTabs],
  template: `
    <m-view-tabs />
    <section class="mcard">
      <div class="d-flex flex-wrap gap-2 align-items-center">
        <h1 class="me-auto">Alerts ({{ shown().length }})</h1>
        <select class="form-select form-select-sm w-auto" [value]="sev()" (change)="sev.set($any($event.target).value)" aria-label="Severity">
          <option value="">All severities</option><option>High</option><option>Medium</option><option>Low</option></select>
      </div>
      <div class="views mt-2">
        <a href="" [class.on]="!rule()" (click)="$event.preventDefault(); rule.set('')">All</a>
        @for (r of ruleCounts(); track r.key) { <a href="" [class.on]="rule() === r.key" (click)="$event.preventDefault(); rule.set(r.key)">{{ r.label }} ({{ r.n }})</a> }
      </div>
    </section>
    @if (error()) { <div class="err">{{ error() }}</div> }
    <section class="mcard">
      <ul class="alerts">
        @for (a of shown(); track $index) {
          <li [class]="'sev-' + a.severity"><i class="bi" [class]="a.severity === 'High' ? 'bi-exclamation-octagon-fill' : a.severity === 'Medium' ? 'bi-exclamation-triangle-fill' : 'bi-info-circle-fill'"></i>
            @if (a.workItemId) { <a [routerLink]="['/phase', a.workItemId]"><b>{{ nc(a.title) }}</b></a> } @else { <b>{{ nc(a.title) }}</b> }
            <span>{{ a.severity }} · {{ label(a.rule) }} · {{ nc(a.detail) }}</span></li>
        } @empty { <li class="sev-Low"><b>No alerts</b><span>Nothing matches.</span></li> }
      </ul>
    </section>`,
  host: { class: 'mon-page' },
})
export class AlertsPage {
  /** item codes (8.1.1, 8.1.1.1) left out of the text */
  protected nc(s: string | null | undefined): string { return (s ?? '').replace(/^\d+(?:\.\d+)+\s+/, '').replace(/\b\d+(?:\.\d+){2,}\s+/g, '').replace(/ under \d+(?:\.\d+)+/g, ' in the same work group').replace(/\s{2,}/g, ' '); }
  protected readonly fmt = fmt;
  private readonly api = inject(MonitorApi);
  protected readonly all = signal<Alert[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly sev = signal('');
  protected readonly rule = signal('');
  protected readonly shown = computed(() => this.all().filter(a => (!this.sev() || a.severity === this.sev()) && (!this.rule() || a.rule === this.rule())));
  protected readonly ruleCounts = computed(() => Object.entries(RULES).map(([key, label]) => ({ key, label, n: this.all().filter(a => a.rule === key).length })).filter(r => r.n));
  protected label(r: string): string { return RULES[r] ?? r; }
  constructor() {
    effect(() => { this.api.version(); this.api.alerts().then(a => { this.all.set(a); this.error.set(null); }, e => this.error.set(errorText(e))); });
  }
}

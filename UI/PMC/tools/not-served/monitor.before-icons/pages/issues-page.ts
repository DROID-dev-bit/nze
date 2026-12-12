import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Auth, Issue, MonitorApi, WorkItemEdit, errorText } from '../api';
import { fmt, today } from '../ui';
import { ViewTabs } from './view-tabs';

/** Hindrance / issue register with owner, due date and escalation (PRAGATI-style follow-up). */
@Component({
  selector: 'm-issues-page',
  imports: [RouterLink, FormsModule, ViewTabs],
  template: `
    <m-view-tabs />
    <section class="mcard">
      <div class="d-flex flex-wrap gap-2 align-items-center">
        <h1 class="me-auto"><i class="bi bi-flag"></i> Issues and hindrances</h1>
        <div class="btn-group btn-group-sm">
          <button class="btn" [class.btn-primary]="onlyOpen()" [class.btn-outline-primary]="!onlyOpen()" (click)="onlyOpen.set(true)">Open ({{ openCount() }})</button>
          <button class="btn" [class.btn-primary]="!onlyOpen()" [class.btn-outline-primary]="onlyOpen()" (click)="onlyOpen.set(false)">All ({{ all().length }})</button>
        </div>
        @if (auth.canEnter()) { <button class="btn btn-sm btn-primary" (click)="startNew()"><i class="bi bi-plus-lg"></i> Raise an issue</button> }
      </div>
      @if (!auth.loggedIn()) { <p class="small text-muted mb-0 mt-1">Details and escalation are visible after login.</p> }
    </section>
    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (form) {
      <section class="mcard">
        <h2>{{ form.id ? 'Update issue' : 'Raise an issue' }}</h2>
        <form class="mform" (ngSubmit)="save()">
          <div class="wide"><label for="iT">Title</label><input id="iT" class="form-control form-control-sm" name="t" [(ngModel)]="form.title" required></div>
          <div class="wide"><label for="iW">Activity affected</label><select id="iW" class="form-select form-select-sm" name="w" [(ngModel)]="form.workItemId">
            <option [ngValue]="null">— whole project —</option>@for (w of items(); track w.id) { <option [ngValue]="w.id">{{ w.code }} {{ w.name }}</option> }</select></div>
          <div><label for="iO">Owner (who must act)</label><input id="iO" class="form-control form-control-sm" name="o" [(ngModel)]="form.owner"></div>
          <div><label for="iS">Severity</label><select id="iS" class="form-select form-select-sm" name="s" [(ngModel)]="form.severity"><option>Low</option><option>Medium</option><option>High</option><option>Critical</option></select></div>
          <div><label for="iR">Raised on</label><input id="iR" type="date" class="form-control form-control-sm" name="r" [(ngModel)]="form.raisedOn"></div>
          <div><label for="iD">Due by</label><input id="iD" type="date" class="form-control form-control-sm" name="d" [(ngModel)]="form.dueOn"></div>
          <div><label for="iE">Escalated to</label><input id="iE" class="form-control form-control-sm" name="e" [(ngModel)]="form.escalatedTo"></div>
          <div><label for="iC">Closed on</label><input id="iC" type="date" class="form-control form-control-sm" name="c" [(ngModel)]="form.closedOn"></div>
          <div class="wide"><label for="iX">Details</label><textarea id="iX" rows="2" class="form-control form-control-sm" name="x" [(ngModel)]="form.details"></textarea></div>
          <div class="wide"><button class="btn btn-sm btn-primary">Save</button> <button type="button" class="btn btn-sm btn-outline-secondary" (click)="form = null">Cancel</button></div>
        </form>
      </section>
    }
    <section class="mcard flush">
      <div class="tscroll" style="max-height:none">
        <table class="mt">
          <thead><tr><th>Severity</th><th>Issue</th><th>Activity</th><th>Owner</th><th>Raised</th><th>Due</th><th class="num">Age</th><th>Status</th>@if (auth.canEnter()) { <th></th> }</tr></thead>
          <tbody>
            @for (i of shown(); track i.id) {
              <tr>
                <td><span class="pill" [class.rejected]="i.open && (i.severity === 'High' || i.severity === 'Critical')" [class.draft]="i.open && i.severity === 'Medium'">{{ i.severity }}</span></td>
                <td class="nm"><b>{{ i.title }}</b>@if (i.details) { <small>{{ i.details }}</small> }@if (i.escalatedTo) { <small>Escalated to {{ i.escalatedTo }}</small> }</td>
                <td>@if (i.workItemId) { <a [routerLink]="['/phase', i.workItemId]">{{ i.itemCode }} {{ i.itemName }}</a> } @else { Whole project }</td>
                <td>{{ i.owner }}</td><td class="text-nowrap">{{ fmt.date(i.raisedOn) }}</td>
                <td class="text-nowrap" [style.color]="i.pastDue ? '#b03a3a' : null">{{ fmt.date(i.dueOn) }}{{ i.pastDue ? ' ⚠' : '' }}</td>
                <td class="num">{{ i.ageDays }} d</td>
                <td>{{ i.open ? 'Open' : 'Closed ' + fmt.date(i.closedOn) }}</td>
                @if (auth.canEnter()) { <td><button class="btn btn-sm btn-link p-0" (click)="edit(i)">Update</button></td> }
              </tr>
            } @empty { <tr><td colspan="9" class="empty px-3">No issues.</td></tr> }
          </tbody>
        </table>
      </div>
    </section>`,
  host: { class: 'mon-page' },
})
export class IssuesPage {
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  protected readonly all = signal<Issue[]>([]);
  protected readonly items = signal<WorkItemEdit[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly onlyOpen = signal(true);
  protected readonly openCount = computed(() => this.all().filter(i => i.open).length);
  protected readonly shown = computed(() => this.all().filter(i => !this.onlyOpen() || i.open));
  protected form: any = null;

  constructor() {
    effect(() => { this.api.version(); this.api.issues().then(i => { this.all.set(i); this.error.set(null); }, e => this.error.set(errorText(e))); });
  }
  private async ensureItems(): Promise<void> { if (!this.items().length) this.items.set(await this.api.items()); }
  protected async startNew(): Promise<void> { await this.ensureItems(); this.form = { title: '', workItemId: null, owner: '', severity: 'Medium', raisedOn: today(), dueOn: '', escalatedTo: '', closedOn: '', details: '' }; }
  protected async edit(i: Issue): Promise<void> { await this.ensureItems(); this.form = { ...i, dueOn: i.dueOn ?? '', closedOn: i.closedOn ?? '' }; }
  protected async save(): Promise<void> {
    const f = this.form; const body = { ...f, dueOn: f.dueOn || null, closedOn: f.closedOn || null, raisedOn: f.raisedOn || null };
    try { f.id ? await this.api.updateIssue(f.id, body) : await this.api.addIssue(body); this.form = null; this.api.changed(); }
    catch (e) { alert(errorText(e)); }
  }
}

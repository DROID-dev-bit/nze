import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Attachment, Auth, HOSTED, MonitorApi, MonthlyReport, errorText } from '../api';
import { AttList } from '../att-list';
import { fmt, today } from '../ui';
import { ViewTabs } from './view-tabs';

/** the first month a report is due for (the project started on 3 June 2026) */
const FIRST_MONTH = '2026-06';
const PROJECT_NAME = 'Construction of Elevated Rotary Flyover at IOC Junction and Additional 2-Lane ROB at Baiyyappanahalli';
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
type Org = 'PMC' | 'EPC';
const ORGS: Org[] = ['PMC', 'EPC'];
const ORG_NAME: Record<Org, string> = { PMC: 'Project Management Consultant', EPC: 'EPC Contractor' };
const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 10_000_000;

interface MonthBlock { key: string; title: string; short: string; report: MonthlyReport | null; other: MonthlyReport | null }
/** an action open on one month's report: reject or delete (both need a reason), or adding files */
interface Act { id: number; kind: 'reject' | 'delete' | 'files'; busy: boolean; msg: string | null; files: File[] }

const pad = (n: number) => String(n).padStart(2, '0');
const monthTitle = (key: string) => `${MONTHS[+key.slice(5, 7) - 1]} ${key.slice(0, 4)}`;
const monthShort = (key: string) => { const n = MONTHS[+key.slice(5, 7) - 1]; return `${n[0]}${n.slice(1, 3).toLowerCase()} ${key.slice(0, 4)}`; };

/**
 * Monthly progress: one report per organisation (PMC, EPC) per month from June 2026, chosen with the two tabs. Each month is a
 * block, newest first, in the look of the daily register: the summary of the work done, key achievements, hindrances / delays
 * with their reasons, the plan for the next month and the attached report PDF and photos — or "No report submitted yet".
 * Engineers submit their own organisation's report (an admin either), PMC verifies it (someone other than the author); a change
 * or a deletion needs a reason, and the server keeps every change in the audit log. Visitors and the hosted copy see verified
 * reports only (GET /monitor/monthly, captured like every other public answer); a month prints on its own.
 */
@Component({
  selector: 'm-monthly-page',
  imports: [FormsModule, RouterLink, ViewTabs, AttList],
  template: `
    <m-view-tabs />
    <section class="mcard rg-head mr-head no-print">
      <div>
        <h1>Monthly progress</h1>
        <p>The monthly register, kept like the daily register: one row per month since June 2026, with the PMC and the EPC monthly activity side by side — work done, hindrances, plan for the next month and delay reason, with the report PDF and photos. Each entry shows whether PMC has verified it.</p>
      </div>
      <div class="rg-tools">
        <a class="btn btn-sm btn-outline-secondary" routerLink="/register"><i class="bi bi-clipboard-check"></i> Daily register</a>
      </div>
      @if (canWrite('PMC') || canWrite('EPC')) {
      <div class="mr-tabs" role="tablist" aria-label="Organisation">
        @for (o of orgs; track o) {
          <button type="button" role="tab" [attr.aria-selected]="org() === o" [class.on]="org() === o" (click)="pickOrg(o)">
            <b>{{ o }}</b><small>{{ orgName[o] }}</small><span class="mr-n">{{ count(o) }} of {{ keys().length }}</span>
          </button>
        }
      </div>
      }
      <nav class="rg-jump" aria-label="Months">
        <span>Jump to</span>
        @for (m of months(); track m.key) { <a href="#" [class.has]="!!m.report" (click)="$event.preventDefault(); jump(m.key)">{{ m.short }}</a> }
      </nav>
    </section>

    @if (canWrite(org())) {
      <section class="mcard rg-form mr-form no-print" id="mr-form">
        <h2>{{ current() ? 'Change' : 'Add' }} the {{ org() }} monthly activity</h2>
        <form (ngSubmit)="save()" class="rg-grid">
          <label class="rg-date">Month
            <select class="form-select form-select-sm" name="month" [ngModel]="month()" (ngModelChange)="pickMonth($event)">
              @for (k of keys(); track k) { <option [value]="k">{{ monthShort(k) }}{{ reportOf(k, org()) ? ' · ' + stateText(reportOf(k, org())!) : '' }}</option> }
            </select></label>
          <label class="rg-wide">Work done in the month
            <textarea class="form-control" name="summary" rows="4" [(ngModel)]="summary" required maxlength="6000" placeholder="Activities, locations and quantities done in the month"></textarea></label>
          <label>Hindrances <small>(optional)</small>
            <textarea class="form-control" name="hind" rows="3" [(ngModel)]="hindrances" maxlength="4000" placeholder="What held the work up"></textarea></label>
          <label>Plan for next month <small>(optional)</small>
            <textarea class="form-control" name="plan" rows="3" [(ngModel)]="plan" maxlength="4000" placeholder="Work planned for the next month"></textarea></label>
          <label class="rg-wide">Delay reason <small>(optional)</small>
            <input class="form-control form-control-sm" name="delay" [(ngModel)]="delayReason" maxlength="4000" placeholder="Why the month's target was not met"></label>
          <label class="rg-wide">Attach PDFs or photos <small>(optional; e.g. the monthly progress report PDF; up to 10 MB each)</small>
            <input type="file" class="form-control form-control-sm" name="files" multiple accept="application/pdf,image/jpeg,image/png,image/webp" (change)="choose($event)"></label>
          @if (current(); as c) {
            <label class="rg-wide">Reason for the change
              <input class="form-control form-control-sm" name="reason" [(ngModel)]="reason" maxlength="300" placeholder="e.g. figures corrected after the site meeting"></label>
          }
          <div class="rg-act">
            @if (current(); as c) { <span class="pill" [class.verified]="c.state === 'Verified'" [class.draft]="c.state === 'Draft'" [class.rejected]="c.state === 'Rejected'">{{ stateText(c) }}</span> }
            <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy() || !summary.trim() || locked() || (!!current() && !reason.trim())">
              {{ busy() ? 'Saving…' : current() ? 'Save changes' : 'Save' }}</button>
            @if (current()) { <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="busy()" (click)="fill(current())">Undo my changes</button> }
            @if (msg()) { <span class="rg-msg">{{ msg() }}</span> }
          </div>
          @if (locked()) { <p class="rg-note">This report is verified and can no longer be changed. Ask PMC to send it back if it needs a correction.</p> }
          @else if (current()) { <p class="rg-note">Saving a change sends the report back to PMC for verification.</p> }
          @else { <p class="rg-note">Submitted reports show as "Awaiting PMC verification" until a PMC verifier checks them.</p> }
        </form>
      </section>
    }

    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (list() === null && !error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
    @if (list() !== null) {
      <section class="mcard rg-month mr-reg">
        <header class="rg-mh no-print">
          <h2>Monthly Register</h2>
          <button type="button" class="btn btn-sm btn-outline-secondary ms-auto" (click)="printAll()"><i class="bi bi-printer"></i> Print</button>
        </header>
        <table class="mr-r">
          <thead>
            <tr class="mr-ph"><th colspan="4"><b>Monthly Register</b><span>{{ projectName }}</span></th></tr>
            <tr><th class="c-sl">Sl. No.</th><th class="c-m">Month</th><th>Monthly activity — PMC</th><th>Monthly activity — EPC</th></tr>
          </thead>
          <tbody>
            @for (k of asc(); track k; let i = $index) {
              <tr [id]="'mr-' + k">
                <td class="c-sl">{{ i + 1 }}</td>
                <td class="c-m"><b>{{ monthShort(k) }}</b></td>
                @for (o of orgs; track o) {
                  @let r = reportOf(k, o);
                  <td class="c-a" [attr.data-org]="o">
                    @if (r) {
                      <p class="wd">{{ r.summary || '—' }}@if (r.achievements) { <br>{{ r.achievements }} }</p>
                      @if (r.hindrances) { <p class="sm"><b>Hindrances:</b> {{ r.hindrances }}</p> }
                      @if (r.planNextMonth) { <p class="sm"><b>Plan for next month:</b> {{ r.planNextMonth }}</p> }
                      @if (r.delayReason) { <p class="sm"><b>Delay reason:</b> {{ r.delayReason }}</p> }
                      @if (r.attachments.length) { <m-att-list [files]="r.attachments" [canRemove]="canRemoveFile" [remover]="removeFile" /> }
                      <div class="st"><span class="pill" [class.verified]="r.state === 'Verified'" [class.draft]="r.state === 'Draft'" [class.rejected]="r.state === 'Rejected'">{{ stateText(r) }}</span>
                        <small>{{ r.enteredBy }} · {{ ist(r.updatedAt) }}</small></div>
                      @if (!hosted && (canVerifyR(r) || canRejectR(r) || canChange(r) || canDelete(r))) {
                        <div class="mr-acts no-print">
                          @if (canVerifyR(r)) { <button type="button" class="btn btn-sm btn-success" [disabled]="busy()" (click)="verify(r)"><i class="bi bi-check2-circle"></i> Verify</button> }
                          @if (canRejectR(r)) { <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="busy()" (click)="openAct(r, 'reject')">Send back…</button> }
                          @if (canChange(r)) {
                            <button type="button" class="btn btn-sm btn-outline-secondary" title="Change" (click)="editFor(k, o)"><i class="bi bi-pencil"></i></button>
                            <button type="button" class="btn btn-sm btn-outline-secondary" title="Add files" (click)="openAct(r, 'files')"><i class="bi bi-paperclip"></i></button>
                          }
                          @if (canDelete(r)) { <button type="button" class="btn btn-sm btn-outline-danger" title="Delete" (click)="openAct(r, 'delete')"><i class="bi bi-trash"></i></button> }
                        </div>
                        @if (act()?.id === r.id) {
                          <div class="mr-act no-print" [class.bad]="act()!.kind !== 'files'">
                            @if (act()!.kind === 'files') {
                              <input type="file" class="form-control form-control-sm" multiple accept="application/pdf,image/jpeg,image/png,image/webp" (change)="chooseAct($event)" [disabled]="act()!.busy">
                              <button type="button" class="btn btn-sm btn-primary" [disabled]="act()!.busy || !act()!.files.length" (click)="addFiles(r)"><i class="bi bi-upload"></i> {{ act()!.busy ? 'Uploading…' : 'Upload' }}</button>
                            } @else {
                              <input class="form-control form-control-sm" [(ngModel)]="why" name="why" maxlength="300" [placeholder]="act()!.kind === 'reject' ? 'Reason for sending it back' : 'Reason for deleting'">
                              <button type="button" class="btn btn-sm" [class.btn-danger]="act()!.kind === 'delete'" [class.btn-warning]="act()!.kind === 'reject'" [disabled]="act()!.busy || !why.trim()" (click)="act()!.kind === 'reject' ? reject(r) : remove(r)">
                                {{ act()!.busy ? 'Please wait…' : act()!.kind === 'reject' ? 'Send back' : 'Delete' }}</button>
                            }
                            <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="act()!.busy" (click)="act.set(null)">Cancel</button>
                            @if (act()!.msg) { <span class="rg-msg">{{ act()!.msg }}</span> }
                          </div>
                        }
                      }
                    } @else {
                      <span class="none">—</span>
                      @if (canWrite(o)) { <button type="button" class="btn btn-sm btn-outline-primary add no-print" (click)="editFor(k, o)"><i class="bi bi-plus-lg"></i> Add</button> }
                    }
                  </td>
                }
              </tr>
            }
          </tbody>
        </table>
      </section>
    }
`,
  styles: [`
    .rg-head { display: grid; grid-template-columns: 1fr auto; gap: 10px 16px; align-items: start; }
    .rg-tools { display: flex; gap: 8px; }
    .mr-tabs { grid-column: 1 / -1; display: inline-flex; gap: 0; border: 1px solid var(--line-2); border-radius: 10px; overflow: hidden; width: max-content; max-width: 100%; background: var(--surface); }
    .mr-tabs button { display: grid; grid-template-columns: auto auto; column-gap: 10px; align-items: baseline; text-align: left; border: 0; background: none; padding: 8px 18px; color: var(--ink-2); }
    .mr-tabs button + button { border-left: 1px solid var(--line-2); }
    .mr-tabs button b { font-size: .98rem; color: var(--navy); }
    .mr-tabs button small { font-size: .74rem; color: var(--ink-3); }
    .mr-tabs button .mr-n { grid-column: 1 / -1; font-size: .7rem; color: var(--ink-3); }
    .mr-tabs button:hover { background: var(--hover); }
    .mr-tabs button.on { background: var(--navy); }
    .mr-tabs button.on b, .mr-tabs button.on small, .mr-tabs button.on .mr-n { color: #fff; }
    .mr-tabs button:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
    .rg-jump { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 4px; font-size: .8rem; }
    .rg-jump > span { color: var(--ink-3); font-weight: 600; margin-right: 4px; }
    .rg-jump a { padding: 3px 9px; border-radius: 99px; border: 1px solid var(--line-2); color: var(--ink-3); text-decoration: none; background: var(--surface); }
    .rg-jump a.has { color: var(--navy); font-weight: 600; }
    .rg-jump a:hover { color: var(--navy); background: var(--hover); }
    .mr-form select { max-width: 260px; }
    .rg-month { padding: 0; overflow: hidden; scroll-margin-top: 70px; }
    .rg-mh { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; padding: 12px 16px; border-bottom: 1px solid var(--line); background: var(--th-bg); }
    .rg-mh h2 { margin: 0; font-size: 1.02rem; font-weight: 700; letter-spacing: .02em; color: var(--navy); }
    .mr-other { font-size: .76rem; color: var(--ink-3); text-decoration: none; border: 1px dashed var(--line-2); border-radius: 99px; padding: 1px 6px 1px 9px; }
    .mr-other:hover { color: var(--navy); border-style: solid; background: var(--surface); }
    .mr-t { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: .86rem; }
    .mr-t col.c-h { width: 220px; }
    .mr-t tr.mr-ph { display: none; }
    .mr-t th[scope=row] { background: var(--th-bg); color: var(--ink-2); font-size: .78rem; font-weight: 600; text-align: left; vertical-align: top; padding: 9px 14px; border-bottom: 1px solid var(--line); }
    .mr-t td { padding: 9px 14px; border-bottom: 1px solid var(--line); vertical-align: top; color: var(--ink); }
    .mr-t tbody tr:last-child td, .mr-t tbody tr:last-child th { border-bottom: 0; }
    .mr-t td p { margin: 0; white-space: pre-line; overflow-wrap: anywhere; line-height: 1.5; }
    .mr-meta td { font-size: .8rem; color: var(--ink-2); display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
    .mr-meta td b { font-weight: 600; }
    .mr-rej { color: var(--bad, #b42318); }
    .mr-empty td { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; color: var(--ink-3); padding: 14px 16px; }
    .mr-empty td i { margin-right: 4px; }
    .none { color: var(--ink-3); }
    .mr-acts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 16px; border-top: 1px solid var(--line); background: var(--surface); }
    .mr-act { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; padding: 10px 16px; border-top: 1px solid var(--line); background: var(--th-bg); }
    .mr-act.bad { background: var(--bad-bg); }
    .mr-act label { flex: 1; min-width: 260px; display: flex; flex-direction: column; gap: 3px; font-size: .74rem; font-weight: 600; color: var(--ink-2); }
    .mr-act label small { font-weight: 400; color: var(--ink-3); }
    @media (max-width: 767px) { .mr-t col.c-h { width: 118px; } .mr-tabs button { padding: 8px 12px; } .mr-tabs button small { display: none; } }
    .mr-r { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: .86rem; }
    .mr-r th { background: var(--th-bg); color: var(--ink-2); font-size: .8rem; font-weight: 700; text-align: center; padding: 9px 10px; border: 1px solid var(--line); }
    .mr-r tr.mr-ph { display: none; }
    .mr-r td { border: 1px solid var(--line); padding: 9px 12px; vertical-align: top; }
    .mr-r .c-sl { width: 70px; text-align: center; }
    .mr-r .c-m { width: 120px; text-align: center; }
    .mr-r td.c-a p { margin: 0 0 4px; white-space: pre-line; overflow-wrap: anywhere; line-height: 1.45; }
    .mr-r td.c-a p.sm { font-size: .78rem; color: var(--ink-2); }
    .mr-r td.c-a .st { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 6px; font-size: .74rem; color: var(--ink-3); }
    .mr-r td.c-a .add { margin-left: 8px; padding: 1px 8px; }
    .mr-r .mr-acts, .mr-r .mr-act { padding: 6px 0 0; border: 0; background: none; gap: 6px; }
    .mr-r .mr-act input { flex: 1; min-width: 160px; }
    @media (max-width: 767px) {
      .mr-r, .mr-r tbody, .mr-r tr, .mr-r td { display: block; width: auto !important; }
      .mr-r thead { display: none; }
      .mr-r tr { border-bottom: 2px solid var(--line-2); }
      .mr-r td.c-sl { display: none; }
      .mr-r td.c-m { text-align: left; background: var(--th-bg); }
      .mr-r td.c-a::before { content: 'Monthly activity — ' attr(data-org); display: block; font-size: .7rem; font-weight: 700; color: var(--ink-3); margin-bottom: 4px; }
    }
    /* on paper: src/styles/print.css (monthly progress) */
  `],
  host: { class: 'mon-page rg-page mr-page' },
})
export class MonthlyPage {
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly hosted = HOSTED;
  protected readonly orgs = ORGS;
  protected readonly orgName = ORG_NAME;
  protected readonly projectName = PROJECT_NAME;
  protected readonly monthShort = monthShort;

  protected readonly list = signal<MonthlyReport[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  /** the organisation shown (the tabs): ?org=, else the user's own, else PMC */
  protected readonly org = signal<Org>(this.startOrg());
  protected readonly otherOrg = computed<Org>(() => this.org() === 'PMC' ? 'EPC' : 'PMC');
  /** every month a report is due for, newest first (June 2026 to the current month) */
  protected readonly keys = computed(() => {
    const out: string[] = [], t = today();
    let y = +t.slice(0, 4), m = +t.slice(5, 7);
    while (`${y}-${pad(m)}` >= FIRST_MONTH) { out.push(`${y}-${pad(m)}`); if (--m === 0) { m = 12; y--; } }
    return out;
  });
  protected readonly months = computed<MonthBlock[]>(() => this.keys().map(k => ({
    key: k, title: monthTitle(k), short: monthShort(k), report: this.reportOf(k, this.org()), other: this.reportOf(k, this.otherOrg()),
  })));

  // ---- the form: the chosen month's report of the shown organisation
  protected readonly month = signal(this.keys()[0]);
  protected readonly current = computed(() => this.reportOf(this.month(), this.org()));
  protected readonly locked = computed(() => this.current()?.state === 'Verified' && !this.auth.isAdmin());
  protected summary = ''; protected achievements = ''; protected hindrances = ''; protected plan = ''; protected delayReason = ''; protected reason = '';
  /** the months oldest first, numbered like the daily register's dates */
  protected readonly asc = computed(() => [...this.keys()].reverse());
  private files: File[] = [];

  protected readonly act = signal<Act | null>(null);
  protected why = '';
  protected readonly printKey = signal<string | null>(null);

  constructor() {
    // one answer for every month (no parameters): the hosted copy has it captured under the same key
    effect(() => { this.api.version(); this.api.monthly().then(r => { this.list.set(r); this.error.set(null); }, e => this.error.set(errorText(e))); });
    // the form follows the chosen month and organisation (and the report once the list has arrived)
    let last = '';
    effect(() => {
      const r = this.current(), key = `${this.org()}|${this.month()}|${r?.id ?? 0}|${r?.updatedAt ?? ''}|${r?.state ?? ''}`;
      if (key !== last) { last = key; this.fill(r); }
    });
  }

  private startOrg(): Org {
    const q = (this.route.snapshot.queryParamMap.get('org') ?? '').toUpperCase();
    if (q === 'PMC' || q === 'EPC') return q;
    const own = this.auth.user()?.organisation;
    return own === 'EPC' ? 'EPC' : 'PMC';
  }

  protected reportOf(key: string, org: string): MonthlyReport | null {
    return (this.list() ?? []).find(r => r.month.slice(0, 7) === key && r.organisation === org) ?? null;
  }
  protected count(org: Org): number { return (this.list() ?? []).filter(r => r.organisation === org && this.keys().includes(r.month.slice(0, 7))).length; }
  /** a server time (UTC) as the India date, e.g. "12 Dec 2026" */
  protected ist(t: string | null): string { return t ? fmt.long(new Date(/Z|[+-]\d\d:\d\d$/.test(t) ? t : t + 'Z').toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) : '-'; }
  protected stateText(r: MonthlyReport): string { return r.state === 'Verified' ? 'Verified' : r.state === 'Rejected' ? 'Sent back' : 'Awaiting PMC verification'; }

  protected pickOrg(o: Org, scrollTo?: string): void {
    this.org.set(o); this.act.set(null); this.msg.set(null);
    this.router.navigate([], { relativeTo: this.route, queryParams: { org: o }, replaceUrl: true });
    if (scrollTo) setTimeout(() => this.jump(scrollTo), 30);
  }
  protected jump(key: string): void { document.getElementById('mr-' + key)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  protected pickMonth(k: string): void { this.month.set(k); this.msg.set(null); }

  // ---- who may do what (never on the hosted copy)
  protected canWrite(org: string): boolean {
    const u = this.auth.user();
    return !this.hosted && !!u && (u.role === 'Admin' || (u.role === 'Engineer' && u.organisation === org));
  }
  protected canChange(r: MonthlyReport): boolean { return this.canWrite(r.organisation) && (r.state !== 'Verified' || this.auth.isAdmin()); }
  protected canDelete(r: MonthlyReport): boolean { return this.canChange(r); }
  protected canVerifyR(r: MonthlyReport): boolean { return r.state === 'Draft' && this.auth.canVerify() && r.enteredBy !== this.auth.user()?.userName; }
  protected canRejectR(r: MonthlyReport): boolean { return r.state !== 'Rejected' && this.auth.canVerify() && (r.enteredBy !== this.auth.user()?.userName || this.auth.isAdmin()); }
  protected readonly canRemoveFile = (a: Attachment): boolean => !this.hosted && (this.auth.isAdmin() || a.uploadedBy === this.auth.user()?.userName);
  protected readonly removeFile = async (a: Attachment, reason: string): Promise<void> => { await this.api.removeMonthlyFile(a.id, reason); this.api.changed(); };

  // ---- submit / change
  protected fill(r: MonthlyReport | null): void {
    this.summary = r?.summary ?? ''; this.achievements = r?.achievements ?? ''; this.hindrances = r?.hindrances ?? ''; this.plan = r?.planNextMonth ?? ''; this.delayReason = r?.delayReason ?? ''; this.reason = '';
  }
  /** open the form on a month for one organisation (the Add / Change buttons in the register) */
  protected editFor(key: string, o: Org): void { if (this.org() !== o) this.pickOrg(o); this.edit(key); }
  protected printAll(): void { this.act.set(null); setTimeout(() => window.print(), 50); }
  protected edit(key: string): void {
    this.month.set(key); this.msg.set(null);
    setTimeout(() => document.getElementById('mr-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  }
  protected choose(ev: Event): void {
    const picked = [...((ev.target as HTMLInputElement).files ?? [])];
    const bad = picked.filter(f => !FILE_TYPES.includes(f.type) || f.size > MAX_BYTES);
    this.files = picked.filter(f => !bad.includes(f));
    this.msg.set(bad.length ? `Left out (PDF, JPG, PNG or WEBP up to 10 MB only): ${bad.map(f => f.name).join(', ')}` : null);
  }
  protected async save(): Promise<void> {
    if (!this.summary.trim() || this.locked()) return;
    const cur = this.current();
    if (cur && !this.reason.trim()) return;
    this.busy.set(true); this.msg.set(null);
    let done = 0;
    try {
      const r = await this.api.saveMonthly({
        id: cur?.id ?? 0, month: this.month(), organisation: this.org(), summary: this.summary.trim(), achievements: this.achievements.trim() || null,
        hindrances: this.hindrances.trim() || null, planNextMonth: this.plan.trim() || null, delayReason: this.delayReason.trim() || null, reason: cur ? this.reason.trim() : undefined,
      });
      for (const f of this.files) { await this.api.uploadMonthly(r.id, f); done++; }
      this.files = [];
      const input = document.querySelector<HTMLInputElement>('.mr-form input[type=file]'); if (input) input.value = '';
      this.msg.set(cur ? 'Saved. It goes to PMC for verification again.' : 'Saved. It shows as "Awaiting PMC verification" until a PMC verifier checks it.');
      this.api.changed();
    } catch (e) { this.msg.set((done ? `${done} file${done === 1 ? '' : 's'} uploaded. ` : '') + errorText(e)); if (done) this.api.changed(); }
    finally { this.busy.set(false); }
  }

  // ---- verify, send back, delete, add files
  protected openAct(r: MonthlyReport, kind: Act['kind']): void { this.why = ''; this.act.set(this.act()?.id === r.id && this.act()?.kind === kind ? null : { id: r.id, kind, busy: false, msg: null, files: [] }); }
  protected async verify(r: MonthlyReport): Promise<void> {
    this.busy.set(true);
    try { await this.api.verifyMonthly(r.id); this.api.changed(); } catch (e) { alert(errorText(e)); } finally { this.busy.set(false); }
  }
  private async run(fn: () => Promise<unknown>): Promise<void> {
    const a = this.act(); if (!a) return;
    this.act.set({ ...a, busy: true, msg: null });
    try { await fn(); this.act.set(null); this.api.changed(); }
    catch (e) { this.act.set({ ...a, busy: false, msg: errorText(e) }); }
  }
  protected reject(r: MonthlyReport): Promise<void> { return this.run(() => this.api.rejectMonthly(r.id, this.why.trim())); }
  protected remove(r: MonthlyReport): Promise<void> { return this.run(() => this.api.deleteMonthly(r.id, this.why.trim())); }
  protected chooseAct(ev: Event): void {
    const a = this.act(); if (!a) return;
    const picked = [...((ev.target as HTMLInputElement).files ?? [])];
    const bad = picked.filter(f => !FILE_TYPES.includes(f.type) || f.size > MAX_BYTES);
    this.act.set({ ...a, files: picked.filter(f => !bad.includes(f)), msg: bad.length ? `Left out (PDF, JPG, PNG or WEBP up to 10 MB only): ${bad.map(f => f.name).join(', ')}` : null });
  }
  protected addFiles(r: MonthlyReport): Promise<void> {
    const files = this.act()?.files ?? [];
    return this.run(async () => { for (const f of files) await this.api.uploadMonthly(r.id, f); });
  }

  // ---- printing: one month (A4 portrait, the shown organisation's report)
  protected printMonth(key: string): void {
    this.act.set(null);
    this.printKey.set(key);
    document.body.classList.add('rg-printing', 'rg-one');
    const done = () => { document.body.classList.remove('rg-printing', 'rg-one'); this.printKey.set(null); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 50);
  }
}

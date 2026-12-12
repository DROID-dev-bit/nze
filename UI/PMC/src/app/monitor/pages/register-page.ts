import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Attachment, Auth, Diary, HOSTED, MonitorApi, RegisterLine, errorText } from '../api';
import { AttList } from '../att-list';
import { fmt, today } from '../ui';
import { ViewTabs } from './view-tabs';

/** the first day of work on the project: the register starts here */
const PROJECT_START = '2026-06-03';
const PROJECT_NAME = 'Construction of Elevated Rotary Flyover at IOC Junction and Additional 2-Lane ROB at Baiyyappanahalli';
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORGS = ['EPC', 'PMC'];
/** what can be attached to a day's entry (the API's rule) */
const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 10_000_000;

type DayKind = 'past' | 'today' | 'future' | 'before';
interface DayRow { sl: number; iso: string; date: string; wd: string; kind: DayKind; lines: RegisterLine[] }
interface MonthBlock { key: string; title: string; short: string; days: DayRow[]; written: number; open: number }
/** the inline editor of one date (admins) */
interface Edit { iso: string; org: string; busy: boolean; msg: string | null; deleting?: boolean }
/** the file upload of one date (engineers: their own organisation; admins: either) */
interface Up { iso: string; org: string; files: File[]; busy: boolean; msg: string | null }

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Daily register: one block per month ("DECEMBER 2026 Register"), the current month first and every earlier month
 * stacked below it back to the project start, each a table of every date of the month — Sl. No. | Date | Daily activity —
 * filled from the site diaries' written progress (work done, with hindrances and the plan for tomorrow as smaller lines).
 * Dates with nothing written show "—"; dates still to come in the current month are greyed. Each month prints on its own
 * (A4 portrait, the month's title and the project's name repeated at the top of every page), or all months together.
 * Admins correct or fill any date back to the project start inline (the site diary save API, as a draft for PMC to verify);
 * engineers add their own organisation's entry with the form. PDFs and photos can be attached to each date's entry
 * (engineers to their own organisation's, admins to either; the entry is opened first when the day has none) and are listed
 * under the day's text; the uploader or an admin may remove one with a reason. The hosted copy shows the register read-only.
 */
@Component({
  selector: 'm-register-page',
  imports: [FormsModule, RouterLink, ViewTabs, AttList],
  template: `
    <m-view-tabs />
    <section class="mcard rg-head no-print">
      <div>
        <h1>Daily register</h1>
        <p>Every date of every month since the project start ({{ fmt.date(start) }}), current month first. The daily activity is the written progress of the site diaries, with the PDFs and photos attached to it; each entry shows whether PMC has verified it.</p>
      </div>
      <div class="rg-tools">
        <a class="btn btn-sm btn-outline-secondary" routerLink="/monthly"><i class="bi bi-journal-text"></i> Monthly progress</a>
        <button type="button" class="btn btn-sm btn-outline-secondary" (click)="printAll()"><i class="bi bi-printer"></i> Print all</button>
      </div>
      <nav class="rg-jump" aria-label="Months">
        <span>Jump to</span>
        <select class="form-select form-select-sm" aria-label="Month" [ngModel]="''" (ngModelChange)="jump($event)">
          <option value="" disabled>Choose a month…</option>
          @for (m of months(); track m.key) { <option [value]="m.key">{{ m.short }}</option> }
        </select>
        @for (m of months(); track m.key) { <a href="#" (click)="$event.preventDefault(); jump(m.key)">{{ m.short }}</a> }
      </nav>
    </section>

    @if (auth.canEnter() && !auth.isAdmin() && !hosted) {
      <section class="mcard rg-form no-print">
        <h2>Add progress for a day</h2>
        <form (ngSubmit)="save()" class="rg-grid">
          <label class="rg-date">Date
            <input type="date" class="form-control form-control-sm" name="date" [max]="todayIso" [ngModel]="date()" (ngModelChange)="pick($event)" required></label>
          <label class="rg-wide">Work done on the day
            <textarea class="form-control" name="work" rows="4" [(ngModel)]="work" required placeholder="What was done on site today: activity, location, quantity"></textarea></label>
          <label>Hindrances <small>(optional)</small>
            <textarea class="form-control" name="hind" rows="2" [(ngModel)]="hind" placeholder="Anything that held the work up"></textarea></label>
          <label>Plan for tomorrow <small>(optional)</small>
            <textarea class="form-control" name="plan" rows="2" [(ngModel)]="plan" placeholder="Work planned for the next day"></textarea></label>
          <label>Delay reason <small>(optional)</small>
            <textarea class="form-control" name="delay" rows="2" [(ngModel)]="delay" placeholder="Why work was held up or behind plan"></textarea></label>
          <div class="rg-act">
            @if (existing(); as e) { <span class="pill" [class.verified]="e.state === 'Verified'" [class.draft]="e.state === 'Draft'" [class.rejected]="e.state === 'Rejected'">{{ e.state === 'Draft' ? 'Draft saved' : e.state }}</span> }
            <button type="submit" class="btn btn-sm btn-primary" [disabled]="busy() || !work.trim() || existing()?.state === 'Verified'">{{ existing() ? 'Update entry' : 'Save entry' }}</button>
            <a class="btn btn-sm btn-outline-secondary" [routerLink]="['/diary', date()]">Full site diary for this day</a>
            @if (msg()) { <span class="rg-msg">{{ msg() }}</span> }
          </div>
          @if (existing()?.state === 'Verified') { <p class="rg-note">This day's entry is verified and can no longer be changed.</p> }
          <p class="rg-note"><i class="bi bi-paperclip"></i> To attach a PDF or photos to a day, use the paper-clip button on that date in the register below.</p>
        </form>
      </section>
    }

    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (lines() === null && !error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
    @if (lines() !== null) {
      @for (m of months(); track m.key) {
        <section class="mcard rg-month" [id]="'rg-' + m.key" [class.pr]="printKey() === m.key">
          <header class="rg-mh no-print">
            <h2>{{ m.title }}</h2>
            <span class="rg-count">{{ m.written }} of {{ m.open }} day{{ m.open === 1 ? '' : 's' }} written</span>
            <button type="button" class="btn btn-sm btn-outline-secondary ms-auto" (click)="printMonth(m.key)"><i class="bi bi-printer"></i> Print this month</button>
          </header>
          <table class="rg-t">
            <colgroup><col class="c-sl"><col class="c-dt"><col class="c-act"></colgroup>
            <thead>
              <tr class="rg-ph"><th colspan="3"><b>{{ m.title }}</b><span>{{ projectName }}</span></th></tr>
              <tr><th class="sl">Sl. No.</th><th>Date</th><th>Daily activity</th></tr>
            </thead>
            <tbody>
              @for (d of m.days; track d.iso) {
                <tr [class]="'k-' + d.kind" [class.has]="d.lines.length > 0">
                  <td class="sl">{{ d.sl }}</td>
                  <td class="dt"><b>{{ d.date }}</b><small>{{ d.wd }}</small></td>
                  <td class="act">
                    @if (edit()?.iso === d.iso) {
                      <div class="rg-ed no-print">
                        <div class="rg-ed-r">
                          <label>Organisation
                            <select class="form-select form-select-sm" [ngModel]="edit()!.org" (ngModelChange)="pickOrg(d, $event)" name="org">
                              @for (o of orgs(d); track o) { <option [value]="o">{{ o }}</option> }
                            </select></label>
                          <small class="rg-ed-h">Saved as a draft; PMC verifies it. Weather, manpower and the rest of that day's site diary are kept.</small>
                        </div>
                        <label>Work done on the day
                          <textarea class="form-control form-control-sm" rows="3" [(ngModel)]="edWork" name="work" placeholder="Activity, location, quantity"></textarea></label>
                        <div class="rg-ed-2">
                          <label>Hindrances <small>(optional)</small>
                            <textarea class="form-control form-control-sm" rows="2" [(ngModel)]="edHind" name="hind"></textarea></label>
                          <label>Plan for tomorrow <small>(optional)</small>
                            <textarea class="form-control form-control-sm" rows="2" [(ngModel)]="edPlan" name="plan"></textarea></label>
                          <label>Delay reason <small>(optional)</small>
                            <textarea class="form-control form-control-sm" rows="2" [(ngModel)]="edDelay" name="delay" placeholder="Why work was held up or behind plan"></textarea></label>
                        </div>
                        @if (edit()!.deleting) {
                          <div class="rg-ed-del">
                            <label>Reason for deleting the {{ edit()!.org }} entry of {{ d.date }}
                              <input class="form-control form-control-sm" [(ngModel)]="edWhy" name="why" maxlength="300" placeholder="e.g. written against the wrong date"></label>
                            <button type="button" class="btn btn-sm btn-danger" [disabled]="edit()!.busy || !edWhy.trim()" (click)="deleteEdit(d)">Delete entry</button>
                            <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="edit()!.busy" (click)="edit.set({ ...edit()!, deleting: false })">Keep it</button>
                          </div>
                        }
                        <div class="rg-ed-a">
                          <button type="button" class="btn btn-sm btn-primary" [disabled]="edit()!.busy || edit()!.deleting || !edWork.trim()" (click)="saveEdit()">{{ edit()!.busy ? 'Saving…' : 'Save' }}</button>
                          <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="edit()!.busy" (click)="edit.set(null)">Cancel</button>
                          @if (lineOf(d, edit()!.org) && !edit()!.deleting) {
                            <button type="button" class="btn btn-sm btn-outline-danger ms-auto" [disabled]="edit()!.busy" (click)="edWhy = ''; edit.set({ ...edit()!, deleting: true })"><i class="bi bi-trash"></i> Delete…</button>
                          }
                          @if (edit()!.msg) { <span class="rg-msg">{{ edit()!.msg }}</span> }
                        </div>
                      </div>
                    } @else {
                      <div class="rg-cell">
                        <div class="rg-txt">
                          @for (l of d.lines; track l.id) {
                            <div class="rg-l">
                              @if (d.lines.length > 1) { <span class="rg-o">{{ l.organisation }}</span> }
                              @if (l.workSummary) { <p class="ws">{{ l.workSummary }}</p> }
                              @if (l.hindrances) { <p class="sm"><b>Hindrances:</b> {{ l.hindrances }}</p> }
                              @if (l.planTomorrow) { <p class="sm"><b>Plan for tomorrow:</b> {{ l.planTomorrow }}</p> }
                              @if (l.delayReason) { <p class="sm"><b>Delay reason:</b> {{ l.delayReason }}</p> }
                              @if (l.attachments?.length) { <m-att-list [files]="l.attachments!" [canRemove]="canRemoveFile" [remover]="removeFile" /> }
                              @if (l.state !== 'Verified') {
                                <p class="st">
                                  <span class="pill draft">Awaiting PMC check</span>
                                  @if (canVerifyLine(l)) { <button type="button" class="btn btn-sm btn-outline-success no-print" [disabled]="busy()" (click)="verify(l)">Verify</button> }
                                </p>
                              }
                            </div>
                          } @empty {
                            @if (d.kind === 'before') { <span class="none">Before the project start</span> }
                            @else if (d.kind !== 'future') { <span class="none">—</span> }
                          }
                          @if (up()?.iso === d.iso) {
                            <div class="rg-up no-print">
                              <div class="rg-up-r">
                                @if (auth.isAdmin()) {
                                  <label>Organisation
                                    <select class="form-select form-select-sm" [ngModel]="up()!.org" (ngModelChange)="up.set({ ...up()!, org: $event, msg: null })" name="uporg">
                                      @for (o of orgs(d); track o) { <option [value]="o">{{ o }}</option> }
                                    </select></label>
                                } @else { <span class="rg-up-o">{{ up()!.org }} entry of {{ d.date }}</span> }
                                <label class="rg-up-f">PDFs or photos <small>(up to 10 MB each)</small>
                                  <input type="file" class="form-control form-control-sm" multiple accept="application/pdf,image/jpeg,image/png,image/webp" (change)="choose($event)" [disabled]="up()!.busy"></label>
                              </div>
                              <div class="rg-ed-a">
                                <button type="button" class="btn btn-sm btn-primary" [disabled]="up()!.busy || !up()!.files.length" (click)="upload()">
                                  <i class="bi bi-upload"></i> {{ up()!.busy ? 'Uploading…' : 'Upload' + (up()!.files.length ? ' ' + up()!.files.length + ' file' + (up()!.files.length === 1 ? '' : 's') : '') }}</button>
                                <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="up()!.busy" (click)="up.set(null)">Close</button>
                                @if (up()!.msg) { <span class="rg-msg">{{ up()!.msg }}</span> }
                              </div>
                              @if (!lineOf(d, up()!.org)) { <small class="rg-ed-h">This day has no {{ up()!.org }} entry yet: one is opened for the files, as a draft for PMC to verify.</small> }
                            </div>
                          }
                        </div>
                        @if (d.kind !== 'future' && d.kind !== 'before') {
                          <div class="rg-btns no-print">
                            @if (canEdit()) {
                              <button type="button" class="rg-pen" [title]="d.lines.length ? 'Edit this day' : 'Write this day'" [attr.aria-label]="(d.lines.length ? 'Edit ' : 'Write ') + d.date" (click)="open(d)"><i class="bi" [class.bi-pencil]="d.lines.length" [class.bi-plus-lg]="!d.lines.length"></i></button>
                            }
                            @if (canUpload()) {
                              <button type="button" class="rg-pen rg-clip" title="Attach PDFs or photos to this day" [attr.aria-label]="'Attach files to ' + d.date" (click)="openUpload(d)"><i class="bi bi-paperclip"></i></button>
                            }
                          </div>
                        }
                      </div>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </section>
      }
    }`,
  styles: [`
    .rg-head { display: grid; grid-template-columns: 1fr auto; gap: 10px 16px; align-items: start; }
    .rg-tools { display: flex; gap: 8px; flex-wrap: wrap; }
    .rg-jump { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 4px; font-size: .8rem; }
    .rg-jump > span { color: var(--ink-3); font-weight: 600; margin-right: 4px; }
    .rg-jump select { width: auto; min-width: 170px; margin-right: 6px; }
    .rg-jump a { padding: 3px 9px; border-radius: 99px; border: 1px solid var(--line-2); color: var(--ink-2); text-decoration: none; background: var(--surface); }
    .rg-jump a:hover { color: var(--navy); background: var(--hover); }
    .rg-month { padding: 0; overflow: hidden; scroll-margin-top: 70px; }
    .rg-mh { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--line); background: var(--th-bg); }
    .rg-mh h2 { margin: 0; font-size: 1.02rem; font-weight: 700; letter-spacing: .02em; color: var(--navy); }
    .rg-count { font-size: .78rem; color: var(--ink-3); }
    .rg-t { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: .86rem; }
    .rg-t col.c-sl { width: 64px; } .rg-t col.c-dt { width: 158px; }
    .rg-t th { background: var(--th-bg); color: var(--ink-3); font-size: .74rem; font-weight: 600; text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--line-2); }
    .rg-t th.sl, .rg-t td.sl { text-align: center; }
    .rg-t tr.rg-ph { display: none; }
    .rg-t td { padding: 7px 12px; border-bottom: 1px solid var(--line); vertical-align: top; color: var(--ink); }
    .rg-t tbody tr:last-child td { border-bottom: 0; }
    .rg-t td.sl { color: var(--ink-3); font-variant-numeric: tabular-nums; }
    .rg-t td.dt { white-space: nowrap; }
    .rg-t td.dt b { font-weight: 600; font-variant-numeric: tabular-nums; }
    .rg-t td.dt small { margin-left: 6px; color: var(--ink-3); font-size: .74rem; }
    .rg-t tr.k-today td { background: color-mix(in srgb, var(--brand) 6%, transparent); }
    .rg-t tr.k-today td.dt b { color: var(--brand); }
    .rg-t tr.k-future td, .rg-t tr.k-before td { color: var(--ink-3); background: var(--th-bg); }
    .rg-t tr.k-future td.dt b, .rg-t tr.k-before td.dt b { font-weight: 500; color: var(--ink-3); }
    .rg-cell { display: flex; align-items: flex-start; gap: 8px; }
    .rg-txt { flex: 1; min-width: 0; }
    .rg-l + .rg-l { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--line-2); }
    .rg-o { display: inline-block; font-size: .7rem; font-weight: 700; color: var(--navy); background: var(--neutral-bg); border-radius: 4px; padding: 0 6px; margin-bottom: 2px; }
    .rg-l p { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
    .rg-l p.ws { line-height: 1.5; }
    .rg-l p.sm { font-size: .78rem; color: var(--ink-2); margin-top: 2px; }
    .rg-l p.sm b { font-weight: 600; color: var(--ink-3); }
    .rg-l p.st { margin-top: 4px; display: flex; align-items: center; gap: 8px; }
    .rg-l p.st .btn { padding: 0 8px; font-size: .74rem; }
    .none { color: var(--ink-3); }
    .rg-btns { flex: none; display: flex; flex-direction: column; gap: 2px; }
    .rg-pen { flex: none; border: 1px solid transparent; background: none; color: var(--ink-3); border-radius: 6px; width: 28px; height: 26px; line-height: 1; }
    .rg-pen:hover, tr:hover .rg-pen { border-color: var(--line-2); color: var(--navy); background: var(--surface); }
    .rg-ed { display: grid; gap: 8px; padding: 4px 0; }
    .rg-ed label, .rg-up label { display: flex; flex-direction: column; gap: 3px; font-size: .74rem; font-weight: 600; color: var(--ink-2); }
    .rg-ed label small, .rg-up label small { font-weight: 400; color: var(--ink-3); }
    .rg-ed-r, .rg-up-r { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
    .rg-ed-r select, .rg-up-r select { width: auto; min-width: 110px; }
    .rg-ed-h { color: var(--ink-3); font-size: .74rem; padding-bottom: 6px; }
    .rg-ed-2 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; }
    .rg-ed-del { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; padding: 8px; border-radius: 8px; background: var(--bad-bg); }
    .rg-ed-del label { flex: 1; min-width: 240px; }
    .rg-ed-a { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .rg-up { display: grid; gap: 8px; margin-top: 8px; padding: 10px; border: 1px dashed var(--line-2); border-radius: 8px; background: var(--surface); }
    .rg-up-f { flex: 1; min-width: 220px; }
    .rg-up-o { font-size: .78rem; font-weight: 600; color: var(--navy); padding-bottom: 6px; }
    @media (max-width: 767px) { .rg-t col.c-sl { width: 40px; } .rg-t col.c-dt { width: 104px; } .rg-t td.dt small { display: block; margin: 0; } .rg-ed-2 { grid-template-columns: 1fr; } }
  `],
  host: { class: 'mon-page rg-page' },
})
export class RegisterPage {
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  protected readonly hosted = HOSTED;
  protected readonly todayIso = today();
  protected readonly start = PROJECT_START;
  protected readonly projectName = PROJECT_NAME;

  protected readonly lines = signal<RegisterLine[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly date = signal(this.todayIso);
  /** the user's organisation's diary for the chosen date, when one exists (the engineers' form) */
  protected readonly existing = signal<Diary | null>(null);
  protected work = ''; protected hind = ''; protected plan = ''; protected delay = '';
  /** the date being edited inline (admins) */
  protected readonly edit = signal<Edit | null>(null);
  protected edWork = ''; protected edHind = ''; protected edPlan = ''; protected edDelay = '';
  /** the reason asked before an admin deletes a day's entry */
  protected edWhy = '';
  /** the date files are being attached to */
  protected readonly up = signal<Up | null>(null);
  /** the month being printed on its own */
  protected readonly printKey = signal<string | null>(null);
  protected readonly canEdit = computed(() => this.auth.isAdmin() && !this.hosted);
  /** engineers (their own organisation) and admins attach PDFs and photos; never on the hosted copy */
  protected readonly canUpload = computed(() => this.auth.canEnter() && !this.hosted && (this.auth.isAdmin() || ORGS.includes(this.auth.user()?.organisation ?? '')));

  /** every month from the current one back to the project start, each with every date of the month */
  protected readonly months = computed<MonthBlock[]>(() => {
    const byDate = new Map<string, RegisterLine[]>();
    for (const l of this.lines() ?? []) { const d = l.date.slice(0, 10); byDate.set(d, [...(byDate.get(d) ?? []), l]); }
    const t = this.todayIso, out: MonthBlock[] = [];
    let y = +t.slice(0, 4), m = +t.slice(5, 7);
    const sy = +PROJECT_START.slice(0, 4), sm = +PROJECT_START.slice(5, 7);
    while (y > sy || (y === sy && m >= sm)) {
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate(), days: DayRow[] = [];
      let written = 0, open = 0;
      for (let d = 1; d <= last; d++) {
        const iso = `${y}-${pad(m)}-${pad(d)}`;
        const kind: DayKind = iso < PROJECT_START ? 'before' : iso > t ? 'future' : iso === t ? 'today' : 'past';
        const ls = byDate.get(iso) ?? [];
        if (kind === 'past' || kind === 'today') { open++; if (ls.length) written++; }
        days.push({ sl: d, iso, date: `${pad(d)}-${pad(m)}-${y}`, wd: WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], kind, lines: ls });
      }
      out.push({ key: `${y}-${pad(m)}`, title: `${MONTHS[m - 1]} ${y} Register`, short: `${MONTHS[m - 1].slice(0, 1)}${MONTHS[m - 1].slice(1, 3).toLowerCase()} ${y}`, days, written, open });
      if (--m === 0) { m = 12; y--; }
    }
    return out;
  });

  constructor() {
    // the whole register in one answer (no date range): the hosted copy has it captured under the same key
    effect(() => { this.api.version(); this.api.register().then(r => { this.lines.set(r); this.error.set(null); }, e => this.error.set(errorText(e))); });
    effect(() => { if (this.auth.canEnter() && !this.auth.isAdmin() && !this.hosted) this.load(this.date()); });
  }

  protected jump(key: string): void {
    if (!key) return;
    document.getElementById('rg-' + key)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- printing: one month (A4 portrait) or all of them
  protected printMonth(key: string): void { this.print(key); }
  protected printAll(): void { this.print(null); }
  private print(key: string | null): void {
    this.edit.set(null); this.up.set(null);
    this.printKey.set(key);
    document.body.classList.add('rg-printing');
    document.body.classList.toggle('rg-one', key !== null);
    const done = () => { document.body.classList.remove('rg-printing', 'rg-one'); this.printKey.set(null); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    // let the month's "print" mark reach the page before the print dialog takes its picture
    setTimeout(() => window.print(), 50);
  }

  // ---- admins: edit any date inline
  protected orgs(d: DayRow): string[] { return [...new Set([...ORGS, ...d.lines.map(l => l.organisation)])]; }
  protected open(d: DayRow): void {
    this.up.set(null);
    const l = d.lines.find(x => x.organisation === 'EPC') ?? d.lines[0];
    this.editFor(d, l?.organisation ?? 'EPC');
  }
  protected pickOrg(d: DayRow, org: string): void { if (this.edit()) this.editFor(d, org); }
  /** opens the editor on that organisation's text for the day */
  private editFor(d: DayRow, org: string): void {
    const l = d.lines.find(x => x.organisation === org);
    this.edWork = l?.workSummary ?? ''; this.edHind = l?.hindrances ?? ''; this.edPlan = l?.planTomorrow ?? ''; this.edDelay = l?.delayReason ?? '';
    this.edit.set({ iso: d.iso, org, busy: false, msg: null });
  }
  protected async saveEdit(): Promise<void> {
    const e = this.edit(); if (!e || !this.edWork.trim()) return;
    this.edit.set({ ...e, busy: true, msg: null });
    try {
      // keep the rest of that organisation's site diary for the day (manpower, machines, weather...): change only the written progress
      const cur = (await this.api.diaries({ from: e.iso, to: e.iso })).find(x => x.date.slice(0, 10) === e.iso && x.organisation === e.org);
      const base: Partial<Diary> = cur ?? { manpower: [], machinery: [], materials: [], safetyIncidents: 0, nearMisses: 0, toolboxTalk: false };
      await this.api.saveDiary({ ...base, date: e.iso, organisation: e.org, workSummary: this.edWork.trim(), hindrances: this.edHind.trim() || null, planTomorrow: this.edPlan.trim() || null, lostReason: this.edDelay.trim() || null });
      this.edit.set(null);
      this.api.changed();
    } catch (x) { this.edit.set({ ...e, busy: false, msg: errorText(x) }); }
  }
  /** that organisation's register line for the day, if one is written */
  protected lineOf(d: DayRow, org: string): RegisterLine | undefined { return d.lines.find(x => x.organisation === org); }
  /** admin: removes the organisation's written entry for the day (a reason is required; the rest of the site diary is kept) */
  protected async deleteEdit(d: DayRow): Promise<void> {
    const e = this.edit(), l = e && this.lineOf(d, e.org);
    if (!e || !l || !this.edWhy.trim()) return;
    this.edit.set({ ...e, busy: true, msg: null });
    try { await this.api.deleteDiary(l.id, this.edWhy.trim()); this.edit.set(null); this.api.changed(); }
    catch (x) { this.edit.set({ ...e, busy: false, msg: errorText(x) }); }
  }

  // ---- files of a day's entry: PDFs and photos
  protected openUpload(d: DayRow): void {
    this.edit.set(null);
    const own = this.auth.user()?.organisation ?? 'EPC';
    const org = this.auth.isAdmin() ? (d.lines.find(x => x.organisation === 'EPC') ?? d.lines[0])?.organisation ?? 'EPC' : own;
    this.up.set(this.up()?.iso === d.iso ? null : { iso: d.iso, org, files: [], busy: false, msg: null });
  }
  protected choose(ev: Event): void {
    const u = this.up(); if (!u) return;
    const picked = [...((ev.target as HTMLInputElement).files ?? [])];
    const bad = picked.filter(f => !FILE_TYPES.includes(f.type) || f.size > MAX_BYTES);
    this.up.set({ ...u, files: picked.filter(f => !bad.includes(f)), msg: bad.length ? `Left out (PDF, JPG, PNG or WEBP up to 10 MB only): ${bad.map(f => f.name).join(', ')}` : null });
  }
  /** opens the organisation's entry for the day when it has none, then uploads the chosen files to it */
  protected async upload(): Promise<void> {
    const u = this.up(); if (!u || !u.files.length) return;
    this.up.set({ ...u, busy: true, msg: null });
    let done = 0;
    try {
      let id = (await this.api.diaries({ from: u.iso, to: u.iso })).find(x => x.date.slice(0, 10) === u.iso && x.organisation === u.org)?.id;
      if (!id) id = (await this.api.saveDiary({ date: u.iso, organisation: u.org, manpower: [], machinery: [], materials: [], safetyIncidents: 0, nearMisses: 0, toolboxTalk: false })).id;
      for (const f of u.files) { await this.api.uploadDiary(id, f, f.name); done++; }
      this.up.set(null);
      this.api.changed();
    } catch (x) {
      this.up.set({ ...u, busy: false, files: u.files.slice(done), msg: (done ? `${done} uploaded. ` : '') + errorText(x) });
      if (done) this.api.changed();
    }
  }
  /** the uploader of a file, or an admin, may remove it */
  protected readonly canRemoveFile = (a: Attachment): boolean => !this.hosted && (this.auth.isAdmin() || a.uploadedBy === this.auth.user()?.userName);
  protected readonly removeFile = async (a: Attachment, reason: string): Promise<void> => { await this.api.removeDiaryFile(a.id, reason); this.api.changed(); };

  // ---- engineers: their own organisation's entry for a day
  protected pick(d: string): void { if (d) { this.date.set(d); this.msg.set(null); } }

  private async load(d: string): Promise<void> {
    try {
      const org = this.auth.user()?.organisation || 'EPC';
      const e = (await this.api.diaries({ from: d, to: d })).find(x => x.date.slice(0, 10) === d && x.organisation === org) ?? null;
      if (this.date() !== d) return;
      this.existing.set(e);
      this.work = e?.workSummary ?? ''; this.hind = e?.hindrances ?? ''; this.plan = e?.planTomorrow ?? ''; this.delay = e?.lostReason ?? '';
    } catch { this.existing.set(null); }
  }

  protected async save(): Promise<void> {
    if (!this.work.trim()) return;
    this.busy.set(true); this.msg.set(null);
    try {
      // keep everything else already in that day's site diary (manpower, machines, weather...) and change only the written progress
      const base: Partial<Diary> = this.existing() ?? { manpower: [], machinery: [], materials: [], safetyIncidents: 0, nearMisses: 0, toolboxTalk: false };
      await this.api.saveDiary({ ...base, date: this.date(), workSummary: this.work.trim(), hindrances: this.hind.trim() || null, planTomorrow: this.plan.trim() || null, lostReason: this.delay.trim() || null });
      this.msg.set('Saved. It shows as "Awaiting PMC check" until a PMC verifier checks it.');
      this.api.changed();
      await this.load(this.date());
    } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }

  protected canVerifyLine(l: RegisterLine): boolean {
    return l.state === 'Draft' && this.auth.canVerify() && l.enteredBy !== this.auth.user()?.userName && !this.hosted;
  }
  protected async verify(l: RegisterLine): Promise<void> {
    this.busy.set(true);
    try { await this.api.verifyDiary(l.id); this.api.changed(); } catch (e) { alert(errorText(e)); } finally { this.busy.set(false); }
  }
}

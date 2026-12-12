import { Component, Injectable, ViewEncapsulation, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Auth, Entry, Issue, MonitorApi, NodeDetail, WorkItemEdit, errorText } from './api';
import { fixFor } from './overrides';
import { fmt, today, upfrontDefault } from './ui';

/** The first day progress can be recorded for (start of the contract, 03-06-2026; the API checks it too). */
export const PROJECT_START = '2026-06-03';

export type EditorTab = 'progress' | 'master' | 'dates' | 'issues';

/**
 * Opens the editor drawer of one activity, from any page: record progress (a draft until PMC verifies it), correct or delete
 * an entry, the activity master (total, unit, work upfront), revised dates, and issues. Only inputs are edited here: every
 * percentage, target, delay and status is recalculated from them.
 */
@Injectable({ providedIn: 'root' })
export class ItemEditor {
  readonly id = signal<number | null>(null);
  readonly tab = signal<EditorTab>('progress');
  /** the day the progress form opens on (a day of the work calendar); null = today */
  readonly date = signal<string | null>(null);
  open(id: number | null | undefined, tab: EditorTab = 'master', date: string | null = null): void {
    if (!id) return;
    this.tab.set(tab); this.date.set(date ? date.slice(0, 10) : null); this.id.set(id);
  }
  /** the progress form of an activity, on a given day */
  record(id: number | null | undefined, date: string | null = null): void { this.open(id, 'progress', date); }
  close(): void { this.id.set(null); }
}

const STEPS = ['Not started', 'In progress', 'Submitted', 'Under review', 'Completed'];
const blank = (v: unknown) => v === '' || v === null || v === undefined;
const num = (v: unknown): number | null => blank(v) ? null : +(v as number);
const d10 = (v: string | null | undefined) => v ? v.slice(0, 10) : '';
const TABS: { k: EditorTab; l: string; i: string }[] = [
  { k: 'progress', l: 'Progress', i: 'bi-plus-square' }, { k: 'master', l: 'Activity', i: 'bi-sliders' },
  { k: 'dates', l: 'Dates', i: 'bi-calendar-range' }, { k: 'issues', l: 'Issues', i: 'bi-exclamation-triangle' },
];

@Component({
  selector: 'm-item-editor',
  imports: [FormsModule],
  encapsulation: ViewEncapsulation.None,
  host: { '(document:keydown.escape)': 'ed.close()' },
  template: `
  @if (ed.id() && auth.canRecord()) {
    <div class="ie-back no-print" (click)="ed.close()"></div>
    <aside class="ie no-print" role="dialog" aria-modal="true" aria-labelledby="ie-h">
      <header class="ie-h">
        <div class="min-w-0">
          <small>{{ d()?.breadcrumb?.[0]?.name ?? 'Activity' }}</small>
          <h3 id="ie-h">{{ d()?.node?.name ?? 'Loading…' }}</h3>
        </div>
        @if (d()) { <button type="button" class="ie-ln" (click)="openPage()">Open page <i class="bi bi-arrow-right"></i></button> }
        <button type="button" class="ie-x" (click)="ed.close()" aria-label="Close"><i class="bi bi-x-lg"></i></button>
      </header>
      <nav class="ie-tabs" role="tablist">
        @for (t of tabs(); track t.k) {
          <button type="button" role="tab" [class.on]="cur() === t.k" [attr.aria-selected]="cur() === t.k" (click)="go(t.k)"><i [class]="'bi ' + t.i"></i> {{ t.l }}</button>
        }
      </nav>
      @if (msg()) { <div class="ie-msg" [class.bad]="bad()" role="status">{{ msg() }}</div> }
      @if (d(); as d) {
        @let n = d.node;
        <div class="ie-figs" title="Calculated from the entries and the plan; not edited here">
          <div><span>Done</span><b>{{ fmt.pct1(n.ev) }}</b></div>
          <div><span>Target to date</span><b>{{ fmt.pct1(n.pv) }}</b></div>
          @if (n.total != null) { <div><span>Quantity</span><b>{{ fmt.num(n.done ?? 0) }} / {{ fmt.num(n.total) }} {{ n.unit ?? '' }}</b></div> }
          @else if (n.kind === 'Status') { <div><span>Stage</span><b>{{ n.step ?? '-' }}</b></div> }
          <div><span>Status</span><b>{{ n.status }}</b></div>
        </div>
        @if (fixed(); as fx) {
          <p class="ie-note"><i class="bi bi-info-circle"></i> The public figures of {{ fx }} are fixed in <b>Headline figures</b>. Entries recorded here count once they pass those figures, or once the fixed figures are cleared.</p>
        }

        @switch (cur()) {
          @case ('progress') {
            @if (!leaf()) {
              <p class="ie-note">{{ n.name }} is made up of sub-items: progress is recorded on each of them (open its page and use + on a row).</p>
            } @else {
              <section class="ie-s">
                <h4>Record progress <small>saved as a draft · counts once PMC verifies it</small></h4>
                <form class="ie-f" (ngSubmit)="addEntry()">
                  <label>Date<input type="date" class="form-control form-control-sm" name="pd" [(ngModel)]="pf.date" [min]="minDate" [max]="maxDate" required></label>
                  @if (n.kind === 'Status') {
                    <label>Stage reached<select class="form-select form-select-sm" name="ps" [(ngModel)]="pf.step">@for (s of steps; track $index) { <option [ngValue]="$index">{{ s }}</option> }</select></label>
                  } @else {
                    <label>Quantity done that day ({{ n.unit ?? '' }})<input type="number" step="any" class="form-control form-control-sm" name="pq" [(ngModel)]="pf.qty" required></label>
                  }
                  <label class="w">Remark / reason for delay<input class="form-control form-control-sm" name="pr" [(ngModel)]="pf.remarks" placeholder="What was done, where; or why the target was missed"></label>
                  <div class="w ie-btns">
                    <button class="btn btn-sm btn-primary" [disabled]="busy()">Save draft</button>
                    @if (oneOff()) { <button type="button" class="btn btn-sm btn-outline-success" [disabled]="busy() || recorded() >= (n.total ?? 1) && n.kind !== 'Status'" (click)="markDone()"><i class="bi bi-check2-circle"></i> Mark completed on this date</button> }
                    <small>Recorded so far (drafts included): {{ n.kind === 'Status' ? (lastStep() ?? '-') : fmt.num(recorded()) + ' / ' + fmt.num(n.total) + ' ' + (n.unit ?? '') }}</small>
                  </div>
                </form>
              </section>

              <section class="ie-s">
                <h4>{{ dayOnly() ? 'Entries of ' + fmt.date(ed.date()) : 'Entries' }} <small>({{ shown().length }}{{ dayOnly() ? ' of ' + entries().length : '' }})</small>
                  @if (ed.date()) { <button type="button" class="ie-lnk" (click)="allDays.set(!allDays())">{{ dayOnly() ? 'Show all days' : 'Only ' + fmt.date(ed.date()) }}</button> }</h4>
                <div class="ie-tw">
                  <table class="ie-t">
                    <thead><tr><th>Date</th><th class="r">{{ n.kind === 'Status' ? 'Stage' : 'Qty' }}</th><th>Remark</th><th>State</th><th></th></tr></thead>
                    <tbody>
                      @for (e of shown(); track e.id) {
                        @if (editId() === e.id) {
                          <tr class="on">
                            <td><input type="date" class="form-control form-control-sm" [(ngModel)]="ee.date" [min]="minDate" [max]="maxDate" aria-label="Date"></td>
                            <td>@if (n.kind === 'Status') { <select class="form-select form-select-sm" [(ngModel)]="ee.step" aria-label="Stage">@for (s of steps; track $index) { <option [ngValue]="$index">{{ s }}</option> }</select> }
                                @else { <input type="number" step="any" class="form-control form-control-sm" [(ngModel)]="ee.qty" aria-label="Quantity"> }</td>
                            <td colspan="3"><input class="form-control form-control-sm" [(ngModel)]="ee.remarks" aria-label="Remark" placeholder="Remark"></td>
                          </tr>
                          <tr class="on"><td colspan="5"><div class="ie-rs"><input class="form-control form-control-sm" [(ngModel)]="ee.reason" aria-label="Reason for the correction" placeholder="Reason for the correction (required)">
                            <button type="button" class="btn btn-sm btn-primary py-0" [disabled]="busy()" (click)="saveEntry(e)">Save</button>
                            <button type="button" class="btn btn-sm btn-link py-0" (click)="editId.set(null)">Cancel</button></div></td></tr>
                        } @else {
                          <tr [class.dr]="e.state === 'Draft'" [class.rj]="e.state === 'Rejected'">
                            <td class="text-nowrap">{{ fmt.date(e.date) }}</td>
                            <td class="r">{{ e.qty != null ? fmt.num(e.qty) : (e.step ?? '-') }}</td>
                            <td>{{ e.remarks }}@if (e.rejectReason) { <br><small>Rejected: {{ e.rejectReason }}</small> }<br><small class="by">{{ e.enteredBy }}@if (e.verifiedBy && e.state === 'Verified' && !e.opening) { · ✓ {{ e.verifiedBy }} }</small></td>
                            <td><span [class]="'ie-st ' + (e.opening ? 'ob' : e.state.toLowerCase())">{{ e.opening ? 'Opening' : e.state }}</span></td>
                            <td class="text-nowrap">
                              @if (canVerifyE(e)) {
                                <button type="button" class="ie-i ok" title="Verify: it counts from now" [attr.aria-label]="'Verify entry of ' + fmt.date(e.date)" (click)="verify(e)"><i class="bi bi-check-lg"></i></button>
                                <button type="button" class="ie-i bad" title="Reject (give the reason)" [attr.aria-label]="'Reject entry of ' + fmt.date(e.date)" (click)="ask(e, 'rej')"><i class="bi bi-x-lg"></i></button>
                              }
                              @if (canChange(e)) {
                                <button type="button" class="ie-i" title="Correct the entry" [attr.aria-label]="'Edit entry of ' + fmt.date(e.date)" (click)="startEdit(e)"><i class="bi bi-pencil"></i></button>
                                <button type="button" class="ie-i bad" title="Delete the entry" [attr.aria-label]="'Delete entry of ' + fmt.date(e.date)" (click)="ask(e, 'del')"><i class="bi bi-trash"></i></button>
                              }
                            </td>
                          </tr>
                          @if (asking()?.id === e.id) {
                            <tr class="on"><td colspan="5"><div class="ie-rs"><input class="form-control form-control-sm" [(ngModel)]="why" [attr.aria-label]="asking()!.k === 'del' ? 'Reason for deleting' : 'Reason for rejecting'" [placeholder]="asking()!.k === 'del' ? 'Reason for deleting (required)' : 'Reason for rejecting (the engineer sees it)'">
                              <button type="button" class="btn btn-sm btn-danger py-0" [disabled]="busy()" (click)="confirmAsk(e)">{{ asking()!.k === 'del' ? 'Delete' : 'Reject' }}</button>
                              <button type="button" class="btn btn-sm btn-link py-0" (click)="asking.set(null)">Cancel</button></div></td></tr>
                          }
                        }
                      } @empty { <tr><td colspan="5" class="ie-none">{{ dayOnly() ? 'Nothing recorded on this day.' : 'No entries yet.' }}</td></tr> }
                    </tbody>
                  </table>
                </div>
              </section>
            }
          }

          @case ('master') {
            <section class="ie-s">
              <h4>Activity master <small>inputs only · every figure is recalculated from them</small></h4>
              <form class="ie-f" (ngSubmit)="saveMaster()">
                @if (n.kind === 'Quantity') {
                  <label>Unit<input class="form-control form-control-sm" name="mu" [(ngModel)]="mf.unit" list="ie-units" required></label>
                  <label>Total quantity<input type="number" step="any" min="0" class="form-control form-control-sm" name="mt" [(ngModel)]="mf.totalQty" required></label>
                }
                <label>Work upfront <small>(blank = {{ upDefault() }})</small><input type="number" step="any" min="0" class="form-control form-control-sm" name="mw" [(ngModel)]="mf.workUpfront"></label>
                @if (leaf() && auth.canPlan()) {
                  <!-- target dates with the same reason (user, 13-12-2026: "everywhere in edit they can change the target date with reason") -->
                  <label>Target start<input type="date" class="form-control form-control-sm" name="mts" [(ngModel)]="df.start"></label>
                  <label>Target date (finish)<input type="date" class="form-control form-control-sm" name="mtf" [(ngModel)]="df.finish"></label>
                } @else if (!leaf()) {
                  <small class="w">{{ n.name }} takes its target dates from its activities: change them on each activity.</small>
                }
                <label class="w">Reason for the change <small>(required, kept in the audit trail)</small><input class="form-control form-control-sm" name="mr" [(ngModel)]="mf.reason" required></label>
                <div class="w ie-btns"><button class="btn btn-sm btn-primary" [disabled]="busy()">Save</button>
                  @if (n.kind !== 'Quantity') { <small>{{ n.name }} is measured {{ n.childCount ? 'by its sub-items' : 'by stage' }}: only its work upfront is set here.</small> }</div>
              </form>
              <datalist id="ie-units"><option value="Acres"></option><option value="m"></option><option value="sqm"></option><option value="cum"></option><option value="km"></option><option value="t"></option><option value="month"></option></datalist>
            </section>
          }

          @case ('dates') {
            <section class="ie-s">
              <h4>Revised dates <small>the contract plan stays as it is</small></h4>
              <div class="ie-base"><span>Planned (baseline, locked)</span><b>{{ base() ? fmt.date(base()!.s) + ' → ' + fmt.date(base()!.f) : '…' }}</b></div>
              <form class="ie-f" (ngSubmit)="saveDates()">
                <label>Revised start<input type="date" class="form-control form-control-sm" name="rs" [(ngModel)]="df.start" required></label>
                <label>Revised finish<input type="date" class="form-control form-control-sm" name="rf" [(ngModel)]="df.finish" required></label>
                <label class="w">Reason for the revision <small>(required, e.g. extension of time approved)</small><input class="form-control form-control-sm" name="rr" [(ngModel)]="df.reason" required></label>
                <div class="w ie-btns"><button class="btn btn-sm btn-primary" [disabled]="busy()">Save</button>
                  @if (base()) { <button type="button" class="btn btn-sm btn-link" (click)="df.start = d10(base()!.s); df.finish = d10(base()!.f)">Same as baseline</button> }
                  <small>Targets and delays stay measured against the baseline.</small></div>
              </form>
            </section>
          }

          @case ('issues') {
            <section class="ie-s">
              <h4>Raise an issue / hindrance</h4>
              <form class="ie-f" (ngSubmit)="raise()">
                <label class="w">Title<input class="form-control form-control-sm" name="it" [(ngModel)]="isf.title" required placeholder="e.g. Land not handed over at P12"></label>
                <label class="w">Details<textarea rows="2" class="form-control form-control-sm" name="idt" [(ngModel)]="isf.details"></textarea></label>
                <label>Owner<input class="form-control form-control-sm" name="io" [(ngModel)]="isf.owner" placeholder="Who must act"></label>
                <label>Due<input type="date" class="form-control form-control-sm" name="idu" [(ngModel)]="isf.dueOn"></label>
                <label>Severity<select class="form-select form-select-sm" name="isv" [(ngModel)]="isf.severity"><option>Low</option><option>Medium</option><option>High</option><option>Critical</option></select></label>
                <div class="w ie-btns"><button class="btn btn-sm btn-primary" [disabled]="busy()">Raise issue</button></div>
              </form>
            </section>
            <section class="ie-s">
              <h4>Issues of this activity <small>({{ d.issues.length }})</small></h4>
              @for (i of d.issues; track i.id) {
                <div class="ie-iss" [class.cl]="!i.open">
                  <div><b>{{ i.title }}</b> <small>· {{ i.open ? i.severity + ' · raised ' + fmt.date(i.raisedOn) + (i.dueOn ? ' · due ' + fmt.date(i.dueOn) : '') : 'closed ' + fmt.date(i.closedOn) }}</small></div>
                  <small>{{ i.owner ? 'Owner: ' + i.owner : '' }}{{ i.details ? ' · ' + i.details : '' }}</small>
                  @if (i.open) { <button type="button" class="btn btn-sm btn-outline-success py-0" [disabled]="busy()" (click)="closeIssue(i)">Close</button> }
                </div>
              } @empty { <p class="ie-none">No issues recorded.</p> }
            </section>
          }
        }
      } @else if (!msg()) { <div class="ie-load"><span class="spinner-border spinner-border-sm"></span> Loading…</div> }
    </aside>
  }
  `,
  styles: [`
    .ie-back{position:fixed;inset:0;background:rgba(15,30,50,.28);z-index:1080}
    .ie{position:fixed;top:0;right:0;bottom:0;width:min(520px,100vw);background:#fff;z-index:1081;box-shadow:-12px 0 32px rgba(15,30,50,.18);overflow:auto;padding:0 0 28px;font-size:.86rem}
    .ie-h{position:sticky;top:0;background:#fff;display:flex;align-items:flex-start;gap:8px;padding:14px 16px 8px;z-index:2}
    .ie-h small{color:#6b7787;font-size:.72rem;text-transform:uppercase;letter-spacing:.04em}
    .ie-h h3{font-size:1.02rem;margin:2px 0 0;font-weight:650;line-height:1.3}
    .ie-ln{margin-left:auto;border:0;background:none;color:#1f5fa8;font-size:.8rem;white-space:nowrap;padding:4px 6px}
    .ie-x{border:0;background:none;font-size:1rem;padding:4px 6px;color:#44505f}
    .ie-tabs{position:sticky;top:58px;z-index:2;background:#fff;display:flex;gap:2px;padding:0 12px;border-bottom:1px solid #e3e8ef}
    .ie-tabs button{border:0;background:none;padding:7px 10px;font-size:.8rem;color:#44505f;border-bottom:2px solid transparent;margin-bottom:-1px}
    .ie-tabs button.on{color:#1f5fa8;border-bottom-color:#1f5fa8;font-weight:600}
    .ie-msg{margin:10px 16px 0;padding:7px 10px;border-radius:6px;background:#e8f3ec;color:#1d5e38;font-size:.82rem}
    .ie-msg.bad{background:#fbeaea;color:#8a2424}
    .ie-figs{display:flex;flex-wrap:wrap;gap:6px;padding:12px 16px 2px}
    .ie-figs div{background:#f3f6fa;border-radius:6px;padding:5px 9px;min-width:84px}
    .ie-figs span{display:block;font-size:.68rem;color:#6b7787;text-transform:uppercase;letter-spacing:.03em}
    .ie-figs b{font-size:.9rem;font-weight:650}
    .ie-note{margin:10px 16px 0;padding:7px 10px;background:#fff7e0;border-radius:6px;font-size:.8rem;color:#5c4a12}
    .ie-s{margin:14px 16px 0;padding-top:12px;border-top:1px solid #edf0f4}
    .ie-s h4{font-size:.8rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#2c3a4b;margin:0 0 8px;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
    .ie-s h4 small{font-weight:500;color:#6b7787;text-transform:none;letter-spacing:0}
    .ie-lnk{margin-left:auto;border:0;background:none;color:#1f5fa8;font-size:.76rem;text-transform:none;letter-spacing:0;font-weight:500;padding:0}
    .ie-f{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px}
    .ie-f label{display:flex;flex-direction:column;gap:3px;font-size:.74rem;font-weight:600;color:#44505f;margin:0}
    .ie-f label small{font-weight:400;color:#7b8796}
    .ie-f .w{grid-column:1 / -1}
    .ie-btns{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .ie-btns small{color:#6b7787;font-size:.74rem}
    .ie-base{display:flex;justify-content:space-between;gap:8px;background:#f3f6fa;border-radius:6px;padding:6px 10px;margin-bottom:10px;font-size:.8rem}
    .ie-base span{color:#6b7787}
    .ie-tw{max-height:360px;overflow:auto;border:1px solid #edf0f4;border-radius:6px}
    .ie-t{width:100%;border-collapse:collapse;font-size:.8rem}
    .ie-t th{position:sticky;top:0;background:#f6f8fb;font-weight:650;font-size:.72rem;text-align:left;padding:5px 6px;color:#44505f}
    .ie-t td{padding:4px 6px;border-top:1px solid #f0f2f5;vertical-align:top}
    .ie-t .r{text-align:right}
    .ie-t small{color:#7b8796}
    .ie-t tr.rj td{color:#9aa3ae;text-decoration:line-through}
    .ie-t tr.rj td small,.ie-t tr.rj td:last-child{text-decoration:none}
    .ie-t tr.on td{background:#f3f8ff}
    .ie-rs{display:flex;gap:6px;align-items:center}
    .ie-st{font-size:.68rem;font-weight:600;padding:1px 6px;border-radius:9px;background:#e8f3ec;color:#1d5e38;white-space:nowrap}
    .ie-st.draft{background:#fff1c2;color:#7a5a00}.ie-st.rejected{background:#fbeaea;color:#8a2424}.ie-st.ob{background:#eef1f5;color:#44505f}
    .ie-none{color:#7b8796;text-align:center;padding:10px}
    .ie-i{border:0;background:none;padding:1px 4px;color:#1f5fa8}
    .ie-i.bad{color:#b03a3a}.ie-i.ok{color:#2f7d55}
    .ie-iss{display:flex;flex-direction:column;gap:2px;padding:7px 0;border-bottom:1px solid #f0f2f5}
    .ie-iss small{color:#6b7787}
    .ie-iss.cl b{color:#7b8796}
    .ie-iss button{align-self:flex-start;margin-top:3px}
    .ie-load{padding:24px 16px;color:#6b7787}
    @media print{.ie,.ie-back{display:none!important}}
  `],
})
export class ItemEditorDrawer {
  protected readonly ed = inject(ItemEditor);
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  private readonly router = inject(Router);
  protected readonly fmt = fmt;
  protected readonly steps = STEPS;
  protected readonly d10 = d10;
  protected readonly minDate = PROJECT_START;
  protected readonly maxDate = today();

  protected readonly d = signal<NodeDetail | null>(null);
  private readonly item = signal<WorkItemEdit | null>(null);
  protected readonly entries = signal<Entry[]>([]);
  /** the item's dates in the current baseline (locked) */
  protected readonly base = signal<{ s: string | null; f: string | null } | null>(null);
  protected readonly msg = signal<string | null>(null);
  protected readonly bad = signal(false);
  protected readonly busy = signal(false);
  protected readonly editId = signal<number | null>(null);
  protected readonly asking = signal<{ id: number; k: 'del' | 'rej' } | null>(null);
  protected readonly allDays = signal(false);
  protected why = '';

  protected pf: { date: string; qty: number | null; step: number; remarks: string } = { date: today(), qty: null, step: 1, remarks: '' };
  protected ee: { date: string; qty: number | null; step: number; remarks: string; reason: string } = { date: today(), qty: null, step: 1, remarks: '', reason: '' };
  protected mf: { unit: string; totalQty: number | null; workUpfront: number | null; reason: string } = { unit: '', totalQty: null, workUpfront: null, reason: '' };
  protected df = { start: '', finish: '', reason: '' };
  /** the target dates as loaded: the master form saves them only when they were changed */
  private df0 = { start: '', finish: '' };
  protected isf = { title: '', details: '', owner: '', dueOn: '', severity: 'Medium' };

  protected readonly leaf = computed(() => { const n = this.d()?.node; return !!n && n.childCount === 0 && (n.kind === 'Quantity' || n.kind === 'Status'); });
  /** the tabs the user's role may use: progress and issues for engineers, the master and dates for admins and PMC */
  protected readonly tabs = computed(() => TABS.filter(t =>
    t.k === 'progress' || t.k === 'issues' ? this.auth.canRecord() : t.k === 'dates' ? this.auth.canPlan() && (!this.d() || this.leaf()) : this.auth.canPlan()));
  protected readonly cur = computed<EditorTab>(() => { const t = this.ed.tab(), l = this.tabs(); return l.some(x => x.k === t) ? t : l[0]?.k ?? 'progress'; });
  protected readonly dayOnly = computed(() => !!this.ed.date() && !this.allDays());
  protected readonly shown = computed(() => { const day = this.ed.date(), all = this.entries(); return this.dayOnly() ? all.filter(e => e.date.slice(0, 10) === day) : all; });
  /** quantity recorded so far, drafts included (what the API checks a new entry against) */
  protected readonly recorded = computed(() => this.entries().filter(e => e.state !== 'Rejected').reduce((s, e) => s + (e.qty ?? 0), 0));
  protected readonly lastStep = computed(() => this.entries().find(e => e.state !== 'Rejected' && e.step)?.step ?? null);
  /** a one-off task: a stage item, or a quantity of one */
  protected readonly oneOff = computed(() => { const n = this.d()?.node; return !!n && (n.kind === 'Status' || (n.total != null && n.total <= 1)); });
  /** what the work upfront falls back to (the Construction table's defaults) */
  protected readonly upDefault = computed(() => {
    const n = this.d()?.node; if (!n) return 'the default';
    const v = upfrontDefault(n.name);   // the same rule as the tables (node page, construction progress)
    return v != null ? String(v) : 'the total';
  });
  /** the phase (or item) whose public figures are fixed by Headline figures, if this item is one of them or under one */
  protected readonly fixed = computed(() => {
    const d = this.d(); if (!d) return null;
    for (const c of [...d.breadcrumb].reverse()) if (fixFor(c.code, c.name)) return c.name;
    return null;
  });

  constructor() {
    let last: number | null = null;
    effect(() => {
      const id = this.ed.id(); this.api.version();
      untracked(() => {
        if (id !== last) {
          last = id; this.d.set(null); this.msg.set(null); this.editId.set(null); this.asking.set(null); this.allDays.set(false);
          this.entries.set([]); this.base.set(null); this.item.set(null);
          this.pf = { date: this.ed.date() ?? today(), qty: null, step: 1, remarks: '' };
          this.isf = { title: '', details: '', owner: '', dueOn: '', severity: 'Medium' };
        }
        if (id && this.auth.canRecord()) this.load(id, id !== null && !this.d());
      });
    });
    // a new day picked on the calendar for the same activity
    effect(() => { const day = this.ed.date(); untracked(() => { if (day) { this.pf = { ...this.pf, date: day }; this.allDays.set(false); } }); });
  }

  private async load(id: number, fresh: boolean): Promise<void> {
    try {
      const d = await this.api.node(id);
      if (this.ed.id() !== id) return;
      const n = d.node, leaf = n.childCount === 0 && (n.kind === 'Quantity' || n.kind === 'Status');
      const [ents, items, b] = await Promise.all([
        leaf ? this.api.entries({ workItemId: id }) : Promise.resolve([] as Entry[]),
        this.auth.canPlan() ? this.api.items().catch(() => [] as WorkItemEdit[]) : Promise.resolve([] as WorkItemEdit[]),
        this.auth.canPlan() && leaf ? this.api.baselineOf(id).catch(() => null) : Promise.resolve(null),
      ]);
      if (this.ed.id() !== id) return;
      const w = items.find(x => x.id === id) ?? null;
      this.item.set(w);
      this.entries.set(ents.sort((a, c) => c.date.localeCompare(a.date) || c.id - a.id));
      this.base.set(b ? { s: b.plannedStart ?? n.plannedStart, f: b.plannedFinish ?? n.plannedFinish } : leaf ? { s: n.plannedStart, f: n.plannedFinish } : null);
      if (fresh || !this.busy()) {
        if (fresh) this.pf.step = Math.min(4, STEPS.indexOf(n.step ?? '') + 1 || 1);
        this.mf = { unit: w?.unit ?? n.unit ?? '', totalQty: w?.totalQty ?? n.total, workUpfront: w ? w.workUpfront ?? null : n.workUpfront ?? null, reason: '' };
        this.df = { start: d10(w?.plannedStart ?? n.revisedStart ?? n.plannedStart), finish: d10(w?.plannedFinish ?? n.revisedFinish ?? n.plannedFinish), reason: '' };
        this.df0 = { start: this.df.start, finish: this.df.finish };
      }
      this.d.set(d);
    } catch (e) { this.fail(e); }
  }

  protected go(t: EditorTab): void { this.ed.tab.set(t); this.msg.set(null); }
  private ok(m: string): void { this.bad.set(false); this.msg.set(m); }
  private fail(e: unknown): void { this.bad.set(true); this.msg.set(typeof e === 'string' ? e : errorText(e)); }
  /** runs a change; then every open page (and this drawer) reloads and recalculates its figures */
  private async run(f: () => Promise<unknown>, done: string): Promise<boolean> {
    this.busy.set(true); this.msg.set(null);
    try { await f(); this.ok(done); this.busy.set(false); this.api.changed(); return true; }
    catch (e) { this.fail(e); this.busy.set(false); return false; }
  }
  private me(): string { return this.auth.user()?.userName ?? ''; }
  protected canVerifyE(e: Entry): boolean { return this.auth.canVerify() && e.state === 'Draft' && e.enteredBy !== this.me(); }
  protected canChange(e: Entry): boolean { return !e.opening && e.state !== 'Rejected' && (this.auth.isAdmin() || (e.state === 'Draft' && e.enteredBy === this.me())); }

  protected openPage(): void { const id = this.ed.id(); this.ed.close(); this.router.navigate(['/phase', id]); }

  // ---------------------------------------------------------------- progress entries

  private dateOk(v: string): boolean {
    if (!v) { this.fail('Choose the date.'); return false; }
    if (v > this.maxDate) { this.fail('The date cannot be in the future.'); return false; }
    if (v < this.minDate) { this.fail(`The date cannot be before the start of the contract (${fmt.date(this.minDate)}).`); return false; }
    return true;
  }
  protected async addEntry(): Promise<void> {
    const n = this.d()!.node, p = this.pf;
    if (!this.dateOk(p.date)) return;
    if (n.kind === 'Quantity' && !num(p.qty)) { this.fail('Enter the quantity done that day.'); return; }
    const ok = await this.run(() => this.api.addEntry({
      workItemId: n.id, date: p.date, remarks: p.remarks.trim() || undefined,
      qty: n.kind === 'Quantity' ? num(p.qty) : null, statusStep: n.kind === 'Status' ? +p.step : null,
    }), `Saved as a draft for ${fmt.date(p.date)}. It counts in the figures once PMC verifies it.`);
    if (ok) this.pf = { date: p.date, qty: null, step: p.step, remarks: '' };
  }
  /** a one-off task finished on the chosen day: stage Completed, or the balance of its quantity */
  protected markDone(): void {
    const n = this.d()!.node, p = this.pf;
    if (!this.dateOk(p.date)) return;
    const bal = +(((n.total ?? 1) - this.recorded())).toFixed(3);
    this.run(() => this.api.addEntry({
      workItemId: n.id, date: p.date, remarks: p.remarks.trim() || 'Completed',
      qty: n.kind === 'Quantity' ? bal : null, statusStep: n.kind === 'Status' ? 4 : null,
    }), `Marked completed on ${fmt.date(p.date)} (draft until PMC verifies it).`);
  }
  protected async verify(e: Entry): Promise<void> { await this.run(() => this.api.verify(e.id), `Verified: the entry of ${fmt.date(e.date)} now counts.`); }
  protected ask(e: Entry, k: 'del' | 'rej'): void { this.why = ''; this.editId.set(null); this.asking.set({ id: e.id, k }); }
  protected async confirmAsk(e: Entry): Promise<void> {
    const a = this.asking(), why = this.why.trim(); if (!a) return;
    if (!why) { this.fail(a.k === 'del' ? 'Give the reason for deleting the entry.' : 'Give the reason for rejecting the entry.'); return; }
    const ok = a.k === 'del'
      ? await this.run(() => this.api.deleteEntry(e.id, why), `Entry of ${fmt.date(e.date)} deleted (kept in the audit trail).`)
      : await this.run(() => this.api.reject(e.id, why), `Entry of ${fmt.date(e.date)} rejected.`);
    if (ok) this.asking.set(null);
  }
  protected startEdit(e: Entry): void {
    this.asking.set(null);
    this.ee = { date: e.date.slice(0, 10), qty: e.qty, step: Math.max(0, STEPS.indexOf(e.step ?? '')), remarks: e.remarks ?? '', reason: '' };
    this.editId.set(e.id);
  }
  protected async saveEntry(e: Entry): Promise<void> {
    const n = this.d()!.node, x = this.ee;
    if (!this.dateOk(x.date)) return;
    if (!x.reason.trim()) { this.fail('Give the reason for the correction.'); return; }
    const ok = await this.run(() => this.api.editEntry(e.id, {
      date: x.date, remarks: x.remarks.trim() || null, reason: x.reason.trim(),
      qty: n.kind === 'Quantity' ? num(x.qty) : null, statusStep: n.kind === 'Status' ? +x.step : null,
    }), 'Entry corrected.');
    if (ok) this.editId.set(null);
  }

  // ---------------------------------------------------------------- activity master and revised dates

  protected async saveMaster(): Promise<void> {
    const n = this.d()!.node, f = this.mf;
    if (!f.reason.trim()) { this.fail('Give the reason for the change.'); return; }
    if (n.kind === 'Quantity' && !(num(f.totalQty)! > 0)) { this.fail('Give the total quantity (more than 0).'); return; }
    const d = this.df, datesChanged = this.leaf() && this.auth.canPlan() && (d.start !== this.df0.start || d.finish !== this.df0.finish);
    if (datesChanged) {
      if (!d.start || !d.finish) { this.fail('Give both the target start and the target date.'); return; }
      if (d.start > d.finish) { this.fail('The target start must be on or before the target date.'); return; }
      const okD = await this.run(() => this.api.setRevised(n.id, { revisedStart: d.start, revisedFinish: d.finish, reason: f.reason.trim() }), 'Target dates saved.');
      if (!okD) return;
      this.df0 = { start: d.start, finish: d.finish };
    }
    const ok = await this.run(() => this.api.setMaster(n.id, {
      unit: n.kind === 'Quantity' ? (f.unit || '').trim() || null : null, totalQty: n.kind === 'Quantity' ? num(f.totalQty) : null,
      workUpfront: num(f.workUpfront), reason: f.reason.trim(),
    }), 'Saved. Every table and calendar has been recalculated.');
    if (ok) this.mf.reason = '';
  }
  protected async saveDates(): Promise<void> {
    const n = this.d()!.node, f = this.df;
    if (!f.start || !f.finish) { this.fail('Give both the revised start and the revised finish.'); return; }
    if (f.start > f.finish) { this.fail('The revised start must be on or before the revised finish.'); return; }
    if (!f.reason.trim()) { this.fail('Give the reason for revising the dates.'); return; }
    const ok = await this.run(() => this.api.setRevised(n.id, { revisedStart: f.start, revisedFinish: f.finish, reason: f.reason.trim() }),
      'Revised dates saved. Delays are still measured against the baseline.');
    if (ok) this.df.reason = '';
  }

  // ---------------------------------------------------------------- issues

  protected async raise(): Promise<void> {
    const n = this.d()!.node, f = this.isf;
    if (!f.title.trim()) { this.fail('Give the title of the issue.'); return; }
    const ok = await this.run(() => this.api.addIssue({
      workItemId: n.id, title: f.title.trim(), details: f.details.trim() || null, owner: f.owner.trim() || null,
      severity: f.severity, raisedOn: today(), dueOn: f.dueOn || null,
    }), 'Issue raised.');
    if (ok) this.isf = { title: '', details: '', owner: '', dueOn: '', severity: 'Medium' };
  }
  protected closeIssue(i: Issue): void {
    this.run(() => this.api.updateIssue(i.id, {
      workItemId: i.workItemId, title: i.title, details: i.details, owner: i.owner, severity: i.severity,
      raisedOn: i.raisedOn, dueOn: i.dueOn, closedOn: today(), escalatedTo: i.escalatedTo,
    }), `Closed: ${i.title}.`);
  }
}

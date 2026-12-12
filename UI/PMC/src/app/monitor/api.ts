import { UiOverrides, applyOverrides, loadOverrides } from './overrides';
import { pinTodayTo } from './ui';
import { HttpClient, HttpErrorResponse, HttpEvent, HttpInterceptorFn, HttpParams, HttpResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { firstValueFrom, map, throwError } from 'rxjs';
import { environment } from '../../environments/environment.development';

// ---------------------------------------------------------------- types (match PMCSSP/Services/Monitor/Dtos.cs)

export type Rag = 'NotDue' | 'Green' | 'Amber' | 'Red' | 'Complete';

export interface NodeRow {
  id: number; parentId: number | null; code: string; name: string; description: string | null; kind: string; unit: string | null;
  total: number | null; done: number | null; balance: number | null; step: string | null;
  weightPct: number; projectWeightPct: number; weightSet: boolean;
  ev: number; pv: number; sv: number; spi: number | null; delayDays: number | null;
  rag: Rag; status: string; overdue: boolean; overdueDays: number;
  plannedStart: string | null; plannedFinish: string | null; revisedStart: string | null; revisedFinish: string | null;
  actualStart: string | null; lastUpdate: string | null; childCount: number; leafCount: number; completedLeaves: number; headline?: { unit: string; total: number; done: number; basis: string } | null; excelSl: number | null;
  earnedRs: number; budgetRs: number; oneLiner: string; sortOrder: number; depth: number;
  /** work upfront set on the activity (null: the page's default) */
  workUpfront?: number | null;
  /** target and achievement for the day, week, month and year that hold the as-of date */
  periods?: Period[] | null;
}
/** Target = share planned for the whole period, Achieved = share done inside it up to the as-of date (0..1). */
export interface Period { key: 'day' | 'week' | 'month' | 'year'; from: string; to: string; target: number; achieved: number; targetQty: number | null; achievedQty: number | null }
export interface Crumb { id: number; code: string; name: string }
export interface Counts { completed: number; inProgress: number; notStarted: number; overdue: number; total: number }
export interface SeriesPoint { date: string; pv: number; ev: number | null; originalPv: number | null }
export interface SiteDoc {
  id: number; section: string; title: string; description: string | null; reference: string | null; docDate: string | null; printSize: string | null;
  fileName: string; contentType: string; size: number; sortOrder: number; uploadedBy: string; uploadedAt: string; url: string;
}
export interface Content<T = any> { key: string; data: T; updatedBy: string; updatedAt: string }
export interface Attachment { id: number; fileName: string; contentType: string; caption: string | null; lat: number | null; lng: number | null; uploadedAt: string; uploadedBy: string }
export interface Entry {
  id: number; workItemId: number; itemCode: string; itemName: string; unit: string | null; date: string; qty: number | null; cumulative: number | null;
  step: string | null; remarks: string | null; state: 'Draft' | 'Verified' | 'Rejected'; opening: boolean; enteredBy: string; enteredAt: string;
  verifiedBy: string | null; verifiedAt: string | null; rejectReason: string | null; attachments: Attachment[];
}
export interface Issue {
  id: number; workItemId: number | null; itemCode: string | null; itemName: string | null; title: string; details: string | null; owner: string | null;
  severity: string; raisedOn: string; dueOn: string | null; closedOn: string | null; escalatedTo: string | null; open: boolean; ageDays: number; pastDue: boolean;
}
export interface Rates { done: number; remaining: number; daysLeft: number; requiredPerDay: number | null; last7PerDay: number | null; last30PerDay: number | null; rateUsed: number | null; rateBasis: string }
export interface Bucket { label: string; count: number; items: string[]; tone: string }
export interface NodeDetail {
  asOf: string; node: NodeRow; breadcrumb: Crumb[]; children: NodeRow[]; abstract: string[]; counts: Counts | null; rates: Rates | null;
  series: SeriesPoint[]; entries: Entry[]; issues: Issue[]; photos: Attachment[]; buckets: Bucket[] | null; view: string | null;
}
export interface Milestone { no: number; description: string; amount: number; percent: number; targetDate: string; achievedAmount: number; achievedPct: number; achievedAsOn: string | null; revisedTargetDate?: string | null; status: string; daysToTarget: number | null }
export interface Payment { id: number; billNo: string; billDate: string; description: string; amount: number; paidOn: string | null; paidAmount: number | null; status?: BillStatus }
export type BillStatus = 'Submitted' | 'Certified' | 'Paid';
export interface BillInput { billNo: string; billDate: string; description: string; amount: number; status: BillStatus; paidOn: string | null; paidAmount: number | null }
export interface Money {
  contractValue: number; earnedRs: number; earnedPct: number; plannedRs: number; billedRs: number; billedPct: number; paidRs: number;
  certifiedRs: number; certifiedPct: number; certifiedAsOn: string | null; milestones: Milestone[]; payments: Payment[]; notes: string[];
}
export interface Alert { severity: 'High' | 'Medium' | 'Low'; rule: string; title: string; detail: string; workItemId: number | null; code: string | null; score: number }
export interface Summary {
  asOf: string; project: Record<string, string>; overall: NodeRow; worksPlannedFinish: string | null; worksDelayDays: number | null;
  abstract: string[]; phases: NodeRow[]; counts: Counts; money: Money; series: SeriesPoint[]; recentUpdates: Entry[]; openIssues: number;
  pendingVerification: number; critical: NodeRow[]; alerts: Alert[];
}
export interface GanttRow {
  id: number; parentId: number | null; code: string; name: string; depth: number; isLeaf: boolean;
  baselineStart: string | null; baselineFinish: string | null; revisedStart: string | null; revisedFinish: string | null;
  actualStart: string | null; ev: number; pv: number; rag: Rag;
  /** work upfront set on the activity (null: not set) */
  workUpfront?: number | null;
  /** the day the item was recorded complete, when known (null while open, or when only an opening balance completed it) */
  actualFinish?: string | null;
}
export interface Report { type: string; title: string; from: string; to: string; columns: string[]; rows: (string | number)[][]; notes: string[] }
export interface WorkItemEdit {
  id: number; parentId: number | null; code: string; name: string; description: string | null; kind: string; unit: string | null;
  totalQty: number | null; workUpfront?: number | null; weight: number | null; plannedStart: string | null; plannedFinish: string | null; sortOrder: number; isDeleted: boolean;
}
export interface Crew { trade: string; count: number }
export interface Machine { type: string; count: number; hours: number | null; idleHours: number | null }
export interface Material { material: string; qty: number; unit: string; supplier: string | null }
/** What a daily site drawing says (read automatically from its DXF). */
export interface DrawingSummary {
  statusTable: { totalCompleted: number | null; workFront: number | null };
  piles: { finished: number; darkGreen: number; blocked: number; noStatus: number; total: number };
  blockedNearPipe: { within1m: number | null; within3m: number | null };
  utilities: { total: number; inRow: number; byType: Record<string, { count: number; inRow: number }> };
  pipeline: { totalM: number | null; inRowM: number | null; capsCrossed: number | null };
  hasSheet: boolean;
  piers: Record<string, { finished: number; darkGreen: number; blocked: number; total: number }>;
}
export interface DrawingChange { previous: string; pilesFinished: number; pilesBlocked: number; utilitiesInRow: number; piersWithNewPiles: string[]; piersUnblocked: string[]; piersNewlyBlocked: string[] }
export interface Drawing {
  id: number; date: string; state: 'Queued' | 'Processing' | 'Ready' | 'Failed'; dxfName: string; pdfName: string | null; dxfSize: number; pdfSize: number;
  summary: DrawingSummary | null; change: DrawingChange | null; uploadedBy: string; uploadedAt: string; processedAt: string | null; draftEntryId: number | null; log: string | null;
}
export interface Diary {
  id: number; date: string; organisation: string; weather: string | null; rainMm: number | null; tempMaxC: number | null;
  workingHours: number | null; hoursLost: number | null; lostReason: string | null; shift: string | null;
  manpower: Crew[]; machinery: Machine[]; materials: Material[]; workSummary: string | null; hindrances: string | null;
  safetyIncidents: number; nearMisses: number; toolboxTalk: boolean; safetyNotes: string | null; qualityTests: string | null;
  visitors: string | null; instructions: string | null; planTomorrow: string | null; state: string; enteredBy: string; enteredAt: string;
  verifiedBy: string | null; verifiedAt: string | null; rejectReason: string | null; totalManpower: number; totalMachines: number; attachments: Attachment[];
}
export interface RegisterLine {
  id: number; date: string; organisation: string; workSummary: string | null; hindrances: string | null; planTomorrow: string | null; delayReason?: string | null;
  state: 'Draft' | 'Verified' | 'Rejected'; enteredBy: string; enteredAt: string; verifiedBy: string | null; verifiedAt: string | null;
  /** PDFs and photos attached to the day's entry (files of unverified entries: logged-in users only) */
  attachments?: Attachment[];
}
/** One organisation's monthly progress report (month = yyyy-MM). */
export interface MonthlyReport {
  id: number; month: string; organisation: string; summary: string | null; achievements: string | null; hindrances: string | null; planNextMonth: string | null; delayReason?: string | null;
  state: 'Draft' | 'Verified' | 'Rejected'; enteredBy: string; enteredAt: string; updatedAt: string; verifiedBy: string | null; verifiedAt: string | null;
  rejectReason: string | null; attachments: Attachment[];
}
export interface DayView {
  date: string; previous: string | null; next: string | null; diaries: Diary[]; entries: Entry[]; gainPct: number; gainRs: number;
  evEndOfDay: number; pvEndOfDay: number; phases: { id: number; code: string; name: string; gainPct: number; gainRs: number }[];
  issuesRaised: Issue[]; issuesClosed: Issue[]; photos: Attachment[]; summary: string[];
}
export interface DailyPoint {
  date: string; manpower: number; machines: number; machineHours: number; idleHours: number; rainMm: number | null; hoursLost: number;
  entries: number; gainPct: number; gainRs: number; ev: number; pv: number; incidents: number; nearMisses: number; hasDiary: boolean;
}
export interface User { userName: string; displayName: string; organisation: string; role: 'Admin' | 'Engineer' | 'Viewer'; /** the server's word on the DPR workbook editor (PMC admin only) */ canEditDpr?: boolean }

/** the extension a file is shipped under on the hosted copy (same rule as tools/hosting/copy-uploads.py) */
export function fileExt(contentType?: string | null): string {
  return contentType === 'application/pdf' ? 'pdf' : contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpeg';
}

/** an uploaded document's extension on the hosted copy: its own (lower case), else by its type (same rule as copy-uploads.py) */
export function docExt(fileName?: string | null, contentType?: string | null): string {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(fileName ?? '');
  return m ? m[1].toLowerCase() : fileExt(contentType);
}

/** Turns an API error into a sentence for the user. */
export function errorText(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 0) return 'The server is not reachable. Check that the API is running.';
    if (e.status === 401) return 'Please log in again.';
    if (e.status === 403) return 'Your role does not allow this.';
    if (typeof e.error === 'string' && e.error) return e.error;
    if (e.error?.title) return e.error.title;
    return `Request failed (${e.status}).`;
  }
  return String(e);
}

// ---------------------------------------------------------------- auth

const KEY = 'pmc.auth';

@Injectable({ providedIn: 'root' })
export class Auth {
  private readonly state = signal<{ token: string; user: User } | null>(read());
  readonly user = computed(() => this.state()?.user ?? null);
  readonly token = computed(() => this.state()?.token ?? null);
  readonly loggedIn = computed(() => !!this.state());
  readonly isAdmin = computed(() => this.user()?.role === 'Admin');
  /** admin editing on this copy of the website (never on the hosted web copy) */
  readonly canAdmin = computed(() => !HOSTED && this.isAdmin());
  readonly canEnter = computed(() => ['Admin', 'Engineer'].includes(this.user()?.role ?? ''));
  /** PMC engineers and admins verify entries (never their own). */
  readonly canVerify = computed(() => !HOSTED && (this.isAdmin() || (this.user()?.role === 'Engineer' && this.user()?.organisation === 'PMC')));
  /** record progress and raise issues (admins and engineers; never on the hosted web copy) */
  readonly canRecord = computed(() => !HOSTED && this.canEnter());
  /** keep the activity master (total, unit, work upfront) and the revised dates: admins and PMC engineers */
  readonly canPlan = computed(() => !HOSTED && (this.isAdmin() || (this.user()?.role === 'Engineer' && this.user()?.organisation === 'PMC')));
  /** keep the bill register, documents and correspondence: admins and PMC engineers (never on the hosted web copy) */
  readonly canManage = computed(() => !HOSTED && (this.isAdmin() || (this.user()?.role === 'Engineer' && this.user()?.organisation === 'PMC')));
  /** the DPR workbook editor (/dpr): the PMC administrator only (role Admin and organisation PMC; a missing organisation is not allowed) */
  readonly canDpr = computed(() => {
    const u = this.user(); if (HOSTED || !u) return false;
    if (typeof u.canEditDpr === 'boolean') return u.canEditDpr;
    return u.role === 'Admin' && (u.organisation ?? '').trim().toUpperCase() === 'PMC';   // a login kept from before the flag existed
  });
  private readonly http = inject(HttpClient);

  async login(userName: string, password: string): Promise<void> {
    const r = await firstValueFrom(this.http.post<{ token: string; user: User }>(`${environment.apiBaseUrl}/auth/login`, { userName, password }));
    localStorage.setItem(KEY, JSON.stringify(r));
    this.state.set(r);
  }

  logout(): void { localStorage.removeItem(KEY); this.state.set(null); }
}

function read(): { token: string; user: User } | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!v?.token) return null;
    const exp = JSON.parse(atob(v.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp;
    return exp * 1000 > Date.now() ? v : null;
  } catch { return null; }
}

/** Adds the login token to API calls and logs out when the server rejects it. */
/** The file a captured API answer is stored in, for the hosted copy (same rule as tools/hosting/capture.mjs). */
export function snapKey(url: string): string {
  const [path, q] = url.split('?');
  if (!q) return path + '.json';
  const ps = new URLSearchParams(q), keys = [...new Set([...ps.keys()])].sort();
  return `${path}__${keys.map(k => `${k}=${ps.getAll(k).join(',')}`).join('&').replace(/[^A-Za-z0-9=&,._-]/g, '_')}.json`;
}
/** true on the hosted copy (web pages only, no login) */
export const HOSTED = !!(environment as { snapshot?: boolean }).snapshot;

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  // the hosted copy: every answer comes from the captured files
  if (HOSTED && req.url.startsWith(environment.apiBaseUrl)) {
    if (req.method !== 'GET') return throwError(() => new HttpErrorResponse({ status: 403, statusText: 'Web copy', url: req.url, error: 'Changes are made on the office system.' }));
    return next(req.clone({ url: snapKey(req.urlWithParams), params: new HttpParams() })).pipe(map(withOverrides));
  }
  const auth = inject(Auth);
  const token = auth.token();
  if (token && req.url.startsWith(environment.apiBaseUrl)) req = req.clone({ setHeaders: { Authorization: `Bearer ${token}` } });
  return next(req).pipe(map(withOverrides));
};
/** the hard-coded site figures of overrides.ts, put into every JSON answer */
function withOverrides(e: HttpEvent<unknown>): HttpEvent<unknown> {
  return e instanceof HttpResponse && e.body && typeof e.body === 'object' ? e.clone({ body: applyOverrides(e.body) }) : e;
}

export const loggedInGuard: CanActivateFn = (_r, state) =>
  inject(Auth).loggedIn() ? true : inject(Router).createUrlTree(['/login'], { queryParams: { next: state.url } });

/** the PMC administrator only (role Admin, organisation PMC): others go to the login page (not logged in) or the home page */
export const adminGuard: CanActivateFn = (_r, state) => {
  const auth = inject(Auth), router = inject(Router);
  if (!auth.loggedIn()) return router.createUrlTree(['/login'], { queryParams: { next: state.url } });
  return auth.canDpr() ? true : router.createUrlTree(['/']);
};

// ---------------------------------------------------------------- API

@Injectable({ providedIn: 'root' })
export class MonitorApi {
  private readonly http = inject(HttpClient);
  readonly base = environment.apiBaseUrl;
  /** Bumped after any change so open pages reload their figures. */
  readonly version = signal(0);
  changed(): void { this.version.update(v => v + 1); }

  // ---- live refresh: every open page follows changes made anywhere (another user, another tab, the drawing reader)
  /** when anything public last changed (the "Last updated" line) */
  readonly lastUpdated = signal<string | null>(null);
  private stamp: string | null | undefined = undefined;
  private liveTimer: ReturnType<typeof setInterval> | null = null;
  private checking = false;
  /**
   * Asks the server every `everyMs` (and whenever the tab comes back into view) whether anything changed; when it did,
   * bumps `version`, which every page watches to reload its figures. On the hosted copy the same check reads the
   * captured updated.json past the browser cache, so a newly published copy refreshes open pages too.
   */
  startLive(everyMs = 30_000): () => void {
    if (this.liveTimer) return () => {};
    const check = () => { if (document.visibilityState === 'visible') this.checkForChanges(); };
    this.liveTimer = setInterval(check, everyMs);
    const onShow = () => check();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    window.addEventListener('online', onShow);
    this.checkForChanges();
    return () => {
      if (this.liveTimer) clearInterval(this.liveTimer);
      this.liveTimer = null;
      document.removeEventListener('visibilitychange', onShow); window.removeEventListener('focus', onShow); window.removeEventListener('online', onShow);
    };
  }
  /** Reads the change stamp once; bumps `version` when it moved since the last read (`adopt`: only take the new stamp). */
  async checkForChanges(adopt = false): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const r = HOSTED
        ? await fetch(`${this.base}/monitor/updated.json?t=${Date.now()}`, { cache: 'no-store' }).then(x => x.ok ? x.json() : Promise.reject(x.status))
        : await this.updated();
      const s: string | null = r?.stamp ?? r?.at ?? null;
      this.lastUpdated.set(r?.at ?? null);
      if (!adopt && this.stamp !== undefined && s !== this.stamp) {
        // a newly published hosted copy: its "today" is the day of its figures
        if (HOSTED) await fetch(`${this.base}/monitor/summary.json?t=${Date.now()}`, { cache: 'no-store' }).then(x => x.ok ? x.json() : null).then(j => pinTodayTo(j?.asOf), () => {});
        await loadOverrides(this.base, HOSTED);   // headline figures an admin may have changed
        this.changed();
      }
      this.stamp = s;
    } catch { /* offline or server restarting: try again on the next tick */ }
    finally { this.checking = false; }
  }

  private get<T>(path: string, params: Record<string, string | number | boolean | null | undefined> = {}): Promise<T> {
    let p = new HttpParams();
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') p = p.set(k, String(v));
    return firstValueFrom(this.http.get<T>(`${this.base}${path}`, { params: p }));
  }
  private send<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    return firstValueFrom(this.http.request<T>(method, `${this.base}${path}`, { body }));
  }

  summary(asOf?: string) { return this.get<Summary>('/monitor/summary', { asOf }); }
  node(id: number, asOf?: string) { return this.get<NodeDetail>(`/monitor/items/${id}`, { asOf }); }
  byCode(code: string) { return this.get<{ id: number }>(`/monitor/code/${encodeURIComponent(code)}`); }
  stages() { return this.get<NodeRow[]>('/monitor/stages'); }
  /** When anything public last changed (for the "last updated" line every page carries). */
  updated() { return this.get<{ at: string | null; stamp?: string | null }>('/monitor/updated'); }
  gantt(depth: number, root?: number, asOf?: string) { return this.get<GanttRow[]>('/monitor/gantt', { depth, root, asOf }); }
  alerts(asOf?: string) { return this.get<Alert[]>('/monitor/alerts', { asOf }); }
  report(type: string, q: { asOf?: string; from?: string; to?: string } = {}) { return this.get<Report>(`/monitor/reports/${type}`, q); }
  issues(open = false) { return this.get<Issue[]>('/monitor/issues', { open }); }
  updates(from?: string, to?: string, take = 1000) { return this.get<Entry[]>('/monitor/updates', { from, to, take }); }
  /**
   * a photo or PDF: from the API; on the hosted copy from the files shipped with the site, public/assets/photos/att-<id>.<ext>
   * (copied there by tools/hosting/copy-uploads.py; .jpeg for JPG photos, else .png / .webp / .pdf by the file's type)
   */
  attachmentUrl(id: number, contentType?: string | null) { return HOSTED ? `assets/photos/att-${id}.${fileExt(contentType)}` : `${this.base}/monitor/attachments/${id}`; }
  /** the file itself, read with the login token (files of entries not verified yet are served to logged-in users only) */
  attachmentBlob(id: number) { return firstValueFrom(this.http.get(`${this.base}/monitor/attachments/${id}`, { responseType: 'blob' })); }

  entries(q: { state?: string; workItemId?: number; mine?: boolean } = {}) { return this.get<Entry[]>('/entries', q); }
  addEntry(body: { workItemId: number; date: string; qty?: number | null; statusStep?: number | null; remarks?: string }) { return this.send<{ id: number }>('POST', '/entries', body); }
  verify(id: number) { return this.send<void>('POST', `/entries/${id}/verify`); }
  reject(id: number, reason: string) { return this.send<void>('POST', `/entries/${id}/reject`, { reason }); }
  /** removes an entry (the author's own draft, or any entry for an admin); the reason is kept in the audit trail */
  deleteEntry(id: number, reason?: string) { return this.send<void>('DELETE', `/entries/${id}` + (reason ? `?reason=${encodeURIComponent(reason)}` : '')); }
  /** corrects an entry's date, quantity / stage or remarks, with the reason (the author's own draft, or any entry for an admin) */
  editEntry(id: number, body: { workItemId?: number; date: string; qty?: number | null; statusStep?: number | null; remarks?: string | null; reason?: string }) { return this.send<void>('PUT', `/entries/${id}`, body); }
  upload(entryId: number, file: File, caption: string, lat?: number, lng?: number) {
    const f = new FormData();
    f.append('file', file); f.append('caption', caption ?? '');
    if (lat != null) f.append('lat', String(lat));
    if (lng != null) f.append('lng', String(lng));
    return firstValueFrom(this.http.post<Attachment>(`${this.base}/entries/${entryId}/attachments`, f));
  }

  items(deleted = false) { return this.get<WorkItemEdit[]>('/admin/items', { deleted }); }
  createItem(body: Partial<WorkItemEdit> & { totalQty?: number | null }) { return this.send<WorkItemEdit>('POST', '/admin/items', body); }
  updateItem(id: number, body: Partial<WorkItemEdit>) { return this.send<WorkItemEdit>('PUT', `/admin/items/${id}`, body); }
  moveItem(id: number, parentId: number | null, index: number | null) { return this.send<void>('POST', `/admin/items/${id}/move`, { parentId, index }); }
  deleteItem(id: number) { return this.send<void>('DELETE', `/admin/items/${id}`); }
  restoreItem(id: number) { return this.send<void>('POST', `/admin/items/${id}/restore`); }
  /** the item's dates in the current baseline (what targets and delays are measured against) */
  baselineOf(id: number) { return this.get<{ baseline: string | null; plannedStart: string | null; plannedFinish: string | null }>(`/admin/items/${id}/baseline`); }
  /** the activity master: unit, total and work upfront (null = the page's default), with the reason */
  setMaster(id: number, body: { unit: string | null; totalQty: number | null; workUpfront: number | null; reason: string }) { return this.send<WorkItemEdit>('PUT', `/admin/items/${id}/master`, body); }
  /** revised start / finish (the baseline stays locked), with the reason */
  setRevised(id: number, body: { revisedStart: string; revisedFinish: string; reason: string }) { return this.send<void>('PUT', `/admin/items/${id}/revised`, body); }
  baselines() { return this.get<any[]>('/admin/baselines'); }
  rebaseline(name: string, reason: string) { return this.send<any>('POST', '/admin/baselines', { name, reason }); }
  importPreview(file: File) { const f = new FormData(); f.append('file', file); return firstValueFrom(this.http.post<any>(`${this.base}/admin/import/preview`, f)); }
  importApply(file: File, newParentId: number | null) {
    const f = new FormData(); f.append('file', file); if (newParentId) f.append('newParentId', String(newParentId));
    return firstValueFrom(this.http.post<{ changes: number }>(`${this.base}/admin/import/apply`, f));
  }
  users() { return this.get<any[]>('/admin/users'); }
  createUser(body: any) { return this.send<any>('POST', '/admin/users', body); }
  updateUser(id: number, body: any) { return this.send<void>('PUT', `/admin/users/${id}`, body); }
  audit(take = 300) { return this.get<any[]>('/admin/audit', { take }); }
  settings() { return this.get<Record<string, string>>('/admin/settings'); }
  saveSettings(v: Record<string, string>) { return this.send<void>('PUT', '/admin/settings', v); }
  money() { return this.get<Money>('/monitor/money'); }
  addPayment(body: any) { return this.send<any>('POST', '/admin/payments', body); }
  deletePayment(id: number) { return this.send<void>('DELETE', `/admin/payments/${id}`); }
  updatePayment(id: number, body: any) { return this.send<void>('PUT', `/admin/payments/${id}`, body); }
  /** the bill register (admins and PMC engineers; a deletion needs a reason) */
  addBill(b: BillInput) { return this.send<{ id: number }>('POST', '/bills', b); }
  updateBill(id: number, b: BillInput) { return this.send<void>('PUT', `/bills/${id}`, b); }
  deleteBill(id: number, reason: string) { return this.send<void>('DELETE', `/bills/${id}`, { reason }); }
  /** admin: the headline figures of the home page's PROGRESS table (see overrides.ts) */
  saveOverrides(v: UiOverrides) { return this.saveContent('ui-overrides', v); }
  updateMilestone(no: number, body: any) { return this.send<void>('PUT', `/admin/milestones/${no}`, body); }
  addIssue(body: any) { return this.send<any>('POST', '/issues', body); }
  updateIssue(id: number, body: any) { return this.send<void>('PUT', `/issues/${id}`, body); }
  day(date: string) { return this.get<DayView>(`/monitor/day/${date}`); }
  /** the daily register: written progress of each day, newest first (rejected entries left out) */
  register(from?: string, to?: string) { return this.get<RegisterLine[]>('/monitor/register', { from, to }); }
  daily(from?: string, to?: string) { return this.get<DailyPoint[]>('/monitor/daily', { from, to }); }
  // ---- daily site drawings (DXF + PDF, read automatically)
  drawings() { return this.get<Drawing[]>('/drawings'); }
  /** The latest drawing that has been read, or null when none has been uploaded yet. */
  async latestDrawing(): Promise<Drawing | null> { return (await this.get<Drawing | null>('/drawings/latest')) ?? null; }
  drawingFile(id: number | 'latest', name: 'utility.json' | 'sheet.jpg' | 'sheet-thumb.jpg' | 'sheet-card.jpg') { return `${this.base}/drawings/${id}/files/${name}`; }
  get siteStateUrl() { return `${this.base}/drawings/site-state`; }
  uploadDrawing(dxf: File, pdf: File | null, date?: string) {
    const f = new FormData(); f.append('dxf', dxf); if (pdf) f.append('pdf', pdf); if (date) f.append('date', date);
    return firstValueFrom(this.http.post<Drawing>(`${this.base}/drawings`, f));
  }
  reprocessDrawing(id: number) { return this.send<Drawing>('POST', `/drawings/${id}/reprocess`); }
  deleteDrawing(id: number) { return this.send<void>('DELETE', `/drawings/${id}`); }
  diaries(q: { from?: string; to?: string; state?: string } = {}) { return this.get<Diary[]>('/diary', q); }
  saveDiary(d: Partial<Diary>) { return this.send<{ id: number; state: string }>('POST', '/diary', d); }
  verifyDiary(id: number) { return this.send<void>('POST', `/diary/${id}/verify`); }
  rejectDiary(id: number, reason: string) { return this.send<void>('POST', `/diary/${id}/reject`, { reason }); }
  /** admin: removes a day's written progress from the register (the rest of the site diary is kept) */
  deleteDiary(id: number, reason: string) { return this.send<void>('DELETE', `/diary/${id}`, { reason }); }
  // ---------- information pages and document library ----------
  content<T>(key: string) { return this.get<Content<T>>(`/content/${key}`); }
  /** saves a page's content; `reason` is given when the change removes something (kept in the audit log) */
  saveContent(key: string, data: unknown, reason?: string) { return this.send<{ key: string; updatedBy: string; updatedAt: string }>('PUT', `/content/${key}` + (reason ? `?reason=${encodeURIComponent(reason)}` : ''), data); }
  docs(section?: string) { return this.get<SiteDoc[]>('/docs', { section }); }
  addDoc(file: File, meta: { section: string; title: string; description?: string; reference?: string; printSize?: string; docDate?: string }) {
    const f = new FormData(); f.append('file', file);
    for (const [k, v] of Object.entries(meta)) if (v) f.append(k, v);
    return firstValueFrom(this.http.post<SiteDoc>(`${this.base}/docs`, f));
  }
  editDoc(id: number, body: Partial<SiteDoc>) { return this.send<SiteDoc>('PUT', `/docs/${id}`, body); }
  removeDoc(id: number, reason: string) { return this.send<void>('DELETE', `/docs/${id}`, { reason }); }
  /** where a document can be opened: an upload is served by the API, a published file by the website */
  docUrl(d: SiteDoc): string {
    if (!d.url.startsWith('/api/')) return d.url;
    // the hosted copy: an uploaded document is shipped with the site as assets/photos/doc-<id>.<ext> (tools/hosting/copy-uploads.py)
    return HOSTED ? `assets/photos/doc-${d.id}.${d.contentType === 'application/pdf' ? 'pdf' : docExt(d.fileName, d.contentType)}` : this.base.replace(/\/api$/, '') + d.url;
  }

  /** Reads the site's DPR workbook into a diary for review; nothing is saved. */
  importDpr(file: File) {
    const f = new FormData(); f.append('file', file);
    return firstValueFrom(this.http.post<{ diary: Diary; found: string[]; skipped: string[] }>(`${this.base}/diary/import`, f));
  }
  uploadDiary(id: number, file: File, caption: string, lat?: number, lng?: number) {
    const f = new FormData();
    f.append('file', file); f.append('caption', caption ?? '');
    if (lat != null) f.append('lat', String(lat));
    if (lng != null) f.append('lng', String(lng));
    return firstValueFrom(this.http.post<Attachment>(`${this.base}/diary/${id}/attachments`, f));
  }
  /** removes a file of a day's entry (its uploader or an admin), with the reason */
  removeDiaryFile(id: number, reason: string) { return this.send<void>('DELETE', `/diary/attachments/${id}`, { reason }); }
  // ---- monthly progress reports (PMC and EPC, one each per month)
  /** every month's reports, newest first (visitors: verified ones only) */
  monthly() { return this.get<MonthlyReport[]>('/monitor/monthly'); }
  saveMonthly(r: Partial<MonthlyReport> & { reason?: string }) { return this.send<MonthlyReport>('POST', '/monthly', r); }
  verifyMonthly(id: number) { return this.send<void>('POST', `/monthly/${id}/verify`); }
  rejectMonthly(id: number, reason: string) { return this.send<void>('POST', `/monthly/${id}/reject`, { reason }); }
  deleteMonthly(id: number, reason: string) { return this.send<void>('DELETE', `/monthly/${id}`, { reason }); }
  uploadMonthly(id: number, file: File) {
    const f = new FormData(); f.append('file', file); f.append('caption', '');
    return firstValueFrom(this.http.post<Attachment>(`${this.base}/monthly/${id}/attachments`, f));
  }
  removeMonthlyFile(id: number, reason: string) { return this.send<void>('DELETE', `/monthly/attachments/${id}`, { reason }); }
  changePassword(currentPassword: string, newPassword: string) { return this.send<void>('POST', '/auth/password', { currentPassword, newPassword }); }
}

import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { Auth, Diary, Entry, Money, MonitorApi, WorkItemEdit, errorText } from '../api';
import { fmt, today } from '../ui';
import { ViewTabs } from './view-tabs';
import { DrawingsPanel } from './drawings-panel';

interface TreeRow extends WorkItemEdit { depth: number; leaf: boolean; siblingsWeight: number; siblingsUnset: number }

type Tab = 'entry' | 'verify' | 'drawings' | 'tree' | 'import' | 'money' | 'baseline' | 'users' | 'audit' | 'settings' | 'account';

/** Workspace for logged-in users; the tabs shown depend on the role. */
@Component({
  selector: 'm-manage-page',
  imports: [RouterLink, FormsModule, ViewTabs, DrawingsPanel],
  templateUrl: './manage-page.html',
  host: { class: 'mon-page' },
})
export class ManagePage {
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  private readonly router = inject(Router);
  protected readonly steps = ['Not started', 'In progress', 'Submitted', 'Under review', 'Completed'];

  protected readonly tab = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map(q => (q.get('tab') as Tab) ?? null)), { initialValue: null });
  protected readonly tabs = computed(() => {
    const t: { key: Tab; label: string; icon: string }[] = [];
    if (this.auth.canEnter()) t.push({ key: 'entry', label: 'Record progress', icon: 'bi-plus-circle' });
    if (this.auth.canVerify()) t.push({ key: 'verify', label: 'Verify', icon: 'bi-check2-square' });
    t.push({ key: 'drawings', label: 'Daily drawings', icon: 'bi-file-earmark-ruled' });
    if (this.auth.isAdmin()) t.push(
      { key: 'tree', label: 'Phases & sub-items', icon: 'bi-diagram-3' }, { key: 'import', label: 'Import Excel', icon: 'bi-file-earmark-excel' },
      { key: 'money', label: 'Bills & milestones', icon: 'bi-currency-rupee' }, { key: 'baseline', label: 'Baselines', icon: 'bi-bookmark' },
      { key: 'users', label: 'Users', icon: 'bi-people' }, { key: 'settings', label: 'Settings', icon: 'bi-sliders' });
    if (this.auth.isAdmin() || this.auth.user()?.role === 'Viewer') t.push({ key: 'audit', label: 'Audit log', icon: 'bi-shield-lock' });
    t.push({ key: 'account', label: 'My account', icon: 'bi-person' });
    return t;
  });
  protected readonly current = computed<Tab>(() => this.tab() && this.tabs().some(t => t.key === this.tab()) ? this.tab()! : this.tabs()[0].key);
  protected readonly msg = signal<string | null>(null);
  protected readonly busy = signal(false);

  // shared data
  protected readonly items = signal<WorkItemEdit[]>([]);
  protected readonly tree = computed<TreeRow[]>(() => {
    const all = this.items(); const kids = new Map<number | null, WorkItemEdit[]>();
    for (const w of all) { const k = w.parentId ?? null; if (!kids.has(k)) kids.set(k, []); kids.get(k)!.push(w); }
    for (const l of kids.values()) l.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    const out: TreeRow[] = [];
    const walk = (parent: number | null, depth: number) => {
      const sibs = (kids.get(parent) ?? []).filter(x => !x.isDeleted);
      const sw = sibs.reduce((a, x) => a + (x.weight ?? 0), 0), su = sibs.filter(x => x.weight == null).length;
      for (const w of kids.get(parent) ?? []) {
        out.push({ ...w, depth, leaf: !(kids.get(w.id) ?? []).some(c => !c.isDeleted), siblingsWeight: sw, siblingsUnset: su });
        walk(w.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  });
  protected readonly leaves = computed(() => this.tree().filter(r => r.leaf && !r.isDeleted && r.kind !== 'Summary' && r.kind !== 'Group'));

  // entry tab
  protected q = '';
  protected readonly filter = signal('');
  protected readonly found = computed(() => { const q = this.filter().toLowerCase(); return this.leaves().filter(l => !q || (l.code + ' ' + l.name).toLowerCase().includes(q)).slice(0, 60); });
  protected quick: { item: WorkItemEdit | null; date: string; qty: number | null; step: number; remarks: string } = { item: null, date: today(), qty: null, step: 1, remarks: '' };
  protected readonly mine = signal<Entry[]>([]);
  // verify tab
  protected readonly drafts = signal<Entry[]>([]);
  protected readonly draftDiaries = signal<Diary[]>([]);
  protected readonly picked = signal<Set<number>>(new Set());
  // tree tab
  protected showDeleted = false;
  protected editId: number | null = null;
  protected edit: any = {};
  // import tab
  protected file: File | null = null;
  protected readonly preview = signal<any | null>(null);
  protected newParent: number | null = null;
  // money tab
  protected readonly money = signal<Money | null>(null);
  protected bill: any = { billNo: '', billDate: today(), description: '', amount: null, paidOn: '', paidAmount: null };
  // baselines, users, audit, settings
  protected readonly baselines = signal<any[]>([]);
  protected baseline = { name: '', reason: '' };
  protected readonly users = signal<any[]>([]);
  protected user: any = { userName: '', displayName: '', organisation: 'EPC', role: 'Engineer', password: '' };
  protected readonly audit = signal<any[]>([]);
  protected settings: Record<string, string> = {};
  protected pw = { current: '', next: '' };

  constructor() {
    // a new tab clears the last message; a reload after saving keeps it, so the user sees that the save worked
    let lastTab: Tab | null = null;
    effect(() => { const t = this.current(); this.api.version(); if (t !== lastTab) { lastTab = t; untracked(() => this.msg.set(null)); } this.load(t); });
  }

  protected open(t: Tab): void { this.router.navigate([], { queryParams: { tab: t } }); }

  private async load(t: Tab): Promise<void> {
    try {
      if (['entry', 'tree', 'import'].includes(t)) this.items.set(await this.api.items(this.showDeleted));
      if (t === 'entry') this.mine.set(await this.api.entries({ mine: true }));
      if (t === 'verify') {
        const me = this.auth.user()?.userName;
        this.drafts.set((await this.api.entries({ state: 'Draft' })).filter(e => e.enteredBy !== me));
        this.draftDiaries.set((await this.api.diaries({ state: 'Draft' })).filter(d => d.enteredBy !== me));
        this.picked.set(new Set());
      }
      if (t === 'money') this.money.set(await this.api.money());
      if (t === 'baseline') this.baselines.set(await this.api.baselines());
      if (t === 'users') this.users.set(await this.api.users());
      if (t === 'audit') this.audit.set(await this.api.audit(500));
      if (t === 'settings') { this.settings = await this.api.settings(); this.settingKeys.set(Object.keys(this.settings).sort()); }
    } catch (e) { this.msg.set(errorText(e)); }
  }

  private async run(f: () => Promise<unknown>, ok: string): Promise<void> {
    this.busy.set(true); this.msg.set(null);
    try { await f(); this.msg.set(ok); this.api.changed(); } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }

  // ---- record progress
  protected choose(w: WorkItemEdit): void { this.quick = { item: w, date: today(), qty: null, step: 1, remarks: '' }; }
  protected saveQuick(): Promise<void> {
    const w = this.quick.item!;
    return this.run(() => this.api.addEntry({ workItemId: w.id, date: this.quick.date, remarks: this.quick.remarks, qty: w.kind === 'Quantity' ? this.quick.qty : null, statusStep: w.kind === 'Status' ? +this.quick.step : null })
      .then(() => { this.quick = { item: null, date: today(), qty: null, step: 1, remarks: '' }; }), `Saved a draft for ${w.code} ${w.name}.`);
  }

  // ---- verify
  protected toggle(id: number): void { this.picked.update(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); }
  protected all(on: boolean): void { this.picked.set(on ? new Set(this.drafts().map(d => d.id)) : new Set()); }
  protected verifyPicked(): Promise<void> {
    const ids = [...this.picked()];
    return this.run(async () => { for (const id of ids) await this.api.verify(id); }, `${ids.length} entr${ids.length === 1 ? 'y' : 'ies'} verified.`);
  }
  protected rejectOne(id: number): Promise<void> | void {
    const why = prompt('Reason for rejecting:'); if (!why) return;
    return this.run(() => this.api.reject(id, why), 'Entry rejected.');
  }
  protected diaryAction(id: number, ok: boolean): Promise<void> | void {
    if (ok) return this.run(() => this.api.verifyDiary(id), 'Diary verified.');
    const why = prompt('Reason for rejecting the diary:'); if (!why) return;
    return this.run(() => this.api.rejectDiary(id, why), 'Diary rejected.');
  }

  // ---- tree
  protected reloadTree(): void { this.load('tree'); }
  protected startEdit(r: TreeRow): void { this.editId = r.id; this.edit = { ...r }; }
  protected saveEdit(): Promise<void> | void {
    const e = this.edit, o = this.tree().find(r => r.id === e.id);
    const totalQty = e.totalQty === '' ? null : e.totalQty, d = (v: string | null | undefined) => (v || '').slice(0, 10);
    // a total or a date is changed only with a reason (kept in the audit trail)
    const q = (v: unknown) => (v == null || v === '' ? null : +(v as number));
    const needs = !!o && (q(totalQty) !== q(o.totalQty) || d(e.plannedStart) !== d(o.plannedStart) || d(e.plannedFinish) !== d(o.plannedFinish));
    let reason: string | null = null;
    if (needs) { reason = prompt('Reason for changing the total or the dates (kept in the audit trail):')?.trim() || null; if (!reason) return; }
    return this.run(() => this.api.updateItem(e.id, {
      name: e.name, code: e.code, kind: e.kind, unit: e.unit || null, totalQty,
      weight: e.weight === '' || e.weight == null ? null : +e.weight, plannedStart: e.plannedStart || null, plannedFinish: e.plannedFinish || null, description: e.description,
      reason,
    } as any).then(() => { this.editId = null; }), `${e.code} saved.`);
  }
  protected addChild(r: TreeRow): Promise<void> | void {
    const name = prompt(`New sub-item under ${r.code} ${r.name}:`); if (!name) return;
    return this.run(() => this.api.createItem({ parentId: r.id, name, kind: 'Quantity', unit: 'Acres', totalQty: 1, plannedStart: r.plannedStart, plannedFinish: r.plannedFinish } as any),
      `Added "${name}". Set its unit, total and dates with Edit.`);
  }
  protected del(r: TreeRow): Promise<void> | void {
    if (!confirm(`Remove ${r.code} ${r.name}${r.leaf ? '' : ' and everything under it'}? It can be restored.`)) return;
    return this.run(() => this.api.deleteItem(r.id), `${r.code} removed.`);
  }
  protected restore(r: TreeRow): Promise<void> { return this.run(() => this.api.restoreItem(r.id), `${r.code} restored.`); }
  protected move(r: TreeRow, delta: number): Promise<void> {
    const sibs = this.tree().filter(x => x.parentId === r.parentId && !x.isDeleted);
    const i = sibs.findIndex(x => x.id === r.id) + delta;
    return this.run(() => this.api.moveItem(r.id, r.parentId, Math.max(0, i)), 'Moved.');
  }
  protected reparent(r: TreeRow): Promise<void> | void {
    const code = prompt(`Move ${r.code} under which item? Enter its code (e.g. 8.1):`); if (!code) return;
    const p = this.items().find(x => x.code === code.trim() && !x.isDeleted);
    if (!p) { this.msg.set(`No item with code ${code}.`); return; }
    return this.run(() => this.api.moveItem(r.id, p.id, null), `${r.code} moved under ${p.code}.`);
  }

  // ---- import
  protected pickFile(ev: Event): void { this.file = (ev.target as HTMLInputElement).files?.[0] ?? null; this.preview.set(null); }
  protected doPreview(): Promise<void> { return this.run(async () => this.preview.set(await this.api.importPreview(this.file!)), 'Compared with the system. Review the changes below.'); }
  protected doApply(): Promise<void> {
    return this.run(async () => { const r = await this.api.importApply(this.file!, this.newParent); this.preview.set(null); this.msg.set(`${r.changes} changes applied.`); }, 'Applied.');
  }
  protected readonly changed = computed(() => (this.preview()?.changes ?? []).filter((c: any) => c.type !== 'unchanged'));
  protected readonly groups = computed(() => this.tree().filter(r => !r.leaf || r.kind === 'Group').filter(r => !r.isDeleted && r.kind !== 'Summary'));

  // ---- money
  protected addBill(): Promise<void> {
    const b = this.bill;
    return this.run(() => this.api.addPayment({ ...b, amount: +b.amount, paidOn: b.paidOn || null, paidAmount: b.paidAmount ? +b.paidAmount : null })
      .then(async () => { this.bill = { billNo: '', billDate: today(), description: '', amount: null, paidOn: '', paidAmount: null }; this.money.set(await this.api.money()); }), 'Bill added.');
  }
  protected delBill(id: number): Promise<void> | void {
    if (!confirm('Delete this bill?')) return;
    return this.run(async () => { await this.api.deletePayment(id); this.money.set(await this.api.money()); }, 'Bill deleted.');
  }
  protected certify(no: number, amount: number): Promise<void> | void {
    const v = prompt(`Certified amount for milestone ${no} in ₹ (up to ${fmt.crore(amount)}):`); if (v == null) return;
    return this.run(async () => { await this.api.updateMilestone(no, { achievedAmount: +v.replace(/,/g, ''), achievedAsOn: today() }); this.money.set(await this.api.money()); }, `Milestone ${no} updated.`);
  }

  // ---- baselines, users, settings, account
  protected rebaseline(): Promise<void> { return this.run(async () => { await this.api.rebaseline(this.baseline.name, this.baseline.reason); this.baseline = { name: '', reason: '' }; this.baselines.set(await this.api.baselines()); }, 'New baseline frozen.'); }
  protected addUser(): Promise<void> { return this.run(async () => { await this.api.createUser(this.user); this.user = { userName: '', displayName: '', organisation: 'EPC', role: 'Engineer', password: '' }; this.users.set(await this.api.users()); }, 'User created.'); }
  protected setActive(u: any, on: boolean): Promise<void> { return this.run(async () => { await this.api.updateUser(u.id, { isActive: on }); this.users.set(await this.api.users()); }, on ? 'User enabled.' : 'User disabled.'); }
  protected resetPw(u: any): Promise<void> | void {
    const p = prompt(`New password for ${u.userName} (at least 8 characters):`); if (!p) return;
    return this.run(() => this.api.updateUser(u.id, { password: p }), 'Password reset.');
  }
  protected setRole(u: any, role: string): Promise<void> { return this.run(async () => { await this.api.updateUser(u.id, { role }); this.users.set(await this.api.users()); }, 'Role changed.'); }
  protected saveSettings(): Promise<void> { return this.run(() => this.api.saveSettings(this.settings), 'Settings saved.'); }
  protected readonly settingKeys = signal<string[]>([]);
  protected changePw(): Promise<void> { return this.run(() => this.api.changePassword(this.pw.current, this.pw.next).then(() => { this.pw = { current: '', next: '' }; }), 'Password changed.'); }
  protected logout(): void { this.auth.logout(); this.router.navigate(['/']); }
}

import { today } from './ui';

/**
 * Headline site figures (first requested 08-12-2026 / 09-12-2026), applied to every answer the website receives,
 * until the matching entries are recorded and verified in the system. An admin edits them on the home page
 * (PROGRESS · Headline figures); they are saved as the site content "ui-overrides" and loaded when the site starts.
 * The values below are the defaults: what the website shows until an admin has saved figures of their own.
 *   Dismantling (phase 7 / item 7.2): started 27-11-2026, in progress, 327.25 of 6,545 sqm = 5%
 *   Tree cutting (phase 6 / item 6.4): 23 of 135 trees (updated 10-12-2026)
 *   Utility shifting (phase 5): 90 of 3,500 m
 *   Pre-construction 17 of 17 Acres; Designs 5,000 of 5,000 m; Approvals 4,000 of 5,000 m
 *   Construction: Rs 22.86 Cr of 351.9 Cr; Physical progress / value of work done: Rs 42.23 Cr
 *   Financial progress (phase 10): the total of the bills in the bill register (bill 00 = Rs 40.45 Cr on 10-12-2026), not a fixed figure
 * Clear a phase's figures in the editor once the real entries are verified; the figures then come from the system again.
 */

/** The fixed figures of one phase (key = the phase code). Leave done / total empty to use the system's figures. */
export interface PhaseFix {
  /** the phase's name must match this (case-insensitive regular expression), so a renumbered tree is never patched by mistake */
  match?: string;
  /** sub-items that carry the same figures (e.g. 7.2 for the dismantling phase) */
  also?: string[];
  /** name shown for the phase */
  name?: string;
  unit?: string;
  /** phases 1-7, 11: quantity; 8: Rs crore of work done / contract; 9: value of work done Rs crore; 10: billed Rs crore (empty = the bill register's total) */
  total?: number | null;
  done?: number | null;
  /** actual start on site (the timeline target runs from here) */
  start?: string | null;
}
export interface UiOverrides {
  /** the date the figures were given (last update, overdue days) */
  asOf: string;
  /** contract value, Rs */
  contractRs: number;
  phases: Record<string, PhaseFix>;
}

export const DEFAULT_OVERRIDES: UiOverrides = {
  asOf: '2026-12-08',
  contractRs: 3518973200,
  phases: {
    // requested 09-12-2026: pre-construction fully completed
    '1': { match: 'pre.?construction', done: 17, total: 17, unit: 'Acres' },
    // requested 09-12-2026: Designs measured in metres and completed; Approvals 4,000 of 5,000 m
    '2': { match: 'design', done: 5000, total: 5000, unit: 'm' },
    '3': { match: 'approval', done: 4000, total: 5000, unit: 'm', name: 'Approvals (P&P / GAD)' },
    '5': { match: 'utility', done: 90, total: 3500 },
    '6': { match: 'tree', also: ['6.4'], done: 23, total: 135 },
    '7': { match: 'dismantl', also: ['7.2'], done: 327.25, total: 6545, start: '2026-11-27' },
    // Construction: Rs 22.86 Cr of 351.9 Cr; target = the contract amount spread evenly over the dates (09-12-2026)
    '8': { match: 'construction', done: 22.86, total: 351.9, name: 'Work Progress (Physical Progress)' },
    // value of work done (physical progress): Rs 42.23 Cr
    '9': { match: 'physical', done: 42.23 },
    // financial progress = billed: the total of the bill register (read from the system, see billedRs), on every row of phase 10
    '10': { match: 'financial' },
  },
};

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
let CFG: UiOverrides = copy(DEFAULT_OVERRIDES);
/** the total of the bills recorded in the system (Rs), as last read from a money answer; null until one is read */
let BILLS_RS: number | null = null;
/** Takes the bill register's total from a money answer (the summary's money, or /monitor/money itself). */
function noteBills(body: any): void {
  const m = body?.money ?? body;
  if (m && typeof m.billedRs === 'number' && typeof m.contractValue === 'number' && Array.isArray(m.payments)) BILLS_RS = m.billedRs;
}

/** the figures in force (a copy: change them with setOverrides) */
export function currentOverrides(): UiOverrides { return copy(CFG); }
/** Puts saved figures in force; anything missing or malformed falls back to the defaults. */
export function setOverrides(v: Partial<UiOverrides> | null | undefined): void {
  const ok = v && typeof v === 'object' && v.phases && typeof v.phases === 'object';
  CFG = ok ? { ...copy(DEFAULT_OVERRIDES), ...copy(v as UiOverrides) } : copy(DEFAULT_OVERRIDES);
  if (!(CFG.contractRs > 0)) CFG.contractRs = DEFAULT_OVERRIDES.contractRs;
}
/** where the saved figures are read from (the site content "ui-overrides"; on the hosted copy, its captured file) */
export function overridesUrl(base: string, hosted: boolean): string { return `${base}/content/ui-overrides${hosted ? '.json' : ''}`; }
/** Reads the saved figures once at start-up (never blocks the site for long; the defaults stay on any failure). */
export async function loadOverrides(base: string, hosted: boolean, timeoutMs = 4000): Promise<void> {
  await Promise.all([readOverrides(base, hosted, timeoutMs), readBills(base, hosted, timeoutMs)]);
  await readBase(base, hosted, timeoutMs);
}
/**
 * The system's own figures on the date the fixed figures were given (CFG.asOf), so that work verified AFTER that date is
 * added on top of the fixed money figures (phase 8 "Construction", phase 9 / the whole project's value of work done):
 * a day's work recorded today then moves those figures too (13-12-2026: "when a day's work is done, everywhere that day's
 * work is related the updated value should reflect"). The figure given stays exactly as given on its own date.
 */
let BASE: { asOf: string; overall: number; p8: number; budget8: number } | null = null;
async function readBase(base: string, hosted: boolean, timeoutMs: number): Promise<void> {
  BASE = null;
  if (hosted || !/^\d{4}-\d\d-\d\d$/.test(CFG.asOf ?? '')) return;   // the hosted copy is a picture of one day
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch(`${base}/monitor/summary?asOf=${CFG.asOf}`, { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    if (!r.ok) return;
    const j = await r.json(), p8 = (j?.phases ?? []).find((p: any) => p?.code === '8');
    if (typeof j?.overall?.ev === 'number' && typeof p8?.ev === 'number' && typeof p8?.budgetRs === 'number')
      BASE = { asOf: CFG.asOf, overall: j.overall.ev, p8: p8.ev, budget8: p8.budgetRs };
  } catch { /* offline: the fixed figures alone */ }
}
const baseOk = () => !!BASE && BASE.asOf === CFG.asOf;
/** construction work (Rs crore) verified after the fixed figure's date, from the system's share done of phase 8 */
const since8Cr = (sysEv: unknown) => baseOk() && typeof sysEv === 'number' ? (sysEv - BASE!.p8) * BASE!.budget8 / 1e7 : 0;
/** the whole project's work (Rs) verified after the fixed figure's date */
const sinceAllRs = (sysEv: unknown) => baseOk() && typeof sysEv === 'number' ? (sysEv - BASE!.overall) * CFG.contractRs : 0;
/** the bill register's total, for the Financial Progress rows (on the hosted copy: the captured money answer) */
async function readBills(base: string, hosted: boolean, timeoutMs: number): Promise<void> {
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch(`${base}/monitor/money${hosted ? `.json?t=${Date.now()}` : ''}`, { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    if (r.ok) noteBills(await r.json());
  } catch { /* offline: the rows keep the figures the server gives */ }
}
async function readOverrides(base: string, hosted: boolean, timeoutMs: number): Promise<void> {
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch(overridesUrl(base, hosted) + (hosted ? `?t=${Date.now()}` : ''), { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    if (!r.ok || r.status === 204) { setOverrides(null); return; }
    const txt = await r.text();
    setOverrides(txt ? (JSON.parse(txt)?.data ?? null) : null);
  } catch { /* offline, or nothing saved: the defaults */ }
}

const has = (n: unknown): n is number => typeof n === 'number' && isFinite(n);
const nameOk = (f: PhaseFix, name: string) => { try { return !f.match || new RegExp(f.match, 'i').test(name); } catch { return true; } };
/** The fixed figures for a row of the given code and (original) name, if any: its own phase entry or a sub-item it lists. */
export function fixFor(code: string, name: string): { key: string; f: PhaseFix } | null {
  for (const [key, f] of Object.entries(CFG.phases)) if ((key === code || f.also?.includes(code)) && nameOk(f, name)) return { key, f };
  return null;
}
/** a quantity rule (phases other than 8, 9, 10) with both figures given */
const qtyRule = (key: string, f: PhaseFix) => !['8', '9', '10'].includes(key) && has(f.done) && has(f.total) && f.total > 0;

function setAll(o: any, ev: number, qty?: number): void {
  if (Array.isArray(o.periods)) for (const p of o.periods) if (p.key === 'all') { p.achieved = ev; if (qty != null && typeof p.achievedQty === 'number') p.achievedQty = qty; }
}
/** straight-line share of a row's planned period elapsed by today (target = contract amount spread evenly over the dates) */
function straightLine(o: any): number | null {
  const s = (o.revisedStart ?? o.plannedStart)?.slice(0, 10), f = (o.revisedFinish ?? o.plannedFinish)?.slice(0, 10);
  if (!s || !f) return null;
  // today in India (the browser's date), not the UTC date: from midnight to 5:30 am IST the UTC date is still yesterday
  const d = (x: string) => Date.parse(x) / 864e5, t = today();
  if (t < s) return 0;
  return Math.min(1, (d(t) - d(s) + 1) / (d(f) - d(s) + 1));
}
function setConstruction(o: any, c: { done: number; total: number }): void {
  const ev = c.done / c.total;
  o.ev = ev; o.earnedRs = c.done * 1e7;
  // target to date (requested 09-12-2026): the contract amount spread evenly from start to finish, not the sum of item schedules
  const pv = straightLine(o);
  if (pv != null) {
    o.pv = pv; if ('sv' in o) o.sv = ev - pv; if ('spi' in o && pv > 0) o.spi = ev / pv;
    if (Array.isArray(o.periods)) for (const p of o.periods) if (p.key !== 'all') { p.target = 0; p.targetQty = null; }
    // delay on the same straight line: days of the planned period the work done is behind
    const s = (o.revisedStart ?? o.plannedStart)?.slice(0, 10), f = (o.revisedFinish ?? o.plannedFinish)?.slice(0, 10);
    const dur = s && f ? (Date.parse(f) - Date.parse(s)) / 864e5 + 1 : 0, lag = Math.round((pv - ev) * dur);
    if (lag <= 0) { o.rag = 'Green'; if ('delayDays' in o) o.delayDays = 0; if ('overdue' in o) o.overdue = false; }
    else { o.rag = lag > 30 ? 'Red' : 'Amber'; if ('delayDays' in o) o.delayDays = lag; }
  }
  if (o.headline) { o.headline.total = c.total; o.headline.done = c.done; }
  if (ev >= 1) { o.status = 'Completed'; o.rag = 'Complete'; }
  else if (o.status !== 'Completed') o.status = 'In progress';
  if (pv == null && ev >= (o.pv ?? 0) && ev < 1) { o.rag = 'Green'; if ('delayDays' in o) o.delayDays = 0; }   // ahead of the target to date
  setAll(o, ev, c.done);
}
function setTotal(o: any, workDoneRs: number): void {
  const ev = workDoneRs / CFG.contractRs;
  o.ev = ev; if (o.budgetRs > 0) o.earnedRs = workDoneRs;
  setAll(o, ev, workDoneRs / 1e7);
}

interface Rule { done: number; total: number; start?: string | null; unit?: string }
function patch(o: any, r: Rule): number {
  const ASOF = CFG.asOf;
  // The fixed figure holds only until the system has caught up with it (see the note at the top). Once verified entries
  // take the system past it (a day's work recorded after the figure was given), the system's own figures are the newer
  // ones: they are kept as they are, so that day's work shows in the cumulative and in Today / week / month / year alike.
  // (Before 13-12-2026 the fixed figure was forced back on: a new day's work vanished and the period figures went negative.)
  // (rows without a quantity, e.g. the schedule's, carry only the share done: measured on the fixed figure's total)
  const sysDone = Number(o.headline?.done ?? o.done ?? (typeof o.ev === 'number' && r.total > 0 ? o.ev * r.total : 0));
  if (sysDone > r.done + 1e-9) return 0;
  if (r.start) {                                                   // actual start on site: the timeline target runs from here
    o.actualStart = r.start; o.revisedStart = r.start;
    if (o.rag === 'NotDue') o.rag = 'Green';
    if ((o.ev ?? 0) < 1) o.status = 'In progress';
  }
  if (o.headline) o.headline.total = r.total;
  if (o.total != null && !o.childCount) o.total = r.total;
  if (r.unit) { if (o.headline) o.headline.unit = r.unit; if (!o.childCount && 'unit' in o) o.unit = r.unit; }
  finish(o, r);
  const oldDone = Number(o.headline?.done ?? o.done ?? 0), oldEv = o.ev ?? 0;
  if (oldDone >= r.done && Math.abs(oldEv - r.done / r.total) < 1e-9) return 0;   // the system already has it
  const ev = r.done / r.total, dEv = ev - oldEv, dQty = r.done - oldDone;
  let added = 0;
  o.ev = ev;
  if (o.headline) o.headline.done = r.done;
  if (o.done != null || (o.total != null && !o.childCount)) o.done = r.done;
  if (o.balance != null && o.total != null) o.balance = Math.max(0, o.total - r.done);
  if (typeof o.earnedRs === 'number' && typeof o.budgetRs === 'number') { added = o.budgetRs * dEv; o.earnedRs += added; }
  if (ev < 1) o.status = 'In progress';
  if (o.rag === 'NotDue') o.rag = 'Green';
  if ('actualStart' in o && !o.actualStart) o.actualStart = ASOF;
  if ('lastUpdate' in o) o.lastUpdate = ASOF;
  if (Array.isArray(o.periods)) for (const p of o.periods) {
    if (typeof p.achieved === 'number') p.achieved += dEv;
    if (typeof p.achievedQty === 'number') p.achievedQty += dQty;
  }
  return added;
}

/** status, flags and one-line summary that follow from the given share */
function finish(o: any, r: Rule): void {
  const ASOF = CFG.asOf;
  const ev = r.done / r.total, pct = pctText(ev), u = r.unit ? ' ' + r.unit : '';
  const n = (v: number) => v.toLocaleString('en-IN');
  if (ev >= 1) {
    o.status = 'Completed'; o.rag = 'Complete';
    if ('overdue' in o) o.overdue = false; if ('overdueDays' in o) o.overdueDays = 0; if ('delayDays' in o) o.delayDays = 0;
    if ('completedLeaves' in o && 'leafCount' in o) o.completedLeaves = o.leafCount;
    if ('oneLiner' in o) o.oneLiner = `Completed: ${n(r.done)} of ${n(r.total)}${u}.`;
  } else {
    if (o.status === 'Completed') o.status = 'In progress';
    if (o.rag === 'Complete') o.rag = (o.pv ?? 0) > ev ? 'Red' : 'Green';
    const late = o.plannedFinish && o.plannedFinish < ASOF && (o.pv ?? 0) > ev;
    if (late && 'overdue' in o) { o.overdue = true; o.overdueDays = Math.round((Date.parse(ASOF) - Date.parse(o.plannedFinish)) / 864e5); }
    if ('oneLiner' in o) o.oneLiner = `${pct} done: ${n(r.done)} of ${n(r.total)}${u}` + (late ? `, overdue by ${o.overdueDays} days (planned finish ${o.plannedFinish.split('-').reverse().join('-')}).` : '.');
  }
}

/** The share done of a code, as fixed above (null = not fixed). */
function givenShare(code: string, name: string): { ev: number; done?: number; total?: number; start?: string | null } | null {
  const x = fixFor(code, name); if (!x) return null;
  const { key, f } = x;
  if (qtyRule(key, f)) return { ev: f.done! / f.total!, done: f.done!, total: f.total!, start: f.start };
  if (key === '8' && has(f.done) && has(f.total) && f.total > 0) return { ev: f.done / f.total };
  if (key === '9' && has(f.done)) return { ev: f.done * 1e7 / CFG.contractRs };
  if (key === '10') { const b = billedRs(); if (b != null) return { ev: b / CFG.contractRs }; }
  return null;
}
/** billed to date (Rs): a figure an admin saved for phase 10, else the bill register's total */
function billedRs(): number | null { const f = CFG.phases['10']; return f && has(f.done) ? f.done * 1e7 : BILLS_RS; }
const pctText = (v: number) => `${Number((v * 100).toFixed(1))}%`;
/** A report (columns + rows of text): the same figures in its Done / Progress / Done to date / Total / Status cells. */
function patchReport(x: any): void {
  const col = (n: string) => (x.columns as string[]).indexOf(n);
  const iCode = col('Code'), iName = col('Activity'), iDone = col('Done'), iProg = col('Progress'), iQty = col('Done to date'), iTot = col('Total'), iSt = col('Status');
  if (iCode < 0 || iName < 0) return;
  for (const row of x.rows) {
    if (!Array.isArray(row)) continue;
    const g = givenShare(String(row[iCode] ?? '').trim(), String(row[iName] ?? ''));
    if (!g) continue;
    // the system has passed the fixed figure (work recorded since): its own figures stand, as on the pages (see patch)
    const sysQty = iQty >= 0 ? parseFloat(String(row[iQty] ?? '').replace(/,/g, '')) : NaN;
    if (g.done != null && isFinite(sysQty) && sysQty > g.done + 1e-9) continue;
    if (iDone >= 0) row[iDone] = pctText(g.ev);
    if (iProg >= 0) row[iProg] = pctText(g.ev);
    if (g.done != null && iQty >= 0 && row[iQty] !== '' && row[iQty] != null) row[iQty] = String(g.done);
    if (g.total != null && iTot >= 0 && row[iTot] !== '' && row[iTot] != null) row[iTot] = String(g.total);
    if (g.start && iSt >= 0 && g.ev < 1) row[iSt] = 'In progress';
  }
}

/** Walks an answer and applies the figures to every progress row in it. */
export function applyOverrides<T>(body: T): T {
  const seen = new Set<any>(), totals: any[] = [], moneys: any[] = [];
  noteBills(body);   // an answer that carries the bill register: its total is the latest
  const P = CFG.phases, f9 = P['9'], f10 = P['10'];
  const workDone = f9 && has(f9.done) ? f9.done * 1e7 : null, billed = billedRs(), billedFixed = !!f10 && has(f10.done);
  const walk = (x: any): void => {
    if (!x || typeof x !== 'object' || seen.has(x)) return;
    seen.add(x);
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (typeof x.ev === 'number' && typeof x.code === 'string' && typeof x.name === 'string') {
      const hit = fixFor(x.code, x.name);
      if (hit) {
        const { key, f } = hit;
        if (f.name && x.code === key) x.name = f.name;                       // the phase's name as given
        if (qtyRule(key, f)) patch(x, { done: f.done!, total: f.total!, start: f.start, unit: f.unit });
        else if (key === '8' && has(f.done) && has(f.total) && f.total > 0) setConstruction(x, { done: f.done + since8Cr(x.ev), total: f.total });
        else if (key === '9' && workDone != null) totals.push(x);
        else if (key === '10' && billed != null) { x.ev = billed / CFG.contractRs; setAll(x, x.ev, billed / 1e7); }
        if (f.unit && !qtyRule(key, f) && x.headline) x.headline.unit = f.unit;
      }
    }
    if (x.overall && typeof x.overall.ev === 'number') totals.push(x.overall);
    if (typeof x.contractValue === 'number' && typeof x.earnedRs === 'number' && typeof x.earnedPct === 'number') moneys.push(x);
    if (Array.isArray(x.columns) && Array.isArray(x.rows)) patchReport(x);
    // an alert quoting the share done of a fixed activity
    if (typeof x.code === 'string' && typeof x.detail === 'string' && typeof x.title === 'string' && /only [\d.]+% done/.test(x.detail)) {
      const g = givenShare(x.code, x.title.replace(/ is overdue.*$/, ''));
      if (g) x.detail = x.detail.replace(/only [\d.]+% done/, `only ${pctText(g.ev)} done`);
    }
    // a phase page's activity counts: an activity started on site (a start date given) is in progress
    if (x.node && x.counts && typeof x.node.code === 'string' && x.counts.notStarted > 0 && !x.counts._pmc) {
      const h = fixFor(x.node.code, x.node.name ?? '');
      if (h && h.key === x.node.code && h.f.start && qtyRule(h.key, h.f) && h.f.done! < h.f.total!) { x.counts.notStarted--; x.counts.inProgress++; x.counts._pmc = true; }
    }
    for (const k of Object.keys(x)) walk(x[k]);
  };
  walk(body);
  // project-level figures: physical progress (value of work done) of the contract value
  if (workDone != null) for (const t of new Set(totals)) setTotal(t, workDone + sinceAllRs(t.ev));
  for (const m of moneys) {
    if (workDone != null) { m.earnedRs = workDone + sinceAllRs(m.earnedPct); m.earnedPct = m.earnedRs / m.contractValue; }
    // billed: a figure an admin saved, until the bills recorded in the system pass it (otherwise the money answer is the bill register itself)
    if (billedFixed && billed != null && typeof m.billedRs === 'number' && billed > m.billedRs) { m.billedRs = billed; m.billedPct = billed / m.contractValue; }
  }
  return body;
}

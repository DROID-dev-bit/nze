import { Component, DestroyRef, ElementRef, computed, effect, inject, input, isDevMode, signal, untracked, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Auth, Entry, GanttRow, HOSTED, Issue, MonitorApi, NodeDetail, NodeRow, errorText } from './api';
import { ItemEditor, PROJECT_START } from './item-editor';
import { sortRows } from './schedule';
import { CalChip, dayNum, downloadCsv, fmt, isoOf, periodFig, scheduleText } from './ui';

/**
 * WORK CALENDAR: the client's Excel "Action Plan" (Action Plan 4-12-2026.xlsx, Sheet1) as a live grid, for any item of the
 * work programme, over its whole planned span (earliest planned start to latest planned finish), shown by week (each
 * month as W1..W4 — days 1-7, 8-14, 15-21, 22-month end — and its Month total), by day, or by month; three rows per
 * activity — Target, Completed, Delay. Quantity activities: Target = the item's planned-progress series (else its total
 * spread evenly over its planned window), a day's target = its week's target ÷ the days of the week; Completed =
 * verified site entries; Delay = cumulative target - cumulative completed, carried forward until made up; under a delay,
 * the dates the outstanding shortfall became due (first in, first out: what is completed pays off the oldest target).
 * Tasks (approvals, stages, one-off items without a quantity): Target "1 task" in the week (day) it is due, Completed
 * "1 ✓" in the week (day) it was finished, Delay "1 due" (with its due date) from then until it is finished.
 * Days add up to weeks, weeks to months.
 * The figures agree with the PROGRESS tables: every row's Unit / Total / Target to date / Completed / Balance / Status are
 * those of the table row of the same item (node figures, with the hard-coded figures of overrides.ts). Completed to date
 * not covered by dated entries is put in the as-of week (day) as "recorded to date" and marked *; nothing is spread back.
 * Sub-items are collapsible groups: counts of activities when the table counts activities, else the table's own measure.
 * Construction (phase 8) keeps the 24 activities of the Action Plan sheet, in its order and with its names.
 * The column header is a strip of its own that stays under the page's tab bar while the page scrolls, and follows the
 * grid sideways; only the columns near the scroll position are drawn.
 */

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The 24 activities of the Action Plan sheet, in its order, with its unit and total, and how each is found in the WBS. */
interface Spec { sl: number; name: string; unit: string; total: number; re: RegExp }
const SPECS: Spec[] = [
  { sl: 1, name: 'Pile', unit: 'Acres', total: 492, re: /^piles?$/i },
  { sl: 2, name: 'Pile Cap', unit: 'Acres', total: 134, re: /pile ?caps?/i },
  { sl: 3, name: 'Pier', unit: 'Acres', total: 134, re: /^piers?$/i },
  { sl: 4, name: 'Pier Cap', unit: 'Acres', total: 134, re: /pier ?caps?/i },
  { sl: 5, name: 'Pedestal', unit: 'Acres', total: 858, re: /pedestal/i },
  { sl: 6, name: 'Bearing', unit: 'Acres', total: 858, re: /bearing/i },
  { sl: 7, name: 'Casting of I-Girder', unit: 'Acres', total: 429, re: /casting.*girder/i },
  { sl: 8, name: 'Transportation and Erection of I-Girder', unit: 'Acres', total: 429, re: /(transport|erection).*girder/i },
  { sl: 9, name: 'Deck Slab', unit: 'Span', total: 127, re: /deck ?slab/i },
  { sl: 10, name: 'Crash Barrier', unit: 'Mtr', total: 8500, re: /crash ?barr/i },
  { sl: 11, name: 'Expansion Joint', unit: 'Acres', total: 134, re: /expansion joint/i },
  { sl: 12, name: 'RE Panel Casting and Erection', unit: 'Sqmt', total: 1500, re: /\bre panel/i },
  { sl: 13, name: 'Friction Slab', unit: 'Mtr', total: 1500, re: /friction slab/i },
  { sl: 14, name: 'Approach Ramp', unit: 'Mtr', total: 850, re: /approach ramp/i },
  { sl: 15, name: 'Pedestrian Underpass', unit: 'Mtr', total: 155, re: /pedestrian underpass|\bpup\b/i },
  { sl: 16, name: 'Wearing Coat', unit: 'Mtr', total: 5000, re: /wearing coat/i },
  { sl: 17, name: 'Street Light Work', unit: 'Acres', total: 450, re: /street ?light/i },
  { sl: 18, name: 'Compound Wall', unit: 'Mtr', total: 600, re: /compound wall/i },
  { sl: 19, name: 'Slip Road (Service Road)', unit: 'Mtr', total: 2100, re: /slip road|service road/i },
  { sl: 20, name: 'STP of 100 KLD', unit: 'Acres', total: 1, re: /\bstp\b|sewage treatment/i },
  { sl: 21, name: 'Electrical Control Room', unit: 'Sqmt', total: 144, re: /electrical (control )?room/i },
  { sl: 22, name: 'Railway Godown', unit: 'Sqmt', total: 210, re: /railway godown/i },
  { sl: 23, name: 'Restoration and Improvement of Road', unit: 'Mtr', total: 6000, re: /restoration/i },
  { sl: 24, name: 'Lane Marking and Painting', unit: 'Mtr', total: 6000, re: /lane marking/i },
];
/** the unit as the Action Plan sheet writes it */
const UNIT: Record<string, string> = { nos: 'Acres', no: 'Acres', m: 'Mtr', mtr: 'Mtr', sqm: 'Sqmt', sqmt: 'Sqmt', span: 'Span', km: 'Km', cum: 'Cum', t: 'MT', month: 'Months', 'rs cr': '₹ Cr', acre: 'Acres', acres: 'Acres' };
const unitOf = (u: string | null | undefined, fallback: string) => (u ? UNIT[u.toLowerCase()] ?? u : fallback);
const normU = (u: string | null | undefined) => unitOf(u, '').toLowerCase();
/** progress notes written by the action-plan import ("Achieved in W4 of Nov 2026 ...") and opening balances are not reasons */
const AUTO_NOTE = /^(achieved in w\d|opening balance)/i;
/** wider than this (px of period columns): only the columns near the scroll position are drawn */
const VIRT_PX = 2600;
/** the width of a period column: a week, a month total (week view), a day, a month (month view) */
const CW = { w: 72, mt: 74, d: 46, m: 88 } as const;

type Mode = 'week' | 'day' | 'month';
const MODES: { v: Mode; l: string }[] = [{ v: 'week', l: 'Week' }, { v: 'day', l: 'Day' }, { v: 'month', l: 'Month' }];
type When = 'past' | 'now' | 'future';
interface Wk { k: number; mi: number; w: number; s: number; e: number; label: string; long: string; range: string; when: When }
interface Mon { mi: number; title: string; short: string; mon: string; yr: number; m: number; weeks: Wk[]; s: number; e: number }
type DCls = '' | 'red' | 'zero' | 'tick' | 'done';
/** the dates an outstanding shortfall became due: the days, the short text under the delay, the full list */
interface Due { due: number[]; dueS: string; dueT: string }
/** one week (or day) of a row; cm = how the Completed figure is marked ('grn' a task finished, 'ob' an opening balance / recorded to date) */
interface Cell extends Due { t: number; c: number | null; d: number | null; cumT: number; cumC: number | null; after: boolean; tS: string; cS: string; dS: string; dc: DCls; cm: string; note: string; pct: number }
interface MCell extends Due { t: number; c: number | null; d: number | null; tS: string; cS: string; dS: string; dc: DCls; cm: string }
type St = 'none' | 'done' | 'late' | 'ok' | 'notyet';

/** what every row of the grid carries (an activity or a group) */
interface RowFig {
  key: string; depth: number; sl: number; task: boolean; none: boolean; loaded: boolean;
  cells: Cell[]; months: MCell[]; unit: string; total: number; ttd: number; done: number; balance: number; delay: number;
  st: St; stText: string; stSub: string;
  /** completed per the PROGRESS table (status Completed / 100%) */
  complete: boolean;
  /** cumulative completed to date as the grid adds it up, and as the PROGRESS table gives it (self-check) */
  calDone: number; tabDone: number | null;
  /** the figures of one day (day view), worked out when drawn */
  day: (d: number) => Cell;
}
interface Act extends RowFig {
  kind: 'act'; name: string; rname: string; code: string | null; id: number | null; excelTotal: number | null; excelUnit: string | null;
  start: string | null; finish: string | null; dec: number; dueK: number; finK: number; finDay: number | null; finNote: string | null; step: string | null;
  /** the day it is due (planned finish) and the day it was completed */
  dueDay: number | null; endDay: number | null;
  pace: number | null; req: number | null; weeksBehind: number | null; forecast: string | null;
  remark: string | null; remarkWhen: string | null; lastEntry: string | null; entries: Entry[];
  /** quantity activities: cumulative completed by a day, cumulative target by week, before the first week, first recorded day, marked days */
  cc: ((d: number) => number) | null; cumTw: number[] | null; preT: number; known: number; marks: Map<number, string> | null;
}
interface Grp extends RowFig {
  kind: 'grp'; id: number; code: string; name: string; kids: Line[]; leaves: Act[];
  /** true: figures count activities; false: the table's own measure */
  counts: boolean;
  /** its activities are needed to work out its figures */
  needLeaves: boolean;
  /** an unfinished activity under it is planned in the current week */
  now: boolean;
}
type Line = Act | Grp;
interface Raw { asOf: string; rows: GanttRow[]; nodes: Map<number, NodeDetail | null>; ups: Entry[] }
type Sel = { kind: 'week'; a: Act; k: number } | { kind: 'month'; a: Act; mi: number } | { kind: 'day'; a: Act; d: number } | { kind: 'act'; a: Act };
interface DV { title: string; sub: string; code: string | null; id: number | null; facts: { l: string; v: string; cls?: string }[]; say: string; remark: string | null; entries: Entry[] }
interface Ctx { T: number; weeks: Wk[]; months: Mon[]; cur: number; wkOf: (d: number) => number }
/** how the figures of a kind of row are written */
interface Fmt { t: (v: number) => string; c: (v: number) => string; d: (v: number) => string; zero: boolean }
/** a column of the calendar: a week, a month total, a day or a month; x = its offset among the period columns */
interface PCol { i: number; kind: 'w' | 'mt' | 'd' | 'm'; x: number; w: number; s: number; e: number; k: number; mi: number; label: string; sub: string; tip: string; now: boolean; fut: boolean; cls: string; hcls: string }
/** a heading over several columns (a month, a year, a week) */
interface HG { key: string; span: number; title: string; tip: string; now: boolean; cls?: string }

/** quantities to 3 decimals (the website shows up to 3; the Excel keeps full precision) */
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const num = (v: number | null | undefined) => (v == null ? '—' : fmt.num(r3(v)));
const shortDate = (iso: string | null) => { if (!iso) return '—'; const [y, m, d] = iso.slice(0, 10).split('-'); return `${+d} ${MON[+m - 1]} ${y}`; };
const dow = (d: number) => new Date(d * 864e5).getUTCDay();
const QF: Fmt = { t: num, c: num, d: num, zero: true };
const TF: Fmt = { t: () => '1 task', c: () => '1 ✓', d: () => '1 due', zero: false };
const CF: Fmt = { t: v => String(v), c: v => String(v), d: v => `${v} due`, zero: true };
const NODUE: Due = { due: [], dueS: '', dueT: '' };
const blank = (t: number, cumT: number, after: boolean): Cell => ({ t, c: null, d: null, cumT, cumC: null, after, tS: '', cS: '', dS: '', dc: '', cm: '', note: '', pct: 0, ...NODUE });
const NO_DATES = 'No dates in the schedule';
const uniq = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);
/** decimals of a measure: rupee crores to 2, fractional quantities to 3, small non-count totals to 1, else whole */
const decOf = (total: number, unit: string) => (/₹|rs ?cr/i.test(unit) ? 2 : !Number.isInteger(total) ? 3 : total < 10 && !/^(nos|acres?|span)$/i.test(unit) ? 1 : 0);

/** "(30-11, 07-12-2026)": dd-mm, the year once at the end (and where it changes); the first few, "+N more" */
function dz(due: number[]): Due {
  if (!due.length) return NODUE;
  const iso = due.map(isoOf), sh = due.length > 3 ? 2 : due.length;
  const parts = iso.slice(0, sh).map((s, i) => `${s.slice(8, 10)}-${s.slice(5, 7)}` + (i === sh - 1 || iso[i + 1].slice(0, 4) !== s.slice(0, 4) ? '-' + s.slice(0, 4) : ''));
  return { due, dueS: `(${parts.join(', ')}${due.length > sh ? ` +${due.length - sh} more` : ''})`, dueT: 'Due since: ' + iso.map(s => fmt.date(s)).join(', ') };
}

/** the figures the PROGRESS table shows for an item (act-table / home page: headline, else sub-item count, quantity or stage) */
interface TFig { unit: string; total: number; done: number; balance: number; count: boolean; complete: boolean; task: boolean }
function tableFig(r: NodeRow): TFig {
  const complete = r.status === 'Completed' || r.rag === 'Complete';
  const h = r.headline;
  if (h) return { unit: h.unit, total: h.total, done: h.done, balance: Math.max(0, h.total - h.done), count: /^(nos|acres?)$/i.test(h.unit) && /activities completed/i.test(h.basis ?? ''), complete, task: false };
  if (r.childCount > 0) { const c = r.completedLeaves ?? 0; return { unit: 'Acres', total: r.leafCount, done: c, balance: Math.max(0, r.leafCount - c), count: true, complete, task: false }; }
  if (r.total != null) return { unit: r.unit ?? '', total: r.total, done: r.done ?? 0, balance: r.balance ?? Math.max(0, r.total - (r.done ?? 0)), count: false, complete, task: false };
  const d = r.ev >= 1 ? 1 : 0;
  return { unit: 'Task', total: 1, done: d, balance: 1 - d, count: false, complete, task: true };
}
/** the status the PROGRESS table shows, and its colour */
function stOf(r: NodeRow): { st: St; stText: string } {
  const stText = scheduleText(r);
  const st: St = stText === 'Completed' ? 'done' : r.rag === 'NotDue' ? 'notyet' : r.overdue || (r.delayDays ?? 0) > 3 ? 'late' : 'ok';
  return { st, stText };
}
/** the table's target to date (planned share × total) */
const ttdOf = (r: NodeRow, total: number, rnd: (v: number) => number) => rnd((periodFig(r, 'all', total)?.target ?? 0) * total);

// ---------------------------------------------------------------- item details, fetched once per data version, six at a time
const NODES = new Map<string, Promise<NodeDetail | null>>();
let nodesV = -1, active = 0;
const waiting: (() => void)[] = [];
async function slot(): Promise<void> { if (active < 6) { active++; return; } await new Promise<void>(r => waiting.push(r)); }
function release(): void { const n = waiting.shift(); if (n) n(); else active--; }
function nodeOnce(api: MonitorApi, id: number, v: number): Promise<NodeDetail | null> {
  if (v !== nodesV) { NODES.clear(); nodesV = v; }
  let p = NODES.get(v + ':' + id);
  if (!p) {
    p = (async () => { await slot(); try { return await api.node(id); } catch { return null; } finally { release(); } })();
    NODES.set(v + ':' + id, p);
  }
  return p;
}

/** months from the month of s to the month of f, each cut into W1..W4 */
function calendar(s: number, f: number, T: number): { months: Mon[]; weeks: Wk[] } {
  const a = isoOf(s), b = isoOf(f);
  let y = +a.slice(0, 4), m = +a.slice(5, 7) - 1;
  const y2 = +b.slice(0, 4), m2 = +b.slice(5, 7) - 1;
  const months: Mon[] = [], weeks: Wk[] = [];
  while (y < y2 || (y === y2 && m <= m2)) {
    const first = Math.round(Date.UTC(y, m, 1) / 864e5), dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const mo: Mon = { mi: months.length, title: `${MON[m].toUpperCase()} ${y}`, short: `${MON[m]} ${y}`, mon: MON[m], yr: y, m, weeks: [], s: first, e: first + dim - 1 };
    [[1, 7], [8, 14], [15, 21], [22, dim]].forEach(([d1, d2], i) => {
      const ws = first + d1 - 1, we = first + d2 - 1;
      const wk: Wk = { k: weeks.length, mi: mo.mi, w: i + 1, s: ws, e: we, label: `Week - ${i + 1}`, long: `W${i + 1} ${MON[m]} ${y}`,
        range: `${d1}–${d2} ${MON[m]} ${y}`, when: we < T ? 'past' : ws <= T ? 'now' : 'future' };
      weeks.push(wk); mo.weeks.push(wk);
    });
    months.push(mo);
    if (++m === 12) { m = 0; y++; }
  }
  return { months, weeks };
}

/**
 * Planned share done by the end of each week, from the item's planned-progress series (weekly points).
 * Inside a week the plan runs at one rate (the action plan sets a target per week), so a point inside the week gives that
 * week's rate exactly; before the series starts, or in the week it starts, points are joined by straight lines.
 * Without a series the total is spread evenly over the planned window.
 */
function planShares(pts: [number, number][], weeks: Wk[], s: number | null, f: number | null): { pre: number; c: number[] } {
  if (!pts.length) {
    const lin = (e: number) => (s == null || f == null ? 0 : e < s ? 0 : e >= f ? 1 : (e - s + 1) / (f - s + 1));
    return { pre: lin(weeks[0].s - 1), c: weeks.map(w => lin(w.e)) };
  }
  const first = pts[0], last = pts[pts.length - 1];
  const interp = (e: number) => {
    if (e < first[0]) return 0;
    if (e >= last[0]) return last[1];
    let i = 0; while (pts[i + 1][0] <= e) i++;
    const [d0, v0] = pts[i], [d1, v1] = pts[i + 1];
    return v0 + ((v1 - v0) * (e - d0)) / (d1 - d0);
  };
  const pre = interp(weeks[0].s - 1);
  let prev = pre;
  const c: number[] = [];
  for (const w of weeks) {
    let v: number;
    if (w.e >= last[0]) v = last[1];
    else if (w.e < first[0]) v = 0;
    else {
      const exact = pts.find(p => p[0] === w.e);
      if (exact) v = exact[1];
      else {
        let inb: [number, number] | null = null;
        for (const p of pts) if (p[0] >= w.s && p[0] <= w.e) inb = p;
        v = inb && w.s > first[0] ? prev + ((inb[1] - prev) / (inb[0] - w.s + 1)) * (w.e - w.s + 1) : interp(w.e);
      }
    }
    v = Math.min(1, Math.max(prev, v));
    c.push(v); prev = v;
  }
  return { pre, c };
}

/**
 * month totals: W1..W4 added up; the delay is the one at the end of the month (or today), with its due dates
 * (byMonth: one date per month, the latest due week end in it)
 */
function monthCells(cells: Cell[], months: Mon[], f: Fmt, rnd: (v: number) => number, doneK: number, byMonth: boolean): MCell[] {
  return months.map(m => {
    const cs = m.weeks.map(w => cells[w.k]);
    const t = rnd(cs.reduce((a, x) => a + x.t, 0));
    const live = m.weeks.filter(w => w.when !== 'future' && !cells[w.k].after && cells[w.k].c != null);
    const c = live.length ? r3(live.reduce((a, w) => a + (cells[w.k].c ?? 0), 0)) : null;
    const lc = live.length ? cells[live[live.length - 1].k] : null;
    const d = lc ? lc.d : null;
    const dk = m.weeks.find(w => w.k === doneK);
    let dS = '', dc: DCls = '', due: number[] = [];
    if (dk) { dS = cells[dk.k].dS; dc = cells[dk.k].dc; }
    else if (d != null && d > 0) {
      dS = f.d(d); dc = 'red'; due = lc!.due;
      if (byMonth) { const g = new Map<string, number>(); for (const x of due) { const k = isoOf(x).slice(0, 7); g.set(k, Math.max(g.get(k) ?? -Infinity, x)); } due = [...g.values()].sort((a, b) => a - b); }
    }
    else if (f.zero && d != null && (t > 0 || (c ?? 0) > 0)) { dS = '0'; dc = 'zero'; }
    const cm = c ? cs.find(x => x.cm)?.cm ?? '' : '';
    return { t, c, d, tS: t > 0 ? f.t(t) : '', cS: c == null ? '' : c > 0 ? f.c(c) : f.zero && t > 0 ? '0' : '', dS, dc, cm, ...dz(due) };
  });
}

/** the latest real reason: an open issue on the item, else the latest written remark of a site entry */
function reasonOf(nd: NodeDetail | null | undefined, entries: Entry[]): { remark: string | null; remarkWhen: string | null } {
  const iss = (nd?.issues ?? []).filter((i: Issue) => i.open).sort((a, b) => b.raisedOn.localeCompare(a.raisedOn))[0];
  const rem = entries.find(e => e.remarks && e.remarks.trim() && !AUTO_NOTE.test(e.remarks.trim()));
  return { remark: iss ? iss.title + (iss.details ? ' — ' + iss.details : '') : rem?.remarks?.trim() ?? null, remarkWhen: iss ? iss.raisedOn : rem?.date ?? null };
}

/** a measured row (an activity, or a sub-item in its table's measure): plan by week, completed by day */
interface QSpec {
  total: number; dec: number; preT: number; cumT: number[];
  /** cumulative completed by the end of a day */
  cumC: (e: number) => number;
  /** the weeks (days) before it are not recorded */
  known: number;
  /** days whose Completed figure is an opening balance or a recorded-to-date amount (*), with the note */
  marks: Map<number, string>;
  /** the PROGRESS table shows it completed; finAt = its actual finish, if known */
  complete: boolean; finAt: number | null;
  /** its planned start (day): no target on the days before it */
  start?: number | null;
}
interface QOut { cells: Cell[]; day: (d: number) => Cell; months: MCell[]; doneWeek: number; endDay: number | null; doneQ: number; delay: number; ttdW: number }
function qtyCore(ctx: Ctx, q: QSpec): QOut {
  const { T, weeks, months, cur, wkOf } = ctx;
  const { total, preT, cumC, known, marks } = q;
  // every day of the work gets at least 1 unit (requested 10-12-2026): a week planned below one a day (6 in 7 days) becomes 1 a day
  // for the weeks already begun; the weeks ahead come from the live re-plan below. The planned finish stays the schedule's.
  const cumT0 = q.cumT;
  const wsOf = (w: Wk) => (q.start != null && q.start > w.s && q.start <= w.e ? q.start : w.s);
  const cumT = (() => {
    const out: number[] = []; let prevO = preT, prevA = preT;
    weeks.forEach((w, k) => {
      const t = cumT0[k] - prevO; prevO = cumT0[k];
      const tA = w.s < T && t > 1e-9 ? Math.max(t, w.e - wsOf(w) + 1) : t;
      prevA = Math.min(total, prevA + tA); out.push(prevA);
    });
    return out;
  })();
  const p10 = 10 ** q.dec, rnd = (v: number) => Math.round(v * p10) / p10;
  // live re-plan (10-12-2026): from today to the planned finish, what is left (total − completed so far) is spread in whole units
  // over EVERY remaining day, so no day is left without work; the days, weeks and months ahead follow it. Past days keep their plan.
  let rp: ((d: number) => number) | null = null, rpDone = 0;
  {
    const kEnd = cumT0.findIndex(v => v >= total - 1e-9);
    const fin = kEnd >= 0 ? weeks[kEnd].e : null;
    const done = cumC(T - 1), B = total - done;
    // the re-plan starts today, or at the activity's planned start if that is later (nothing before it)
    const k0 = cumT.findIndex(v => v > preT + 1e-9), R = Math.max(T, k0 >= 0 ? wsOf(weeks[k0]) : T);
    if (fin != null && fin >= R && B > 1e-9 && !q.complete) {
      const D = fin - R + 1, base = Math.floor(B / D), extra = Math.max(0, Math.round(B - base * D));
      rpDone = done;
      rp = (d: number) => { if (d < R) return done; const e = Math.min(d, fin); if (e >= fin) return total; const i = e - R + 1; return Math.min(total, done + base * i + Math.min(i, extra)); };
    }
  }
  const markIn = (s: number, e: number) => { for (const [d, n] of marks) if (d >= s && d <= e) return n; return null; };

  // the week the row reached its total, and the day (the table's "Completed" decides when the dates do not)
  let doneWeek = -1, endDay: number | null = null;
  if (total > 0) for (const w of weeks) {
    if (w.when === 'future') break;
    if (w.e < known) continue;
    if (cumC(w.when === 'now' ? T : w.e) >= total - 1e-9) { doneWeek = w.k; break; }
  }
  if (doneWeek >= 0) {
    const w = weeks[doneWeek], hi = Math.min(w.e, T);
    for (let d = Math.max(w.s, known); d <= hi; d++) if (cumC(d) >= total - 1e-9) { endDay = d; break; }
    endDay ??= hi;
  } else if (q.complete) { endDay = Math.min(T, q.finAt ?? T); doneWeek = wkOf(endDay); }

  /** the original plan, cumulative by the end of a day (whole units per day) */
  const planDay = (d: number): number => {
    if (d < weeks[0].s) return preT;
    if (d > weeks[weeks.length - 1].e) return cumT[cumT.length - 1];
    const k = wkOf(d), w = weeks[k], prev = k ? cumT[k - 1] : preT, s0 = wsOf(w);
    if (d >= w.e) return cumT[k];
    if (d < s0) return prev;
    return Math.max(prev, Math.min(cumT[k], Math.round(prev + ((cumT[k] - prev) * (d - s0 + 1)) / (w.e - s0 + 1))));
  };
  // first in, first out: the ends of the weeks (to `last`) whose target is not paid off by `cc`
  const wkDue = (last: number, cc: number): number[] => {
    const out: number[] = [];
    if (preT > cc + 1e-9) out.push(weeks[0].s - 1);
    for (let j = 0; j <= last; j++) if (cumT[j] - (j ? cumT[j - 1] : preT) > 1e-9 && cumT[j] > cc + 1e-9) out.push(weeks[j].e);
    return out;
  };

  let prevD = 0;
  const cells: Cell[] = weeks.map(w => {
    const k = w.k;
    // target of the week: the plan for days already gone; from today, the live re-plan
    const t = rnd(!rp || w.e < T ? cumT[k] - (k ? cumT[k - 1] : preT)
      : w.s >= T ? rp(w.e) - rp(w.s - 1)
      : (planDay(T - 1) - (k ? cumT[k - 1] : preT)) + (rp(w.e) - rpDone));
    if (doneWeek >= 0 && k > doneWeek) return blank(0, cumT[k], true);
    const tS = t > 0 ? num(t) : '';
    if (w.when === 'future' || w.e < known) return { ...blank(t, cumT[k], false), tS };
    const cc = cumC(w.when === 'now' ? T : w.e);
    const c = r3(cc - cumC(w.s - 1));
    // past weeks: shortfall at the week end; the running week: what was carried into it and is still not made up
    const d = r3((w.when === 'now' ? planDay(T - 1) : cumT[k]) - cc);
    let dS = '', dc: DCls = '', due: number[] = [];
    if (k === doneWeek) { dS = `Completed ${num(total)} ✓`; dc = 'done'; }
    else if (d > 0) { dS = num(d); dc = 'red'; due = wkDue(w.when === 'now' ? k - 1 : k, cc); }
    else if (prevD > 0) { dS = `cleared ${num(prevD)} ✓`; dc = 'tick'; }
    else if (cumT[k] > 0 || cc > 0) { dS = '0'; dc = 'zero'; }
    prevD = d;
    const cS = c > 0 ? num(c) : t > 0 || d > 0 ? '0' : '';
    const mk = c > 0 ? markIn(w.s, Math.min(w.e, T)) : null;
    return { t, c, d, cumT: cumT[k], cumC: cc, after: false, tS, cS, dS, dc, cm: mk ? 'ob' : '', note: mk ?? '', pct: t > 0 ? Math.min(1, c / t) : c > 0 ? 1 : 0, ...dz(due) };
  });

  // day view: a week's target spread over its days in WHOLE units (no fractions: some days get none), adding up to the week exactly
  const d0 = weeks[0].s, dN = weeks[weeks.length - 1].e;
  const dayCum = (d: number) => {
    if (d < d0) return preT;
    if (d > dN) return cumT[cumT.length - 1];
    const k = wkOf(d), w = weeks[k], prev = k ? cumT[k - 1] : preT, s0 = wsOf(w);
    if (d >= w.e) return cumT[k];
    if (d < s0) return prev;
    return Math.max(prev, Math.min(cumT[k], Math.round(prev + ((cumT[k] - prev) * (d - s0 + 1)) / (w.e - s0 + 1))));
  };
  const dayDue = (last: number, cc: number): number[] => {
    const out: number[] = [];
    if (preT > cc + 1e-9) out.push(d0 - 1);
    let lo = d0, hi = last + 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (dayCum(m) > cc + 1e-9) hi = m; else lo = m + 1; }
    for (let j = lo; j <= last; j++) if (dayCum(j) - dayCum(j - 1) > 1e-9) out.push(j);
    return out;
  };
  const dayD = (d: number): number | null => (d > T || d < known || (endDay != null && d > endDay) ? null : r3((d === T ? dayCum(d - 1) : dayCum(d)) - cumC(d)));
  const day = (d: number): Cell => {
    const ct = rp && d >= T ? rp(d) : dayCum(d);
    const t = r3(rp && d >= T ? rp(d) - (d === T ? rpDone : rp(d - 1)) : ct - dayCum(d - 1)), tS = t > 0 ? num(t) : '';
    if (endDay != null && d > endDay) return wkOf(d) === doneWeek ? { ...blank(t, ct, true), tS } : blank(0, ct, true);
    if (d > T || d < known) return { ...blank(t, ct, false), tS };
    const cc = cumC(d), c = r3(cc - cumC(d - 1)), dd = dayD(d) ?? 0, pd = dayD(d - 1) ?? 0;
    let dS = '', dc: DCls = '', note = '', due: number[] = [];
    if (d === endDay) { dS = `Completed ${num(total)} ✓`; dc = 'done'; note = `Completed: the total of ${num(total)} reached`; }
    else if (dd > 0) { dS = num(dd); dc = 'red'; due = dayDue(d === T ? d - 1 : d, cc); }
    else if (pd > 0) { dS = `cleared ${num(pd)} ✓`; dc = 'tick'; note = 'Shortfall made up'; }
    else if (ct > 0 || cc > 0) { dS = '0'; dc = 'zero'; }
    const mk = c > 0 ? marks.get(d) ?? null : null;
    return { t, c, d: dd, cumT: ct, cumC: cc, after: false, tS, cS: c > 0 ? num(c) : t > 0 || dd > 0 ? '0' : '', dS, dc, cm: mk ? 'ob' : '', note: mk ?? note, pct: t > 0 ? Math.min(1, c / t) : c > 0 ? 1 : 0, ...dz(due) };
  };

  const ttdW = cur > 0 ? cumT[Math.min(cur, weeks.length) - 1] : preT;
  const doneQ = cumC(T);
  return { cells, day, months: monthCells(cells, months, QF, rnd, doneWeek, true), doneWeek, endDay, doneQ, delay: r3(Math.max(0, ttdW - doneQ)), ttdW };
}

type Common = Pick<Act, 'kind' | 'key' | 'depth' | 'sl' | 'name' | 'rname' | 'code' | 'id' | 'excelTotal' | 'excelUnit' | 'none' | 'loaded' | 'entries' | 'remark' | 'remarkWhen' | 'lastEntry'>;

/** an activity measured by quantity */
function qtyAct(base: Common, ctx: Ctx, row: GanttRow, nd: NodeDetail, sp: Spec | null): Act {
  const { T, weeks, cur, wkOf } = ctx;
  const n = nd.node, tf = tableFig(n);
  const total = n.total ?? sp?.total ?? 0, unit = unitOf(n.unit, sp?.unit ?? '');
  const dec = decOf(total, unit), p10 = 10 ** dec;
  const rnd = (v: number) => Math.round(v * p10) / p10;
  const start = (n.revisedStart ?? n.plannedStart ?? row.baselineStart)?.slice(0, 10) ?? null;
  const finish = (n.revisedFinish ?? n.plannedFinish ?? row.revisedFinish ?? row.baselineFinish)?.slice(0, 10) ?? null;
  const fin = finish ? dayNum(finish) : null;

  const dated = base.entries.filter(e => e.qty != null).map(e => ({ d: dayNum(e.date.slice(0, 10)), q: e.qty as number, ob: e.opening }));
  // completed to date: the PROGRESS table's figure (node done, with the hard-coded figures)
  const done = tf.done;
  // an opening balance says how much was done by its date, not in which weeks: the weeks before it are not recorded.
  // One that completes the item after its planned finish counts at the planned finish, as the rest of the site reads it.
  const obs = dated.filter(x => x.ob);
  const marks = new Map<number, string>();
  let known = -Infinity;
  if (obs.length) {
    const od = Math.max(...obs.map(x => x.d)), q = obs.reduce((a, x) => a + x.q, 0);
    const atOb = done - dated.filter(x => x.d > od).reduce((a, x) => a + x.q, 0);
    let obNote: string;
    if (total > 0 && atOb >= total - 1e-9 && fin != null && fin < od) {
      for (const x of obs) x.d = Math.min(x.d, fin);
      obNote = `Recorded complete as an opening balance on ${shortDate(isoOf(od))}; the week it was finished is not recorded, so it is shown at its planned finish`;
    } else obNote = `Opening balance: ${num(q)} ${unit} done by ${shortDate(isoOf(od))}; the weeks before it are not recorded`;
    for (const x of obs) marks.set(x.d, obNote);
    known = Math.min(...obs.map(x => x.d));
  }
  // what the dated entries do not cover: "recorded to date", in the as-of week (or at the actual finish), never spread back
  const S = dated.reduce((a, x) => a + x.q, 0);
  if (done - S > 1e-6) {
    const af = tf.complete && row.actualFinish ? dayNum(row.actualFinish.slice(0, 10)) : T, at = Math.min(T, af), q = r3(done - S);
    if (!dated.length) known = at;
    dated.push({ d: at, q, ob: false });
    const note = `Completed as recorded on ${shortDate(isoOf(at))}; week-by-week entries not available (${num(q)} ${unit} recorded to date)`;
    marks.set(at, marks.has(at) ? marks.get(at) + '. ' + note : note);
  }
  const cumC = (e: number) => { let later = 0; for (const x of dated) if (x.d > e) later += x.q; return Math.min(done, Math.max(0, r3(done - later))); };

  const pts = (nd.series ?? []).map(p => [dayNum(p.date.slice(0, 10)), p.pv] as [number, number]).sort((a, b) => a[0] - b[0]);
  const plan = planShares(pts, weeks, start ? dayNum(start) : null, fin);
  const preT = rnd(plan.pre * total), cumT = plan.c.map(v => rnd(v * total));
  const finAt = row.actualFinish ? dayNum(row.actualFinish.slice(0, 10)) : null;
  const core = qtyCore(ctx, { total, dec, preT, cumT, cumC, known, marks, complete: tf.complete, finAt, start: start ? dayNum(start) : null });
  const cells = core.cells;

  const ttd = ttdOf(n, total, rnd), balance = r3(tf.balance), delay = core.delay;
  const { st, stText } = stOf(n);
  const noDates = !start && !finish && !pts.length;

  // pace: completed per week over the last four finished weeks
  const last4 = weeks.slice(Math.max(0, cur - 4), cur);
  const pace = last4.length && st !== 'notyet' ? r3(last4.reduce((a, w) => a + (cells[w.k].c ?? 0), 0) / last4.length) : null;
  const left = fin == null ? 0 : weeks.filter(w => w.k >= cur && w.s <= fin).length;
  const reqRaw = tf.complete || !left ? null : balance / left;
  const req = reqRaw == null ? null : dec ? Math.ceil(reqRaw * 10) / 10 : Math.ceil(reqRaw - 1e-9);
  const planned = cells.filter(x => x.t > 0);
  const ref = (cells[cur]?.t ?? 0) > 0 ? cells[cur].t : planned.length ? total / planned.length : 0;
  const weeksBehind = delay > 0 && ref > 0 ? Math.round((delay / ref) * 10) / 10 : null;
  const forecast = pace && pace > 0 && balance > 0 ? isoOf(T + Math.ceil((balance / pace) * 7)) : null;

  return {
    ...base, task: false, unit, total, start, finish, dec, cells, months: core.months, day: core.day, ttd, done, balance, delay,
    st, stText: st === 'notyet' && noDates ? NO_DATES : stText, stSub: '', dueK: fin == null ? -1 : wkOf(fin), finK: core.doneWeek, finDay: null, finNote: null,
    dueDay: fin, endDay: core.endDay, step: null, pace, req, weeksBehind, forecast,
    complete: tf.complete, calDone: core.doneQ, tabDone: tf.done, cc: cumC, cumTw: cumT, preT, known, marks,
  };
}

/** an activity without a quantity (approval, stage, one-off task): one task, due in the week of its planned finish */
function taskAct(base: Common, ctx: Ctx, row: GanttRow, nd: NodeDetail | null): Act {
  const { T, weeks, months, cur, wkOf } = ctx;
  const n = nd?.node ?? null, tf = n ? tableFig(n) : null;
  const start = (n?.revisedStart ?? n?.plannedStart ?? row.baselineStart ?? row.revisedStart)?.slice(0, 10) ?? null;
  const finish = (n?.revisedFinish ?? n?.plannedFinish ?? row.revisedFinish ?? row.baselineFinish)?.slice(0, 10) ?? null;
  const due = finish ? dayNum(finish) : null, dueK = due == null ? -1 : wkOf(due);
  const isDone = tf ? tf.complete || tf.done >= 1 : row.ev >= 0.9999 || row.rag === 'Complete';
  // the day it was finished: the recorded finish, else the latest site entry; an opening balance gives no week
  let finDay: number | null = null, finNote: string | null = null;
  if (isDone) {
    const real = base.entries.find(e => !e.opening && (e.step === 'Completed' || e.qty != null)) ?? base.entries.find(e => !e.opening);
    if (row.actualFinish) finDay = dayNum(row.actualFinish.slice(0, 10));
    else if (real) finDay = dayNum(real.date.slice(0, 10));
    else {
      const ob = base.entries.find(e => e.opening), od = ob ? dayNum(ob.date.slice(0, 10)) : T;
      finDay = due != null ? Math.min(od, due) : od;
      finNote = ob ? `Recorded complete as an opening balance on ${shortDate(ob.date)}; the week it was finished is not recorded` : `Completed as recorded on ${shortDate(isoOf(T))}; the day it was finished is not recorded`;
    }
    finDay = Math.min(finDay, T);
  }
  const finK = finDay == null ? -1 : wkOf(finDay), lateFin = finK >= 0 && dueK >= 0 && finK > dueK;
  const dueL = due == null ? [] : [due];

  let prevD = 0;
  const cells: Cell[] = weeks.map(w => {
    const k = w.k, t = k === dueK ? 1 : 0, cumT = dueK >= 0 && k >= dueK ? 1 : 0;
    if (finK >= 0 && k > finK) return blank(0, cumT, true);
    const tS = t ? '1 task' : '';
    if (w.when === 'future') return { ...blank(t, cumT, false), tS };
    const fin = finK >= 0 && finK <= k, c = k === finK ? 1 : 0;
    const d = !fin && dueK >= 0 && (w.when === 'now' ? dueK < k : dueK <= k) ? 1 : 0;
    let dS = '', dc: DCls = '';
    if (c) { if (lateFin || prevD > 0) { dS = 'cleared 1 ✓'; dc = 'tick'; } else { dS = 'Completed 1 ✓'; dc = 'done'; } }
    else if (d) { dS = '1 due'; dc = 'red'; }
    prevD = d;
    return { t, c, d, cumT, cumC: fin ? 1 : 0, after: false, tS, cS: c ? '1 ✓' : '', dS, dc, cm: c ? (finNote ? 'grn ob' : 'grn') : '', note: c && finNote ? finNote : '', pct: c, ...dz(d ? dueL : []) };
  });

  // day view: "1 task" on the day it is due, "1 ✓" on the day it was finished, "1 due" in between
  const dayD = (d: number): number => (finDay != null && finDay <= d) || due == null ? 0 : (d === T ? due < d : due <= d) ? 1 : 0;
  const day = (d: number): Cell => {
    const t = d === due ? 1 : 0, ct = due != null && d >= due ? 1 : 0;
    if (finDay != null && d > finDay) return blank(0, ct, true);
    const tS = t ? '1 task' : '';
    if (d > T) return { ...blank(t, ct, false), tS };
    const c = d === finDay ? 1 : 0, dd = dayD(d), pd = dayD(d - 1);
    let dS = '', dc: DCls = '';
    if (c) { dc = (due != null && finDay! > due) || pd > 0 ? 'tick' : 'done'; dS = dc === 'tick' ? 'cleared 1 ✓' : 'Completed 1 ✓'; }
    else if (dd) { dS = '1 due'; dc = 'red'; }
    return { t, c, d: dd, cumT: ct, cumC: finDay != null && finDay <= d ? 1 : 0, after: false, tS, cS: c ? '1 ✓' : '', dS, dc, cm: c ? (finNote ? 'grn ob' : 'grn') : '', note: c ? finNote ?? 'Finished' : '', pct: c, ...dz(dd ? dueL : []) };
  };

  const doneQ = isDone ? 1 : 0;
  const delay = Math.max(0, (dueK >= 0 && dueK < cur ? 1 : 0) - doneQ);
  // a task is due or not: 1 once its due date has passed (or it is complete), else 0 — never a fraction of a task
  const ttd = (n?.ev ?? 0) >= 1 || (due != null && due <= T) ? 1 : 0;
  const step = n?.kind === 'Status' ? n.step : null;
  const noDates = !start && !finish;
  let st: St, stText: string, stSub = '';
  if (n) {
    ({ st, stText } = stOf(n));
    if (st === 'notyet' && noDates) stText = NO_DATES;
    if (st === 'done' && finDay != null && !finNote) stSub = 'on ' + shortDate(isoOf(finDay));
  } else {
    const begun = (!!start && dayNum(start) <= T);
    st = doneQ ? 'done' : delay ? 'late' : begun ? 'ok' : 'notyet';
    stText = st === 'done' ? 'Completed' : st === 'late' ? 'Overdue' : st === 'ok' ? 'On track' : noDates ? NO_DATES : 'Not started';
  }
  return {
    ...base, task: true, unit: 'Task', total: 1, start, finish, dec: 0, cells, months: monthCells(cells, months, TF, v => v, finK, false), day, ttd, done: tf ? tf.done : doneQ,
    balance: tf ? tf.balance : 1 - doneQ, delay, st, stText, stSub, dueK, finK, finDay, finNote, dueDay: due, endDay: finDay, step, pace: null, req: null, weeksBehind: null, forecast: null,
    complete: isDone, calDone: finDay != null ? 1 : 0, tabDone: tf ? tf.done : null, cc: null, cumTw: null, preT: 0, known: -Infinity, marks: null,
  };
}

/**
 * A sub-item, in the figures of its PROGRESS table row: counts of activities (due / completed / behind) when the table
 * counts activities, else the table's own measure — summed from the activities it is the total of (same unit), or,
 * when none is, its own plan with the completed to date as recorded.
 */
function grpOf(row: GanttRow, depth: number, kids: Line[], ctx: Ctx, now: boolean, nd: NodeDetail | null | undefined): Grp {
  const { T, weeks, months, cur, wkOf } = ctx;
  const leaves: Act[] = [];
  const walk = (ls: Line[]) => { for (const x of ls) { if (x.kind === 'grp') walk(x.kids); else if (!x.none) leaves.push(x); } };
  walk(kids);
  const n = nd?.node ?? null, tf = n ? tableFig(n) : null;
  const head = { kind: 'grp' as const, key: 'g' + row.id, depth, sl: 0, id: row.id, code: row.code, name: row.name, kids, leaves, now, task: false, none: false };
  const wait = (needLeaves: boolean): Grp => ({
    ...head, counts: true, needLeaves, loaded: false, cells: [], months: [], day: () => blank(0, 0, false), unit: '', total: 0, ttd: 0, done: 0, balance: 0, delay: 0,
    st: 'none', stText: '', stSub: '', complete: false, calDone: 0, tabDone: null,
  });
  if (nd === undefined) return wait(false);
  const finAt = row.actualFinish ? dayNum(row.actualFinish.slice(0, 10)) : null;
  const recDay = Math.min(T, tf?.complete && finAt != null ? finAt : T);

  if (tf && !tf.count) {
    // the activities the table's figure is the total of: named in its basis ("Total of A, B"), else all of its unit
    const U = normU(tf.unit), nm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const names = (n!.headline?.basis ?? '').replace(/^total of /i, '').split(/,\s*/).map(nm).filter(Boolean);
    let basis = leaves.filter(a => names.includes(nm(a.rname)) || names.includes(nm(a.name)));
    if (basis.length) {
      if (basis.some(a => !a.loaded)) return wait(true);
      if (!basis.every(a => !a.task && a.cc && normU(a.unit) === U)) basis = [];
    } else {
      if (leaves.some(a => !a.loaded)) return wait(true);
      basis = leaves.filter(a => !a.task && a.cc && normU(a.unit) === U);
      if (Math.abs(basis.reduce((s, a) => s + a.total, 0) - tf.total) > 1e-6 * Math.max(1, tf.total)) basis = [];
    }
    const total = tf.total, dec = decOf(total, tf.unit), p10 = 10 ** dec, rnd = (v: number) => Math.round(v * p10) / p10;
    if (basis.length && Math.abs(basis.reduce((s, a) => s + a.total, 0) - total) <= 1e-6 * Math.max(1, total)) {
    const preT = rnd(basis.reduce((s, a) => s + a.preT, 0));
    const cumT = weeks.map((_, k) => rnd(basis.reduce((s, a) => s + a.cumTw![k], 0)));
    const bDone = r3(basis.reduce((s, a) => s + a.cc!(T), 0)), diff = r3(tf.done - bDone);
    const marks = new Map<number, string>();
    for (const a of basis) a.marks?.forEach((v, d) => marks.set(d, v));
    let known = basis.length ? Math.min(...basis.map(a => a.known)) : -Infinity;
    if (diff > 1e-6) {
      if (!basis.length || bDone <= 0) known = Math.max(known, recDay);
      const note = `Completed as recorded on ${shortDate(isoOf(recDay))}; week-by-week entries not available (${num(diff)} ${unitOf(tf.unit, '')} recorded to date)`;
      marks.set(recDay, marks.has(recDay) ? marks.get(recDay) + '. ' + note : note);
    }
    const cumC = (e: number) => Math.min(tf.done, Math.max(0, r3(basis.reduce((s, a) => s + a.cc!(e), 0) + (diff > 1e-6 && e >= recDay ? diff : 0))));
    const core = qtyCore(ctx, { total, dec, preT, cumT, cumC, known, marks, complete: tf.complete, finAt });
    const { st, stText } = stOf(n!);
    return {
      ...head, counts: false, needLeaves: true, loaded: true, cells: core.cells, months: core.months, day: core.day, unit: unitOf(tf.unit, ''), total,
      ttd: ttdOf(n!, total, rnd), done: tf.done, balance: r3(tf.balance), delay: core.delay, st, stText, stSub: '', complete: tf.complete, calDone: core.doneQ, tabDone: tf.done,
    };
    }
    // the activities do not add up to the table's figure (e.g. Designs 5,000 m over 3 activities): the weeks count the
    // activities (due / completed / behind) as they were done; the left columns keep the table's figures
  }

  // counts of activities
  const f = CF;
  const leafDone = leaves.filter(a => a.complete).length;
  const allLeaves = leaves.length > 0 && leaves.every(a => a.complete && a.finK >= 0);
  const own = !!tf && !tf.count;
  const total = own ? leaves.length : tf ? tf.total : leaves.length, done = own ? leafDone : tf ? tf.done : leafDone;
  const complete = own ? (allLeaves || tf!.complete) : tf ? tf.complete : allLeaves;
  const diff = Math.max(0, done - leafDone), recK = diff ? wkOf(recDay) : -1;
  const recNote = diff ? `Completed as recorded on ${shortDate(isoOf(recDay))}; week-by-week entries not available (${diff} recorded to date)` : '';
  const doneK = complete ? (allLeaves ? Math.max(...leaves.map(a => a.finK)) : wkOf(recDay)) : -1;
  const doneD = complete ? (allLeaves ? Math.max(...leaves.map(a => a.endDay ?? -Infinity)) : recDay) : null;
  let prevD = 0;
  const cells: Cell[] = weeks.map(w => {
    const k = w.k;
    if (doneK >= 0 && k > doneK) return blank(0, 0, true);
    const t = leaves.filter(a => a.dueK === k).length, cumT = leaves.filter(a => a.dueK >= 0 && a.dueK <= k).length;
    let c: number | null = null, d: number | null = null, due: number[] = [];
    if (w.when !== 'future') {
      c = leaves.filter(a => a.finK === k).length + (k === recK ? diff : 0);
      const beh = leaves.filter(a => (a.cells[k]?.d ?? 0) > 0);
      d = Math.max(0, beh.length - (recK >= 0 && k >= recK ? diff : 0));
      if (d > 0) due = uniq(beh.flatMap(a => a.cells[k].due));
    }
    let dS = '', dc: DCls = '';
    if (k === doneK) { dS = `Completed ${num(total)} ✓`; dc = 'done'; }
    else if (d != null && d > 0) { dS = f.d(d); dc = 'red'; }
    else if (d != null && prevD > 0) { dS = `cleared ${prevD} ✓`; dc = 'tick'; }
    else if (d != null && (t > 0 || (c ?? 0) > 0)) { dS = '0'; dc = 'zero'; }
    prevD = d ?? 0;
    const cS = c == null ? '' : c > 0 ? f.c(c) : t > 0 || (d ?? 0) > 0 ? '0' : '';
    const rec = k === recK && diff > 0;
    return { t, c, d, cumT, cumC: null, after: false, tS: t > 0 ? f.t(t) : '', cS, dS, dc, cm: rec ? 'ob' : '', note: rec ? recNote : '', pct: t > 0 && c != null ? Math.min(1, c / t) : (c ?? 0) > 0 ? 1 : 0, ...dz(dc === 'red' ? due : []) };
  });

  // a day: the same, from its activities' figures of the day
  const core = (dd: number) => {
    const t = leaves.filter(a => a.dueDay === dd).length, cumT = leaves.filter(a => a.dueDay != null && a.dueDay <= dd).length;
    let c: number | null = null, d: number | null = null, due: number[] = [];
    if (dd <= T) {
      c = leaves.filter(a => a.endDay === dd).length + (diff && dd === recDay ? diff : 0);
      const beh = leaves.map(a => a.day(dd)).filter(x => (x.d ?? 0) > 0);
      d = Math.max(0, beh.length - (diff && dd >= recDay ? diff : 0));
      if (d > 0) due = uniq(beh.flatMap(x => x.due));
    }
    return { t, cumT, c, d, due };
  };
  const day = (dd: number): Cell => {
    if (doneD != null && dd > doneD) return blank(0, 0, true);
    const { t, cumT, c, d, due } = core(dd), pd = dd <= T ? core(dd - 1).d ?? 0 : 0;
    let dS = '', dc: DCls = '';
    if (dd === doneD) { dS = `Completed ${num(total)} ✓`; dc = 'done'; }
    else if (d != null && d > 0) { dS = f.d(d); dc = 'red'; }
    else if (d != null && pd > 0) { dS = `cleared ${pd} ✓`; dc = 'tick'; }
    else if (d != null && (t > 0 || (c ?? 0) > 0)) { dS = '0'; dc = 'zero'; }
    const cS = c == null ? '' : c > 0 ? f.c(c) : t > 0 || (d ?? 0) > 0 ? '0' : '';
    const rec = !!diff && dd === recDay;
    return { t, c, d, cumT, cumC: null, after: false, tS: t > 0 ? f.t(t) : '', cS, dS, dc, cm: rec ? 'ob' : '', note: rec ? recNote : '', pct: t > 0 && c != null ? Math.min(1, c / t) : (c ?? 0) > 0 ? 1 : 0, ...dz(dc === 'red' ? due : []) };
  };

  const late = leaves.filter(a => a.st === 'late').length;
  let st: St, stText: string;
  if (n) ({ st, stText } = stOf(n));
  else {
    st = complete ? 'done' : late ? 'late' : leaves.some(a => a.st !== 'notyet') ? 'ok' : 'notyet';
    stText = st === 'done' ? 'Completed' : st === 'late' ? `${late} delayed` : st === 'ok' ? 'On track' : 'Not started';
  }
  return {
    ...head, counts: true, needLeaves: own, loaded: true, cells, months: monthCells(cells, months, f, r3, doneK, false), day, unit: tf ? unitOf(tf.unit, 'Acres') : 'Acres',
    total: own ? tf!.total : total,
    ttd: n ? ttdOf(n, own ? tf!.total : total, r3) : leaves.filter(a => a.dueK >= 0 && a.dueK < cur).length,
    done: own ? tf!.done : done, balance: own ? r3(tf!.balance) : Math.max(0, total - done), delay: late,
    st, stText, stSub: '', complete, calDone: own ? tf!.done : leafDone + diff, tabDone: tf ? tf.done : null,
  };
}

interface PL { row: GanttRow | null; sp: Spec | null; depth: number }
interface PG { row: GanttRow; depth: number; kids: (PL | PG)[] }
const isPG = (x: PL | PG): x is PG => 'kids' in x;

function build(raw: Raw, rootId: number | null) {
  const T = dayNum(raw.asOf.slice(0, 10));
  const rows = sortRows(raw.rows);
  const kids = new Map<number | null, GanttRow[]>();
  for (const r of rows) { const k = r.parentId ?? null; if (!kids.has(k)) kids.set(k, []); kids.get(k)!.push(r); }
  const isCons = (r: GanttRow) => r.code === '8' && r.parentId == null;
  /** construction: the 24 activities of the Action Plan sheet, in its order */
  const excel = (p: GanttRow, depth: number): PL[] => {
    const under = rows.filter(r => r.code.startsWith(p.code + '.'));
    const used = new Set<number>();
    const pick = (re: RegExp) => {
      const hit = under.find(r => r.isLeaf && !used.has(r.id) && re.test(r.name)) ?? under.find(r => !used.has(r.id) && re.test(r.name)) ?? null;
      if (hit) used.add(hit.id);
      return hit;
    };
    // the dismantling of the existing flyover (7.2) comes first, as in the Construction PROGRESS table (requested 10-12-2026)
    const dis = rows.find(r => r.isLeaf && /dismantl/i.test(r.name) && r.code.startsWith('7.') && !/planning/i.test(r.name)) ?? null;
    const head: PL[] = dis ? [{ row: dis, sp: { sl: 1, name: 'Dismantling of existing IOC flyover', unit: 'Sqm', total: 6545, re: /dismantl/i }, depth }] : [];
    const shift = head.length;
    return [...head, ...SPECS.map(sp => ({ row: pick(sp.re), sp: { ...sp, sl: sp.sl + shift }, depth }))];
  };
  const tree = (r: GanttRow, depth: number): PL | PG | null => {
    if (r.isLeaf) return { row: r, sp: null, depth };
    const ks = isCons(r) ? excel(r, depth + 1) : (kids.get(r.id) ?? []).map(k => tree(k, depth + 1)).filter((x): x is PL | PG => !!x);
    return ks.length ? { row: r, depth, kids: ks } : null;
  };
  const root = rootId == null ? null : rows.find(r => r.id === rootId) ?? null;
  const isExcel = !!root && isCons(root);
  const top: (PL | PG)[] = rootId == null ? (kids.get(null) ?? []).map(p => tree(p, 0)).filter((x): x is PL | PG => !!x)
    : !root ? [] : root.isLeaf ? [{ row: root, sp: null, depth: 0 }] : isExcel ? excel(root, 0)
    : (kids.get(root.id) ?? []).map(k => tree(k, 0)).filter((x): x is PL | PG => !!x);

  // the months: from the earliest planned start to the latest planned finish (or completion); unfinished work that has begun runs to today
  const leafRows: GanttRow[] = [];
  const collect = (xs: (PL | PG)[]) => { for (const x of xs) { if (isPG(x)) collect(x.kids); else if (x.row) leafRows.push(x.row); } };
  collect(top);
  const starts: number[] = [], ends: number[] = [];
  for (const r of root ? [root, ...leafRows] : leafRows) {
    const s = r.baselineStart ?? r.revisedStart, f = r.revisedFinish ?? r.baselineFinish;
    if (s) starts.push(dayNum(s.slice(0, 10)));
    if (f) ends.push(dayNum(f.slice(0, 10)));
    if (r.revisedStart) starts.push(dayNum(r.revisedStart.slice(0, 10)));
    if (r.baselineFinish) ends.push(dayNum(r.baselineFinish.slice(0, 10)));
    if (r.actualFinish) ends.push(dayNum(r.actualFinish.slice(0, 10)));
    if (r.isLeaf && r.ev < 0.9999 && s && dayNum(s.slice(0, 10)) <= T) ends.push(T);
  }
  // completed to date is put in the as-of week: today is always in the calendar
  if (starts.length) ends.push(T);
  const title = root ? `${root.code} ${root.name}` : 'Whole project';
  if (!starts.length || !ends.length) return { T, months: [] as Mon[], weeks: [] as Wk[], cur: 0, lines: [] as Line[], acts: [] as Act[], empty: true, title };
  const { months, weeks } = calendar(Math.min(...starts), Math.max(...ends), T);
  let cur = weeks.findIndex(w => w.when !== 'past');
  if (cur < 0) cur = weeks.length;
  const wkOf = (d: number) => {
    if (d <= weeks[0].e) return 0;
    if (d >= weeks[weeks.length - 1].s) return weeks.length - 1;
    let lo = 0, hi = weeks.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (weeks[mid].e < d) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const ctx: Ctx = { T, weeks, months, cur, wkOf };
  const nowWk = weeks.find(w => w.when === 'now') ?? null;

  const acts: Act[] = [];
  let n = 0;
  const actOf = (pl: PL): Act => {
    const { row, sp, depth } = pl;
    const sl = isExcel && sp ? sp.sl : ++n;
    if (!row) {
      const s = sp!;
      return {
        kind: 'act', key: 'x' + s.sl, depth, sl, name: s.name, rname: '', code: null, id: null, excelTotal: s.total, excelUnit: s.unit, none: true, loaded: true, task: false,
        entries: [], remark: null, remarkWhen: null, lastEntry: null, cells: [], months: [], day: () => blank(0, 0, false), unit: s.unit, total: s.total, ttd: 0, done: 0,
        balance: s.total, delay: 0, st: 'none', stText: 'Not yet in the schedule', stSub: '', start: null, finish: null, dec: 0, dueK: -1, finK: -1, finDay: null, finNote: null,
        dueDay: null, endDay: null, step: null, pace: null, req: null, weeksBehind: null, forecast: null,
        complete: false, calDone: 0, tabDone: null, cc: null, cumTw: null, preT: 0, known: -Infinity, marks: null,
      };
    }
    const nd = raw.nodes.get(row.id);
    // verified entries of this item: the captured update list and the item's own list, once each
    const byId = new Map<number, Entry>();
    for (const e of [...raw.ups, ...(nd?.entries ?? [])]) if (e.workItemId === row.id && e.state === 'Verified') byId.set(e.id, e);
    const entries = [...byId.values()].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    const base: Common = {
      kind: 'act', key: 'a' + row.id, depth, sl, name: sp?.name ?? row.name, rname: row.name, code: row.code, id: row.id, excelTotal: sp?.total ?? null, excelUnit: sp?.unit ?? null,
      none: false, loaded: nd !== undefined, entries, ...reasonOf(nd, entries), lastEntry: (entries.find(e => !e.opening) ?? entries[0])?.date ?? null,
    };
    const nn = nd?.node;
    return nn && nn.kind === 'Quantity' && (nn.total ?? 0) > 0 ? qtyAct(base, ctx, row, nd!, sp) : taskAct(base, ctx, row, nd ?? null);
  };
  const lineOf = (x: PL | PG): Line => {
    if (!isPG(x)) { const a = actOf(x); acts.push(a); return a; }
    const saved = n; n = 0;                      // activities are numbered 1, 2, 3 … within each group
    const ks = x.kids.map(lineOf);
    n = saved;
    const now = !!nowWk && leafRowsOf(x).some(r => {
      const s = r.baselineStart ?? r.revisedStart, f = r.revisedFinish ?? r.baselineFinish;
      return r.ev < 0.9999 && !!s && !!f && dayNum(s.slice(0, 10)) <= nowWk.e && dayNum(f.slice(0, 10)) >= nowWk.s;
    });
    return grpOf(x.row, x.depth, ks, ctx, now, raw.nodes.get(x.row.id));
  };
  const leafRowsOf = (x: PG): GanttRow[] => x.kids.flatMap(k => isPG(k) ? leafRowsOf(k) : k.row ? [k.row] : []);
  const lines = top.map(lineOf);
  return { T, months, weeks, cur, lines, acts, empty: false, title };
}
type Model = ReturnType<typeof build>;

@Component({
  selector: 'm-action-plan',
  imports: [RouterLink, NgTemplateOutlet, CalChip],
  host: { class: 'ap', '(document:keydown.escape)': 'sel.set(null)', '(window:resize)': 'onResize()' },
  template: `
  <section class="mcard ap-card" aria-labelledby="ap-h">
    <header class="ap-wc-h"><h2 id="ap-h">WORK CALENDAR</h2><m-cal class="tbl-cal" [day]="asOf().slice(0, 10)" label="As on" [range]="'Up to ' + fmt.long(asOf().slice(0, 10))" /></header>

    @if (error()) { <div class="err">{{ error() }}</div> }
    @if (!m() && !error()) { <div class="loading"><span class="spinner-border spinner-border-sm"></span> Loading the work calendar…</div> }

    @if (m(); as m) {
      @if (m.empty) { <p class="ap-none">No activities with planned dates under this item yet.</p> }
      @else {
      @let c = cols();
      <div class="ap-sec">
        <div class="ap-bar no-print">
          <div class="ap-seg" role="group" aria-label="Display the calendar by">
            @for (o of modes; track o.v) { <button type="button" [class.on]="mode() === o.v" [attr.aria-pressed]="mode() === o.v" (click)="setMode(o.v)">{{ o.l }}</button> }
          </div>
          <span class="ap-range">{{ m.months[0].short }} – {{ m.months[m.months.length - 1].short }}</span>
          <span class="ap-sp"></span>
          <button type="button" class="ap-btn" (click)="jumpToday()"><i class="bi bi-calendar-event"></i> Today</button>
          <button type="button" class="ap-btn" [disabled]="busy()" (click)="exportCsv()"><i class="bi bi-file-earmark-excel"></i> {{ busy() ? 'Preparing…' : 'Download as Excel' }}</button>
          <button type="button" class="ap-btn" (click)="print()"><i class="bi bi-printer"></i> Print</button>
        </div>

        <!-- the column header: stays under the tab bar while the page scrolls, follows the grid sideways -->
        <div class="ap-head ap-tbl" #head [class]="'ap-head ap-tbl v-' + mode()" (scroll)="onHeadScroll()">
          <table [style.width]="c.width">
            <ng-container *ngTemplateOutlet="cg; context: { $implicit: c }" />
            <thead><ng-container *ngTemplateOutlet="sz; context: { $implicit: c }" /><ng-container *ngTemplateOutlet="hd; context: { $implicit: c }" /></thead>
          </table>
        </div>

        <div class="ap-grid ap-tbl" #grid [class]="'ap-grid ap-tbl v-' + mode()" (scroll)="onScroll()">
          <table [style.width]="c.width">
            <ng-container *ngTemplateOutlet="cg; context: { $implicit: c }" />
            <!-- printed only (on screen the strip above is the header) -->
            <thead class="ap-pth"><ng-container *ngTemplateOutlet="hd; context: { $implicit: c }" /></thead>
            <tbody>
              <ng-container *ngTemplateOutlet="sz; context: { $implicit: c }" />
              @for (x of vis(); track x.key) {
                @let cs = rc().get(x.key) ?? []; @let dr = drc().get(x.key) ?? [];
                @if (x.none || !x.loaded) {
                  <tr class="ap-r one none" [attr.data-id]="x.kind === 'grp' ? x.id : x.id">
                    <ng-container *ngTemplateOutlet="fr; context: { $implicit: x, rs: 1 }" />
                    <th class="fz f-lab">—</th>
                    <td class="span" [attr.colspan]="c.span">
                      @if (x.none) { <span class="span-t">Not yet in the schedule — the Action Plan sheet lists {{ num(x.total) }} {{ x.unit }}; no activity of the work programme matches it.</span> }
                      @else { <span class="span-t"><span class="spinner-border spinner-border-sm"></span> Loading the figures…</span> }
                    </td>
                  </tr>
                } @else {
                  <tr class="ap-r t" [class.g]="x.kind === 'grp'" [class.late]="x.st === 'late'" [attr.data-id]="x.id">
                    <ng-container *ngTemplateOutlet="fr; context: { $implicit: x, rs: 3 }" />
                    <th class="fz f-lab">Target</th>
                    @if (c.left) { <td class="sp"></td> }
                    @for (p of c.list; track p.i; let i = $index) { <td [class]="cc(x, p, '')" (click)="pick(x, p)">{{ cs[i].tS }}</td> }
                    @if (c.right) { <td class="sp"></td> }
                  </tr>
                  <tr class="ap-r c" [class.g]="x.kind === 'grp'" [class.late]="x.st === 'late'">
                    <th class="fz f-lab">Completed</th>
                    @if (c.left) { <td class="sp"></td> }
                    @for (p of c.list; track p.i; let i = $index) { @let q = cs[i];
                      <td [class]="cc(x, p, q.cm)" (click)="pickC(x, p)" [attr.title]="dr[i] ? dr[i] + ' awaiting PMC verification' : q.cm ? q.note || null : null">{{ q.cS }}@if (dr[i]) { <small class="drf no-print" style="display:block;font-size:.6rem;line-height:1.1;color:#8a6100;font-weight:600;white-space:nowrap">{{ dr[i] }}</small> }</td> }
                    @if (c.right) { <td class="sp"></td> }
                  </tr>
                  <tr class="ap-r d" [class.g]="x.kind === 'grp'" [class.late]="x.st === 'late'">
                    <th class="fz f-lab">Remarks</th>
                    @if (c.left) { <td class="sp"></td> }
                    @for (p of c.list; track p.i; let i = $index) { @let q = cs[i];
                      <td [class]="cc(x, p, q.dc === 'done' || q.dc === 'tick' ? 'zero' : q.dc)" (click)="pick(x, p)" [attr.title]="tipD(q, false)">{{ q.dc === 'done' || q.dc === 'tick' ? '0' : q.dS }}@if (q.dueS && q.dc === 'red') { <small class="due">{{ q.dueS }}</small> }</td> }
                    @if (c.right) { <td class="sp"></td> }
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>
        @if (diffNote()) { <p class="ap-note">* {{ diffNote() }}</p> }
        <p class="ap-note">Completed marked * : an opening balance, or the completed to date as recorded where week-by-week entries are not available. Under a delay, in brackets: the date(s) the outstanding shortfall became due (oldest first; completed work pays off the oldest target).</p>
      </div>
      }
    }
  </section>

  <!-- the column widths, the same in the header strip and the grid -->
  <ng-template #cg let-c>
    <colgroup>
      <col class="k-sl"><col class="k-act"><col class="k-u"><col class="k-tot"><col class="k-ttd"><col class="k-cmp"><col class="k-bal"><col class="k-st"><col class="k-lab">
      @if (c.left) { <col class="k-sp" [style.width.px]="c.left"> }
      @for (p of c.list; track p.i) { <col [class]="'k-' + p.kind" [style.width.px]="p.w"> }
      @if (c.right) { <col class="k-sp" [style.width.px]="c.right"> }
    </colgroup>
  </ng-template>

  <!-- an empty first row of single cells: the fixed table layout then takes the widths from the columns alone
       (headings spanning many columns would otherwise nudge them by fractions of a pixel, and the strip and grid drift apart) -->
  <ng-template #sz let-c>
    <tr class="sz" aria-hidden="true">
      @for (k of lead; track $index) { <td></td> }
      @if (c.left) { <td></td> }
      @for (p of c.list; track p.i) { <td></td> }
      @if (c.right) { <td></td> }
    </tr>
  </ng-template>

  <!-- the header rows: months (years) over weeks (week view), weeks and days (day view), months (month view) -->
  <ng-template #hd let-c>
    <tr class="h1">
      <th [attr.rowspan]="c.hRows" class="fz f-sl">Sl. No.</th>
      <th [attr.rowspan]="c.hRows" class="fz f-act">Activity</th>
      <th [attr.rowspan]="c.hRows" class="fz f-u">Unit</th>
      <th [attr.rowspan]="c.hRows - 1" colspan="4" class="fz f-tot qgrp">Quantity</th>
      <th [attr.rowspan]="c.hRows" class="fz f-st">Status</th>
      <th [attr.rowspan]="c.hRows" class="fz f-lab">Particulars</th>
      @if (c.left) { <th [attr.rowspan]="c.hRows" class="sp"></th> }
      @for (g of c.g1; track g.key) { <th [attr.colspan]="g.span" [class]="'mh ' + (g.cls ?? '')" [class.nowm]="g.now" [attr.title]="g.tip || null"><span class="mh-t">{{ g.title }}</span></th> }
      @if (c.right) { <th [attr.rowspan]="c.hRows" class="sp"></th> }
    </tr>
    @if (c.g2.length) {
      <tr class="h2">
        @for (g of c.g2; track g.key) { <th [attr.colspan]="g.span" [class]="'wg ' + (g.cls ?? '')" [class.now]="g.now" [title]="g.tip"><span class="mh-t">{{ g.title }}</span></th> }
      </tr>
    }
    <tr class="hl">
      <th class="fz f-tot qsub">Total</th>
      <th class="fz f-ttd qsub" [title]="'Planned quantity to date' + (asOfShort() ? ', as on ' + asOfShort() : '')">Target</th>
      <th class="fz f-cmp qsub">Completed</th>
      <th class="fz f-bal qsub">Balance</th>
      @for (p of c.list; track p.i) {
        <th [class]="p.hcls + ' mc' + (p.mi % 6)" [title]="p.tip">@if (p.kind === 'd') { <b>{{ p.label }}</b><small>{{ p.sub }}</small> } @else { {{ p.label }} }</th>
      }
    </tr>
  </ng-template>

  <!-- the frozen columns of a row (activity or sub-item) -->
  <ng-template #fr let-x let-rs="rs">
    <td class="fz f-sl" [attr.rowspan]="rs">{{ x.kind === 'act' ? x.sl : x.depth === 0 ? grpNo(x.code) : '' }}</td>
    <td class="fz f-act" [attr.rowspan]="rs" [style.padding-left.px]="8 + x.depth * 14">
      @if (x.kind === 'grp') {
        <button type="button" class="tg" (click)="toggle(x.id)" [attr.aria-expanded]="opened().has(x.id)" [title]="x.code + ' ' + x.name"><i [class]="'bi ' + (opened().has(x.id) ? 'bi-caret-down-fill' : 'bi-caret-right-fill')"></i><span>{{ x.name }}</span></button>
        <small>{{ x.leaves.length }} {{ x.leaves.length === 1 ? 'activity' : 'activities' }}</small>@if (auth.canPlan() && x.id) { <button type="button" class="ap-ed no-print adm-ctl" title="Edit work upfront" [attr.aria-label]="'Edit ' + x.name" (click)="editor.open(x.id, 'master')"><i class="bi bi-pencil"></i></button> }
      } @else if (x.none || !x.loaded) {
        <span class="nm" [title]="x.name">{{ x.name }}</span>
      } @else {
        <button type="button" class="nm" (click)="open({ kind: 'act', a: x })" [title]="x.name">{{ x.name }}</button>@if (auth.canRecord() && x.id) { <button type="button" class="ap-ed no-print adm-ctl" title="Add progress (draft until PMC verifies it)" [attr.aria-label]="'Add progress to ' + x.name" (click)="editor.record(x.id)"><i class="bi bi-plus-lg"></i></button> }@if (auth.canPlan() && x.id) { <button type="button" class="ap-ed no-print adm-ctl" title="Edit total, unit, work upfront and revised dates" [attr.aria-label]="'Edit ' + x.name" (click)="editor.open(x.id, 'master')"><i class="bi bi-pencil"></i></button> }
      }
    </td>
    <td class="fz f-u" [attr.rowspan]="rs">{{ x.unit }}</td>
    <td class="fz f-tot" [attr.rowspan]="rs" [title]="x.excelTotal != null && x.total !== x.excelTotal && !x.none ? 'Action Plan sheet: ' + num(x.excelTotal) + ' ' + x.excelUnit : ''">{{ !x.loaded ? '…' : num(x.total) }}@if (x.excelTotal != null && x.total !== x.excelTotal && !x.none && x.loaded) {<sup>*</sup>}</td>
    <td class="fz f-ttd" [attr.rowspan]="rs">{{ x.none || !x.loaded ? '—' : num(x.ttd) }}</td>
    <td class="fz f-cmp c" [attr.rowspan]="rs">{{ x.none || !x.loaded ? '—' : num(x.done) }}</td>
    <td class="fz f-bal" [attr.rowspan]="rs">{{ x.none || !x.loaded ? '—' : num(x.balance) }}</td>
    <td class="fz f-st" [attr.rowspan]="rs">@if (x.loaded) { <span [class]="'st ' + x.st">{{ x.stText }}</span>@if (x.stSub) { <small class="from">{{ x.stSub }}</small> } }</td>
  </ng-template>

  <!-- drawer -->
  @if (dv(); as v) {
    <div class="ap-back" (click)="sel.set(null)"></div>
    <aside class="ap-drawer" role="dialog" aria-modal="true" [attr.aria-label]="v.title">
      <header>
        <div><div class="sub">{{ v.sub }}</div><h4>{{ v.title }}</h4></div>
        <button type="button" class="x" (click)="sel.set(null)" aria-label="Close"><i class="bi bi-x-lg"></i></button>
      </header>
      <dl>
        @for (f of v.facts; track f.l) { <div><dt>{{ f.l }}</dt><dd [class]="f.cls ?? ''">{{ f.v }}</dd></div> }
      </dl>
      @if (v.say) { <p class="say">{{ v.say }}</p> }
      <div class="why"><b>Reason / remark</b><span>{{ v.remark ?? 'No reason recorded' }}</span></div>
      @if (v.entries.length) {
        <div class="ents"><b>Latest verified site entries</b>
          @for (e of v.entries; track e.id) { <div><span>{{ fmt.date(e.date) }}</span><span class="q">{{ e.qty == null ? (e.step ?? '—') : num(e.qty) }}</span><span class="r">{{ e.remarks ?? '' }}</span></div> }
        </div>
      }
      @if (auth.canRecord() && v.id) {
        @let ds = selDrafts();
        @if (ds.length) {
          <div class="ents no-print"><b>Drafts awaiting PMC verification</b>
            @for (e of ds; track e.id) { <div><span>{{ fmt.date(e.date) }}</span><span class="q">{{ e.qty == null ? (e.step ?? '—') : num(e.qty) }}</span><span class="r">{{ e.remarks ?? '' }} ({{ e.enteredBy }})</span></div> }
          </div>
        }
        <div class="no-print adm-ctl" style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 0">
          <button type="button" class="ap-btn" (click)="recordFrom(v.id)"><i class="bi bi-plus-lg"></i> {{ selDay() ? 'Record progress for ' + fmt.date(selDay()) : 'Record progress' }}</button>
          <button type="button" class="ap-btn" (click)="issueFrom(v.id)"><i class="bi bi-exclamation-triangle"></i> Raise / close issue</button>
        </div>
      }
      @if (v.id) { <a class="ap-open" [routerLink]="['/phase', v.id]" (click)="sel.set(null)">Open activity <i class="bi bi-arrow-right"></i></a> }
    </aside>
  }
  `,
})
export class ActionPlan {
  /** the day the figures are for (the page's as-of date) */
  readonly asOf = input.required<string>();
  /** the item whose activities are listed: a phase, a sub-item or one activity; null = the whole project */
  readonly rootId = input<number | null>(null);
  /** the whole-project view: phases collapsed, except those with work planned in the current week */
  readonly overview = input(false);

  protected readonly fmt = fmt;
  protected readonly num = num;
  protected readonly modes = MODES;
  /** the nine columns before the calendar */
  protected readonly lead = Array.from({ length: 9 });
  private readonly api = inject(MonitorApi);
  /** admin: an edit button on each row opens the activity editor */
  protected readonly editor = inject(ItemEditor);
  /** a group's serial: its code, phases 10 and 11 shown as 9 and 10 (phase 9, physical progress, is not listed) */
  protected grpNo(code: string): string { const [h, ...t] = code.split('.'); const n = h === '10' ? '9' : h === '11' ? '10' : h; return [n, ...t].join('.'); }
  /** engineers record progress (drafts) and raise issues; admins and PMC keep the activity master and dates */
  protected readonly auth = inject(Auth);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly grid = viewChild<ElementRef<HTMLElement>>('grid');
  private readonly head = viewChild<ElementRef<HTMLElement>>('head');

  private readonly rows = signal<GanttRow[] | null>(null);
  private readonly ups = signal<Entry[]>([]);
  /** draft entries awaiting PMC verification (logged-in staff only): marked in the Completed cells, never counted */
  private readonly drafts = signal<Entry[]>([]);
  private readonly draftBy = computed(() => {
    const out = new Map<number, Entry[]>();
    for (const e of this.drafts()) { const l = out.get(e.workItemId); if (l) l.push(e); else out.set(e.workItemId, [e]); }
    return out;
  });
  /** the draft mark of each Completed cell drawn ("+5 draft"), by row */
  protected readonly drc = computed(() => {
    const by = this.draftBy(), out = new Map<string, string[]>(); if (!by.size) return out;
    const list = this.cols().list;
    for (const x of this.vis()) {
      if (x.kind !== 'act' || x.id == null || x.none) continue;
      const ds = by.get(x.id); if (!ds) continue;
      out.set(x.key, list.map(p => {
        const lo = isoOf(p.s), hi = isoOf(p.e), inP = ds.filter(e => { const d = e.date.slice(0, 10); return d >= lo && d <= hi; });
        if (!inP.length) return '';
        const q = inP.reduce((s, e) => s + (e.qty ?? 0), 0);
        return q ? `+${num(q)} draft` : 'draft';
      }));
    }
    return out;
  });
  /** the day of the open drawer (day view), when progress can be recorded for it */
  protected readonly selDay = computed(() => { const s = this.sel(), T = this.m()?.T ?? 0; return s?.kind === 'day' && s.d <= T && s.d >= dayNum(PROJECT_START) ? isoOf(s.d) : null; });
  /** the drafts of the open drawer's activity, inside its period */
  protected readonly selDrafts = computed(() => {
    const s = this.sel(), m = this.m(); if (!s || !m || s.a.id == null) return [] as Entry[];
    const all = this.draftBy().get(s.a.id) ?? [];
    let lo = '', hi = '9999';
    if (s.kind === 'day') lo = hi = isoOf(s.d);
    else if (s.kind === 'week') { lo = isoOf(m.weeks[s.k].s); hi = isoOf(m.weeks[s.k].e); }
    else if (s.kind === 'month') { lo = isoOf(m.months[s.mi].s); hi = isoOf(m.months[s.mi].e); }
    return all.filter(e => e.date.slice(0, 10) >= lo && e.date.slice(0, 10) <= hi);
  });
  /** item details fetched so far (null: could not be read), and the data version each was read for */
  private readonly details = signal<Map<number, NodeDetail | null>>(new Map());
  private readonly detV = new Map<number, number>();
  private readonly pending = new Set<number>();
  private got = new Map<number, NodeDetail | null>();
  private flushT: ReturnType<typeof setTimeout> | null = null;
  private warned = '';

  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  /** by week (the Action Plan sheet's layout), by day, or by month */
  protected readonly mode = signal<Mode>('day');   // opens on the day view
  /** while printing: only the columns that were on screen */
  private readonly printWin = signal<[number, number] | null>(null);
  protected readonly sel = signal<Sel | null>(null);
  /** sub-items shown open */
  protected readonly opened = signal<Set<number>>(new Set());
  private openFor: string | null = null;
  private jumpedFor: string | null = null;
  /** the columns drawn when the grid is wide (indices of pcols()) */
  private readonly win = signal<[number, number] | null>(null);
  private raf = 0;

  protected readonly m = computed<Model | null>(() => {
    const rows = this.rows(); if (!rows) return null;
    return build({ asOf: this.asOf(), rows, nodes: this.details(), ups: this.ups() }, this.rootId());
  });
  /** the rows on screen: sub-items, and the activities of the open ones */
  protected readonly vis = computed<Line[]>(() => {
    const m = this.m(); if (!m) return [];
    const open = this.opened(), out: Line[] = [];
    const walk = (ls: Line[]) => { for (const x of ls) { out.push(x); if (x.kind === 'grp' && open.has(x.id)) walk(x.kids); } };
    walk(m.lines);
    return out;
  });

  /** every column of the calendar in the current view, its full span */
  protected readonly pcols = computed<PCol[]>(() => {
    const m = this.m(); if (!m || m.empty) return [];
    const mode = this.mode(), T = m.T, out: PCol[] = [];
    let x = 0;
    const add = (p: Omit<PCol, 'i' | 'x' | 'hcls'>, h = '') => { out.push({ ...p, i: out.length, x, hcls: 'ph ' + p.kind + (p.now ? ' now' : '') + h }); x += p.w; };
    for (const mo of m.months) {
      const nowM = mo.s <= T && T <= mo.e, futM = mo.s > T;
      if (mode === 'month') {
        const ye = mo.m === 11 ? ' ye' : '';
        add({ kind: 'm', w: CW.m, s: mo.s, e: mo.e, k: -1, mi: mo.mi, label: mo.mon, sub: '', tip: mo.short, now: nowM, fut: futM, cls: 'wc mm' + (nowM ? ' now' : '') + ye }, ye);
        continue;
      }
      if (mode === 'week') {
        for (const w of mo.weeks) add({ kind: 'w', w: CW.w, s: w.s, e: w.e, k: w.k, mi: mo.mi, label: w.label, sub: '', tip: w.range, now: w.when === 'now', fut: w.when === 'future', cls: 'wc' + (w.when === 'now' ? ' now' : '') });
        add({ kind: 'mt', w: CW.mt, s: mo.s, e: mo.e, k: -1, mi: mo.mi, label: 'Month', sub: '', tip: mo.short + ': W1–W4 total', now: false, fut: futM, cls: 'mt' });
        continue;
      }
      for (const w of mo.weeks) {
        for (let d = w.s; d <= w.e; d++) {
          const wd = dow(d), sun = wd === 0 ? ' sun' : '';
          add({ kind: 'd', w: CW.d, s: d, e: d, k: w.k, mi: mo.mi, label: String(d - mo.s + 1), sub: WD[wd].slice(0, 2), tip: `${WD[wd]} ${d - mo.s + 1} ${mo.short} (${w.label})`,
            now: d === T, fut: d > T, cls: 'wc dy' + (d === T ? ' now' : '') + sun }, sun);
        }
        // the week's summary right after its days (as in the Excel)
        add({ kind: 'w', w: CW.w, s: w.s, e: w.e, k: w.k, mi: mo.mi, label: 'Week total', sub: '', tip: `${w.label} ${mo.short} (${w.range}): total of its days`,
          now: false, fut: w.when === 'future', cls: 'wt we' }, ' wt');
      }
      // and the month's summary after its last week
      add({ kind: 'mt', w: CW.mt, s: mo.s, e: mo.e, k: -1, mi: mo.mi, label: 'Month total', sub: '', tip: mo.short + ': total of its weeks', now: false, fut: futM, cls: 'mt me' }, ' me');
    }
    return out;
  });

  /** the columns drawn (all of them, or those near the scroll position with the room of the others kept), and the headings over them */
  protected readonly cols = computed(() => {
    const all = this.pcols(), n = all.length, mode = this.mode(), m = this.m(), T = m?.T ?? 0;
    const total = n ? all[n - 1].x + all[n - 1].w : 0;
    let a = 0, b = n - 1;
    const p = this.printWin();
    if (p) { a = Math.max(0, Math.min(p[0], n - 1)); b = Math.max(a, Math.min(p[1], n - 1)); }
    else if (total > VIRT_PX) { const w = this.win() ?? [0, 40]; a = Math.max(0, Math.min(w[0], n - 1)); b = Math.max(a, Math.min(w[1], n - 1)); }
    const list = n ? all.slice(a, b + 1) : [];
    const inner = list.reduce((s, x) => s + x.w, 0);
    const left = !p && list.length ? list[0].x : 0, right = !p && list.length ? total - (list[list.length - 1].x + list[list.length - 1].w) : 0;
    const g1: HG[] = [], g2: HG[] = [];
    for (const x of list) {
      const mo = m!.months[x.mi];
      const k1 = mode === 'month' ? 'y' + mo.yr : 'm' + x.mi;
      const l1 = g1[g1.length - 1];
      if (l1 && l1.key === k1) l1.span++;
      else g1.push(mode === 'month' ? { key: k1, span: 1, title: String(mo.yr), tip: '', now: new Date(T * 864e5).getUTCFullYear() === mo.yr }
        : { key: k1, span: 1, title: mo.title, tip: '', now: mo.s <= T && T <= mo.e, cls: 'mc' + (x.mi % 6) });
      if (mode === 'day' && x.k < 0) { g2.push({ key: 'mt' + x.mi, span: 1, title: '', tip: '', now: false, cls: 'mc' + (x.mi % 6) }); continue; }
      if (mode === 'day') {
        const wk = m!.weeks[x.k], l2 = g2[g2.length - 1];
        if (l2 && l2.key === 'w' + x.k) l2.span++;
        else g2.push({ key: 'w' + x.k, span: 1, title: wk.label, tip: wk.long + ': ' + wk.range, now: wk.when === 'now', cls: 'mc' + (x.mi % 6) });
      }
    }
    return { list, left, right, width: `calc(var(--w-fz) + ${left + inner + right}px)`, g1, g2, hRows: mode === 'day' ? 3 : 2, span: list.length + (left ? 1 : 0) + (right ? 1 : 0) };
  });

  /** the figures of each row on screen, for the columns drawn */
  protected readonly rc = computed(() => {
    const list = this.cols().list, out = new Map<string, Cell[]>();
    for (const x of this.vis()) if (!x.none && x.loaded) out.set(x.key, list.map(p => this.cellAt(x, p)));
    return out;
  });

  protected readonly asOfShort = computed(() => { const a = this.asOf(); return a ? shortDate(a).replace(/ \d{4}$/, '') : ''; });
  protected readonly diffNote = computed(() => {
    const d = (this.m()?.acts ?? []).filter(a => !a.none && a.loaded && a.excelTotal != null && a.total !== a.excelTotal);
    return d.length ? 'Total differs from the Action Plan sheet; figures use the work programme: ' + d.map(a => `${a.name} ${num(a.total)} (sheet ${num(a.excelTotal)})`).join(', ') + '.' : '';
  });

  protected readonly dv = computed<DV | null>(() => {
    const s = this.sel(), m = this.m(); if (!s || !m) return null;
    const a = m.acts.find(x => x.key === s.a.key) ?? s.a, u = a.unit;
    const base = { code: a.code, id: a.id, remark: a.remark ? `${a.remark} (${fmt.date(a.remarkWhen)})` : null };
    if (s.kind === 'day') return this.dayDv(s.d, a, m, base);
    if (a.task) return this.taskDv(s, a, m, base);
    if (s.kind === 'act') {
      return {
        ...base, title: a.name, sub: `Sl. No. ${a.sl} · Work calendar`, entries: a.entries.slice(0, 6),
        facts: [
          { l: 'Total quantity', v: `${num(a.total)} ${u}` + (a.excelTotal != null && a.total !== a.excelTotal ? ` (sheet: ${num(a.excelTotal)} ${a.excelUnit})` : '') },
          { l: 'Planned', v: a.start ? `${fmt.date(a.start)} to ${fmt.date(a.finish)}` : NO_DATES },
          { l: 'Target to date', v: `${num(a.ttd)} ${u}` },
          { l: 'Completed', v: `${num(a.done)} ${u}`, cls: 'c' },
          { l: 'Balance', v: `${num(a.balance)} ${u}` },
          { l: 'Delay (carried)', v: a.delay > 0 ? `${num(a.delay)} ${u} · ≈ ${a.weeksBehind ?? '—'} weeks of work` : '0', cls: a.delay > 0 ? 'red' : '' },
          ...this.dueFact(a.cells[Math.min(m.cur, a.cells.length - 1)]),
          { l: 'Status', v: a.stText, cls: a.st === 'late' ? 'red' : a.st === 'done' ? 'grn' : '' },
          { l: 'Pace (last 4 weeks)', v: a.pace == null ? '—' : `${num(a.pace)} ${u}/week` },
          { l: 'Needed to finish on time', v: a.req == null ? '—' : `${num(a.req)} ${u}/week` },
          { l: 'Finish at current pace', v: a.forecast ? fmt.date(a.forecast) : 'not enough progress yet to forecast', cls: a.forecast && a.finish && a.forecast > a.finish ? 'red' : '' },
          { l: 'Last site entry', v: a.lastEntry ? fmt.date(a.lastEntry) : '—' },
        ],
        say: a.st === 'notyet' ? (a.start ? `Not started; the plan starts on ${fmt.date(a.start)}.` : 'The work programme gives this activity no planned dates, so it has no weekly targets.') : [...(a.marks?.values() ?? [])].join('. ') || (a.cells.find(c => c.note)?.note ?? ''),
      };
    }
    if (s.kind === 'month') {
      const mo = m.months[s.mi], mc = a.months[s.mi];
      const fut = mo.weeks.every(w => w.when === 'future');
      return {
        ...base, title: a.name, sub: `${mo.title} · W1–W4 total`, entries: a.entries.filter(e => e.date >= isoOf(mo.s) && e.date <= isoOf(mo.e)),
        facts: [
          { l: 'Month target', v: `${num(mc.t)} ${u}` },
          ...mo.weeks.map(w => ({ l: `${w.label} (${w.range.replace(/ \w+ \d{4}$/, '')})`, v: `target ${num(a.cells[w.k].t)}` + (w.when === 'future' || a.cells[w.k].after || a.cells[w.k].c == null ? '' : ` · completed ${num(a.cells[w.k].c)}`) })),
          { l: 'Completed in the month', v: fut ? '— (month not begun)' : mc.c == null ? '— (not recorded)' : `${num(mc.c)} ${u}`, cls: 'c' },
          { l: 'Delay at month end', v: mc.d == null ? '—' : mc.d > 0 ? `${num(mc.d)} ${u}` : mc.dS || '0', cls: (mc.d ?? 0) > 0 ? 'red' : mc.dc === 'tick' || mc.dc === 'done' ? 'grn' : '' },
          ...this.dueFact(mc),
        ],
        say: fut ? 'A future month: only the targets are known.' : (mc.d ?? 0) > 0 ? `${num(mc.d)} ${u} not done by the end of the month (or by today) is carried into the following weeks.` : '',
      };
    }
    const w = m.weeks[s.k], c = a.cells[s.k];
    const prevT = s.k ? a.cells[s.k - 1].cumT : 0;
    const facts: DV['facts'] = [
      { l: 'Target this week', v: `${num(c.t)} ${u}` },
      { l: 'Completed this week', v: w.when === 'future' || c.after || c.c == null ? '—' : `${num(c.c)} ${u}` + (c.cm ? ' *' : '') + (w.when === 'now' ? ' (so far)' : ''), cls: 'c' },
      { l: 'Cumulative target', v: `${num(c.cumT)} ${u} by ${shortDate(isoOf(w.e))}` },
      { l: 'Cumulative completed', v: c.cumC == null ? '—' : `${num(c.cumC)} ${u}` + (w.when === 'now' ? ' to date' : '') },
      { l: w.when === 'now' ? 'Delay carried into this week' : 'Delay', v: c.d == null ? '—' : c.d > 0 ? `${num(c.d)} ${u}` : c.dc === 'tick' || c.dc === 'done' ? c.dS : '0', cls: (c.d ?? 0) > 0 ? 'red' : c.dc === 'tick' || c.dc === 'done' ? 'grn' : '' },
      ...this.dueFact(c),
    ];
    let say = '';
    if (c.after) say = 'The activity was already completed.';
    else if (c.note) say = c.note + '.';
    else if (c.dc === 'done') say = `The activity reached its total of ${num(a.total)} ${u} this week.`;
    else if (w.when === 'future') say = 'A future week: only the target is known.';
    else if (c.c == null) say = 'Not recorded: the figures of this week came in later as an opening balance or as completed to date.';
    else if (w.when === 'now') say = (c.d ?? 0) > 0 ? `${num(prevT)} ${u} were due by the end of last week and ${num(c.cumC)} are done: ${num(c.d)} ${u} is still due, on top of this week's target.` : 'Nothing is carried into this week.';
    else if ((c.d ?? 0) > 0) say = `${num(c.cumT)} ${u} were due by ${shortDate(isoOf(w.e))} and ${num(c.cumC)} were done: ${num(c.d)} ${u} is carried into the next week.`;
    else if (c.dc === 'tick') say = 'The shortfall carried from earlier weeks was made up this week.';
    return { ...base, title: a.name, sub: `${w.long} · ${w.range}`, facts, say, entries: a.entries.filter(e => e.date >= isoOf(w.s) && e.date <= isoOf(w.e)) };
  });

  /** "Due since": the full list of dates of a cell's delay */
  private dueFact(c: Due | null | undefined): DV['facts'] { return c && c.due.length ? [{ l: 'Due since', v: c.due.map(d => fmt.date(isoOf(d))).join(', '), cls: 'red' }] : []; }

  /** the drawer of a task: due when, finished when, carried as "1 due" in between */
  private taskDv(s: Sel, a: Act, m: Model, base: Pick<DV, 'code' | 'id' | 'remark'>): DV {
    const due = a.dueK >= 0 ? m.weeks[a.dueK] : null, finW = a.finK >= 0 ? m.weeks[a.finK] : null;
    const finished = a.finDay != null ? (a.finNote ? `by ${shortDate(isoOf(a.finDay))} (week not recorded)` : fmt.date(isoOf(a.finDay))) : 'not yet';
    if (s.kind === 'act') {
      return {
        ...base, title: a.name, sub: `Sl. No. ${a.sl} · Task`, entries: a.entries.slice(0, 6),
        facts: [
          { l: 'Kind', v: a.step != null ? 'Stage / approval (no quantity)' : 'One-off task (no quantity)' },
          { l: 'Planned', v: a.start ? `${fmt.date(a.start)} to ${fmt.date(a.finish)}` : NO_DATES },
          { l: 'Due in', v: due ? `${due.long} (${due.range})` : '—' },
          ...(a.step ? [{ l: 'Stage reached', v: a.step }] : []),
          { l: 'Finished', v: finished, cls: a.finDay != null ? 'grn' : '' },
          { l: 'Delay (carried)', v: a.delay ? `1 task due since ${fmt.date(a.finish)}` : '0', cls: a.delay ? 'red' : '' },
          { l: 'Status', v: a.stText, cls: a.st === 'late' ? 'red' : a.st === 'done' ? 'grn' : '' },
          { l: 'Last site entry', v: a.lastEntry ? fmt.date(a.lastEntry) : '—' },
        ],
        say: a.finNote ? a.finNote + '.' : a.delay ? `Due by ${fmt.date(a.finish)} and not finished: carried as "1 due" every week until it is.` : finW && due && a.finK > a.dueK ? `Finished ${a.finK - a.dueK} week(s) after its due week.` : '',
      };
    }
    if (s.kind === 'month') {
      const mo = m.months[s.mi], mc = a.months[s.mi];
      return {
        ...base, title: a.name, sub: `${mo.title} · Task`, entries: a.entries.filter(e => e.date >= isoOf(mo.s) && e.date <= isoOf(mo.e)),
        facts: [
          { l: 'Due this month', v: mc.t ? `yes, ${due?.long ?? ''}` : 'no' },
          { l: 'Finished this month', v: mc.c ? `1 ✓ ${finished}` : '—', cls: mc.c ? 'grn' : '' },
          { l: 'Due at month end', v: mc.d ? '1 task' : mc.d == null ? '—' : '0', cls: mc.d ? 'red' : '' },
          ...this.dueFact(mc),
        ],
        say: '',
      };
    }
    if (s.kind !== 'week') return this.dayDv(m.T, a, m, base);
    const w = m.weeks[s.k], c = a.cells[s.k];
    let say = '';
    if (c.after) say = 'The task was already finished.';
    else if (c.c) say = (a.finNote ? a.finNote : `Finished on ${fmt.date(isoOf(a.finDay!))}`) + (c.dc === 'tick' ? `, after its due week (${due?.long}).` : '.');
    else if (w.when === 'future') say = c.t ? 'Due this week.' : 'A future week.';
    else if (c.d) say = `Due by ${fmt.date(a.finish)} and not finished: carried as "1 due" until it is.`;
    else if (c.t) say = w.when === 'now' ? 'Due this week.' : '';
    return {
      ...base, title: a.name, sub: `${w.long} · ${w.range}`, say, entries: a.entries.filter(e => e.date >= isoOf(w.s) && e.date <= isoOf(w.e)),
      facts: [
        { l: 'Target this week', v: c.t ? '1 task (due)' : '—' },
        { l: 'Completed this week', v: c.c ? '1 ✓ finished' : w.when === 'future' || c.after ? '—' : 'no', cls: c.c ? 'grn' : '' },
        { l: 'Delay', v: c.d ? '1 task due' : c.dc === 'tick' || c.dc === 'done' ? c.dS : '—', cls: c.d ? 'red' : c.dc ? 'grn' : '' },
        ...this.dueFact(c),
      ],
    };
  }

  /** the drawer of one day (day view) */
  private dayDv(d: number, a: Act, m: Model, base: Pick<DV, 'code' | 'id' | 'remark'>): DV {
    const c = a.day(d), u = a.unit, iso = isoOf(d), fut = d > m.T, today = d === m.T;
    const w = m.weeks.find(x => x.s <= d && d <= x.e) ?? null;
    const sub = `${WD[dow(d)]} ${shortDate(iso)}` + (w ? ` · ${w.long}` : '');
    const entries = a.entries.filter(e => e.date.slice(0, 10) === iso);
    if (a.task) {
      let say = '';
      if (c.after) say = 'The task was already finished.';
      else if (c.c) say = (a.finNote ?? 'Finished this day') + (c.dc === 'tick' ? `, after it was due (${fmt.date(a.finish)}).` : '.');
      else if (fut) say = c.t ? 'Due this day.' : 'A future day.';
      else if (c.d) say = `Due by ${fmt.date(a.finish)} and not finished: carried as "1 due" until it is.`;
      return {
        ...base, title: a.name, sub, say, entries,
        facts: [
          { l: 'Target this day', v: c.t ? '1 task (due)' : '—' },
          { l: 'Completed this day', v: c.c ? '1 ✓ finished' : fut || c.after ? '—' : 'no', cls: c.c ? 'grn' : '' },
          { l: 'Delay', v: c.d ? '1 task due' : c.dc === 'tick' || c.dc === 'done' ? c.dS : '—', cls: c.d ? 'red' : c.dc ? 'grn' : '' },
          ...this.dueFact(c),
        ],
      };
    }
    const wc = w ? a.cells[w.k] : null, nd = w ? w.e - w.s + 1 : 0;
    let say = '';
    if (c.after) say = 'The activity was already completed.';
    else if (c.cm && c.note) say = c.note + '.';
    else if (c.dc === 'done') say = `The activity reached its total of ${num(a.total)} ${u} this day.`;
    else if (fut) say = 'A future day: only the target is known.';
    else if (c.c == null) say = 'Not recorded: the figures of this day came in later as an opening balance or as completed to date.';
    else if ((c.d ?? 0) > 0) say = today ? `${num(c.d)} ${u} due by the end of yesterday is not done yet.` : `${num(c.cumT)} ${u} were due by the end of the day and ${num(c.cumC)} were done: ${num(c.d)} ${u} is carried forward.`;
    return {
      ...base, title: a.name, sub, say, entries,
      facts: [
        { l: 'Target this day', v: `${num(c.t)} ${u}` + (wc && nd ? ` (week ${num(wc.t)} ÷ ${nd} days)` : '') },
        { l: 'Completed this day', v: fut || c.after || c.c == null ? '—' : `${num(c.c)} ${u}` + (c.cm ? ' *' : '') + (today ? ' (so far)' : ''), cls: 'c' },
        { l: 'Cumulative target', v: `${num(c.cumT)} ${u} by ${shortDate(iso)}` },
        { l: 'Cumulative completed', v: c.cumC == null ? '—' : `${num(c.cumC)} ${u}` },
        { l: today ? 'Delay carried into today' : 'Delay', v: c.d == null ? '—' : c.d > 0 ? `${num(c.d)} ${u}` : c.dc === 'tick' || c.dc === 'done' ? c.dS : '0', cls: (c.d ?? 0) > 0 ? 'red' : c.dc === 'tick' || c.dc === 'done' ? 'grn' : '' },
        ...this.dueFact(c),
      ],
    };
  }

  constructor() {
    effect(() => { this.api.version(); const asOf = this.asOf(); untracked(() => this.load(asOf)); });
    // sub-items open: every one on an item's page; on the whole project, the phases (and sub-items) with work this week
    effect(() => {
      const m = this.m(), key = `${this.rootId()}|${this.overview()}`; if (!m || this.openFor === key) return;
      this.openFor = key;
      const s = new Set<number>(), ov = this.overview();
      const walk = (ls: Line[]) => { for (const x of ls) if (x.kind === 'grp' && (!ov || x.now)) { s.add(x.id); walk(x.kids); } };
      walk(m.lines);
      untracked(() => { this.opened.set(s); this.sel.set(null); });
    });
    // the figures of the rows on screen, fetched as they come into view (a sub-item: its own row, and its activities when its measure needs them)
    effect(() => {
      const ids: number[] = [];
      for (const x of this.vis()) {
        if (x.kind === 'act') { if (x.id != null) ids.push(x.id); continue; }
        ids.push(x.id);
        for (const a of x.leaves) if (a.id != null) ids.push(a.id);   // a group's weeks come from its activities: load them even when it is collapsed
      }
      untracked(() => this.want(ids));
    });
    // open on the current week, as a calendar does
    effect(() => {
      const m = this.m(), g = this.grid(), key = `${this.rootId()}`;
      if (!m || m.empty || !g || this.jumpedFor === key) return;
      this.jumpedFor = key;
      untracked(() => { this.measureTop(); this.jumpToday(false); });
    });
    // self-check (development only): the grid's completed to date must be the PROGRESS table's
    if (isDevMode()) effect(() => {
      const m = this.m(); if (!m || m.empty) return;
      const bad: string[] = [];
      const walk = (ls: Line[]) => {
        for (const x of ls) {
          if (x.loaded && !x.none && x.tabDone != null && (Math.abs(x.calDone - x.tabDone) > 0.005 || Math.abs(x.done - x.tabDone) > 0.005))
            bad.push(`${x.code ?? ''} ${x.name}: calendar ${x.calDone} (column ${x.done}) vs table ${x.tabDone}`);
          if (x.kind === 'grp') walk(x.kids);
        }
      };
      walk(m.lines);
      const key = bad.join('|');
      if (bad.length && key !== this.warned) { this.warned = key; console.warn('[work calendar] Completed differs from the PROGRESS table:\n' + bad.join('\n')); }
    });
    inject(DestroyRef).onDestroy(() => { this.endPrint(); if (this.raf) cancelAnimationFrame(this.raf); if (this.flushT) clearTimeout(this.flushT); });
  }

  private async load(asOf: string): Promise<void> {
    try {
      const day = asOf.slice(0, 10), end = dayNum(day), start = end - 26 * 7 + 1 - ((end + 4) % 7);
      const [rows, ups, drafts] = await Promise.all([
        this.api.gantt(10),
        // the same request as the home page and the schedule board (the website copy has exactly this one captured)
        (HOSTED ? this.api.updates(isoOf(start), day, 2000) : this.api.updates(undefined, day, 2000)).catch(() => [] as Entry[]),
        this.auth.canRecord() ? this.api.entries({ state: 'Draft' }).catch(() => [] as Entry[]) : Promise.resolve([] as Entry[]),
      ]);
      this.ups.set(ups); this.drafts.set(drafts); this.rows.set(rows); this.error.set(null);
    } catch (e) { this.error.set(errorText(e)); }
  }

  /** fetches the items not read yet for this data version (the previous figures stay on screen meanwhile) */
  private want(ids: number[]): Promise<void> {
    const v = untracked(() => this.api.version()), jobs: Promise<void>[] = [];
    for (const id of ids) {
      if (this.detV.get(id) === v || this.pending.has(id)) continue;
      this.pending.add(id);
      jobs.push(nodeOnce(this.api, id, v).then(d => { this.pending.delete(id); this.detV.set(id, v); this.got.set(id, d); this.flush(); }));
    }
    return Promise.all(jobs).then(() => {});
  }
  private flush(now = false): void {
    if (this.flushT) { if (!now) return; clearTimeout(this.flushT); }
    const apply = () => {
      this.flushT = null;
      const add = this.got; this.got = new Map();
      if (add.size) this.details.update(m => { const n = new Map(m); add.forEach((v, k) => n.set(k, v)); return n; });
    };
    if (now) apply(); else this.flushT = setTimeout(apply, 40);
  }

  /** a row's figures for a column of the current view */
  private cellAt(x: Line, p: PCol): Cell {
    if (p.kind === 'w') return x.cells[p.k];
    if (p.kind === 'd') return x.day(p.s);
    const mc = x.months[p.mi];
    return { t: mc.t, c: mc.c, d: mc.d, cumT: 0, cumC: null, after: false, tS: mc.tS, cS: mc.cS, dS: mc.dS, dc: mc.dc, cm: mc.cm, note: '', pct: mc.t > 0 && mc.c != null ? Math.min(1, mc.c / mc.t) : (mc.c ?? 0) > 0 ? 1 : 0, due: mc.due, dueS: mc.dueS, dueT: mc.dueT };
  }

  protected toggle(id: number): void { this.opened.update(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); }
  protected open(s: Sel): void { this.sel.set(s); }
  protected pick(x: Line, p: PCol): void {
    if (x.kind !== 'act' || x.none) return;
    this.sel.set(p.kind === 'w' ? { kind: 'week', a: x, k: p.k } : p.kind === 'd' ? { kind: 'day', a: x, d: p.s } : { kind: 'month', a: x, mi: p.mi });
  }
  /**
   * a Completed cell: in the day view, for staff who record progress, a day from the contract start to today opens the
   * progress form of that day (the activity's entries of the day, drafts included, can be corrected there); else the drawer
   */
  protected pickC(x: Line, p: PCol): void {
    const T = this.m()?.T ?? 0;
    if (this.mode() === 'day' && p.kind === 'd' && x.kind === 'act' && !x.none && x.id != null && this.auth.canRecord()
        && p.s <= T && p.s >= dayNum(PROJECT_START) && this.leafId(x.id)) { this.sel.set(null); this.editor.record(x.id, isoOf(p.s)); return; }
    this.pick(x, p);
  }
  /** progress is recorded on the lowest-level items (an item not read yet is let through: the form says so) */
  private leafId(id: number): boolean { const n = this.details().get(id)?.node; return !n || (n.childCount === 0 && (n.kind === 'Quantity' || n.kind === 'Status')); }
  protected recordFrom(id: number): void { const day = this.selDay(); this.sel.set(null); this.editor.record(id, day); }
  protected issueFrom(id: number): void { this.sel.set(null); this.editor.open(id, 'issues'); }
  protected cc(x: Line, p: PCol, extra: string): string { return p.cls + ' mc' + (p.mi % 6) + (x.kind === 'act' ? ' cp' : '') + this.spanCls(x, p) + (extra ? ' ' + extra : ''); }
  /** the row's working span (planned start to its end), shaded light: green completed, blue in progress, grey not started */
  private readonly spans = new WeakMap<object, [number, number] | null>();
  private spanOf(x: Line): [number, number] | null {
    if (this.spans.has(x)) return this.spans.get(x)!;
    const T = this.m()?.T ?? Infinity;
    let r: [number, number] | null = null;
    if (x.kind === 'act') {
      const s = x.start ? dayNum(x.start.slice(0, 10)) : null, f = x.finish ? dayNum(x.finish.slice(0, 10)) : null;
      if (s != null || f != null) {
        const a = s ?? f!, done = x.complete || x.st === 'done';
        let e = f ?? a;
        if (done && x.endDay != null) e = x.endDay;              // finished: up to the day it was completed
        else if (!done && a <= T) e = Math.max(e, T);            // begun and unfinished: carried to today
        r = [Math.min(a, e), Math.max(a, e)];
      }
    } else if (x.kind === 'grp') {
      const ls = x.leaves.map(l => this.spanOf(l)).filter((v): v is [number, number] => !!v);
      if (ls.length) r = [Math.min(...ls.map(v => v[0])), Math.max(...ls.map(v => v[1]))];
    }
    this.spans.set(x, r);
    return r;
  }
  private spanCls(x: Line, p: PCol): string {
    if (!('st' in x) || p.s == null || p.e == null) return '';
    const sp = this.spanOf(x); if (!sp || p.e < sp[0] || p.s > sp[1]) return '';
    const c = x.complete || x.st === 'done' ? ' sp-g' : x.st === 'notyet' ? ' sp-n' : ' sp-b';
    return c + (p.s <= sp[0] && sp[0] <= p.e ? ' sp-s' : '') + (p.s <= sp[1] && sp[1] <= p.e ? ' sp-e' : '');
  }
  /** a shortfall badge: "−6" for a quantity, "1 due" / "3 due" for tasks and counts */
  protected bdg(x: Line, d: string): string { return x.task || (x.kind === 'grp' && x.counts) ? d : '−' + d; }
  /** a completed / cleared cell of a completed row: its figure and the tick */
  protected tk(q: Cell): string { return q.cS && q.cS !== '0' ? (q.cS.includes('✓') ? q.cS : q.cS + ' ✓') : q.dS; }
  /** the tooltip of a delay cell: its note and the dates it became due */
  protected tipD(q: Cell, all: boolean): string | null { const s = [all || !q.cm ? q.note : '', q.dueT].filter(Boolean).join(' · '); return s || null; }

  /** switches between week, day and month, keeping the same dates in view */
  protected setMode(v: Mode): void {
    const m = this.m(); if (v === this.mode() || !m) return;
    const span = this.shownDays();
    this.mode.set(v); this.win.set(null);
    // today on screen: today again, as the Today button puts it; else the same first date
    if (!span || (span[0] <= m.T && m.T <= span[1])) this.jumpToday(false);
    else this.scrollToDay(span[0], 0, false);
  }

  // ---- the header strip: under the tab bar, scrolled sideways with the grid
  protected onScroll(): void {
    const g = this.grid()?.nativeElement, h = this.head()?.nativeElement;
    if (g && h && Math.abs(h.scrollLeft - g.scrollLeft) >= 1) { h.scrollLeft = g.scrollLeft; this.headSet = h.scrollLeft; }
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.updateWin(false); });
  }
  /** the strip scrolled by hand (touch, trackpad): the grid follows; the echo of the grid's own scrolling is ignored */
  protected onHeadScroll(): void {
    const g = this.grid()?.nativeElement, h = this.head()?.nativeElement;
    if (!g || !h || Math.abs(h.scrollLeft - this.headSet) < 1) return;
    this.headSet = h.scrollLeft;
    if (Math.abs(h.scrollLeft - g.scrollLeft) >= 1) g.scrollLeft = h.scrollLeft;
  }
  private headSet = 0;
  protected onResize(): void { this.measureTop(); this.onScroll(); }
  /** the strip sits just under the page's sticky tab bar */
  private measureTop(): void {
    const t = document.querySelector<HTMLElement>('m-view-tabs');
    if (t) this.host.nativeElement.style.setProperty('--ap-top', t.offsetHeight + 'px');
  }

  /** the width of the columns before the period columns, and of those of them that stay frozen */
  private leadW(): number { return [...(this.head()?.nativeElement.querySelectorAll<HTMLElement>('tr.h1 > th.fz') ?? [])].reduce((a, t) => a + t.offsetWidth, 0); }
  private stuckW(): number {
    const lab = this.head()?.nativeElement.querySelector<HTMLElement>('th.f-lab');
    return lab ? (parseFloat(getComputedStyle(lab).left) || 0) + lab.offsetWidth : 0;
  }
  /** the column at an offset among the period columns */
  private colAt(x: number): number {
    const all = this.pcols();
    let lo = 0, hi = all.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (all[mid].x <= x) lo = mid; else hi = mid - 1; }
    return lo;
  }
  /** the first and last day of the columns in view (a month total stands for nothing of its own) */
  private shownDays(): [number, number] | null {
    const el = this.grid()?.nativeElement, all = this.pcols();
    if (!el || !all.length) return null;
    const F = this.leadW();
    let a = this.colAt(el.scrollLeft + this.stuckW() - F + 1), b = this.colAt(el.scrollLeft + el.clientWidth - F - 1);
    if (all[a].kind === 'mt' && a < all.length - 1) a++;
    if (all[b].kind === 'mt' && b > a) b--;
    return [all[a].s, all[b].e];
  }

  // ---- wide grids: only the columns near the scroll position are drawn
  private updateWin(force: boolean): void {
    const el = this.grid()?.nativeElement, all = this.pcols(), n = all.length;
    if (!el || !n || this.printWin() || all[n - 1].x + all[n - 1].w <= VIRT_PX) return;
    const vw = el.clientWidth, x0 = el.scrollLeft - this.leadW(), x1 = x0 + vw;
    const a = this.colAt(x0 - vw / 4), b = this.colAt(x1 + vw / 4), cur = this.win();
    if (!force && cur && a >= cur[0] && b <= cur[1]) return;
    this.win.set([this.colAt(x0 - vw), this.colAt(x1 + vw)]);
  }

  /** scrolls the grid so the column of a day sits just right of the frozen columns, a few columns of history before it */
  private scrollToDay(day: number, hist: number, smooth: boolean): void {
    const all = this.pcols(); if (!all.length) return;
    let i = all.findIndex(p => p.kind !== 'mt' && p.s <= day && day <= p.e);
    if (i < 0) i = day < all[0].s ? 0 : all.length - 1;
    const j = Math.max(0, i - hist), span = Math.ceil(2400 / all[i].w);
    this.win.set([Math.max(0, j - span), Math.min(all.length - 1, i + span)]);
    setTimeout(() => {
      const el = this.grid()?.nativeElement; if (!el) return;
      const stuck = this.stuckW(), k = el.clientWidth - stuck > all[i].w * 6 ? j : i;
      el.scrollTo({ left: Math.max(0, this.leadW() + all[k].x - stuck), behavior: smooth ? 'smooth' : 'auto' });
      this.onScroll();
    }, 0);
  }
  /** the current week (day, month), two weeks (three days, one month) of history in view */
  protected jumpToday(smooth = true): void {
    const m = this.m(); if (!m || m.empty) return;
    if (smooth) this.grid()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const mode = this.mode();
    this.scrollToDay(m.T, mode === 'week' ? 2 : mode === 'day' ? 3 : 1, smooth);
  }

  /** every activity and sub-item is read before the download, so closed sub-items are complete too */
  private async loadAll(): Promise<void> {
    const ids: number[] = [];
    const walk = (ls: Line[]) => { for (const x of ls) { if (x.id != null) ids.push(x.id); if (x.kind === 'grp') walk(x.kids); } };
    walk(this.m()?.lines ?? []);
    await this.want(ids);
    this.flush(true);
  }

  /** the Action Plan sheet's layout in the current view: Sl. No., Activity, Unit, Total, then the columns; under each row Target / Completed / Delay / Due since */
  protected async exportCsv(): Promise<void> {
    this.busy.set(true);
    try { await this.loadAll(); } finally { this.busy.set(false); }
    const m = this.m(); if (!m || m.empty) return;
    const mode = this.mode(), P = this.pcols();
    const lead = ['Sl. No.', 'Activity', 'Unit', 'Total Quantity', 'Target to date', 'Completed', 'Balance', 'Status'];
    const L = lead.map(() => ''), none = P.map(() => '');
    const first = (i: number, key: (p: PCol) => number) => i === 0 || key(P[i - 1]) !== key(P[i]);
    const head = [...lead, ...P.map((p, i) => (mode === 'month' || first(i, q => q.mi) ? m.months[p.mi].short : ''))];
    const rows: (string | number | null)[][] = [];
    if (mode === 'week') rows.push([...L, ...P.map(p => p.label)]);
    if (mode === 'day') {
      rows.push([...L, ...P.map((p, i) => (first(i, q => q.k) ? `${m.weeks[p.k].label} (${m.weeks[p.k].range.replace(/ \w+ \d{4}$/, '')})` : ''))]);
      rows.push([...L, ...P.map(p => `${p.label} ${WD[dow(p.s)]}`)]);
    }
    const blanks = lead.slice(2).map(() => '');
    const per = (x: Line, f: (c: Cell) => string | number) => P.map(p => f(this.cellAt(x, p)));
    const delay = (c: Cell, task: boolean) => c.dc === 'done' || c.dc === 'tick' ? c.dS : c.dc === 'red' ? (task ? c.dS : c.d ?? '') : c.dc === 'zero' ? 0 : '';
    const emit = (x: Line) => {
      const pad = '    '.repeat(x.depth);
      if (x.kind === 'act' && x.none) { rows.push([x.sl, pad + x.name, x.unit, x.total, '', '', '', 'Not yet in the schedule', ...none]); return; }
      const name = x.kind === 'grp' ? `${pad}${x.code} ${x.name} (sub-item, ${x.leaves.length} activities)` : `${pad}${x.name}${x.code ? ' (' + x.code + ')' : ''}`;
      const status = x.stText + (x.stSub ? ', ' + x.stSub : '');
      rows.push([x.kind === 'act' ? x.sl : '', name, x.unit, x.total, x.ttd, x.done, x.balance, status, ...none]);
      const tk = x.task, txt = x.kind === 'grp' && x.counts;
      rows.push(['', 'Target', ...blanks, ...per(x, c => (tk ? c.tS : c.t || ''))]);
      rows.push(['', 'Completed', ...blanks, ...per(x, c => (tk ? c.cS : c.cS ? (c.c ?? '') + (c.cm.includes('ob') ? ' *' : '') : ''))]);
      rows.push(['', 'Remarks', ...blanks, ...per(x, c => delay(c, tk || txt))]);
      const dues = per(x, c => (c.dc === 'red' && c.due.length ? c.dueT.replace(/^Due since: /, '') : ''));
      if (dues.some(v => v !== '')) rows.push(['', 'Due since', ...blanks, ...dues]);
      if (x.kind === 'grp') for (const k of x.kids) emit(k);
    };
    for (const x of m.lines) emit(x);
    rows.push([]);
    const view = mode === 'week' ? 'By week: W1 = days 1-7, W2 = 8-14, W3 = 15-21, W4 = 22 to month end; Month = W1..W4 added up.'
      : mode === 'day' ? "By day: a day's target = its week's target divided by the days of the week (W1 = days 1-7, W2 = 8-14, W3 = 15-21, W4 = 22 to month end); the days add up to the week."
      : 'By month: W1..W4 added up.';
    rows.push(['', `${m.title} · data as of ${fmt.date(this.asOf())}. ${view} Target = plan in the work programme (a task: "1 task" when it is due); Completed = verified site entries, to the totals of the PROGRESS table (a task: "1 ✓" when it was finished; * = opening balance or completed to date as recorded, week-by-week entries not available); Delay = cumulative target - cumulative completed, carried forward ("1 due" for an unfinished task); Due since = the dates the outstanding shortfall became due (oldest target paid off first). Sub-items: the PROGRESS table's measure; counts of activities (due / completed / behind) where it counts activities.`]);
    downloadCsv(`Work calendar ${m.title.replace(/[\\/:*?"<>|]/g, '')} by ${mode} ${this.asOf().slice(0, 10)}`, head, rows);
  }

  /** prints the work calendar alone, landscape, with the columns that are on screen and the sub-items as they are open */
  protected print(): void {
    const el = this.grid()?.nativeElement, all = this.pcols(); if (!this.m() || !all.length) return;
    let a = 0, b = all.length - 1;
    if (el) {
      const F = this.leadW();
      a = this.colAt(el.scrollLeft + this.stuckW() - F + 4); b = this.colAt(el.scrollLeft + el.clientWidth - F - 4);
      // whole months in the week view, whole weeks in the day view
      const key = this.mode() === 'week' ? (p: PCol) => p.mi : this.mode() === 'day' ? (p: PCol) => p.k : null;
      if (key) { while (a > 0 && key(all[a - 1]) === key(all[a])) a--; while (b < all.length - 1 && key(all[b + 1]) === key(all[b])) b++; }
    }
    this.printWin.set([a, b]);
    const st = document.createElement('style'); st.id = 'ap-page'; st.textContent = '@page { size: A3 landscape; margin: 8mm; }';
    document.head.appendChild(st); document.body.classList.add('ap-print');
    const done = () => { window.removeEventListener('afterprint', done); this.endPrint(); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 60);
  }
  private endPrint(): void { document.getElementById('ap-page')?.remove(); document.body.classList.remove('ap-print'); this.printWin.set(null); }
}

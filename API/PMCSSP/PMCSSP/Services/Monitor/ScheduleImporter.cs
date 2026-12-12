using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    public sealed record ScheduleRow(int Sl, string Activity, string Unit, decimal? Total, DateOnly? From, DateOnly? To, decimal? ProgressQty, string ProgressText);

    /// <summary>A row of the workbook's "Daily Log" sheet: the quantity done on one day for one activity (Activity ID = schedule Sl. No).</summary>
    public sealed record DailyLogRow(int Line, DateOnly Date, int Sl, decimal Qty, string Unit, string Remarks, string EnteredBy);

    /// <summary>What importing an item's daily-log rows does (worked out without saving, so the preview can show it).</summary>
    public sealed class DailyLogPlan
    {
        public List<DailyLogRow> Add { get; } = new();
        public int Skipped { get; set; }
        public List<ProgressEntry> Supersede { get; } = new();
        /// <summary>The part of the superseded records that the log does not show, kept as one entry (null = none / removed).</summary>
        public decimal? Balance { get; set; }
        public DateOnly BalanceDate { get; set; }
        public bool BalanceIsOpening { get; set; }
        public string BalanceRemark { get; set; }
        public ProgressEntry ExistingBalance { get; set; }
        public decimal LogTotal { get; set; }
        public decimal Before { get; set; }
        public decimal After { get; set; }
        public string Blocked { get; set; }
        public bool Changes => Blocked is null && (Add.Count > 0 || Supersede.Count > 0 || (ExistingBalance?.Qty ?? 0) != (Balance ?? 0));
    }

    public sealed class ImportChange
    {
        public int Sl { get; set; }
        public int? WorkItemId { get; set; }
        public string Code { get; set; }
        public string Activity { get; set; }
        /// <summary>update / new / progress / unchanged</summary>
        public string Type { get; set; }
        public List<string> Changes { get; set; } = new();
    }

    /// <summary>
    /// Reads the work plan Excel (same layout as "Shedule of Rotary project 4-12-26.xlsx": Sl, Activity, Unit, Total QTY,
    /// From, To, Days, each row followed by a "Progress" row) and compares it with the database.
    /// Dates and quantities update the current plan (the frozen baseline is untouched); progress becomes Draft entries for verification.
    /// </summary>
    public static class ScheduleImporter
    {
        /// <summary>Source name of the progress entries made from a workbook's "Daily Log" sheet (EnteredBy / VerifiedBy).</summary>
        public const string LogSource = "Schedule daily log";
        const string BalancePrefix = "Balance of earlier records";

        public static List<ScheduleRow> Read(Stream xlsx) => ReadAll(xlsx).Rows;

        /// <summary>The schedule rows and, when the workbook has one, its "Daily Log" sheet (Date, Activity ID, …, Daily Quantity, Remarks, Entered By).</summary>
        public static (List<ScheduleRow> Rows, List<DailyLogRow> Log) ReadAll(Stream xlsx)
        {
            using var wb = new XLWorkbook(xlsx);
            return (ReadSchedule(wb), ReadDailyLog(wb));
        }

        static List<DailyLogRow> ReadDailyLog(XLWorkbook wb)
        {
            var list = new List<DailyLogRow>();
            var ws = wb.Worksheets.FirstOrDefault(w => w.Name.Trim().Equals("Daily Log", StringComparison.OrdinalIgnoreCase));
            if (ws is null) return list;
            int last = ws.LastRowUsed()?.RowNumber() ?? 0;
            // the header row: "Date", "Activity ID", … "Daily Quantity", "Remarks", "Entered By"
            int head = 0, cDate = 1, cId = 2, cUnit = 4, cQty = 5, cRem = 6, cBy = 7;
            for (int r = 1; r <= Math.Min(last, 20) && head == 0; r++)
            {
                var hdr = ws.Row(r).CellsUsed().ToDictionary(c => c.GetString().Trim().ToLowerInvariant(), c => c.Address.ColumnNumber);
                if (!hdr.ContainsKey("date") || !hdr.Keys.Any(k => k.StartsWith("activity id"))) continue;
                head = r; cDate = hdr["date"]; cId = hdr.First(k => k.Key.StartsWith("activity id")).Value;
                cQty = hdr.FirstOrDefault(k => k.Key.Contains("quantity")).Value is int q and > 0 ? q : cQty;
                cUnit = hdr.FirstOrDefault(k => k.Key.StartsWith("unit")).Value is int u and > 0 ? u : cUnit;
                cRem = hdr.FirstOrDefault(k => k.Key.StartsWith("remark")).Value is int m and > 0 ? m : cRem;
                cBy = hdr.FirstOrDefault(k => k.Key.StartsWith("entered")).Value is int b and > 0 ? b : cBy;
            }
            if (head == 0) return list;
            // quantities are kept to 3 decimals with the rounding carried forward, so each activity's running total stays exact (6/23 km a day adds up to 6)
            var raw = new Dictionary<int, double>(); var kept = new Dictionary<int, decimal>();
            for (int r = head + 1; r <= last; r++)
            {
                var d = ws.Cell(r, cDate); var id = ws.Cell(r, cId); var q = ws.Cell(r, cQty);
                if (d.DataType != XLDataType.DateTime || id.DataType != XLDataType.Number || q.DataType != XLDataType.Number) continue;
                var sl = (int)id.GetDouble();
                var cum = raw.GetValueOrDefault(sl) + q.GetDouble();
                var qty = Math.Round((decimal)cum, 3) - kept.GetValueOrDefault(sl);
                raw[sl] = cum;
                if (qty == 0) continue;
                kept[sl] = kept.GetValueOrDefault(sl) + qty;
                string Str(int c) { var v = ws.Cell(r, c).GetString().Trim(); return v.Length == 0 ? null : v; }
                list.Add(new DailyLogRow(r, DateOnly.FromDateTime(d.GetDateTime()), sl, qty, Str(cUnit), Str(cRem), Str(cBy)));
            }
            return list;
        }

        static List<ScheduleRow> ReadSchedule(XLWorkbook wb)
        {
            var ws = wb.Worksheets.FirstOrDefault(w => w.Name.Trim().Equals("Shedule", StringComparison.OrdinalIgnoreCase)) ?? wb.Worksheet(1);
            var rows = new List<ScheduleRow>();
            int last = ws.LastRowUsed()?.RowNumber() ?? 0;
            for (int r = 1; r <= last; r++)
            {
                var slCell = ws.Cell(r, 1);
                if (!slCell.TryGetValue<int>(out var sl) || slCell.IsEmpty() || ws.Cell(r, 2).IsEmpty()) continue;
                if (slCell.DataType != XLDataType.Number) continue;
                decimal? Dec(IXLCell c) => c.DataType == XLDataType.Number ? (decimal)c.GetDouble() : null;
                DateOnly? Dt(IXLCell c) => c.DataType == XLDataType.DateTime ? DateOnly.FromDateTime(c.GetDateTime()) : null;
                decimal? pq = null; string pt = null;
                if (ws.Cell(r + 1, 2).GetString().Trim().Equals("Progress", StringComparison.OrdinalIgnoreCase))
                {
                    pq = Dec(ws.Cell(r + 1, 4));
                    pt = ws.Cell(r + 1, 5).GetString().Trim();
                }
                rows.Add(new ScheduleRow(sl, ws.Cell(r, 2).GetString().Trim(), ws.Cell(r, 3).GetString().Trim(), Dec(ws.Cell(r, 4)), Dt(ws.Cell(r, 5)), Dt(ws.Cell(r, 6)), pq, pt));
            }
            return rows;
        }

        /// <summary>Every live item (with its entries) and the items linked to schedule rows by Sl. No.</summary>
        static async Task<(Dictionary<int, WorkItem> BySl, List<WorkItem> All)> Load(PMCSSPDbContext db)
        {
            var all = await db.WorkItems.Where(w => !w.IsDeleted).Include(w => w.Entries).ToListAsync();
            var bySl = all.Where(w => w.ExcelSl != null).GroupBy(w => w.ExcelSl!.Value).ToDictionary(g => g.Key, g => g.OrderBy(w => w.Id).First());
            return (bySl, all);
        }

        /// <summary>
        /// The planned span of the activities under an item that has sub-items. Such an item (e.g. "Approved vendors", "BESCOM
        /// electrical shifting", "Land Acquisition") takes its dates from its sub-items, so the schedule's dates are compared, not written.
        /// </summary>
        static (DateOnly? From, DateOnly? To)? Span(WorkItem w, List<WorkItem> all)
        {
            if (!all.Any(c => c.ParentId == w.Id)) return null;
            var leaves = new List<WorkItem>();
            void Walk(WorkItem x) { var kids = all.Where(c => c.ParentId == x.Id).ToList(); if (kids.Count == 0) leaves.Add(x); else kids.ForEach(Walk); }
            Walk(w);
            var dated = leaves.Where(l => l.PlannedStart.HasValue && l.PlannedFinish.HasValue).ToList();
            return dated.Count == 0 ? (null, null) : (dated.Min(l => l.PlannedStart), dated.Max(l => l.PlannedFinish));
        }

        public static async Task<List<ImportChange>> CompareAsync(PMCSSPDbContext db, List<ScheduleRow> rows, List<DailyLogRow> log = null)
        {
            var (bySl, all) = await Load(db);
            var logBySl = (log ?? new()).GroupBy(l => l.Sl).ToDictionary(g => g.Key, g => g.ToList());
            bool hasLog = logBySl.Count > 0;
            var list = new List<ImportChange>();
            foreach (var r in rows)
            {
                var c = new ImportChange { Sl = r.Sl, Activity = r.Activity };
                if (!bySl.TryGetValue(r.Sl, out var w)) { c.Type = "new"; c.Changes.Add("Not in the system yet: choose a phase to add it to."); list.Add(c); continue; }
                c.WorkItemId = w.Id; c.Code = w.Code;
                if (Span(w, all) is (var sf, var st))
                {
                    if ((r.From.HasValue && r.From != sf) || (r.To.HasValue && r.To != st))
                        c.Changes.Add($"Planned {r.From:dd-MM-yyyy} – {r.To:dd-MM-yyyy} in the sheet; its sub-items span {sf:dd-MM-yyyy} – {st:dd-MM-yyyy} (change the sub-items' dates; not applied here)");
                }
                else
                {
                    if (r.From.HasValue && r.From != w.PlannedStart) c.Changes.Add($"Planned start {w.PlannedStart:dd-MM-yyyy} → {r.From:dd-MM-yyyy}");
                    if (r.To.HasValue && r.To != w.PlannedFinish) c.Changes.Add($"Planned finish {w.PlannedFinish:dd-MM-yyyy} → {r.To:dd-MM-yyyy}");
                    if (w.Kind == WorkItemKind.Quantity && r.Total.HasValue && w.TotalQty.HasValue && r.Total != w.TotalQty && w.Unit == NormUnit(r.Unit))
                        c.Changes.Add($"Total quantity {w.TotalQty:0.###} → {r.Total:0.###}");
                }
                bool progressChange = false;
                // a workbook with a Daily Log: its Progress rows are the log's totals, so the log (below) is imported instead
                if (!hasLog && w.Kind == WorkItemKind.Quantity && r.ProgressQty.HasValue && w.TotalQty.HasValue && r.ProgressQty < w.TotalQty)
                {
                    var done = w.Entries.Where(e => e.State != EntryState.Rejected).Sum(e => e.Qty ?? 0);
                    if (r.ProgressQty > done) { c.Changes.Add($"Progress {done:0.###} → {r.ProgressQty:0.###} (draft entry of +{r.ProgressQty - done:0.###}, needs verification)"); progressChange = true; }
                }
                if (w.Kind == WorkItemKind.Status && "Completed".Equals(r.ProgressText, StringComparison.OrdinalIgnoreCase)
                    && !w.Entries.Any(e => e.State != EntryState.Rejected && e.StatusStep == 4))
                { c.Changes.Add("Status → Completed (draft entry, needs verification)"); progressChange = true; }
                if (logBySl.TryGetValue(r.Sl, out var lr))
                {
                    var p = PlanDailyLog(w, lr);
                    if (p.Blocked is not null) c.Changes.Add($"Daily log ({lr.Count} rows, {p.LogTotal:0.###}) not imported: {p.Blocked}");
                    else if (p.Changes) { c.Changes.Add(Describe(w, p)); progressChange = true; }
                }
                c.Type = c.Changes.Count == 0 ? "unchanged" : progressChange && c.Changes.Count == 1 ? "progress" : "update";
                list.Add(c);
            }
            return list;
        }

        static string Describe(WorkItem w, DailyLogPlan p)
        {
            var parts = new List<string>();
            if (p.Add.Count > 0) parts.Add($"{p.Add.Count} daily entries ({p.Add.Sum(r => r.Qty):0.###} {w.Unit}, {p.Add.Min(r => r.Date):dd-MM-yyyy} – {p.Add.Max(r => r.Date):dd-MM-yyyy}) from the daily log, verified");
            if (p.Skipped > 0) parts.Add($"{p.Skipped} already recorded");
            if (p.Supersede.Count > 0) parts.Add($"{p.Supersede.Count} earlier lump entries ({p.Supersede.Sum(e => e.Qty ?? 0):0.###}) superseded");
            if (p.Balance is decimal b) parts.Add($"{b:0.###} {w.Unit} of the earlier records that the log does not show kept as a balance entry dated {p.BalanceDate:dd-MM-yyyy}");
            else if (p.ExistingBalance is not null) parts.Add("the earlier balance entry is no longer needed");
            return "Daily log: " + string.Join("; ", parts) + $". Done {p.Before:0.###} → {p.After:0.###} {w.Unit}";
        }

        /// <summary>
        /// Works out what importing one item's daily-log rows does, reconciled cumulatively so nothing is counted twice:
        ///  • a row is skipped when the item already has an entry of the same quantity on that day (an earlier import, or the same report);
        ///  • the log replaces the lump records that covered the same work: opening balances (cumulative to their date), the action
        ///    plan's weekly achieved figures and earlier schedules' progress rows (dated up to a week after the log's last day). They are
        ///    superseded; whatever they carried beyond the log is kept as one balance entry on the latest lump's date, so the item's
        ///    cumulative does not drop where the log is not complete (e.g. a newer DPR figure);
        ///  • other dated entries inside the log's period would be counted twice: the item is left for a person to reconcile;
        ///  • the DPR sheet's own entries are left alone (the DPR sync recomputes them as "sheet cumulative minus the rest").
        /// </summary>
        public static DailyLogPlan PlanDailyLog(WorkItem w, IReadOnlyList<DailyLogRow> rows)
        {
            var p = new DailyLogPlan();
            var live = w.Entries.Where(e => e.State == EntryState.Verified).ToList();
            p.Before = p.After = live.Sum(e => e.Qty ?? 0);
            p.LogTotal = rows.Sum(r => r.Qty);
            if (rows.Count == 0) return p;
            if (w.Kind != WorkItemKind.Quantity) { p.Blocked = "the item is tracked by status, not by quantity"; return p; }
            var unit = NormUnit(rows.Select(r => r.Unit).FirstOrDefault(u => !string.IsNullOrWhiteSpace(u)));
            if (unit is not null && w.Unit is not null && !unit.Equals(w.Unit, StringComparison.OrdinalIgnoreCase)) { p.Blocked = $"the log is in {unit}, the item in {w.Unit}"; return p; }

            bool Mine(ProgressEntry e) => e.EnteredBy == LogSource;
            bool IsBal(ProgressEntry e) => Mine(e) && (e.Remarks ?? "").StartsWith(BalancePrefix);
            bool Dpr(ProgressEntry e) => e.EnteredBy == DprSync.Source;
            var lastLog = rows.Max(r => r.Date);
            var lumps = live.Where(e => !Mine(e) && !Dpr(e) && (e.IsOpeningBalance
                || (((e.EnteredBy ?? "").StartsWith("Action Plan") || (e.Remarks ?? "").StartsWith("Progress row of schedule", StringComparison.OrdinalIgnoreCase)) && e.Date <= lastLog.AddDays(7)))).ToList();
            var bals = live.Where(IsBal).ToList();
            p.ExistingBalance = bals.FirstOrDefault();
            p.Supersede.AddRange(bals.Skip(1));

            var used = new HashSet<ProgressEntry>();
            foreach (var r in rows.OrderBy(r => r.Date).ThenBy(r => r.Line))
            {
                var same = live.FirstOrDefault(e => !used.Contains(e) && !lumps.Contains(e) && !IsBal(e) && !Dpr(e) && e.Date == r.Date && e.Qty == r.Qty);
                if (same is not null) { used.Add(same); p.Skipped++; continue; }
                p.Add.Add(r);
            }
            var overlap = live.Where(e => !used.Contains(e) && !Mine(e) && !Dpr(e) && !lumps.Contains(e) && e.Date <= lastLog && (e.Qty ?? 0) != 0).ToList();
            if (overlap.Count > 0)
            {
                p.Blocked = $"{overlap.Count} other entries ({overlap.Sum(e => e.Qty ?? 0):0.###} {w.Unit}) are dated inside the log's period, so they would be counted twice; reconcile by hand";
                p.Add.Clear(); p.Supersede.Clear();
                return p;
            }

            // the records that cover the log's period, and what the log shows for it
            var mineLog = live.Where(e => Mine(e) && !IsBal(e)).ToList();
            var cover = lumps.Select(e => (DateOnly?)e.Date).Concat(bals.Select(e => (DateOnly?)e.Date)).Max();
            if (cover is DateOnly cd)
            {
                var recorded = lumps.Sum(e => e.Qty ?? 0) + bals.Sum(e => e.Qty ?? 0) + mineLog.Where(e => e.Date <= cd).Sum(e => e.Qty ?? 0);
                var logged = mineLog.Where(e => e.Date <= cd).Sum(e => e.Qty ?? 0) + p.Add.Where(r => r.Date <= cd).Sum(r => r.Qty);
                p.Supersede.AddRange(lumps);
                var rest = recorded - logged;
                if (rest > 0)
                {
                    p.Balance = rest;
                    p.BalanceDate = p.ExistingBalance?.Date ?? cd;
                    p.BalanceIsOpening = p.ExistingBalance?.IsOpeningBalance ?? lumps.All(e => e.IsOpeningBalance);
                    var src = lumps.Count == 0 ? p.ExistingBalance?.Remarks?.Split(" | ").Skip(1).FirstOrDefault()
                        : string.Join("; ", lumps.Select(e => $"{e.Qty:0.###} on {e.Date:dd-MM-yyyy} by {e.EnteredBy}{(string.IsNullOrWhiteSpace(e.Remarks) || e.Remarks.StartsWith("Opening balance") || e.Remarks.StartsWith("Achieved in") ? "" : " (" + e.Remarks + ")")}"));
                    var text = $"{BalancePrefix} not in the schedule daily log: {rest:0.###} {w.Unit} (they carried {recorded:0.###}, the log shows {logged:0.###} up to {cd:dd-MM-yyyy}) | {src}";
                    p.BalanceRemark = text.Length > 1000 ? text[..1000] : text;
                }
            }
            p.After = p.Before - p.Supersede.Sum(e => e.Qty ?? 0) - (p.ExistingBalance?.Qty ?? 0) + (p.Balance ?? 0) + p.Add.Sum(r => r.Qty);
            return p;
        }

        /// <summary>
        /// Imports the workbook's Daily Log as verified progress entries (entered by "Schedule daily log"), item by item, reconciled
        /// cumulatively (see <see cref="PlanDailyLog"/>). Running it again with the same log changes nothing.
        /// </summary>
        public static async Task<(int Entries, List<string> Notes)> ApplyDailyLogAsync(PMCSSPDbContext db, List<DailyLogRow> log, string file, System.Security.Claims.ClaimsPrincipal principal)
        {
            var notes = new List<string>();
            int n = 0;
            if (log is null || log.Count == 0) return (0, notes);
            var (bySl, _) = await Load(db);
            static string Cut(string s) => s.Length > 1000 ? s[..1000] : s;
            foreach (var g in log.GroupBy(l => l.Sl).OrderBy(g => g.Key))
            {
                if (!bySl.TryGetValue(g.Key, out var w)) { notes.Add($"Sl {g.Key}: no item linked, {g.Count()} log rows not imported"); continue; }
                var p = PlanDailyLog(w, g.ToList());
                if (p.Blocked is not null) { notes.Add($"{w.Code} {w.Name}: log not imported, {p.Blocked}"); continue; }
                if (!p.Changes) continue;
                foreach (var r in p.Add)
                {
                    db.ProgressEntries.Add(new ProgressEntry
                    {
                        WorkItemId = w.Id, Date = r.Date, Qty = r.Qty, State = EntryState.Verified,
                        Remarks = Cut($"{LogSource} ({file}, row {r.Line}{(r.EnteredBy is null ? "" : ", entered by " + r.EnteredBy)}){(r.Remarks is null ? "" : ": " + r.Remarks)}"),
                        EnteredBy = LogSource, EnteredAt = DateTime.UtcNow, VerifiedBy = LogSource, VerifiedAt = DateTime.UtcNow,
                    });
                    n++;
                }
                foreach (var e in p.Supersede)
                {
                    var before = new { e.State, e.Qty, e.Date };
                    e.State = EntryState.Rejected;
                    e.RejectReason = Cut($"Superseded by the day-by-day quantities of the {LogSource} ({file}): {p.Add.Count} days, {p.LogTotal:0.###} {w.Unit} in all.");
                    Audit.Add(db, principal, "daily-log-supersede", "ProgressEntry", e.Id, before, new { e.State, e.RejectReason });
                }
                if (p.Balance is decimal b)
                {
                    if (p.ExistingBalance is ProgressEntry eb) { eb.Qty = b; eb.Remarks = p.BalanceRemark; eb.VerifiedAt = DateTime.UtcNow; }
                    else db.ProgressEntries.Add(new ProgressEntry
                    {
                        WorkItemId = w.Id, Date = p.BalanceDate, Qty = b, Remarks = p.BalanceRemark, IsOpeningBalance = p.BalanceIsOpening, State = EntryState.Verified,
                        EnteredBy = LogSource, EnteredAt = DateTime.UtcNow, VerifiedBy = LogSource, VerifiedAt = DateTime.UtcNow,
                    });
                }
                else if (p.ExistingBalance is ProgressEntry old)
                {
                    old.State = EntryState.Rejected;
                    old.RejectReason = "The daily log now shows all of the earlier records.";
                }
                Audit.Add(db, principal, "import-daily-log", "WorkItem", w.Id, new { Done = p.Before },
                    new { w.Code, Done = p.After, Added = p.Add.Count, AddedQty = p.Add.Sum(r => r.Qty), Superseded = p.Supersede.Count, p.Balance, Source = file });
                await db.SaveChangesAsync();
                notes.Add($"{w.Code} {w.Name}: " + Describe(w, p)["Daily log: ".Length..]);
            }
            return (n, notes);
        }

        public static string NormUnit(string u) => u?.Trim() switch
        {
            "mtr" or "Mtr" or "Rmt" => "m", "Sqmt" => "sqm", "Km" => "km", "Nos" or "nos" or "No" or "Acre" or "acre" or "Acres" or "acres" => "Acres", "Span" => "span", "Month" => "month", "" => null, var x => x,
        };

        /// <summary>Applies the changes. New rows are added under <paramref name="newParentId"/> when given.</summary>
        public static async Task<int> ApplyAsync(PMCSSPDbContext db, List<ScheduleRow> rows, int? newParentId, string user, System.Security.Claims.ClaimsPrincipal principal,
            List<DailyLogRow> log = null, string file = null)
        {
            var (bySl, all) = await Load(db);
            bool hasLog = log is { Count: > 0 };
            var today = MonitorSnapshot.IndiaToday();
            int changed = 0;
            foreach (var r in rows)
            {
                if (!bySl.TryGetValue(r.Sl, out var w))
                {
                    if (newParentId is null) continue;
                    var parent = await db.WorkItems.FindAsync(newParentId.Value);
                    var code = parent.Code + "." + (await db.WorkItems.CountAsync(x => x.ParentId == parent.Id) + 1);
                    var nw = new WorkItem { ParentId = parent.Id, Code = code, Name = r.Activity, Kind = WorkItemKind.Quantity, Unit = NormUnit(r.Unit), TotalQty = r.Total, PlannedStart = r.From, PlannedFinish = r.To, ExcelSl = r.Sl, SortOrder = 10000 + r.Sl };
                    db.WorkItems.Add(nw);
                    await db.SaveChangesAsync();
                    Audit.Add(db, principal, "import-add", "WorkItem", nw.Id, null, new { nw.Code, nw.Name, nw.Unit, nw.TotalQty, nw.PlannedStart, nw.PlannedFinish });
                    changed++;
                    continue;
                }
                var before = new { w.PlannedStart, w.PlannedFinish, w.TotalQty };
                bool upd = false;
                bool group = Span(w, all) is not null;   // takes its dates from its sub-items
                if (!group && r.From.HasValue && r.From != w.PlannedStart) { w.PlannedStart = r.From; upd = true; }
                if (!group && r.To.HasValue && r.To != w.PlannedFinish) { w.PlannedFinish = r.To; upd = true; }
                if (!group && w.Kind == WorkItemKind.Quantity && r.Total.HasValue && w.TotalQty.HasValue && r.Total != w.TotalQty && w.Unit == NormUnit(r.Unit)) { w.TotalQty = r.Total; upd = true; }
                if (upd) { w.UpdatedAt = DateTime.UtcNow; Audit.Add(db, principal, "import-update", "WorkItem", w.Id, before, new { w.PlannedStart, w.PlannedFinish, w.TotalQty }); changed++; }

                if (!hasLog && w.Kind == WorkItemKind.Quantity && r.ProgressQty.HasValue && w.TotalQty.HasValue && r.ProgressQty < w.TotalQty)
                {
                    var done = w.Entries.Where(e => e.State != EntryState.Rejected).Sum(e => e.Qty ?? 0);
                    if (r.ProgressQty > done)
                    {
                        db.ProgressEntries.Add(new ProgressEntry { WorkItemId = w.Id, Date = today, Qty = r.ProgressQty - done, Remarks = "From uploaded work plan", EnteredBy = user, State = EntryState.Draft });
                        changed++;
                    }
                }
                if (w.Kind == WorkItemKind.Status && "Completed".Equals(r.ProgressText, StringComparison.OrdinalIgnoreCase)
                    && !w.Entries.Any(e => e.State != EntryState.Rejected && e.StatusStep == 4))
                {
                    db.ProgressEntries.Add(new ProgressEntry { WorkItemId = w.Id, Date = today, StatusStep = 4, Remarks = "From uploaded work plan", EnteredBy = user, State = EntryState.Draft });
                    changed++;
                }
            }
            await db.SaveChangesAsync();
            if (hasLog) changed += (await ApplyDailyLogAsync(db, log, file ?? "uploaded work plan", principal)).Entries;
            return changed;
        }
    }
}

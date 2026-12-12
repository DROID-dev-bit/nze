using System.Globalization;
using System.Security.Claims;
using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>One week of an action plan row: target and achieved quantity (null = blank cell).</summary>
    public sealed record ActionPlanWeek(DateOnly From, DateOnly To, string Label, decimal? Target, decimal? Achieved);

    public sealed record ActionPlanRow(int Sl, string Activity, string Unit, decimal? Total, List<ActionPlanWeek> Weeks);

    /// <summary>
    /// Reads the contractor's monthly action plan (same layout as "Action Plan 4-12-2026.xlsx": Sl, Activity, Unit, Total,
    /// a month heading row with W1..W4 under each month, and for each activity a "Target", "Achieved" and "Performance" row).
    /// Weeks are W1 = days 1-7, W2 = 8-14, W3 = 15-21, W4 = 22 to the end of the month.
    /// Targets become the item's plan targets (its planned progress then follows them); achieved quantities become verified
    /// progress entries dated the last day of their week.
    /// </summary>
    public static class ActionPlanImporter
    {
        /// <summary>Action plan activity (letters only, lower case) -> work item code.</summary>
        static readonly Dictionary<string, string> Codes = new()
        {
            ["pile"] = "8.1.1.1", ["pilecap"] = "8.1.2", ["pier"] = "8.2.1", ["piercap"] = "8.2.2", ["pedestal"] = "8.2.3", ["bearing"] = "8.2.4",
            ["castingofigirder"] = "8.4.1", ["trasportationanderrectionofigirder"] = "8.4.2", ["transportationanderectionofigirder"] = "8.4.2",
            ["deckslab"] = "8.4.3", ["crashbarior"] = "8.4.4", ["crashbarrier"] = "8.4.4", ["expansionjoint"] = "8.4.5",
            ["repannelcastinganderection"] = "8.5.1", ["repanelcastinganderection"] = "8.5.1", ["frictionslab"] = "8.5.2", ["frictionslabcastinganderection"] = "8.5.2",
            ["approachramp"] = "8.5.3", ["pedestrainunderpass"] = "8.3.1", ["pedestrianunderpass"] = "8.3.1", ["wearingcoat"] = "8.4.6",
            ["streetlightwork"] = "8.7.1", ["compoundwall"] = "8.7.2", ["sliproadserviceroad"] = "8.6.1", ["stpof100kldcapacity"] = "8.7.3",
            ["electricalcontrolroom"] = "8.7.4", ["railwaygodown"] = "8.7.5", ["restorationandimprovementofroadandalliedworks"] = "8.6.2",
            ["lanemarkingandpainting"] = "8.6.3",
        };

        public static string Key(string s) => new((s ?? "").ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray());
        public static string CodeFor(string activity) => Codes.GetValueOrDefault(Key(activity));

        public static List<ActionPlanRow> Read(Stream xlsx)
        {
            using var wb = new XLWorkbook(xlsx);
            var ws = wb.Worksheet(1);
            int lastRow = ws.LastRowUsed()?.RowNumber() ?? 0, lastCol = ws.LastColumnUsed()?.ColumnNumber() ?? 0;

            // the month heading row: dates in the week columns, with W1..W4 in the row below
            // a month heading may come through as a date or as the plain serial number (custom "mmm-yy" format)
            DateTime? MonthOf(IXLCell c) => c.DataType == XLDataType.DateTime ? c.GetDateTime()
                : c.DataType == XLDataType.Number && c.GetDouble() is > 30000 and < 80000 ? DateTime.FromOADate(c.GetDouble()) : null;
            int head = 0;
            for (int r = 1; r <= Math.Min(lastRow, 15) && head == 0; r++)
                for (int c = 5; c <= lastCol; c++)
                    if (MonthOf(ws.Cell(r, c)) is not null && ws.Cell(r + 1, c).GetString().Trim().Equals("W1", StringComparison.OrdinalIgnoreCase)) { head = r; break; }
            if (head == 0) return new();

            var cols = new List<(int Col, DateOnly From, DateOnly To, string Label)>();
            DateTime? month = null;
            for (int c = 5; c <= lastCol; c++)
            {
                if (MonthOf(ws.Cell(head, c)) is DateTime mo) month = mo;
                var w = ws.Cell(head + 1, c).GetString().Trim().ToUpperInvariant();
                if (month is null || w.Length != 2 || w[0] != 'W' || !int.TryParse(w[1..], out var k) || k < 1 || k > 4) continue;
                var m1 = new DateOnly(month.Value.Year, month.Value.Month, 1);
                var from = m1.AddDays((k - 1) * 7);
                var to = k == 4 ? m1.AddMonths(1).AddDays(-1) : from.AddDays(6);
                cols.Add((c, from, to, $"{w} of {m1.ToString("MMM yyyy", CultureInfo.InvariantCulture)}"));
            }

            decimal? Dec(IXLCell c) => c.DataType == XLDataType.Number ? (decimal)c.GetDouble() : null;
            var rows = new List<ActionPlanRow>();
            for (int r = head + 2; r <= lastRow; r++)
            {
                var sl = ws.Cell(r, 1);
                if (sl.DataType != XLDataType.Number || ws.Cell(r, 2).IsEmpty()) continue;
                int tr = 0, ar = 0;
                for (int k = r + 1; k <= Math.Min(lastRow, r + 4); k++)
                {
                    var lab = ws.Cell(k, 2).GetString().Trim();
                    if (ws.Cell(k, 1).DataType == XLDataType.Number) break;
                    if (lab.Equals("Target", StringComparison.OrdinalIgnoreCase)) tr = k;
                    else if (lab.Equals("Achieved", StringComparison.OrdinalIgnoreCase)) ar = k;
                }
                var weeks = cols.Select(x => new ActionPlanWeek(x.From, x.To, x.Label, tr > 0 ? Dec(ws.Cell(tr, x.Col)) : null, ar > 0 ? Dec(ws.Cell(ar, x.Col)) : null))
                    .Where(w => w.Target.HasValue || w.Achieved.HasValue).ToList();
                rows.Add(new ActionPlanRow((int)sl.GetDouble(), ws.Cell(r, 2).GetString().Trim(), ws.Cell(r, 3).GetString().Trim(), Dec(ws.Cell(r, 4)), weeks));
            }
            return rows;
        }

        /// <summary>
        /// Writes the plan into the database. Targets of an item are replaced by the plan's; achieved weeks are added once
        /// (an entry already recorded for the same item, day and week is kept). When the weekly achieved quantities account for at
        /// least the progress carried over from the old site's master data or an earlier schedule sheet, those lump entries are set
        /// aside (rejected, with the reason) so the work is not counted twice. Entries typed in by users are never touched.
        /// </summary>
        public static async Task<(int Targets, int Entries, int Superseded, List<string> Notes)> ApplyAsync(
            PMCSSPDbContext db, List<ActionPlanRow> rows, string source, DateOnly planDate, ClaimsPrincipal principal)
        {
            int nt = 0, ne = 0, ns = 0;
            var notes = new List<string>();
            var items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
            var byCode = items.GroupBy(w => w.Code).ToDictionary(g => g.Key, g => g.First());
            foreach (var row in rows)
            {
                var code = CodeFor(row.Activity);
                if (code is null || !byCode.TryGetValue(code, out var w)) { if (row.Weeks.Count > 0) notes.Add($"'{row.Activity}': no matching work item"); continue; }
                if (row.Weeks.Count == 0) continue;
                if (w.Kind != WorkItemKind.Quantity) { notes.Add($"{code} is not measured by quantity; '{row.Activity}' skipped"); continue; }

                // targets: replace this plan's earlier targets of the item
                var old = await db.PlanTargets.Where(t => t.WorkItemId == w.Id).ToListAsync();
                db.PlanTargets.RemoveRange(old);
                foreach (var wk in row.Weeks.Where(x => x.Target is > 0))
                {
                    db.PlanTargets.Add(new PlanTarget { WorkItemId = w.Id, From = wk.From, To = wk.To, Qty = wk.Target!.Value, Source = $"{source}, {wk.Label}" });
                    nt++;
                }
                var tsum = row.Weeks.Sum(x => x.Target ?? 0);
                if (w.TotalQty is decimal tq && tsum > 0 && tsum != tq) notes.Add($"{code} {w.Name}: weekly targets add up to {tsum:0.###}, total quantity is {tq:0.###}");

                // achieved weeks (only weeks that have ended by the plan date)
                var entries = await db.ProgressEntries.Where(e => e.WorkItemId == w.Id).ToListAsync();
                decimal added = 0;
                foreach (var wk in row.Weeks.Where(x => x.Achieved is > 0 && x.To <= planDate))
                {
                    var remark = $"Achieved in {wk.Label} ({source})";
                    added += wk.Achieved!.Value;
                    if (entries.Any(e => e.Date == wk.To && e.Remarks == remark)) continue;
                    var e = new ProgressEntry
                    {
                        WorkItemId = w.Id, Date = wk.To, Qty = wk.Achieved, Remarks = remark, State = EntryState.Verified,
                        EnteredBy = source, VerifiedBy = source, VerifiedAt = DateTime.UtcNow,
                    };
                    db.ProgressEntries.Add(e); entries.Add(e); ne++;
                }
                var weeklyTotal = entries.Where(e => e.State == EntryState.Verified && e.Remarks != null && e.Remarks.EndsWith($"({source})")).Sum(e => e.Qty ?? 0);
                // lump entries made by the system from the old site's master data or a schedule sheet
                var lumps = entries.Where(e => e.State == EntryState.Verified && e.Id != 0
                    && (e.IsOpeningBalance || (e.Remarks ?? "").StartsWith("Progress row of schedule", StringComparison.OrdinalIgnoreCase))
                    && e.Date <= planDate).ToList();
                var lumpTotal = lumps.Sum(e => e.Qty ?? 0);
                if (lumps.Count > 0 && weeklyTotal > 0)
                {
                    if (weeklyTotal >= lumpTotal)
                    {
                        foreach (var l in lumps)
                        {
                            l.State = EntryState.Rejected;
                            l.RejectReason = $"Superseded by the week-by-week achieved quantities of {source} ({weeklyTotal:0.###} in all; this entry carried {l.Qty:0.###}).";
                            ns++;
                        }
                        notes.Add($"{code} {w.Name}: {lumpTotal:0.###} from earlier sheets replaced by {weeklyTotal:0.###} week by week");
                    }
                    else notes.Add($"{code} {w.Name}: weekly achieved {weeklyTotal:0.###} is less than the {lumpTotal:0.###} already recorded; earlier entries kept");
                }
                Audit.Add(db, principal, "import-action-plan", "WorkItem", w.Id, null,
                    new { code, row.Activity, Targets = row.Weeks.Count(x => x.Target is > 0), TargetQty = tsum, AchievedQty = added });
            }
            await db.SaveChangesAsync();
            return (nt, ne, ns, notes);
        }
    }
}

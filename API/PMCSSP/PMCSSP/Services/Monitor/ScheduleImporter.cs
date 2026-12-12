using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    public sealed record ScheduleRow(int Sl, string Activity, string Unit, decimal? Total, DateOnly? From, DateOnly? To, decimal? ProgressQty, string ProgressText);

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
        public static List<ScheduleRow> Read(Stream xlsx)
        {
            using var wb = new XLWorkbook(xlsx);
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

        public static async Task<List<ImportChange>> CompareAsync(PMCSSPDbContext db, List<ScheduleRow> rows)
        {
            var items = await db.WorkItems.Where(w => !w.IsDeleted && w.ExcelSl != null).Include(w => w.Entries).ToListAsync();
            var bySl = items.GroupBy(w => w.ExcelSl!.Value).ToDictionary(g => g.Key, g => g.First());
            var list = new List<ImportChange>();
            foreach (var r in rows)
            {
                var c = new ImportChange { Sl = r.Sl, Activity = r.Activity };
                if (!bySl.TryGetValue(r.Sl, out var w)) { c.Type = "new"; c.Changes.Add("Not in the system yet: choose a phase to add it to."); list.Add(c); continue; }
                c.WorkItemId = w.Id; c.Code = w.Code;
                if (r.From.HasValue && r.From != w.PlannedStart) c.Changes.Add($"Planned start {w.PlannedStart:dd-MM-yyyy} → {r.From:dd-MM-yyyy}");
                if (r.To.HasValue && r.To != w.PlannedFinish) c.Changes.Add($"Planned finish {w.PlannedFinish:dd-MM-yyyy} → {r.To:dd-MM-yyyy}");
                if (w.Kind == WorkItemKind.Quantity && r.Total.HasValue && w.TotalQty.HasValue && r.Total != w.TotalQty && w.Unit == NormUnit(r.Unit))
                    c.Changes.Add($"Total quantity {w.TotalQty:0.###} → {r.Total:0.###}");
                bool progressChange = false;
                if (w.Kind == WorkItemKind.Quantity && r.ProgressQty.HasValue && w.TotalQty.HasValue && r.ProgressQty < w.TotalQty)
                {
                    var done = w.Entries.Where(e => e.State != EntryState.Rejected).Sum(e => e.Qty ?? 0);
                    if (r.ProgressQty > done) { c.Changes.Add($"Progress {done:0.###} → {r.ProgressQty:0.###} (draft entry of +{r.ProgressQty - done:0.###}, needs verification)"); progressChange = true; }
                }
                if (w.Kind == WorkItemKind.Status && "Completed".Equals(r.ProgressText, StringComparison.OrdinalIgnoreCase)
                    && !w.Entries.Any(e => e.State != EntryState.Rejected && e.StatusStep == 4))
                { c.Changes.Add("Status → Completed (draft entry, needs verification)"); progressChange = true; }
                c.Type = c.Changes.Count == 0 ? "unchanged" : progressChange && c.Changes.Count == 1 ? "progress" : "update";
                list.Add(c);
            }
            return list;
        }

        public static string NormUnit(string u) => u?.Trim() switch
        {
            "mtr" or "Mtr" or "Rmt" => "m", "Sqmt" => "sqm", "Km" => "km", "Acre" => "acre", "Span" => "span", "Month" => "month", "" => null, var x => x,
        };

        /// <summary>Applies the changes. New rows are added under <paramref name="newParentId"/> when given.</summary>
        public static async Task<int> ApplyAsync(PMCSSPDbContext db, List<ScheduleRow> rows, int? newParentId, string user, System.Security.Claims.ClaimsPrincipal principal)
        {
            var items = await db.WorkItems.Where(w => !w.IsDeleted && w.ExcelSl != null).Include(w => w.Entries).ToListAsync();
            var bySl = items.GroupBy(w => w.ExcelSl!.Value).ToDictionary(g => g.Key, g => g.First());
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
                if (r.From.HasValue && r.From != w.PlannedStart) { w.PlannedStart = r.From; upd = true; }
                if (r.To.HasValue && r.To != w.PlannedFinish) { w.PlannedFinish = r.To; upd = true; }
                if (w.Kind == WorkItemKind.Quantity && r.Total.HasValue && w.TotalQty.HasValue && r.Total != w.TotalQty && w.Unit == NormUnit(r.Unit)) { w.TotalQty = r.Total; upd = true; }
                if (upd) { w.UpdatedAt = DateTime.UtcNow; Audit.Add(db, principal, "import-update", "WorkItem", w.Id, before, new { w.PlannedStart, w.PlannedFinish, w.TotalQty }); changed++; }

                if (w.Kind == WorkItemKind.Quantity && r.ProgressQty.HasValue && w.TotalQty.HasValue && r.ProgressQty < w.TotalQty)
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
            return changed;
        }
    }
}

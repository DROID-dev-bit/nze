using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Tests;

public class ScheduleImporterTests
{
    static DateOnly D(int y, int m, int d) => new(y, m, d);
    static readonly string Book = Path.Combine(AppContext.BaseDirectory, "Seed", "Rotary_Project_Schedule_R0_Quantity_Formulas_Fixed.xlsx");

    static (List<ScheduleRow> Rows, List<DailyLogRow> Log) ReadBook() { using var st = File.OpenRead(Book); return ScheduleImporter.ReadAll(st); }

    static ProgressEntry E(DateOnly d, decimal q, string by, bool opening = false, string remarks = null) =>
        new() { Date = d, Qty = q, EnteredBy = by, IsOpeningBalance = opening, Remarks = remarks, State = EntryState.Verified };

    [Fact]
    public void R0_workbook_reads_62_rows_and_the_daily_log_with_exact_totals()
    {
        var (rows, log) = ReadBook();
        Assert.Equal(62, rows.Count);
        Assert.Equal(492m, rows.Single(r => r.Sl == 34).Total);            // Total QTY is a formula on the Activity Master
        Assert.Equal(D(2027, 8, 30), rows.Single(r => r.Sl == 34).To);
        Assert.Equal(143, log.Count);
        Assert.Equal(6m, log.Where(l => l.Sl == 2).Sum(l => l.Qty));       // 23 days of 6/23 km
        Assert.Equal(86.25m, log.Where(l => l.Sl == 3).Sum(l => l.Qty));
        Assert.Equal(5.6m, log.Where(l => l.Sl == 4).Sum(l => l.Qty));
        Assert.Equal(23m, log.Where(l => l.Sl == 34).Sum(l => l.Qty));
    }

    [Fact]
    public void Daily_log_replaces_weekly_figures_and_keeps_the_rest_as_a_balance_without_double_counting()
    {
        var (_, log) = ReadBook();
        var pile = new WorkItem { Code = "8.1.1.1", Kind = WorkItemKind.Quantity, Unit = "Acres", TotalQty = 492 };
        var ap = "Action Plan 04-12-2026";
        pile.Entries.AddRange([E(D(2026, 11, 7), 6, ap), E(D(2026, 11, 14), 6, ap), E(D(2026, 11, 21), 6, ap), E(D(2026, 11, 30), 6, ap), E(D(2026, 12, 11), 3, DprSync.Source)]);
        var p = ScheduleImporter.PlanDailyLog(pile, log.Where(l => l.Sl == 34).ToList());
        Assert.Null(p.Blocked);
        Assert.Equal(23, p.Add.Count);
        Assert.Equal(4, p.Supersede.Count);
        Assert.Equal(1m, p.Balance);
        Assert.Equal(27m, p.Before);
        Assert.Equal(27m, p.After);
    }

    [Fact]
    public void Opening_balance_larger_than_the_log_is_kept_and_a_second_run_changes_nothing()
    {
        var (_, log) = ReadBook();
        var gti = new WorkItem { Code = "1.3", Kind = WorkItemKind.Quantity, Unit = "Acres", TotalQty = 129 };
        gti.Entries.Add(E(D(2026, 11, 29), 121, "BSMILE", true, "Falling in Railway Land"));
        var rows = log.Where(l => l.Sl == 3).ToList();
        var p = ScheduleImporter.PlanDailyLog(gti, rows);
        Assert.Equal(34.75m, p.Balance);
        Assert.True(p.BalanceIsOpening);
        Assert.Equal(121m, p.After);

        // as applied: the lump superseded, the log rows and the balance added
        gti.Entries[0].State = EntryState.Rejected;
        gti.Entries.AddRange(rows.Select(r => E(r.Date, r.Qty, ScheduleImporter.LogSource)));
        gti.Entries.Add(E(p.BalanceDate, p.Balance!.Value, ScheduleImporter.LogSource, true, p.BalanceRemark));
        var again = ScheduleImporter.PlanDailyLog(gti, rows);
        Assert.False(again.Changes);
        Assert.Equal(121m, again.After);
    }

    [Fact]
    public void Log_equal_to_the_opening_balance_replaces_it()
    {
        var (_, log) = ReadBook();
        var topo = new WorkItem { Code = "1.2", Kind = WorkItemKind.Quantity, Unit = "km", TotalQty = 6 };
        topo.Entries.Add(E(D(2026, 11, 29), 6, "BSMILE", true));
        var p = ScheduleImporter.PlanDailyLog(topo, log.Where(l => l.Sl == 2).ToList());
        Assert.Null(p.Balance);
        Assert.Single(p.Supersede);
        Assert.Equal(6m, p.After);
    }
}

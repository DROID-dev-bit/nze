using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Tests;

public class ProgressCalculatorTests
{
    static DateOnly D(int y, int m, int d) => new(y, m, d);
    static readonly RagThresholds Th = new();

    static CalcNode Qty(int id, double total, DateOnly s, DateOnly f, double? weight = null, params (DateOnly d, double q, bool opening)[] e) => new()
    {
        Id = id, Code = id.ToString(), Name = "item " + id, Kind = WorkItemKind.Quantity, Total = total, Start = s, Finish = f, Weight = weight,
        Entries = e.Select(x => new CalcEntry(x.d, x.q, null, x.opening)).ToList(),
    };

    static CalcNode Group(int id, double? weight, params CalcNode[] children) => new()
    {
        Id = id, Code = id.ToString(), Name = "group " + id, Kind = WorkItemKind.Group, Weight = weight, Children = children.ToList(),
    };

    [Fact]
    public void Piles_22_of_492_is_4_47_percent()
    {
        var pile = Qty(1, 492, D(2026, 11, 1), D(2027, 8, 30), null, (D(2026, 11, 29), 22, true));
        Assert.Equal(0.0447, ProgressCalculator.Physical(pile, D(2026, 12, 6)), 4);
        Assert.Equal(0, ProgressCalculator.Physical(pile, D(2026, 11, 28)));   // nothing before the entry date
    }

    [Fact]
    public void Physical_progress_is_capped_at_100_percent()
    {
        var x = Qty(1, 10, D(2026, 1, 1), D(2026, 1, 10), null, (D(2026, 1, 5), 12, false));
        Assert.Equal(1, ProgressCalculator.Physical(x, D(2026, 1, 6)));
    }

    [Fact]
    public void Planned_progress_is_straight_line_between_dates()
    {
        var s = D(2027, 1, 1); var f = D(2027, 1, 31);
        Assert.Equal(0, ProgressCalculator.Planned(s, f, D(2026, 12, 31)));
        Assert.Equal(0.5, ProgressCalculator.Planned(s, f, D(2027, 1, 16)), 6);  // mid-point
        Assert.Equal(1, ProgressCalculator.Planned(s, f, D(2027, 2, 1)));
        Assert.Equal(0, ProgressCalculator.Planned(null, f, D(2027, 1, 16)));
    }

    [Fact]
    public void Status_steps_map_to_quarters()
    {
        var n = new CalcNode { Id = 1, Kind = WorkItemKind.Status, Entries = { new CalcEntry(D(2026, 1, 1), null, 2), new CalcEntry(D(2026, 1, 9), null, 4) } };
        Assert.Equal(0.5, ProgressCalculator.Physical(n, D(2026, 1, 5)));
        Assert.Equal(1, ProgressCalculator.Physical(n, D(2026, 1, 9)));
    }

    [Fact]
    public void Two_level_weighted_rollup()
    {
        // A (weight 3): a1 100% done, a2 0% → A = 50%.  B (weight 1): 40% → project = 0.75·0.5 + 0.25·0.4 = 0.475
        var s = D(2026, 1, 1); var f = D(2026, 12, 31); var t = D(2026, 6, 1);
        var a = Group(1, 3, Qty(11, 10, s, f, null, (s, 10, false)), Qty(12, 10, s, f));
        var b = Group(2, 1, Qty(21, 100, s, f, null, (s, 40, false)));
        var roots = new List<CalcNode> { a, b };
        ProgressCalculator.Prepare(roots);
        Assert.Equal(0.75, a.Share, 6);
        Assert.Equal(0.5, ProgressCalculator.Ev(a, t), 6);
        Assert.Equal(0.475, ProgressCalculator.Ev(roots, t), 6);
    }

    [Fact]
    public void Unweighted_siblings_share_equally_and_summary_phases_get_nothing()
    {
        var s = D(2026, 1, 1); var f = D(2026, 2, 1);
        var kids = new List<CalcNode> { Qty(1, 1, s, f), Qty(2, 1, s, f), Qty(3, 1, s, f), new() { Id = 4, Kind = WorkItemKind.Summary } };
        ProgressCalculator.Prepare(kids);
        Assert.All(kids.Take(3), k => Assert.Equal(1 / 3.0, k.Share, 9));
        Assert.Equal(0, kids[3].Share);
    }

    [Fact]
    public void Weights_renormalise_after_a_sub_item_is_removed()
    {
        var s = D(2026, 1, 1); var f = D(2026, 2, 1);
        var kids = new List<CalcNode> { Qty(1, 1, s, f, 50), Qty(2, 1, s, f, 30), Qty(3, 1, s, f, 20) };
        ProgressCalculator.Prepare(kids);
        Assert.Equal(0.5, kids[0].Share, 9);
        kids.RemoveAt(0);                       // item 1 deleted
        ProgressCalculator.Prepare(kids);
        Assert.Equal(0.6, kids[0].Share, 9);
        Assert.Equal(0.4, kids[1].Share, 9);
    }

    [Fact]
    public void Group_dates_span_children_and_undated_items_inherit()
    {
        var undated = new CalcNode { Id = 3, Kind = WorkItemKind.Quantity, Total = 1 };
        var g = Group(1, null, Qty(2, 1, D(2026, 3, 1), D(2026, 4, 30)), undated, Qty(4, 1, D(2026, 2, 1), D(2026, 3, 31)));
        ProgressCalculator.Prepare(new[] { g });
        Assert.Equal(D(2026, 2, 1), g.Start);
        Assert.Equal(D(2026, 4, 30), g.Finish);
        Assert.Equal(D(2026, 2, 1), undated.Start);
    }

    [Fact]
    public void Earned_schedule_on_a_straight_plan()
    {
        // plan 0 → 100% over 100 days; at day 60 only 30% done → ES = day 30, behind by 30 days, SPI(t) = 0.5
        var s = D(2026, 1, 1); var f = s.AddDays(100); var t = s.AddDays(60);
        var x = Qty(1, 100, s, f, null, (s.AddDays(10), 30, false));
        var m = ProgressCalculator.Metrics(x, t, Th);
        Assert.Equal(0.3, m.Ev, 6);
        Assert.Equal(0.6, m.Pv, 6);
        Assert.Equal(0.5, m.Spi!.Value, 6);
        Assert.Equal(s.AddDays(30), m.EarnedScheduleDate);
        Assert.Equal(30, m.DelayDays);
        Assert.Equal(0.5, m.SpiT!.Value, 6);
        Assert.Equal(s.AddDays(200), m.ForecastFinish);   // 100 planned days / 0.5
        Assert.Equal(Rag.Red, m.Rag);
    }

    [Fact]
    public void Earned_schedule_ignores_a_flat_gap_in_the_plan()
    {
        // 10% planning done in Aug, 90% dismantling planned from next March: in December the item is on plan, not behind.
        var plan = Qty(1, 1, D(2026, 8, 18), D(2026, 8, 26), 10, (D(2026, 8, 26), 1, false));
        var work = Qty(2, 6545, D(2027, 3, 27), D(2027, 4, 26), 90);
        var g = Group(7, null, plan, work);
        ProgressCalculator.Prepare(new[] { g });
        var m = ProgressCalculator.Metrics(g, D(2026, 12, 6), Th);
        Assert.Equal(0.1, m.Ev, 6);
        Assert.Equal(0.1, m.Pv, 6);
        Assert.Equal(0, m.DelayDays);
        Assert.Equal(Rag.Green, m.Rag);
    }

    [Fact]
    public void Ahead_of_plan_gives_negative_delay()
    {
        var s = D(2026, 1, 1); var f = s.AddDays(100);
        var x = Qty(1, 100, s, f, null, (s.AddDays(5), 50, false));
        var m = ProgressCalculator.Metrics(x, s.AddDays(20), Th);
        Assert.Equal(-30, m.DelayDays);   // 50% was planned for day 50
        Assert.Equal(Rag.Green, m.Rag);
    }

    [Fact]
    public void Overdue_item_is_red_with_days_overdue()
    {
        var x = Qty(1, 135, D(2026, 11, 1), D(2026, 11, 30), null, (D(2026, 11, 29), 17, true));
        var m = ProgressCalculator.Metrics(x, D(2026, 12, 6), Th);
        Assert.True(m.Overdue);
        Assert.Equal(6, m.OverdueDays);
        Assert.Equal(Rag.Red, m.Rag);
    }

    [Theory]
    [InlineData(0.96, Rag.Green)]
    [InlineData(0.90, Rag.Amber)]
    [InlineData(0.80, Rag.Red)]
    public void Rag_bands_follow_spi(double ratio, Rag expected)
    {
        var s = D(2026, 1, 1); var f = s.AddDays(100); var t = s.AddDays(50);
        var x = Qty(1, 1000, s, f, null, (s.AddDays(1), 500 * ratio, false));
        Assert.Equal(expected, ProgressCalculator.Metrics(x, t, Th).Rag);
    }

    [Fact]
    public void Not_yet_due_item_is_not_rated()
    {
        var x = Qty(1, 10, D(2027, 1, 1), D(2027, 2, 1));
        Assert.Equal(Rag.NotDue, ProgressCalculator.Metrics(x, D(2026, 12, 6), Th).Rag);
    }

    [Fact]
    public void Rates_fall_back_to_average_since_start_when_few_daily_records()
    {
        // 22 piles as opening balance + 1 pile entered later: one record is too few for a 30-day pace
        var pile = Qty(1, 492, D(2026, 11, 1), D(2027, 8, 30), null, (D(2026, 11, 29), 22, true), (D(2026, 12, 4), 1, false));
        var r = ProgressCalculator.Rates(pile, D(2026, 12, 6));
        Assert.Equal(23, r.Done);
        Assert.Equal(469, r.Remaining);
        Assert.Equal("average since the planned start", r.RateBasis);
        Assert.Equal(23.0 / 35, r.RateUsed!.Value, 6);
        Assert.Equal(469.0 / 267, r.RequiredPerDay!.Value, 6);
        Assert.True(r.ForecastSlipDays > 0);
    }

    [Fact]
    public void Rates_use_last_30_days_with_daily_records()
    {
        var t = D(2027, 1, 31);
        var entries = Enumerable.Range(0, 10).Select(i => (t.AddDays(-i * 2), 3.0, false)).ToArray();
        var x = Qty(1, 1000, D(2027, 1, 1), D(2027, 12, 31), null, entries);
        var r = ProgressCalculator.Rates(x, t);
        Assert.Equal("average of the last 30 days", r.RateBasis);
        Assert.Equal(1.0, r.RateUsed!.Value, 6);   // 30 done in 30 days
        Assert.Equal(t.AddDays(970), r.ForecastFinish);
    }

    [Fact]
    public void Completed_item_reports_actual_finish_and_delay()
    {
        var s = D(2026, 1, 1); var f = D(2026, 1, 31);
        var x = Qty(1, 10, s, f, null, (D(2026, 1, 10), 5, false), (D(2026, 2, 5), 5, false));
        var m = ProgressCalculator.Metrics(x, D(2026, 3, 1), Th);
        Assert.Equal(Rag.Complete, m.Rag);
        Assert.Equal(D(2026, 2, 5), m.ForecastFinish);
        Assert.Equal(5, m.DelayDays);
    }
}

public class AbstractWriterTests
{
    [Theory]
    [InlineData(0.9995, "99.9%")]    // unfinished work never reads as 100%
    [InlineData(0.99958, "99.9%")]
    [InlineData(0.9958, "99.6%")]
    [InlineData(1.0, "100%")]
    [InlineData(0.0004, "0.04%")]    // started work never reads as 0%
    [InlineData(0.0, "0%")]
    [InlineData(0.15125, "15.1%")]
    public void Pct_rounding_keeps_the_meaning(double f, string expected) => Assert.Equal(expected, AbstractWriter.Pct(f));
}

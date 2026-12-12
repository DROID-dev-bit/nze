using PMCSSP.Services.Monitor;

namespace PMCSSP.Tests;

/// <summary>The Today / This week / This month / This year windows (MonitorService.PeriodBounds).</summary>
public class PeriodBoundsTests
{
    static DateOnly D(int y, int m, int d) => new(y, m, d);

    [Theory]
    // week = the action plan's week of the month: W1 1-7, W2 8-14, W3 15-21, W4 22 to the month end
    [InlineData(2026, 12, 13, 2026, 12, 8, 2026, 12, 14)]    // Sunday 13 Dec 2026 (as-of date) is in W2
    [InlineData(2026, 12, 11, 2026, 12, 8, 2026, 12, 14)]    // DPR date
    [InlineData(2026, 12, 7, 2026, 12, 1, 2026, 12, 7)]      // a Monday at the end of W1 stays in W1
    [InlineData(2026, 12, 8, 2026, 12, 8, 2026, 12, 14)]
    [InlineData(2026, 11, 27, 2026, 11, 22, 2026, 11, 30)]   // W4 runs to the month end (9 days in November)
    [InlineData(2026, 11, 30, 2026, 11, 22, 2026, 11, 30)]   // 30 Nov → W4 of November ...
    [InlineData(2026, 12, 1, 2026, 12, 1, 2026, 12, 7)]      // ... 1 Dec → W1 of December: never across a month end
    [InlineData(2026, 12, 31, 2026, 12, 22, 2026, 12, 31)]   // 31 Dec → W4 (10 days) ...
    [InlineData(2027, 1, 1, 2027, 1, 1, 2027, 1, 7)]         // ... 1 Jan → W1 of January: never across a year end
    [InlineData(2028, 2, 29, 2028, 2, 22, 2028, 2, 29)]      // leap February
    [InlineData(2027, 2, 22, 2027, 2, 22, 2027, 2, 28)]
    [InlineData(2027, 2, 21, 2027, 2, 15, 2027, 2, 21)]
    public void Week_is_the_plan_week_of_the_month(int y, int m, int d, int fy, int fm, int fd, int ty, int tm, int td)
    {
        var (f, t) = MonitorService.PeriodBounds("week", D(y, m, d));
        Assert.Equal(D(fy, fm, fd), f);
        Assert.Equal(D(ty, tm, td), t);
    }

    [Fact]
    public void Weeks_of_a_month_cover_it_exactly_once()
    {
        foreach (var (y, m) in new[] { (2026, 11), (2026, 12), (2027, 2), (2028, 2), (2027, 3), (2027, 4) })
        {
            var seen = new List<DateOnly>();
            for (var d = D(y, m, 1); d.Month == m; d = d.AddDays(1))
            {
                var (f, t) = MonitorService.PeriodBounds("week", d);
                Assert.True(f <= d && d <= t);
                Assert.Equal(m, f.Month); Assert.Equal(m, t.Month);
                if (!seen.Contains(f)) seen.Add(f);
            }
            Assert.Equal(4, seen.Count);
        }
    }

    [Theory]
    [InlineData(2026, 11, 30, 2026, 11, 1, 2026, 11, 30)]
    [InlineData(2026, 12, 1, 2026, 12, 1, 2026, 12, 31)]
    [InlineData(2026, 12, 31, 2026, 12, 1, 2026, 12, 31)]
    [InlineData(2028, 2, 10, 2028, 2, 1, 2028, 2, 29)]
    public void Month_is_the_calendar_month(int y, int m, int d, int fy, int fm, int fd, int ty, int tm, int td)
    {
        Assert.Equal((D(fy, fm, fd), D(ty, tm, td)), MonitorService.PeriodBounds("month", D(y, m, d)));
    }

    [Theory]
    [InlineData(2026, 12, 31)]
    [InlineData(2026, 3, 31)]   // the calendar year, not the financial year: 31 Mar and 1 Apr are in the same year
    [InlineData(2026, 4, 1)]
    public void Year_is_the_calendar_year(int y, int m, int d)
    {
        Assert.Equal((D(y, 1, 1), D(y, 12, 31)), MonitorService.PeriodBounds("year", D(y, m, d)));
        Assert.Equal((D(2027, 1, 1), D(2027, 12, 31)), MonitorService.PeriodBounds("year", D(2027, 1, 1)));
    }

    [Fact]
    public void Day_is_the_date_itself()
    {
        Assert.Equal((D(2026, 12, 13), D(2026, 12, 13)), MonitorService.PeriodBounds("day", D(2026, 12, 13)));
    }
}

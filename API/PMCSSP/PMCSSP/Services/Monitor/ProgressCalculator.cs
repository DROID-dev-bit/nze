using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>A verified progress report as the calculator sees it.</summary>
    public sealed record CalcEntry(DateOnly Date, double? Qty, int? Step, bool Opening = false);

    /// <summary>A planned quantity for the days From..To (both included), spread evenly over them.</summary>
    public sealed record CalcTarget(DateOnly From, DateOnly To, double Qty);

    /// <summary>A work item as the calculator sees it. Dates are the baseline dates used for planned progress.</summary>
    public sealed class CalcNode
    {
        public int Id { get; init; }
        public string Code { get; init; } = "";
        public string Name { get; init; } = "";
        public string Unit { get; init; }
        public WorkItemKind Kind { get; init; }
        public double? Weight { get; init; }
        public double? Total { get; init; }
        public DateOnly? Start { get; set; }
        public DateOnly? Finish { get; set; }
        public List<CalcEntry> Entries { get; init; } = new();
        /// <summary>Period targets (quantities) of the action plan, oldest first; empty = straight-line plan.</summary>
        public List<CalcTarget> Targets { get; init; } = new();
        public List<CalcNode> Children { get; init; } = new();

        /// <summary>Normalised share of the parent (0..1), set by <see cref="ProgressCalculator.Prepare"/>.</summary>
        public double Share { get; internal set; }
        public bool IsLeaf => Kind is WorkItemKind.Quantity or WorkItemKind.Status || (Kind == WorkItemKind.Group && Children.Count == 0);
        public bool Counts => Kind != WorkItemKind.Summary;
    }

    public enum Rag { NotDue, Green, Amber, Red, Complete }

    public sealed record RagThresholds(double Green = 0.95, double Amber = 0.85);

    /// <summary>Schedule health of one node on one date.</summary>
    public sealed record NodeMetrics(
        double Ev, double Pv, double Sv, double? Spi,
        DateOnly? EarnedScheduleDate, int? DelayDays, double? SpiT, DateOnly? ForecastFinish,
        bool Overdue, int OverdueDays, Rag Rag);

    /// <summary>Work-rate figures for a quantity item.</summary>
    public sealed record Productivity(
        double Done, double Remaining, int DaysLeft, double? RequiredPerDay,
        double? Last7PerDay, double? Last30PerDay, double? RateUsed, string RateBasis, DateOnly? ForecastFinish, int? ForecastSlipDays);

    /// <summary>
    /// All progress maths in one place (plan C2). Pure functions: no database, no clock.
    ///   physical %   p = min(q/Q, 1)                      q = verified quantity to date, Q = total
    ///   planned %    π = clamp((t − S)/(F − S), 0, 1)     S, F = baseline start and finish
    ///   roll-up      EV = Σ wᵢ·EVᵢ,  PV = Σ wᵢ·PVᵢ       w = sibling weights normalised to 1
    ///   SV = EV − PV,  SPI = EV/PV,  ES = date when the plan reached today's EV,
    ///   SPI(t) = ES/AT,  forecast finish = S + (F − S)/SPI(t)
    /// </summary>
    public static class ProgressCalculator
    {
        public static readonly string[] StepNames = { "Not started", "In progress", "Submitted", "Under review", "Completed" };

        public static double StepFraction(int step) => Math.Clamp(step, 0, 4) / 4.0;

        /// <summary>Normalises weights, fills missing dates (group = span of its children; item without dates = its parent's).</summary>
        public static void Prepare(IEnumerable<CalcNode> roots)
        {
            var list = roots.ToList();
            SetShares(list);
            foreach (var r in list) RollDatesUp(r);
            foreach (var r in list) InheritDates(r, null, null);
            foreach (var r in list) RollDatesUp(r);
        }

        static void SetShares(List<CalcNode> siblings)
        {
            var counted = siblings.Where(s => s.Counts).ToList();
            var given = counted.Where(s => s.Weight is > 0).Select(s => s.Weight!.Value).ToList();
            double fallback = given.Count > 0 ? given.Average() : 1;
            double sum = counted.Sum(s => s.Weight is > 0 ? s.Weight!.Value : (s.Weight == 0 ? 0 : fallback));
            foreach (var s in siblings)
            {
                double raw = !s.Counts ? 0 : s.Weight is > 0 ? s.Weight!.Value : (s.Weight == 0 ? 0 : fallback);
                s.Share = sum > 0 ? raw / sum : (s.Counts && counted.Count > 0 ? 1.0 / counted.Count : 0);
                SetShares(s.Children);
            }
        }

        static void RollDatesUp(CalcNode n)
        {
            foreach (var c in n.Children) RollDatesUp(c);
            var dated = n.Children.Where(c => c.Counts && c.Start.HasValue && c.Finish.HasValue).ToList();
            if (dated.Count > 0 && !n.IsLeaf)
            {
                n.Start = dated.Min(c => c.Start);
                n.Finish = dated.Max(c => c.Finish);
            }
        }

        static void InheritDates(CalcNode n, DateOnly? s, DateOnly? f)
        {
            if (!n.Start.HasValue || !n.Finish.HasValue) { n.Start ??= s; n.Finish ??= f; }
            foreach (var c in n.Children) InheritDates(c, n.Start, n.Finish);
        }

        /// <summary>Physical progress of a measurable item on date t (0..1).</summary>
        public static double Physical(CalcNode leaf, DateOnly t)
        {
            if (leaf.Kind == WorkItemKind.Quantity && leaf.Total is > 0)
            {
                double q = leaf.Entries.Where(e => e.Date <= t && e.Qty.HasValue).Sum(e => e.Qty!.Value);
                return Math.Clamp(q / leaf.Total.Value, 0, 1);
            }
            var last = leaf.Entries.Where(e => e.Date <= t && e.Step.HasValue).OrderBy(e => e.Date).LastOrDefault();
            return last is null ? 0 : StepFraction(last.Step!.Value);
        }

        /// <summary>Planned progress on date t for a straight-line plan from start to finish (0..1).</summary>
        public static double Planned(DateOnly? start, DateOnly? finish, DateOnly t)
        {
            if (!start.HasValue || !finish.HasValue) return 0;
            if (t >= finish.Value) return 1;
            if (t <= start.Value) return 0;
            double span = finish.Value.DayNumber - start.Value.DayNumber;
            return span <= 0 ? 1 : Math.Clamp((t.DayNumber - start.Value.DayNumber) / span, 0, 1);
        }

        public static double Ev(CalcNode n, DateOnly t) =>
            !n.Counts ? 0 : n.IsLeaf ? (n.Kind == WorkItemKind.Group ? 0 : Physical(n, t)) : n.Children.Sum(c => c.Share * Ev(c, t));

        public static double Pv(CalcNode n, DateOnly t) =>
            !n.Counts ? 0 : n.IsLeaf ? (n.Targets.Count > 0 && n.Total is > 0 ? PlannedByTargets(n, t) : Planned(n.Start, n.Finish, t)) : n.Children.Sum(c => c.Share * Pv(c, t));

        /// <summary>
        /// Planned progress on date t from the action plan's period targets: the quantity planned up to t (each period's
        /// target spread evenly over its days) over the total. On and after the baseline finish the plan is complete,
        /// whatever the targets add up to, so the contract finish date still governs delay.
        /// </summary>
        public static double PlannedByTargets(CalcNode n, DateOnly t)
        {
            if (n.Finish.HasValue && t >= n.Finish.Value) return 1;
            double q = 0;
            foreach (var p in n.Targets)
            {
                if (t < p.From) continue;
                double days = p.To.DayNumber - p.From.DayNumber + 1;
                double upto = Math.Min(t.DayNumber, p.To.DayNumber) - p.From.DayNumber + 1;
                q += days <= 0 ? p.Qty : p.Qty * Math.Clamp(upto / days, 0, 1);
            }
            return Math.Clamp(q / n.Total!.Value, 0, 1);
        }

        /// <summary>Weighted roll-up over several top-level nodes (the 11 phases → whole project).</summary>
        public static double Ev(IReadOnlyList<CalcNode> roots, DateOnly t) => roots.Sum(r => r.Share * Ev(r, t));
        public static double Pv(IReadOnlyList<CalcNode> roots, DateOnly t) => roots.Sum(r => r.Share * Pv(r, t));

        /// <summary>
        /// Earned schedule: the date by which the plan expected today's progress <paramref name="ev"/>.
        /// Behind plan: the last date on which planned progress was still at or below EV (so a flat stretch of the
        /// plan, e.g. a gap between two activities, does not count as delay). Ahead of plan: the first date on which
        /// the plan reaches EV. Exactly on plan: today. Null when there is no plan.
        /// </summary>
        public static DateOnly? EarnedSchedule(Func<DateOnly, double> pv, DateOnly start, DateOnly finish, double ev, DateOnly? today = null)
        {
            const double eps = 1e-9;
            if (finish < start) return null;
            if (today is DateOnly t0 && t0 >= start && t0 <= finish && Math.Abs(pv(t0) - ev) < 1e-6) return t0;
            if (ev >= pv(finish) - eps) return finish;
            if (today is DateOnly t && ev < pv(t) - eps)
            {
                // latest d in [start, t] with pv(d) <= ev
                if (pv(start) > ev + eps) return start;
                int lo = start.DayNumber, hi = Math.Min(t.DayNumber, finish.DayNumber);   // pv(lo) <= ev < pv(hi)
                while (hi - lo > 1)
                {
                    int mid = (lo + hi) / 2;
                    if (pv(DateOnly.FromDayNumber(mid)) <= ev + eps) lo = mid; else hi = mid;
                }
                return DateOnly.FromDayNumber(lo);
            }
            if (ev <= 0) return start;
            {
                // first d with pv(d) >= ev
                int lo = start.DayNumber, hi = finish.DayNumber;
                if (pv(start) >= ev) return start;
                while (hi - lo > 1)
                {
                    int mid = (lo + hi) / 2;
                    if (pv(DateOnly.FromDayNumber(mid)) >= ev - eps) hi = mid; else lo = mid;
                }
                return DateOnly.FromDayNumber(hi);
            }
        }

        public static NodeMetrics Metrics(Func<DateOnly, double> evAt, Func<DateOnly, double> pvAt,
                                          DateOnly? start, DateOnly? finish, DateOnly t, RagThresholds th)
        {
            double ev = evAt(t), pv = pvAt(t);
            double? spi = pv > 1e-9 ? ev / pv : null;
            DateOnly? es = null; int? delay = null; double? spiT = null; DateOnly? forecast = null;
            bool complete = ev >= 1 - 1e-9;
            if (start.HasValue && finish.HasValue)
            {
                es = EarnedSchedule(pvAt, start.Value, finish.Value, ev, t);
                if (complete)
                {
                    forecast = FirstDateReaching(evAt, start.Value, t, 1 - 1e-9) ?? t;   // actual finish
                    delay = Math.Max(0, forecast.Value.DayNumber - finish.Value.DayNumber);
                }
                else if (t > start.Value && es.HasValue)
                {
                    // When EV is ahead of today's plan, ES lies after t: delay is negative (ahead).
                    delay = t.DayNumber - es.Value.DayNumber;
                    double at = t.DayNumber - start.Value.DayNumber;
                    spiT = (es.Value.DayNumber - start.Value.DayNumber) / at;
                    double pd = finish.Value.DayNumber - start.Value.DayNumber;
                    if (spiT > 0.02) forecast = start.Value.AddDays((int)Math.Round(pd / spiT.Value));
                    // never forecast earlier than "today + remaining planned work at the planned pace"
                    if (forecast.HasValue && forecast < t) forecast = t;
                }
            }
            bool overdue = finish.HasValue && finish.Value < t && !complete;
            int overdueDays = overdue ? t.DayNumber - finish!.Value.DayNumber : 0;
            Rag rag = complete ? Rag.Complete
                : overdue ? Rag.Red
                : pv <= 1e-9 ? (ev > 0 ? Rag.Green : Rag.NotDue)
                : spi >= th.Green ? Rag.Green
                : spi >= th.Amber ? Rag.Amber
                : Rag.Red;
            return new NodeMetrics(ev, pv, ev - pv, spi, es, delay, spiT, forecast, overdue, overdueDays, rag);
        }

        public static NodeMetrics Metrics(CalcNode n, DateOnly t, RagThresholds th) =>
            Metrics(d => Ev(n, d), d => Pv(n, d), n.Start, n.Finish, t, th);

        static DateOnly? FirstDateReaching(Func<DateOnly, double> evAt, DateOnly from, DateOnly to, double target)
        {
            // progress only changes on entry dates, so a day-by-day scan is cheap enough for one node
            for (var d = from; d <= to; d = d.AddDays(1)) if (evAt(d) >= target) return d;
            return null;
        }

        /// <summary>Daily records needed in the last 30 days before the 30-day average is used as the pace.</summary>
        public const int MinEntriesForRate = 4;

        /// <summary>Required vs actual work rate for a quantity item.</summary>
        public static Productivity Rates(CalcNode leaf, DateOnly t)
        {
            double total = leaf.Total ?? 0;
            double done = leaf.Entries.Where(e => e.Date <= t && e.Qty.HasValue).Sum(e => e.Qty!.Value);
            double remaining = Math.Max(0, total - done);
            int daysLeft = leaf.Finish.HasValue ? leaf.Finish.Value.DayNumber - t.DayNumber : 0;
            double? required = remaining <= 0 ? 0 : daysLeft > 0 ? remaining / daysLeft : null;

            // A window rate needs enough day-by-day records to mean something; an opening balance is a lump of
            // earlier work and is never counted in a window.
            double? Window(int days, int minEntries)
            {
                var from = t.AddDays(-days);
                var rows = leaf.Entries.Where(e => !e.Opening && e.Date > from && e.Date <= t && e.Qty.HasValue).ToList();
                return rows.Count < minEntries ? null : rows.Sum(e => e.Qty!.Value) / days;
            }
            double? r7 = Window(7, 1), r30 = Window(30, 1);
            double? trusted30 = Window(30, MinEntriesForRate);
            double? rate = trusted30; string basis = trusted30.HasValue ? "average of the last 30 days" : "";
            if (rate is null && done > 0 && leaf.Start.HasValue && t > leaf.Start.Value)
            {
                rate = done / (t.DayNumber - leaf.Start.Value.DayNumber);
                basis = "average since the planned start";
            }
            DateOnly? forecast = null; int? slip = null;
            if (remaining <= 0) forecast = null;
            else if (rate is > 0) forecast = t.AddDays((int)Math.Ceiling(remaining / rate.Value));
            if (forecast.HasValue && leaf.Finish.HasValue) slip = forecast.Value.DayNumber - leaf.Finish.Value.DayNumber;
            return new Productivity(done, remaining, daysLeft, required, r7, r30, rate, basis, forecast, slip);
        }

        /// <summary>Dates from start to end, one every <paramref name="stepDays"/> days, always including the end.</summary>
        public static List<DateOnly> Timeline(DateOnly from, DateOnly to, int stepDays = 7)
        {
            var list = new List<DateOnly>();
            for (var d = from; d < to; d = d.AddDays(stepDays)) list.Add(d);
            list.Add(to);
            return list;
        }
    }
}

using System.Globalization;

namespace PMCSSP.Services.Monitor
{
    /// <summary>Turns the figures of a node into short plain-English sentences a layman can read.</summary>
    public static class AbstractWriter
    {
        static readonly CultureInfo IN = CultureInfo.GetCultureInfo("en-IN");

        public static string Date(DateOnly? d) => d?.ToString("dd-MM-yyyy") ?? "-";
        /// <summary>Percent with one decimal; rounding never shows unfinished work as 100% or started work as 0%.</summary>
        public static string Pct(double f)
        {
            var v = f * 100;
            if (v is > 0 and < 0.1) return v.ToString("0.00", CultureInfo.InvariantCulture) + "%";
            if (v < 100 && Math.Round(v, 1) >= 100) v = Math.Floor(v * 10) / 10;
            return v.ToString("0.#", CultureInfo.InvariantCulture) + "%";
        }
        public static string Num(double? v) => v is null ? "-" : v.Value.ToString(Math.Abs(v.Value % 1) < 1e-9 ? "#,##0" : "#,##0.###", IN);   // up to 3 decimals on the website; the Excel keeps full precision
        public static string Crore(double rs) => "₹" + (rs / 1e7).ToString("#,##0.00", IN) + " Cr";
        /// <summary>A count of days for display: never negative (user, 13-12-2026: "days can't be negative anywhere").</summary>
        public static string Days(int d) { d = Math.Max(0, d); return d == 1 ? "1 day" : $"{d:#,##0} days"; }

        public static string UnitWord(string unit) => unit switch
        {
            null or "" => "",
            // every count is in Acres (user, 13-12-2026: Nos → Acres everywhere); a stray old Nos/Acre reads the same
            "Nos" or "nos" or "No" or "Acre" or "acre" or "Acres" or "acres" => "Acres",
            "m" => "m", "sqm" => "sqm", "km" => "km", "span" => "spans", "month" => "months",
            _ => unit,
        };

        static string Qty(double? v, string unit) { var u = UnitWord(unit); return u == "" ? Num(v) : $"{Num(v)} {u}"; }

        /// <summary>A sentence about being ahead of or behind the plan.</summary>
        public static string ScheduleClause(NodeRowDto n)
        {
            if (n.Status == "Completed") return "completed";
            if (n.Overdue) return $"overdue by {Days(n.OverdueDays)} (planned finish {Date(n.PlannedFinish)})";
            if (n.Pv <= 0) return $"not due to start until {Date(n.PlannedStart)}";
            if (n.DelayDays is int d)
            {
                if (d > 3) return $"about {Days(d)} behind schedule";
                if (d < -3) return $"about {Days(-d)} ahead of schedule";
                return "on schedule";
            }
            return "on schedule";
        }

        public static string OneLiner(NodeRowDto n)
        {
            if (n.Kind == "Summary") return n.Description;
            var head = $"{Pct(n.Ev)} done";
            if (n.Status == "Completed") return $"Completed{(n.LastUpdate is null ? "" : " (last update " + Date(n.LastUpdate) + ")")}.";
            if (n.Pv <= 0) return $"{head}; starts as planned on {Date(n.PlannedStart)}.";
            return $"{head} against {Pct(n.Pv)} planned: {ScheduleClause(n)}.";
        }

        public static List<string> ForNode(NodeRowDto n, DateOnly asOf, Counts counts, RatesDto rates, List<NodeRowDto> children, int openIssues)
        {
            var s = new List<string>();
            string name = n.Name;
            bool leaf = n.ChildCount == 0;

            // 1. headline
            if (n.Status == "Completed")
                s.Add($"{name} is complete{(n.LastUpdate is null ? "" : $" (last recorded on {Date(n.LastUpdate)})")}.");
            else if (n.Kind == "Status")
                s.Add($"{name}: current stage is \"{n.Step ?? "Not started"}\" ({Pct(n.Ev)} of the way).");
            else if (leaf && n.Total is > 0)
                s.Add($"{name}: {Qty(n.Done, n.Unit)} of {Qty(n.Total, n.Unit)} done ({Pct(n.Ev)}), {Qty(n.Balance, n.Unit)} still to do.");
            else
                s.Add($"{name} is {Pct(n.Ev)} complete.");

            // 2. plan comparison
            if (n.Status != "Completed" && n.PlannedStart is not null)
            {
                var window = $"{Date(n.PlannedStart)} to {Date(n.PlannedFinish)}";
                if (n.Pv <= 0)
                    s.Add($"It is planned for {window}, so no progress is due yet.");
                else
                    s.Add($"The plan ({window}) called for {Pct(n.Pv)} by {Date(asOf)}, so it is {ScheduleClause(n)}.");
            }
            if (n.RevisedFinish is not null && n.RevisedFinish != n.PlannedFinish)
                s.Add($"The finish date has been revised to {Date(n.RevisedFinish)}; the delay above is measured against the original baseline.");

            // 3. rates and forecast (quantity items)
            if (rates is not null && n.Status != "Completed" && n.Total is > 0)
            {
                string u = UnitWord(n.Unit); if (u == "") u = "Acres";
                if (rates.RequiredPerDay is double req && rates.DaysLeft > 0)
                    s.Add($"To finish on time, {req:0.###} {u} a day are needed for the remaining {Days(rates.DaysLeft)}.");
                if (rates.RateUsed is double r && r > 0)
                    s.Add($"The actual pace is {r:0.###} {u} a day ({rates.RateBasis}).");
                else if (n.Pv > 0)
                    s.Add("No work has been recorded yet although it is due.");
            }

            // 4. sub-items
            if (!leaf && counts is not null && counts.Total > 0)
            {
                s.Add($"Of its {counts.Total} measurable activities, {counts.Completed} completed, {counts.InProgress} in progress and {counts.NotStarted} not started" +
                      (counts.Overdue > 0 ? $"; {counts.Overdue} {(counts.Overdue == 1 ? "is" : "are")} past their planned finish." : "."));
                var lagging = children.Where(c => c.Status != "Completed" && c.Kind != "Summary" && (c.Overdue || c.Rag == "Red"))
                                      .OrderByDescending(c => c.OverdueDays).ThenByDescending(c => c.DelayDays ?? 0).Take(3).ToList();
                if (lagging.Count > 0)
                    s.Add("Needs attention: " + string.Join("; ", lagging.Select(c => $"{c.Name} ({Pct(c.Ev)} done, {ScheduleClause(c)})")) + ".");
            }

            // 5. money and issues
            if (n.BudgetRs > 0 && n.Kind != "Summary")
                s.Add($"This part carries {n.ProjectWeightPct:0.##}% of the contract value ({Crore(n.BudgetRs)})" +
                      (n.EarnedRs > 0 ? $"; work worth about {Crore(n.EarnedRs)} has been done." : "."));
            if (openIssues > 0) s.Add($"{openIssues} open issue{(openIssues == 1 ? "" : "s")} {(openIssues == 1 ? "is" : "are")} recorded against it.");
            return s;
        }
    }
}

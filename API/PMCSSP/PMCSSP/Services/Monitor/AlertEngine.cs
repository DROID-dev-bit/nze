using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    public sealed record AlertDto(string Severity, string Rule, string Title, string Detail, int? WorkItemId, string Code, double Score);

    /// <summary>
    /// Watches the data on every request and raises alerts without anyone having to look for problems
    /// (the "exception reporting" used by UK NISTA and US DOT dashboards: show what needs a decision first).
    /// </summary>
    public static class AlertEngine
    {
        public static List<AlertDto> Run(MonitorSnapshot s, IReadOnlyList<Issue> issues, IReadOnlyList<Milestone> milestones, double billedRs, IReadOnlyList<SiteDiary> diaries = null)
        {
            var t = s.AsOf;
            var list = new List<AlertDto>();
            var leafAlerts = new List<(AlertDto Alert, int? ParentId)>();   // merged per parent below
            string D(DateOnly? d) => AbstractWriter.Date(d);

            foreach (var phase in s.WeightedPhases)
            foreach (var l in s.Leaves(phase))
            {
                var w = s.Items[l.Id];
                double ev = ProgressCalculator.Ev(l, t), pv = ProgressCalculator.Pv(l, t);
                double weight = s.ProjectShare.GetValueOrDefault(l.Id) * 100;
                if (ev >= 1 - 1e-9) continue;
                void Add(AlertDto a) => leafAlerts.Add((a, w.ParentId));
                var last = l.Entries.Where(e => e.Date <= t).Select(e => (DateOnly?)e.Date).DefaultIfEmpty(null).Max();

                // 1. overdue
                if (l.Finish < t)
                {
                    int od = t.DayNumber - l.Finish!.Value.DayNumber;
                    Add(new("High", "overdue", $"{w.Name} is overdue by {AbstractWriter.Days(od)}",
                        $"Planned finish {D(l.Finish)}, only {AbstractWriter.Pct(ev)} done.", l.Id, w.Code, 50 + od * 0.2 + weight * 5));
                    continue;
                }
                // 2. due to start but not started
                if (ev <= 0 && l.Start.HasValue && t.DayNumber - l.Start.Value.DayNumber > 7)
                {
                    int late = t.DayNumber - l.Start.Value.DayNumber;
                    Add(new("Medium", "not-started", $"{w.Name} has not started",
                        $"Planned to start on {D(l.Start)} ({AbstractWriter.Days(late)} ago); {AbstractWriter.Pct(pv)} should be done by now.", l.Id, w.Code, 30 + late * 0.2 + weight * 5));
                    continue;
                }
                // 3. pace shortfall
                if (l.Kind == WorkItemKind.Quantity && l.Total > 0 && ev > 0)
                {
                    var r = ProgressCalculator.Rates(l, t);
                    if (r.RequiredPerDay is double need && r.RateUsed is double got && need > got * 1.2)
                        Add(new(need > got * 2 ? "High" : "Medium", "pace", $"{w.Name}: pace too slow",
                            $"Needs {need:0.###} {AbstractWriter.UnitWord(l.Unit) switch { "" => "Acres", var u => u }}/day to finish by {D(l.Finish)}, doing {got:0.###}/day ({r.RateBasis}).",
                            l.Id, w.Code, 40 + (need / Math.Max(got, 1e-6)) * 2 + weight * 5));
                }
                // 4. stale data: work under way but nothing recorded recently
                if (ev > 0 && last.HasValue && t.DayNumber - last.Value.DayNumber > 14 && l.Start <= t)
                    Add(new("Low", "stale", $"No update on {w.Name} for {AbstractWriter.Days(t.DayNumber - last.Value.DayNumber)}",
                        $"Last verified entry {D(last)}. Ask the site engineer for today's figures.", l.Id, w.Code, 10 + weight));
            }

            var merged = MergeSiblings(leafAlerts, s).ToList();
            // the same activity name under different parents (e.g. "Issuance of working permission"): say which one
            var dup = merged.GroupBy(a => a.Title).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet();
            list.AddRange(merged.Select(a => dup.Contains(a.Title) && a.WorkItemId is int id && s.Items[id].ParentId is int pid && s.Items.TryGetValue(pid, out var par)
                ? a with { Title = $"{par.Name}: {a.Title}" } : a));

            // 5. entries waiting for verification
            var drafts = s.Entries.Where(e => e.State == EntryState.Draft).ToList();
            if (drafts.Count > 0)
            {
                int oldest = drafts.Max(e => t.DayNumber - DateOnly.FromDateTime(e.EnteredAt).DayNumber);
                list.Add(new(oldest > 3 ? "Medium" : "Low", "verify", $"{drafts.Count} progress entr{(drafts.Count == 1 ? "y" : "ies")} waiting for PMC verification",
                    $"Oldest waiting {AbstractWriter.Days(Math.Max(0, oldest))}. Unverified figures do not count in the public progress.", null, null, 20 + oldest));
            }

            // 6. phase trend: SPI fell over the last week
            foreach (var p in s.WeightedPhases)
            {
                var now = ProgressCalculator.Metrics(p, t, s.Thresholds);
                var before = ProgressCalculator.Metrics(p, t.AddDays(-7), s.Thresholds);
                if (now.Spi is double a && before.Spi is double b && b - a > 0.05 && now.Ev < 1)
                    list.Add(new("Medium", "trend", $"{s.Items[p.Id].Name}: falling behind faster",
                        $"Schedule performance fell from {b:0.00} to {a:0.00} in the last 7 days.", p.Id, s.Items[p.Id].Code, 35 + (b - a) * 100));
            }

            // 7. money: billing ahead of measured work
            double earned = ProgressCalculator.Ev(s.WeightedPhases, t) * s.ContractValue;
            if (billedRs > earned * 1.05 && billedRs - earned > 1e7)
                list.Add(new("Medium", "billing", "Billing is ahead of measured work",
                    $"Billed {AbstractWriter.Crore(billedRs)} against work worth {AbstractWriter.Crore(earned)} measured on site.", null, null, 45));

            // 8. milestones past their target and not fully certified
            foreach (var m in milestones.Where(m => m.TargetDate < t && m.AchievedAmount < m.Amount))
                list.Add(new("High", "milestone", $"Milestone {m.No} target date passed",
                    $"Target {D(m.TargetDate)}; certified {AbstractWriter.Crore((double)m.AchievedAmount)} of {AbstractWriter.Crore((double)m.Amount)}.", null, null, 60 + m.No));
            foreach (var m in milestones.Where(m => m.TargetDate >= t && m.TargetDate.DayNumber - t.DayNumber <= 30 && m.AchievedAmount < m.Amount))
                list.Add(new("Medium", "milestone", $"Milestone {m.No} due in {AbstractWriter.Days(m.TargetDate.DayNumber - t.DayNumber)}",
                    $"Target {D(m.TargetDate)}; certified so far {AbstractWriter.Pct((double)(m.AchievedAmount / m.Amount))}.", null, null, 38));

            // 9. issues past their due date
            foreach (var i in issues.Where(i => i.ClosedOn is null && i.DueOn < t))
                list.Add(new(i.Severity is "Critical" or "High" ? "High" : "Medium", "issue", $"Issue past due: {i.Title}",
                    $"Owner {i.Owner ?? "-"}, due {D(i.DueOn)}.", i.WorkItemId, i.WorkItemId is int id && s.Items.TryGetValue(id, out var wi) ? wi.Code : null, 42));

            // 10. daily diary: safety incidents this week, and missing diaries while work is under way
            if (diaries is not null)
            {
                foreach (var d in diaries.Where(d => d.State != EntryState.Rejected && d.SafetyIncidents > 0 && d.Date > t.AddDays(-7)))
                    list.Add(new("High", "safety", $"Safety incident reported on {D(d.Date)} ({d.Organisation})",
                        string.IsNullOrEmpty(d.SafetyNotes) ? $"{d.SafetyIncidents} incident(s) in the site diary." : d.SafetyNotes, null, null, 70));
                bool workOn = s.WeightedPhases.Any(p => ProgressCalculator.Ev(p, t) is > 0 and < 1);
                var yesterday = t.AddDays(-1);
                if (workOn && yesterday.DayOfWeek != DayOfWeek.Sunday && !diaries.Any(d => d.Date == yesterday && d.State != EntryState.Rejected))
                    list.Add(new("Low", "diary", $"No site diary for {D(yesterday)}",
                        "The daily site diary (labour, machines, weather, safety) was not filled in for the last working day.", null, null, 12));
            }

            return list.OrderByDescending(a => Rank(a.Severity)).ThenByDescending(a => a.Score).ToList();
        }

        static int Rank(string severity) => severity switch { "High" => 3, "Medium" => 2, _ => 1 };

        static readonly Dictionary<string, string> GroupPhrase = new()
        {
            ["overdue"] = "past their planned finish", ["not-started"] = "due but not started",
            ["pace"] = "below the pace needed", ["stale"] = "without a recent update",
        };

        /// <summary>
        /// Three or more activities under the same parent with the same problem become one alert on the parent
        /// (e.g. "Pile works: 9 activities below the pace needed"), naming the worst one, so a reader sees one line per problem.
        /// </summary>
        static IEnumerable<AlertDto> MergeSiblings(List<(AlertDto Alert, int? ParentId)> leafAlerts, MonitorSnapshot s)
        {
            foreach (var g in leafAlerts.GroupBy(x => (x.Alert.Rule, x.ParentId)))
            {
                var items = g.Select(x => x.Alert).OrderByDescending(a => Rank(a.Severity)).ThenByDescending(a => a.Score).ToList();
                if (items.Count < 3 || g.Key.ParentId is not int pid || !s.Items.TryGetValue(pid, out var parent))
                {
                    foreach (var a in items) yield return a;
                    continue;
                }
                var worst = items[0];
                var others = items.Skip(1).Select(a => a.Code).ToList();
                yield return new AlertDto(worst.Severity, worst.Rule,
                    $"{parent.Name}: {items.Count} activities {GroupPhrase.GetValueOrDefault(worst.Rule, "need attention")}",
                    $"Worst: {worst.Title}. {worst.Detail} {others.Count} more under {parent.Code}.",
                    pid, parent.Code, worst.Score + items.Count);
            }
        }
    }
}

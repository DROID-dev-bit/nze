using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>Builds every public figure (home abstract, phase pages, Gantt, S-curve, reports) from the database.</summary>
    public sealed class MonitorService(PMCSSPDbContext db)
    {
        public Task<MonitorSnapshot> SnapshotAsync(DateOnly? asOf = null) => MonitorSnapshot.LoadAsync(db, asOf);

        // ------------------------------------------------------------------ rows

        public static NodeRowDto Row(MonitorSnapshot s, CalcNode n)
        {
            var w = s.Items[n.Id];
            var m = ProgressCalculator.Metrics(n, s.AsOf, s.Thresholds);
            var sub = s.SubtreeIds(n);
            var subEntries = s.Entries.Where(e => e.State == EntryState.Verified && sub.Contains(e.WorkItemId)).ToList();
            var row = new NodeRowDto
            {
                Id = n.Id, ParentId = w.ParentId, Code = w.Code, Name = w.Name, Description = w.Description,
                Kind = w.Kind.ToString(), Unit = w.Unit, SortOrder = w.SortOrder, ExcelSl = w.ExcelSl,
                WeightPct = n.Share * 100, ProjectWeightPct = s.ProjectShare.GetValueOrDefault(n.Id) * 100, WeightSet = w.Weight.HasValue,
                Ev = m.Ev, Pv = m.Pv, Sv = m.Sv, Spi = m.Spi, DelayDays = m.DelayDays, ForecastFinish = m.ForecastFinish,
                Rag = m.Rag.ToString(), Overdue = m.Overdue, OverdueDays = m.OverdueDays,
                PlannedStart = n.Start, PlannedFinish = n.Finish,
                ChildCount = n.Children.Count, LeafCount = s.Leaves(n).Count(), CompletedLeaves = n.IsLeaf ? 0 : CountLeaves(s, n).Completed,
                LastUpdate = subEntries.Count == 0 ? null : subEntries.Max(e => e.Date),
                ActualStart = subEntries.Where(e => !e.IsOpeningBalance && ((e.Qty ?? 0) > 0 || (e.StatusStep ?? 0) > 0)).Select(e => (DateOnly?)e.Date).DefaultIfEmpty(null).Min(),
                Depth = s.DepthOf(n.Id), WorkUpfront = (double?)w.WorkUpfront,
            };
            row.Periods = Periods(s.AsOf, d => ProgressCalculator.Ev(n, d), d => ProgressCalculator.Pv(n, d),
                                  n.Kind == WorkItemKind.Quantity && n.Total is > 0 ? n.Total : null);
            if (w.PlannedStart != n.Start && n.IsLeaf) row.RevisedStart = w.PlannedStart;
            if (w.PlannedFinish != n.Finish && n.IsLeaf) row.RevisedFinish = w.PlannedFinish;
            if (n.Kind == WorkItemKind.Quantity && n.Total is > 0)
            {
                row.Total = n.Total;
                row.Done = n.Entries.Where(e => e.Date <= s.AsOf && e.Qty.HasValue).Sum(e => e.Qty!.Value);
                row.Balance = Math.Max(0, n.Total.Value - row.Done.Value);
            }
            if (n.Kind == WorkItemKind.Status)
            {
                var last = n.Entries.Where(e => e.Date <= s.AsOf && e.Step.HasValue).LastOrDefault();
                row.Step = ProgressCalculator.StepNames[last?.Step ?? 0];
            }
            // Completion recorded only through the opening balance: the real finish date is unknown, so no delay is claimed.
            if (m.Ev >= 1 - 1e-9 && subEntries.Count > 0 && subEntries.All(e => e.IsOpeningBalance)) row.DelayDays = null;
            row.Status = n.Kind == WorkItemKind.Summary ? "Summary" : m.Ev >= 1 - 1e-9 ? "Completed" : m.Ev > 0 ? "In progress" : "Not started";
            row.BudgetRs = s.ProjectShare.GetValueOrDefault(n.Id) * s.ContractValue;
            row.EarnedRs = row.BudgetRs * m.Ev;
            if (row.Depth == 0)
            {
                row.Headline = Headline(s, n, row);
                // A phase's progress is its headline quantity, completed over total, exactly as the original progress table
                // (17 of 135 trees cut is 12.6%, whatever share of the paperwork before it is done). Planned %, delay, status
                // and forecast are measured on that same quantity, so every figure on the row tells one story.
                if (row.Headline is not null && Basis(s, n, row.Code) is { } b)
                {
                    var hm = ProgressCalculator.Metrics(b.Ev, b.Pv, b.Start, b.Finish, s.AsOf, s.Thresholds);
                    row.Ev = hm.Ev; row.Pv = hm.Pv; row.Sv = hm.Sv; row.Spi = hm.Spi; row.DelayDays = hm.DelayDays;
                    row.ForecastFinish = hm.ForecastFinish; row.Rag = hm.Rag.ToString(); row.Overdue = hm.Overdue; row.OverdueDays = hm.OverdueDays;
                    row.EarnedRs = row.BudgetRs * hm.Ev;   // value of work done told on the same measure as the % shown
                    row.Periods = Periods(s.AsOf, b.Ev, b.Pv, row.Headline.Total);
                    row.Status = hm.Ev >= 1 - 1e-9 ? "Completed" : hm.Ev > 0 || m.Ev > 0 ? "In progress" : "Not started";
                    // the one-line summary speaks of the measured quantity, so it quotes that quantity's planned start
                    var ps = row.PlannedStart; row.PlannedStart = b.Start ?? ps;
                    row.OneLiner = AbstractWriter.OneLiner(row);
                    row.PlannedStart = ps;
                    return row;
                }
            }
            row.OneLiner = AbstractWriter.OneLiner(row);
            return row;
        }

        static readonly string[] PeriodKeys = ["day", "week", "month", "year"];

        /// <summary>
        /// The day, week, month or calendar year (1 Jan – 31 Dec) that holds date t.
        /// A week is the action plan's week of the month (13-12-2026, so "This week" adds up to the same figure as the week column
        /// of the work calendar and the plan's weekly target): W1 = days 1-7, W2 = 8-14, W3 = 15-21, W4 = 22 to the month end.
        /// The weeks never cross a month end, so the four weeks of a month add up to the month exactly.
        /// </summary>
        public static (DateOnly From, DateOnly To) PeriodBounds(string key, DateOnly t)
        {
            switch (key)
            {
                case "day": return (t, t);
                case "week":
                {
                    int w = Math.Min(3, (t.Day - 1) / 7);   // 0..3
                    var f = new DateOnly(t.Year, t.Month, 1 + 7 * w);
                    return (f, w == 3 ? new DateOnly(t.Year, t.Month, DateTime.DaysInMonth(t.Year, t.Month)) : f.AddDays(6));
                }
                case "month": { var f = new DateOnly(t.Year, t.Month, 1); return (f, f.AddMonths(1).AddDays(-1)); }
                default: return (new DateOnly(t.Year, 1, 1), new DateOnly(t.Year, 12, 31));
            }
        }

        /// <summary>
        /// Target = planned progress over the whole period; Achieved = verified progress inside the period up to the as-of date.
        /// Both are shares of the item (0..1); quantities follow when the item has a total.
        /// </summary>
        static List<PeriodDto> Periods(DateOnly asOf, Func<DateOnly, double> ev, Func<DateOnly, double> pv, double? qtyTotal) =>
            PeriodKeys.Select(k =>
            {
                var (from, to) = PeriodBounds(k, asOf);
                var before = from.AddDays(-1);
                double target = Math.Max(0, pv(to) - pv(before));
                double achieved = ev(to < asOf ? to : asOf) - ev(before);
                if (Math.Abs(achieved) < 1e-12) achieved = 0;
                return new PeriodDto
                {
                    Key = k, From = from, To = to, Target = target, Achieved = achieved,
                    TargetQty = qtyTotal is > 0 ? qtyTotal * target : null, AchievedQty = qtyTotal is > 0 ? qtyTotal * achieved : null,
                };
            }).ToList();

        static Counts CountLeaves(MonitorSnapshot s, CalcNode n)
        {
            var c = new Counts();
            foreach (var l in s.Leaves(n))
            {
                double ev = ProgressCalculator.Ev(l, s.AsOf);
                if (ev >= 1 - 1e-9) c.Completed++; else if (ev > 0) c.InProgress++; else c.NotStarted++;
                if (ev < 1 - 1e-9 && l.Finish < s.AsOf) c.Overdue++;
            }
            return c;
        }

        /// <summary>
        /// How each phase is summed up in one quantity, following the original site's progress table.
        /// Override any of them with a project setting "Headline.{code}", e.g. "leaf:6.4", "sum:m", "min:km", "count:Acres", "money",
        /// or "setting:Acres:LandTotalAcres:LandAcquiredAcres".
        /// </summary>
        static readonly Dictionary<string, string> DefaultHeadlines = new()
        {
            ["1"] = "count:Acres", ["2"] = "min:km", ["3"] = "count:Acres", ["4"] = "setting:Acres:LandTotalAcres:LandAcquiredAcres",
            ["5"] = "sum:m", ["6"] = "leaf:6.4", ["7"] = "leaf:7.2", ["8"] = "money", ["11"] = "sum:month",
        };

        static HeadlineDto Headline(MonitorSnapshot s, CalcNode n, NodeRowDto row)
        {
            var spec = s.Settings.GetValueOrDefault("Headline." + row.Code) ?? DefaultHeadlines.GetValueOrDefault(row.Code);
            if (string.IsNullOrWhiteSpace(spec)) return null;
            var p = spec.Split(':');
            double Done(CalcNode l) => Math.Min(l.Total ?? 0, l.Entries.Where(e => e.Date <= s.AsOf && e.Qty.HasValue).Sum(e => e.Qty!.Value));
            List<CalcNode> InUnit(string u) => s.Leaves(n).Where(l => l.Kind == WorkItemKind.Quantity && l.Total > 0 && string.Equals(l.Unit, u, StringComparison.OrdinalIgnoreCase)).ToList();
            static double Num(string v) => double.TryParse(v, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var d) ? d : 0;
            switch (p[0])
            {
                case "count":
                    return new() { Unit = p.ElementAtOrDefault(1) ?? "Acres", Total = row.LeafCount, Done = row.CompletedLeaves, Basis = "Activities completed" };
                case "money":
                    return new() { Unit = "Rs Cr", Total = Math.Round(row.BudgetRs / 1e7, 2), Done = Math.Round(row.EarnedRs / 1e7, 2), Basis = "Value of work done, Rs crore" };
                case "sum":
                {
                    var ls = InUnit(p[1]); if (ls.Count == 0) return null;
                    return new() { Unit = p[1], Total = ls.Sum(l => l.Total!.Value), Done = ls.Sum(Done), Basis = "Total of " + string.Join(", ", ls.Select(l => l.Name)) };
                }
                case "min":
                {
                    // the same stretch passes through several stages: it is complete only when the last stage is
                    var ls = InUnit(p[1]); if (ls.Count == 0) return null;
                    return new() { Unit = p[1], Total = ls.Max(l => l.Total!.Value), Done = ls.Min(Done), Basis = "Length through every stage" };
                }
                case "leaf":
                {
                    var l = s.Leaves(n).FirstOrDefault(x => x.Code == p[1]); if (l is null || l.Total is not > 0) return null;
                    return new() { Unit = l.Unit, Total = l.Total!.Value, Done = Done(l), Basis = l.Name };
                }
                case "setting":
                {
                    if (p.Length < 4 || !s.Settings.ContainsKey(p[2])) return null;
                    return new() { Unit = p[1], Total = Num(s.Settings[p[2]]), Done = Num(s.Settings.GetValueOrDefault(p[3], "0")), Basis = "Project settings " + p[2] + " / " + p[3] };
                }
                default: return null;
            }
        }

        public sealed record BasisFns(Func<DateOnly, double> Ev, Func<DateOnly, double> Pv, DateOnly? Start, DateOnly? Finish);

        /// <summary>
        /// Progress and plan of a phase measured on its headline quantity, as functions of the date (for delay, forecast and the S-curve).
        /// Null for phases measured in money (their value-weighted progress already is the headline).
        /// </summary>
        public static BasisFns Basis(MonitorSnapshot s, CalcNode n, string code)
        {
            var spec = s.Settings.GetValueOrDefault("Headline." + code) ?? DefaultHeadlines.GetValueOrDefault(code);
            if (string.IsNullOrWhiteSpace(spec)) return null;
            var p = spec.Split(':');
            double Done(CalcNode l, DateOnly d) => Math.Min(l.Total ?? 0, l.Entries.Where(e => e.Date <= d && e.Qty.HasValue).Sum(e => e.Qty!.Value));
            double Pl(CalcNode l, DateOnly d) => ProgressCalculator.Planned(l.Start, l.Finish, d);
            List<CalcNode> InUnit(string u) => s.Leaves(n).Where(l => l.Kind == WorkItemKind.Quantity && l.Total > 0 && string.Equals(l.Unit, u, StringComparison.OrdinalIgnoreCase)).ToList();
            BasisFns Over(List<CalcNode> ls, Func<DateOnly, double> ev, Func<DateOnly, double> pv) =>
                new(ev, pv, ls.Where(l => l.Start.HasValue).Select(l => l.Start).DefaultIfEmpty(n.Start).Min(),
                            ls.Where(l => l.Finish.HasValue).Select(l => l.Finish).DefaultIfEmpty(n.Finish).Max());
            switch (p[0])
            {
                case "count":
                {
                    var ls = s.Leaves(n).ToList(); if (ls.Count == 0) return null;
                    return Over(ls, d => ls.Count(l => ProgressCalculator.Ev(l, d) >= 1 - 1e-9) / (double)ls.Count, d => ls.Sum(l => Pl(l, d)) / ls.Count);
                }
                case "sum":
                {
                    var ls = InUnit(p[1]); var tot = ls.Sum(l => l.Total!.Value); if (tot <= 0) return null;
                    return Over(ls, d => ls.Sum(l => Done(l, d)) / tot, d => ls.Sum(l => l.Total!.Value * Pl(l, d)) / tot);
                }
                case "min":
                {
                    var ls = InUnit(p[1]); if (ls.Count == 0) return null; var tot = ls.Max(l => l.Total!.Value);
                    return Over(ls, d => ls.Min(l => Done(l, d)) / tot, d => ls.Min(l => Pl(l, d)));
                }
                case "leaf":
                {
                    var l = s.Leaves(n).FirstOrDefault(x => x.Code == p[1]); if (l is null || l.Total is not > 0) return null;
                    return new(d => Done(l, d) / l.Total!.Value, d => Pl(l, d), l.Start, l.Finish);
                }
                case "setting":
                {
                    if (p.Length < 4 || !s.Settings.ContainsKey(p[2])) return null;
                    static double Num(string v) => double.TryParse(v, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var x) ? x : 0;
                    double tot = Num(s.Settings[p[2]]), done = Num(s.Settings.GetValueOrDefault(p[3], "0"));
                    if (tot <= 0) return null;
                    // a single figure kept in the settings: no history, so the same value applies on every date
                    return new(_ => Math.Clamp(done / tot, 0, 1), d => Pl(n, d), n.Start, n.Finish);
                }
                default: return null;
            }
        }

        /// <summary>The whole project as one row (weighted over the 11 phases).</summary>
        public static NodeRowDto OverallRow(MonitorSnapshot s)
        {
            var roots = s.WeightedPhases;
            var m = ProgressCalculator.Metrics(d => ProgressCalculator.Ev(roots, d), d => ProgressCalculator.Pv(roots, d),
                                               s.ProjectStart, s.ProjectFinish, s.AsOf, s.Thresholds);
            var row = new NodeRowDto
            {
                Id = 0, Code = "", Name = s.Settings.GetValueOrDefault("ShortName", "Whole project"), Kind = "Group",
                Ev = m.Ev, Pv = m.Pv, Sv = m.Sv, Spi = m.Spi, DelayDays = m.DelayDays, Rag = m.Rag.ToString(),
                PlannedStart = s.ProjectStart, PlannedFinish = s.ProjectFinish, WeightPct = 100, ProjectWeightPct = 100,
                BudgetRs = s.ContractValue, EarnedRs = s.ContractValue * m.Ev, ChildCount = roots.Count,
                LeafCount = roots.Sum(r => s.Leaves(r).Count()), CompletedLeaves = roots.Sum(r => CountLeaves(s, r).Completed),
                Status = m.Ev >= 1 ? "Completed" : m.Ev > 0 ? "In progress" : "Not started",
                LastUpdate = s.Entries.Where(e => e.State == EntryState.Verified).Select(e => (DateOnly?)e.Date).DefaultIfEmpty(null).Max(),
            };
            row.Periods = Periods(s.AsOf, d => ProgressCalculator.Ev(roots, d), d => ProgressCalculator.Pv(roots, d), s.ContractValue / 1e7);
            row.OneLiner = AbstractWriter.OneLiner(row);
            return row;
        }

        /// <summary>Forecast for the construction works (every weighted phase except DLP & Maintenance, which runs to 2032).</summary>
        static (DateOnly? planned, DateOnly? forecast, int? delay) WorksForecast(MonitorSnapshot s)
        {
            var works = s.WeightedPhases.Where(p => p.Finish.HasValue && p.Finish <= s.ProjectStart.AddYears(3)).ToList();
            if (works.Count == 0) return (null, null, null);
            double total = works.Sum(p => p.Share);
            double Ev(DateOnly d) => works.Sum(p => p.Share * ProgressCalculator.Ev(p, d)) / total;
            double Pv(DateOnly d) => works.Sum(p => p.Share * ProgressCalculator.Pv(p, d)) / total;
            var start = works.Min(p => p.Start!.Value); var finish = works.Max(p => p.Finish!.Value);
            var m = ProgressCalculator.Metrics(Ev, Pv, start, finish, s.AsOf, s.Thresholds);
            return (finish, m.ForecastFinish, m.DelayDays);
        }

        public List<SeriesPoint> Series(MonitorSnapshot s, CalcNode n)
        {
            var bf = n is not null && s.Items[n.Id].ParentId is null ? Basis(s, n, n.Code) : null;
            if (bf is not null)
            {
                var bs = bf.Start ?? s.ProjectStart; var bfin = bf.Finish ?? s.ProjectFinish;
                if (s.AsOf > bfin) bfin = s.AsOf;
                int st = Math.Max(1, (bfin.DayNumber - bs.DayNumber) / 120);
                var ds = ProgressCalculator.Timeline(bs, bfin, st);
                if (s.AsOf >= bs && s.AsOf <= bfin && !ds.Contains(s.AsOf)) { ds.Add(s.AsOf); ds.Sort(); }
                return ds.Select(d => new SeriesPoint(d, bf.Pv(d), d <= s.AsOf ? bf.Ev(d) : null, null)).ToList();
            }
            IReadOnlyList<CalcNode> cur = n is null ? s.WeightedPhases : new[] { n };
            IReadOnlyList<CalcNode> orig = s.OriginalPhases is null ? null
                : n is null ? s.OriginalPhases.Where(p => p.Counts).ToList() : FindIn(s.OriginalPhases, n.Id) is CalcNode o ? new[] { o } : null;
            double Sh(CalcNode x) => n is null ? x.Share : 1;
            var start = n?.Start ?? s.ProjectStart; var finish = n?.Finish ?? s.ProjectFinish;
            if (orig is not null)
            {
                var os = orig.Where(o => o.Start.HasValue).Select(o => o.Start!.Value).DefaultIfEmpty(start).Min();
                var of = orig.Where(o => o.Finish.HasValue).Select(o => o.Finish!.Value).DefaultIfEmpty(finish).Max();
                if (os < start) start = os; if (of > finish) finish = of;
            }
            if (s.AsOf > finish) finish = s.AsOf;
            int step = Math.Max(7, (finish.DayNumber - start.DayNumber) / 160 / 7 * 7);
            var dates = ProgressCalculator.Timeline(start, finish, step);
            if (s.AsOf >= start && s.AsOf <= finish && !dates.Contains(s.AsOf)) { dates.Add(s.AsOf); dates.Sort(); }
            return dates.Select(d => new SeriesPoint(d,
                cur.Sum(x => Sh(x) * ProgressCalculator.Pv(x, d)),
                d <= s.AsOf ? cur.Sum(x => Sh(x) * ProgressCalculator.Ev(x, d)) : null,
                orig?.Sum(x => Sh(x) * ProgressCalculator.Pv(x, d)))).ToList();
        }

        static CalcNode FindIn(IEnumerable<CalcNode> roots, int id)
        {
            foreach (var r in roots) { if (r.Id == id) return r; var f = FindIn(r.Children, id); if (f is not null) return f; }
            return null;
        }

        // ------------------------------------------------------------------ entries, issues, money

        public static List<EntryDto> EntryList(MonitorSnapshot s, IEnumerable<ProgressEntry> rows)
        {
            var list = rows.Where(e => s.Items.ContainsKey(e.WorkItemId)).OrderByDescending(e => e.Date).ThenByDescending(e => e.Id).ToList();
            var cum = new Dictionary<int, double>();
            foreach (var g in s.Entries.Where(e => e.State == EntryState.Verified).GroupBy(e => e.WorkItemId))
            {
                double run = 0;
                foreach (var e in g.OrderBy(e => e.Date).ThenBy(e => e.Id)) { run += (double)(e.Qty ?? 0); cum[e.Id] = run; }
            }
            return list.Select(e =>
            {
                var w = s.Items[e.WorkItemId];
                return new EntryDto
                {
                    Id = e.Id, WorkItemId = e.WorkItemId, ItemCode = w.Code, ItemName = w.Name, Unit = w.Unit, Date = e.Date,
                    Qty = (double?)e.Qty, Cumulative = w.Kind == WorkItemKind.Quantity && cum.TryGetValue(e.Id, out var c) ? c : null,
                    Step = e.StatusStep is int st ? ProgressCalculator.StepNames[Math.Clamp(st, 0, 4)] : null,
                    Remarks = e.Remarks, State = e.State.ToString(), Opening = e.IsOpeningBalance,
                    EnteredBy = e.EnteredBy, EnteredAt = e.EnteredAt, VerifiedBy = e.VerifiedBy, VerifiedAt = e.VerifiedAt, RejectReason = e.RejectReason,
                    Attachments = e.Attachments.Select(ToDto).ToList(),
                };
            }).ToList();
        }

        public static AttachmentDto ToDto(Attachment a) => new(a.Id, a.FileName, a.ContentType, a.Caption, a.Lat, a.Lng, a.UploadedAt, a.UploadedBy);

        public static IssueDto ToDto(MonitorSnapshot s, Issue i, bool details)
        {
            s.Items.TryGetValue(i.WorkItemId ?? -1, out var w);
            return new IssueDto
            {
                Id = i.Id, WorkItemId = i.WorkItemId, ItemCode = w?.Code, ItemName = w?.Name, Title = i.Title,
                Details = details ? i.Details : null, Owner = i.Owner, Severity = i.Severity, RaisedOn = i.RaisedOn, DueOn = i.DueOn,
                ClosedOn = i.ClosedOn, EscalatedTo = details ? i.EscalatedTo : null,
                AgeDays = Math.Max(0, (i.ClosedOn ?? s.AsOf).DayNumber - i.RaisedOn.DayNumber),
                PastDue = i.ClosedOn is null && i.DueOn < s.AsOf,
            };
        }

        public async Task<MoneyDto> MoneyAsync(MonitorSnapshot s)
        {
            var ms = await db.Milestones.AsNoTracking().OrderBy(m => m.No).ToListAsync();
            var pays = await db.Payments.AsNoTracking().OrderBy(p => p.BillDate).ToListAsync();
            var overall = OverallRow(s);
            var money = new MoneyDto
            {
                ContractValue = s.ContractValue,
                EarnedRs = overall.EarnedRs, EarnedPct = overall.Ev,
                PlannedRs = overall.Pv * s.ContractValue,
                BilledRs = pays.Where(p => p.BillDate <= s.AsOf).Sum(p => (double)p.Amount),
                PaidRs = pays.Where(p => p.PaidOn <= s.AsOf).Sum(p => (double)(p.PaidAmount ?? p.Amount)),
                CertifiedRs = ms.Sum(m => (double)m.AchievedAmount),
                CertifiedAsOn = ms.Max(m => m.AchievedAsOn),
                Payments = pays.Select(p => new PaymentDto(p.Id, p.BillNo, p.BillDate, p.Description, (double)p.Amount, p.PaidOn, (double?)p.PaidAmount, p.Status ?? (p.PaidOn != null ? "Paid" : "Submitted"))).ToList(),
            };
            money.BilledPct = money.BilledRs / s.ContractValue;
            money.CertifiedPct = money.CertifiedRs / s.ContractValue;
            money.Milestones = ms.Select(m => new MilestoneDto
            {
                No = m.No, Description = m.Description, Amount = (double)m.Amount, Percent = (double)m.Amount / s.ContractValue,
                TargetDate = m.TargetDate, AchievedAmount = (double)m.AchievedAmount, AchievedAsOn = m.AchievedAsOn, RevisedTargetDate = m.RevisedTargetDate,
                AchievedPct = m.Amount == 0 ? 0 : (double)(m.AchievedAmount / m.Amount),
                DaysToTarget = m.TargetDate.DayNumber - s.AsOf.DayNumber,
                Status = m.AchievedAmount >= m.Amount ? "Achieved" : m.TargetDate < s.AsOf ? "Overdue" : m.AchievedAmount > 0 ? "In progress" : "Not started",
            }).ToList();
            money.Notes.Add($"Earned value is the contract value of the physical work done, measured from site progress: {AbstractWriter.Crore(money.EarnedRs)} ({AbstractWriter.Pct(money.EarnedPct)}).");
            money.Notes.Add($"Billed is what the EPC contractor has claimed: {AbstractWriter.Crore(money.BilledRs)} ({AbstractWriter.Pct(money.BilledPct)}).");
            if (money.CertifiedRs > 0)
                money.Notes.Add($"Certified is the milestone value accepted in the milestone statement of {AbstractWriter.Date(money.CertifiedAsOn)}: {AbstractWriter.Crore(money.CertifiedRs)} ({AbstractWriter.Pct(money.CertifiedPct)}).");
            if (money.BilledRs > money.EarnedRs * 1.05)
                money.Notes.Add($"Billing is ahead of the measured work by {AbstractWriter.Crore(money.BilledRs - money.EarnedRs)}; check the bill against site measurements.");
            return money;
        }

        // ------------------------------------------------------------------ pages

        public async Task<SummaryDto> SummaryAsync(DateOnly? asOf, bool loggedIn)
        {
            var s = await SnapshotAsync(asOf);
            var overall = OverallRow(s);
            var (wPlanned, wForecast, wDelay) = WorksForecast(s);
            var phases = s.Phases.Select(p => Row(s, p)).ToList();
            var counts = new Counts();
            foreach (var p in s.WeightedPhases)
            {
                var c = CountLeaves(s, p);
                counts.Completed += c.Completed; counts.InProgress += c.InProgress; counts.NotStarted += c.NotStarted; counts.Overdue += c.Overdue;
            }
            var openIssues = await db.Issues.CountAsync(i => i.ClosedOn == null);
            var money = await MoneyAsync(s);
            foreach (var p in phases.Where(p => p.Kind == "Summary"))
            {
                if (p.Code == "9") { p.Ev = overall.Ev; p.Pv = overall.Pv; p.Spi = overall.Spi; p.DelayDays = overall.DelayDays; p.Rag = overall.Rag; p.OneLiner = $"{AbstractWriter.Pct(overall.Ev)} of the contract's work done against {AbstractWriter.Pct(overall.Pv)} planned."; }
                if (p.Code == "10") { p.Ev = money.BilledPct; p.Pv = overall.Pv; p.Rag = "NotDue"; p.OneLiner = $"{AbstractWriter.Crore(money.BilledRs)} billed ({AbstractWriter.Pct(money.BilledPct)}) against work worth {AbstractWriter.Crore(money.EarnedRs)} done."; }
            }

            var dto = new SummaryDto
            {
                AsOf = s.AsOf, Project = s.Settings, Overall = overall, Phases = phases, Counts = counts, Money = money,
                WorksPlannedFinish = wPlanned, WorksForecastFinish = wForecast, WorksDelayDays = wDelay,
                Series = Series(s, null), OpenIssues = openIssues,
                PendingVerification = loggedIn ? s.Entries.Count(e => e.State == EntryState.Draft) : 0,
                RecentUpdates = EntryList(s, s.Entries.Where(e => e.State == EntryState.Verified && !e.IsOpeningBalance)).Take(12).ToList(),
            };
            if (dto.RecentUpdates.Count < 6)
                dto.RecentUpdates = EntryList(s, s.Entries.Where(e => e.State == EntryState.Verified)).Take(12).ToList();
            dto.Critical = s.WeightedPhases.SelectMany(s.Leaves)
                .Select(l => Row(s, l)).Where(r => r.Status != "Completed" && (r.Overdue || r.Rag == "Red"))
                .OrderByDescending(r => r.ProjectWeightPct * (1 - r.Ev) * Math.Max(1, r.OverdueDays + (r.DelayDays ?? 0)))
                .Take(8).ToList();

            var allIssues = await db.Issues.AsNoTracking().ToListAsync();
            var milestones = await db.Milestones.AsNoTracking().ToListAsync();
            var diaries = await db.SiteDiaries.AsNoTracking().Where(d => d.Date > s.AsOf.AddDays(-8)).ToListAsync();
            dto.Alerts = AlertEngine.Run(s, allIssues, milestones, money.BilledRs, diaries);

            var a = dto.Abstract;
            a.Add($"As on {AbstractWriter.Date(s.AsOf)}, the project is {AbstractWriter.Pct(overall.Ev)} complete, measured by the contract value of the work done ({AbstractWriter.Crore(overall.EarnedRs)} of {AbstractWriter.Crore(s.ContractValue)}).");
            a.Add($"The approved plan called for {AbstractWriter.Pct(overall.Pv)} by today, so the project is {AbstractWriter.ScheduleClause(overall)}" +
                  (overall.Spi is double spi ? $" (SPI {spi:0.00})." : "."));
            if (wPlanned is not null)
                a.Add($"Construction is due to finish on {AbstractWriter.Date(wPlanned)} as per the approved plan.");
            a.Add($"Of {counts.Total} measurable activities, {counts.Completed} are completed, {counts.InProgress} in progress and {counts.NotStarted} not started; {counts.Overdue} are past their planned finish date.");
            var red = phases.Where(p => p.Kind != "Summary" && p.Rag == "Red").Select(p => p.Name).ToList();
            if (red.Count > 0) a.Add("Phases needing attention: " + string.Join(", ", red) + ".");
            a.Add($"Billed so far: {AbstractWriter.Crore(money.BilledRs)} ({AbstractWriter.Pct(money.BilledPct)} of the contract).");
            return dto;
        }

        public async Task<NodeDetailDto> NodeAsync(int id, DateOnly? asOf, bool loggedIn)
        {
            var s = await SnapshotAsync(asOf);
            if (!s.Nodes.TryGetValue(id, out var n)) return null;
            var row = Row(s, n);
            var sub = s.SubtreeIds(n);
            var issues = await db.Issues.AsNoTracking().Where(i => i.WorkItemId != null && sub.Contains(i.WorkItemId.Value))
                .OrderBy(i => i.ClosedOn != null).ThenByDescending(i => i.RaisedOn).ToListAsync();
            var children = n.Children.Select(c => Row(s, c)).ToList();
            var counts = n.IsLeaf ? null : CountLeaves(s, n);
            RatesDto rates = null;
            if (n.Kind == WorkItemKind.Quantity && n.Total is > 0)
            {
                var r = ProgressCalculator.Rates(n, s.AsOf);
                rates = new RatesDto
                {
                    Done = r.Done, Remaining = r.Remaining, DaysLeft = r.DaysLeft, RequiredPerDay = r.RequiredPerDay,
                    Last7PerDay = r.Last7PerDay, Last30PerDay = r.Last30PerDay, RateUsed = r.RateUsed, RateBasis = r.RateBasis,
                    ForecastFinish = r.ForecastFinish, ForecastSlipDays = r.ForecastSlipDays,
                };
                if (r.ForecastFinish.HasValue) row.ForecastFinish = r.ForecastFinish;
            }
            var entryRows = s.Entries.Where(e => sub.Contains(e.WorkItemId) && (loggedIn ? e.State != EntryState.Rejected : e.State == EntryState.Verified));
            var detail = new NodeDetailDto
            {
                AsOf = s.AsOf, Node = row, Breadcrumb = s.PathTo(id), Children = children, Counts = counts, Rates = rates,
                Series = n.Counts ? Series(s, n) : Series(s, null),
                Entries = EntryList(s, entryRows).Take(n.IsLeaf ? 200 : 60).ToList(),
                Issues = issues.Select(i => ToDto(s, i, loggedIn)).ToList(),
                Photos = s.Entries.Where(e => sub.Contains(e.WorkItemId) && e.State == EntryState.Verified)
                    .SelectMany(e => e.Attachments).Where(a => a.ContentType?.StartsWith("image/") == true).Select(ToDto).ToList(),
                View = n.Kind == WorkItemKind.Summary ? (row.Code == "10" ? "financial" : "physical")
                     : row.Code switch { "2" => "designs", "4" => "land", "8" => "construction", _ => null },
            };
            if (n.Kind == WorkItemKind.Summary)
            {
                // Physical / Financial progress pages: the phases are the "sub-items"
                var overall = OverallRow(s);
                detail.Children = s.WeightedPhases.Select(p => Row(s, p)).ToList();
                detail.Counts = new Counts();
                foreach (var p in s.WeightedPhases) { var c = CountLeaves(s, p); detail.Counts.Completed += c.Completed; detail.Counts.InProgress += c.InProgress; detail.Counts.NotStarted += c.NotStarted; detail.Counts.Overdue += c.Overdue; }
                detail.Abstract = AbstractWriter.ForNode(overall, s.AsOf, detail.Counts, null, detail.Children, issues.Count(i => i.ClosedOn is null));
                detail.Node.Ev = overall.Ev; detail.Node.Pv = overall.Pv; detail.Node.Spi = overall.Spi; detail.Node.DelayDays = overall.DelayDays;
                detail.Node.Rag = overall.Rag; detail.Node.PlannedStart = overall.PlannedStart; detail.Node.PlannedFinish = overall.PlannedFinish;
                detail.Node.EarnedRs = overall.EarnedRs; detail.Node.BudgetRs = s.ContractValue;
                detail.Entries = EntryList(s, s.Entries.Where(e => e.State == EntryState.Verified)).Take(60).ToList();
            }
            else
                detail.Abstract = AbstractWriter.ForNode(row, s.AsOf, counts, rates, children, issues.Count(i => i.ClosedOn is null));

            if (detail.View == "designs")
            {
                var designs = s.Leaves(n).Select(l => Row(s, l)).ToList();
                var approvals = s.Phases.FirstOrDefault(p => s.Items[p.Id].Code == "3") is CalcNode ap ? s.Leaves(ap).Select(l => Row(s, l)).ToList() : new();
                detail.Buckets = new()
                {
                    new("Completed designs", designs.Count(d => d.Status == "Completed"), designs.Where(d => d.Status == "Completed").Select(d => d.Name).ToList(), "success"),
                    new("Approved", approvals.Count(d => d.Status == "Completed"), approvals.Where(d => d.Status == "Completed").Select(d => d.Name).ToList(), "primary"),
                    new("Pending", designs.Count(d => d.Status != "Completed") + approvals.Count(d => d.Status != "Completed"),
                        designs.Concat(approvals).Where(d => d.Status != "Completed").Select(d => $"{d.Name} ({AbstractWriter.Pct(d.Ev)})").ToList(), "warning"),
                };
            }
            return detail;
        }

        public async Task<List<GanttRowDto>> GanttAsync(DateOnly? asOf, int? rootId, int maxDepth)
        {
            var s = await SnapshotAsync(asOf);
            var rows = new List<GanttRowDto>();
            void Add(CalcNode n, int depth)
            {
                if (!n.Counts) return;
                var w = s.Items[n.Id];
                var m = ProgressCalculator.Metrics(n, s.AsOf, s.Thresholds);
                var sub = s.SubtreeIds(n);
                rows.Add(new GanttRowDto
                {
                    Id = n.Id, ParentId = w.ParentId, Code = w.Code, Name = w.Name, Depth = depth, IsLeaf = n.IsLeaf,
                    BaselineStart = n.Start, BaselineFinish = n.Finish,
                    RevisedStart = n.IsLeaf ? w.PlannedStart : null, RevisedFinish = n.IsLeaf ? w.PlannedFinish : null,
                    ActualStart = s.Entries.Where(e => e.State == EntryState.Verified && sub.Contains(e.WorkItemId) && !e.IsOpeningBalance && ((e.Qty ?? 0) > 0 || (e.StatusStep ?? 0) > 0))
                        .Select(e => (DateOnly?)e.Date).DefaultIfEmpty(null).Min(),
                    ForecastFinish = m.ForecastFinish, Ev = m.Ev, Pv = m.Pv, Rag = m.Rag.ToString(),
                    ActualFinish = ActualFinish(s, n), WorkUpfront = (double?)w.WorkUpfront,
                });
                if (depth == 0 && w.ParentId is null) { var pr = Row(s, n); rows[^1].Ev = pr.Ev; rows[^1].Pv = pr.Pv; rows[^1].Rag = pr.Rag; rows[^1].ForecastFinish = pr.ForecastFinish; }
                if (depth < maxDepth) foreach (var c in n.Children) Add(c, depth + 1);
            }
            if (rootId is int r && s.Nodes.TryGetValue(r, out var root)) Add(root, 0);
            else foreach (var p in s.Phases) Add(p, 0);
            return rows;
        }

        /// <summary>
        /// The day an item was recorded 100% complete, when that day is known: the date of the verified entry that completed it,
        /// unless that entry is an opening balance carried over from the old site (lump of earlier work, real date unknown).
        /// A group is finished on the last of its leaves' finish days, when all are known.
        /// </summary>
        static DateOnly? ActualFinish(MonitorSnapshot s, CalcNode n)
        {
            if (!n.IsLeaf)
            {
                var leaves = s.Leaves(n).ToList();
                if (leaves.Count == 0) return null;
                var f = leaves.Select(l => ActualFinish(s, l)).ToList();
                return f.All(x => x.HasValue) ? f.Max() : null;
            }
            foreach (var d in n.Entries.Where(e => e.Date <= s.AsOf).Select(e => e.Date).Distinct().OrderBy(d => d))
                if (ProgressCalculator.Physical(n, d) >= 1 - 1e-9)
                    return n.Entries.Where(e => e.Date == d).All(e => e.Opening) ? null : d;
            return null;
        }

        /// <summary>Default order in which a viaduct is built, bottom-up (piles first, wearing coat last).</summary>
        public const string DefaultStages = "8.1.1.1,8.1.2,8.2.1,8.2.2,8.2.3,8.2.4,8.4.1,8.4.2,8.4.3,8.4.4,8.4.5,8.4.6";

        /// <summary>
        /// Structure-stage ladder, the way metro and flyover projects report a viaduct (MMRDA, Pune, Nagpur metro):
        /// count done against total for each stage, in construction order. Stages are the setting "StructureStages" (codes).
        /// </summary>
        public async Task<List<NodeRowDto>> StagesAsync(DateOnly? asOf)
        {
            var s = await SnapshotAsync(asOf);
            var codes = (s.Settings.GetValueOrDefault("StructureStages") is { Length: > 0 } v ? v : DefaultStages)
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            var byCode = s.Items.Values.Where(w => !w.IsDeleted).GroupBy(w => w.Code).ToDictionary(g => g.Key, g => g.First());
            return codes.Where(byCode.ContainsKey).Select(c => byCode[c])
                .Where(w => s.Nodes.TryGetValue(w.Id, out var n) && n.Counts)
                .Select(w => Row(s, s.Nodes[w.Id])).ToList();
        }

        public async Task<object> SCurveAsync(DateOnly? asOf, int? id)
        {
            var s = await SnapshotAsync(asOf);
            CalcNode n = id is int i && s.Nodes.TryGetValue(i, out var x) && x.Counts ? x : null;
            var pays = await db.Payments.AsNoTracking().OrderBy(p => p.BillDate).ToListAsync();
            var series = Series(s, n);
            return new
            {
                AsOf = s.AsOf, Title = n is null ? "Whole project" : $"{s.Items[n.Id].Code} {s.Items[n.Id].Name}",
                Series = series,
                Billed = n is null ? series.Where(p => p.Date <= s.AsOf).Select(p => new { p.Date, Pct = pays.Where(b => b.BillDate <= p.Date).Sum(b => (double)b.Amount) / s.ContractValue }) : null,
            };
        }

        public async Task<List<AlertDto>> AlertsAsync(DateOnly? asOf)
        {
            var s = await SnapshotAsync(asOf);
            var money = await MoneyAsync(s);
            var diaries = await db.SiteDiaries.AsNoTracking().Where(d => d.Date > s.AsOf.AddDays(-8)).ToListAsync();
            return AlertEngine.Run(s, await db.Issues.AsNoTracking().ToListAsync(), await db.Milestones.AsNoTracking().ToListAsync(), money.BilledRs, diaries);
        }

        // ------------------------------------------------------------------ reports

        public async Task<ReportDto> ReportAsync(string type, DateOnly? asOf, DateOnly? from, DateOnly? to)
        {
            var s = await SnapshotAsync(asOf ?? to);
            var t = s.AsOf;
            var leaves = s.WeightedPhases.SelectMany(p => s.Leaves(p).Select(l => (phase: s.Items[p.Id].Name, leaf: l))).ToList();
            string P(double f) => AbstractWriter.Pct(f);
            string D(DateOnly? d) => AbstractWriter.Date(d);
            // where an item stands, in plain words (as the website's status badges): never "not due"
            string StatusText(NodeRowDto r) =>
                r.Status == "Completed" || r.Rag == "Complete" ? "Completed"
                : r.Rag == "NotDue" ? (r.PlannedStart is null || r.PlannedStart <= t ? "Not started" : "Starts " + D(r.PlannedStart))
                : r.Overdue ? $"{r.OverdueDays} days past finish"
                : (r.DelayDays ?? 0) > 3 ? $"{r.DelayDays} days behind" : "On schedule";
            var rep = new ReportDto { Type = type, From = from ?? t, To = to ?? t };

            switch (type)
            {
                case "delayed":
                    rep.Title = "Delayed and overdue activities";
                    rep.Columns = new() { "Code", "Activity", "Phase", "Planned finish", "Done", "Planned", "Behind by (days)", "Overdue (days)" };
                    foreach (var (phase, l) in leaves)
                    {
                        var r = Row(s, l);
                        if (r.Status == "Completed" || !(r.Overdue || r.Rag is "Red" or "Amber")) continue;
                        rep.Rows.Add(new() { r.Code, r.Name, phase, D(r.PlannedFinish), P(r.Ev), P(r.Pv), Math.Max(0, r.DelayDays ?? 0), r.OverdueDays });
                    }
                    rep.Rows = rep.Rows.OrderByDescending(x => (int)x[7]).ThenByDescending(x => (int)x[6]).ToList();
                    rep.Notes.Add("Behind by = today minus the date on which the plan reached the progress achieved (earned schedule).");
                    break;

                case "lookahead":
                    var end = t.AddDays(21);
                    rep.Title = $"3-week look-ahead ({D(t)} to {D(end)})";
                    rep.From = t; rep.To = end;
                    rep.Columns = new() { "Code", "Activity", "Phase", "Planned start", "Planned finish", "Done", "Planned by " + D(end), "Need per day", "Unit" };
                    foreach (var (phase, l) in leaves)
                    {
                        if (l.Start is null || l.Finish is null || l.Start > end || ProgressCalculator.Ev(l, t) >= 1) continue;
                        if (l.Finish < t) continue; // overdue items are in the delayed report
                        var r = Row(s, l);
                        var rate = l.Kind == WorkItemKind.Quantity && l.Total > 0 ? ProgressCalculator.Rates(l, t).RequiredPerDay : null;
                        rep.Rows.Add(new() { r.Code, r.Name, phase, D(l.Start), D(l.Finish), P(r.Ev), P(ProgressCalculator.Planned(l.Start, l.Finish, end)), rate is null ? "-" : rate.Value.ToString("0.###"), l.Unit ?? "" });
                    }
                    rep.Rows = rep.Rows.OrderBy(x => x[3]).ToList();
                    break;

                case "daily":
                case "weekly":
                case "monthly":
                    var (f, e) = type switch
                    {
                        "daily" => (from ?? t, to ?? t),
                        // the week that holds the date, as "This week" and the work calendar count it (was the last 7 days)
                        "weekly" => (from ?? PeriodBounds("week", to ?? t).From, to ?? t),
                        _ => (from ?? new DateOnly(t.Year, t.Month, 1), to ?? t),
                    };
                    rep.From = f; rep.To = e;
                    rep.Title = $"{char.ToUpper(type[0])}{type[1..]} progress report, {D(f)} to {D(e)}";
                    rep.Columns = new() { "Code", "Activity", "Phase", "Unit", "Done in period", "Done to date", "Total", "Progress", "Planned", "Status" };
                    var inPeriod = s.Entries.Where(x => x.State == EntryState.Verified && x.Date >= f && x.Date <= e).GroupBy(x => x.WorkItemId).ToDictionary(g => g.Key, g => g.ToList());
                    foreach (var (phase, l) in leaves)
                    {
                        if (!inPeriod.TryGetValue(l.Id, out var list)) continue;
                        var r = Row(s, l);
                        var period = l.Kind == WorkItemKind.Quantity ? AbstractWriter.Num(list.Sum(x => (double)(x.Qty ?? 0))) : ProgressCalculator.StepNames[list.OrderBy(x => x.Date).ThenBy(x => x.Id).Last().StatusStep ?? 0];   // the latest stage by date, not by row order
                        rep.Rows.Add(new() { r.Code, r.Name, phase, r.Unit ?? "", period, r.Done is null ? r.Step : AbstractWriter.Num(r.Done), AbstractWriter.Num(r.Total), P(r.Ev), P(r.Pv), r.Status });
                    }
                    if (rep.Rows.Count == 0) rep.Notes.Add("No verified progress was recorded in this period.");
                    var ov = OverallRow(s);
                    var start = ProgressCalculator.Ev(s.WeightedPhases, f.AddDays(-1));
                    rep.Notes.Add($"Whole project: {P(ov.Ev)} complete on {D(e)} ({P(ov.Ev - start)} added in this period); planned {P(ov.Pv)}.");
                    break;

                case "milestones":
                    var money = await MoneyAsync(s);
                    rep.Title = "Contract milestones and payment status";
                    rep.Columns = new() { "No", "Milestone", "Share", "Amount", "Target date", "Certified", "Certified %", "Status" };
                    foreach (var m in money.Milestones)
                        rep.Rows.Add(new() { m.No, m.Description, P(m.Percent), AbstractWriter.Crore(m.Amount), D(m.TargetDate), AbstractWriter.Crore(m.AchievedAmount), P(m.AchievedPct), m.Status });
                    rep.Notes.AddRange(money.Notes);
                    break;

                default: // status: every item with its figures
                    rep.Title = "Overall status of all activities";
                    rep.Columns = new() { "Code", "Activity", "Weight in parent", "Share of contract", "Done", "Planned", "SPI", "Behind by (days)", "Status", "Start – finish" };
                    void Walk(CalcNode n)
                    {
                        if (!n.Counts) return;
                        var r = Row(s, n);
                        rep.Rows.Add(new() { new string(' ', r.Depth * 2) + r.Code, r.Name, $"{r.WeightPct:0.##}%", $"{r.ProjectWeightPct:0.###}%", P(r.Ev), P(r.Pv), r.Spi is null ? "-" : r.Spi.Value.ToString("0.00"), r.Status == "Completed" ? 0 : Math.Max(0, r.DelayDays ?? 0), // finished work is not behind (user, 13-12-2026)
                            // ahead of plan (earned schedule < 0): "Behind by" shows 0 and the status says how far ahead (user, 13-12-2026)
                            r.DelayDays is < 0 && r.Status != "Completed" ? $"{-r.DelayDays.Value} days ahead" : StatusText(r), $"{D(r.PlannedStart)} – {D(r.PlannedFinish)}" });
                        foreach (var c in n.Children) Walk(c);
                    }
                    foreach (var p in s.Phases) Walk(p);
                    break;
            }
            return rep;
        }
    }
}

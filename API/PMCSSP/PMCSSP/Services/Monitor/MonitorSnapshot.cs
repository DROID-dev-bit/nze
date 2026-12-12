using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>
    /// The whole work breakdown tree loaded from SQL Server and prepared for the calculator.
    /// Only verified entries count; planned progress uses the current baseline's dates.
    /// </summary>
    public sealed class MonitorSnapshot
    {
        public DateOnly AsOf { get; init; }
        public Dictionary<int, WorkItem> Items { get; } = new();
        public Dictionary<int, CalcNode> Nodes { get; } = new();
        public Dictionary<int, int?> ParentOf { get; } = new();
        public List<CalcNode> Phases { get; } = new();
        public Dictionary<int, double> ProjectShare { get; } = new();
        /// <summary>The same tree with the first (original) baseline's dates, when the plan has been re-baselined.</summary>
        public List<CalcNode> OriginalPhases { get; private set; }
        public Dictionary<int, (DateOnly? Start, DateOnly? Finish)> BaselineDates { get; } = new();
        public List<ProgressEntry> Entries { get; init; } = new();
        public Dictionary<string, string> Settings { get; init; } = new();
        public double ContractValue { get; init; }
        public RagThresholds Thresholds { get; init; } = new();

        public static DateOnly IndiaToday()
        {
            var ist = TimeZoneInfo.FindSystemTimeZoneById("India Standard Time");
            return DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, ist));
        }

        public static async Task<MonitorSnapshot> LoadAsync(PMCSSPDbContext db, DateOnly? asOf = null)
        {
            var settings = await db.ProjectSettings.AsNoTracking().ToDictionaryAsync(s => s.Key, s => s.Value);
            double D(string k, double d) => settings.TryGetValue(k, out var v) && double.TryParse(v, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var x) ? x : d;

            var items = await db.WorkItems.AsNoTracking().Where(w => !w.IsDeleted).OrderBy(w => w.SortOrder).ThenBy(w => w.Id).ToListAsync();
            var entries = await db.ProgressEntries.AsNoTracking().Include(e => e.Attachments).ToListAsync();
            var baselines = await db.Baselines.AsNoTracking().OrderBy(b => b.Id).Select(b => new { b.Id, b.IsCurrent }).ToListAsync();
            var current = baselines.LastOrDefault(b => b.IsCurrent)?.Id ?? baselines.LastOrDefault()?.Id;
            var first = baselines.FirstOrDefault()?.Id;
            var baseItems = current is null ? new() : await db.BaselineItems.AsNoTracking().Where(b => b.BaselineId == current).ToDictionaryAsync(b => b.WorkItemId);
            var origItems = first is null || first == current ? null : await db.BaselineItems.AsNoTracking().Where(b => b.BaselineId == first).ToDictionaryAsync(b => b.WorkItemId);

            var snap = new MonitorSnapshot
            {
                AsOf = asOf ?? IndiaToday(),
                Entries = entries,
                Settings = settings,
                ContractValue = D("ContractValue", 3518973200),
                Thresholds = new RagThresholds(D("RagGreen", 0.95), D("RagAmber", 0.85)),
            };

            // drop items whose parent chain is deleted
            var alive = items.ToDictionary(i => i.Id);
            bool Reachable(WorkItem w) { var p = w.ParentId; while (p.HasValue) { if (!alive.TryGetValue(p.Value, out var pw)) return false; p = pw.ParentId; } return true; }
            foreach (var w in items.Where(Reachable)) { snap.Items[w.Id] = w; snap.ParentOf[w.Id] = w.ParentId; }
            foreach (var w in snap.Items.Values)
            {
                baseItems.TryGetValue(w.Id, out var bi);
                snap.BaselineDates[w.Id] = (bi?.PlannedStart ?? w.PlannedStart, bi?.PlannedFinish ?? w.PlannedFinish);
            }

            var targets = (await db.PlanTargets.AsNoTracking().ToListAsync()).GroupBy(t => t.WorkItemId)
                .ToDictionary(g => g.Key, g => g.OrderBy(t => t.From).Select(t => new CalcTarget(t.From, t.To, (double)t.Qty)).ToList());
            var verified = entries.Where(e => e.State == EntryState.Verified).GroupBy(e => e.WorkItemId)
                .ToDictionary(g => g.Key, g => g.OrderBy(e => e.Date).ThenBy(e => e.Id)
                    .Select(e => new CalcEntry(e.Date, (double?)e.Qty, e.StatusStep, e.IsOpeningBalance)).ToList());

            List<CalcNode> Build(Func<WorkItem, (DateOnly?, DateOnly?)> dates, Dictionary<int, CalcNode> index)
            {
                foreach (var w in snap.Items.Values)
                {
                    var (s, f) = dates(w);
                    index[w.Id] = new CalcNode
                    {
                        Id = w.Id, Code = w.Code, Name = w.Name, Unit = w.Unit, Kind = w.Kind,
                        Weight = (double?)w.Weight, Total = (double?)w.TotalQty, Start = s, Finish = f,
                        Entries = verified.TryGetValue(w.Id, out var v) ? v : new(),
                        Targets = targets.TryGetValue(w.Id, out var tg) ? tg : new(),
                    };
                }
                var roots = new List<CalcNode>();
                foreach (var w in snap.Items.Values)
                {
                    if (w.ParentId is int p && index.TryGetValue(p, out var parent)) parent.Children.Add(index[w.Id]);
                    else if (w.ParentId is null) roots.Add(index[w.Id]);
                }
                ProgressCalculator.Prepare(roots);
                return roots;
            }

            snap.Phases.AddRange(Build(w => snap.BaselineDates[w.Id], snap.Nodes));
            if (origItems is not null)
                snap.OriginalPhases = Build(w => origItems.TryGetValue(w.Id, out var o) ? (o.PlannedStart, o.PlannedFinish) : snap.BaselineDates[w.Id], new());

            void Share(CalcNode n, double s) { snap.ProjectShare[n.Id] = s * n.Share; foreach (var c in n.Children) Share(c, s * n.Share); }
            foreach (var p in snap.Phases) Share(p, 1);
            return snap;
        }

        public IEnumerable<CalcNode> Leaves(CalcNode n) =>
            n.IsLeaf ? (n.Counts ? new[] { n } : Array.Empty<CalcNode>()) : n.Children.SelectMany(Leaves);

        public IEnumerable<CalcNode> Descendants(CalcNode n) => n.Children.SelectMany(c => new[] { c }.Concat(Descendants(c)));

        public HashSet<int> SubtreeIds(CalcNode n) => new(new[] { n.Id }.Concat(Descendants(n).Select(d => d.Id)));

        public List<Crumb> PathTo(int id)
        {
            var path = new List<Crumb>();
            int? cur = id;
            while (cur is int c && Items.TryGetValue(c, out var w)) { path.Insert(0, new Crumb(w.Id, w.Code, w.Name)); cur = ParentOf[c]; }
            return path;
        }

        public int DepthOf(int id) => PathTo(id).Count - 1;

        /// <summary>Phases that carry weight (all except the summary pages).</summary>
        public List<CalcNode> WeightedPhases => Phases.Where(p => p.Counts).ToList();

        public DateOnly ProjectStart => WeightedPhases.Where(p => p.Start.HasValue).Select(p => p.Start!.Value).DefaultIfEmpty(AsOf).Min();
        public DateOnly ProjectFinish => WeightedPhases.Where(p => p.Finish.HasValue).Select(p => p.Finish!.Value).DefaultIfEmpty(AsOf).Max();
    }
}

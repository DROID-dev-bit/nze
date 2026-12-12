using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>Where a day's drawing and everything built from it is kept: {content root}/drawings/{yyyy-MM-dd}/.</summary>
    public sealed class DrawingStore(IWebHostEnvironment env)
    {
        public string Root => Path.Combine(env.ContentRootPath, "drawings");
        public string Dir(DateOnly d) => Path.Combine(Root, d.ToString("yyyy-MM-dd"));
        public string Tools => Path.Combine(env.ContentRootPath, "Tools", "drawings");
        /// <summary>Files the website may show (view only): the 3D scene data and the sheet pictures.</summary>
        public static readonly Dictionary<string, string> Public = new()
        {
            ["utility.json"] = "application/json", ["sheet.jpg"] = "image/jpeg", ["sheet-thumb.jpg"] = "image/jpeg", ["sheet-card.jpg"] = "image/jpeg",
        };
    }

    /// <summary>
    /// Reads each uploaded drawing in the background, one at a time: rebuilds the 3D utility scene from the DXF
    /// (Tools/drawings/build_utility.py), renders the sheet from the PDF (render_sheet.py), records what the drawing says
    /// and what changed since the previous one, and turns a rise in finished piles into a draft entry for PMC to verify.
    /// </summary>
    public sealed class DrawingPipeline(IServiceScopeFactory scopes, DrawingStore store, IConfiguration cfg, ILogger<DrawingPipeline> log) : BackgroundService
    {
        readonly Channel<int> queue = Channel.CreateUnbounded<int>();
        static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);
        public const string PilesCode = "8.1.1.1";

        public void Enqueue(int id) => queue.Writer.TryWrite(id);

        protected override async Task ExecuteAsync(CancellationToken stop)
        {
            // anything left half-done by a restart is read again
            using (var scope = scopes.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<PMCSSPDbContext>();
                foreach (var id in await db.DailyDrawings.Where(d => !d.IsDeleted && (d.State == DrawingState.Queued || d.State == DrawingState.Processing)).Select(d => d.Id).ToListAsync(stop))
                    Enqueue(id);
            }
            await foreach (var id in queue.Reader.ReadAllAsync(stop))
            {
                try { await ProcessAsync(id, stop); }
                catch (Exception e) when (e is not OperationCanceledException) { log.LogError(e, "Drawing {Id} failed", id); }
            }
        }

        async Task ProcessAsync(int id, CancellationToken stop)
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<PMCSSPDbContext>();
            var d = await db.DailyDrawings.FindAsync([id], stop);
            if (d is null || d.IsDeleted) return;
            var dir = store.Dir(d.Date);
            var sb = new StringBuilder();
            d.State = DrawingState.Processing; d.Log = null; await db.SaveChangesAsync(stop);
            try
            {
                var py = cfg["Drawings:Python"] is { Length: > 0 } p ? p : "python";
                var ok = await RunAsync(py, Path.Combine(store.Tools, "build_utility.py"), dir, sb, TimeSpan.FromMinutes(15), stop);
                if (!ok || !File.Exists(Path.Combine(dir, "utility.json"))) throw new InvalidOperationException("The DXF could not be read. See the log.");
                if (File.Exists(Path.Combine(dir, "source.pdf")) && !await RunAsync(py, Path.Combine(store.Tools, "render_sheet.py"), dir, sb, TimeSpan.FromMinutes(5), stop))
                    sb.AppendLine("The PDF sheet could not be rendered; the 3D and the figures are still up to date.");

                var summary = Summarise(dir);
                d.SummaryJson = summary.ToJsonString();
                var prev = await db.DailyDrawings.AsNoTracking()
                    .Where(x => !x.IsDeleted && x.State == DrawingState.Ready && x.Date < d.Date && x.Id != d.Id)
                    .OrderByDescending(x => x.Date).FirstOrDefaultAsync(stop);
                d.ChangeJson = prev?.SummaryJson is { } ps ? Compare(JsonNode.Parse(ps)!.AsObject(), summary, prev.Date).ToJsonString() : null;
                d.DraftEntryId = await DraftPilesAsync(db, d, summary, sb, stop);
                d.State = DrawingState.Ready; d.ProcessedAt = DateTime.UtcNow;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                sb.AppendLine("FAILED: " + e.Message);
                d.State = DrawingState.Failed; d.ProcessedAt = DateTime.UtcNow;
            }
            d.Log = Tail(sb.ToString(), 12000);
            db.AuditLogs.Add(new AuditLog { User = "drawing-pipeline", Action = "drawing-" + d.State.ToString().ToLowerInvariant(), Entity = "DailyDrawing", EntityId = d.Id, After = d.SummaryJson });
            await db.SaveChangesAsync(stop);
        }

        static string Tail(string s, int n) => s.Length <= n ? s : "…" + s[^n..];

        async Task<bool> RunAsync(string py, string script, string dir, StringBuilder sb, TimeSpan limit, CancellationToken stop)
        {
            sb.AppendLine($"> {Path.GetFileName(script)}");
            var psi = new ProcessStartInfo(py) { WorkingDirectory = Path.GetDirectoryName(script)!, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true };
            psi.ArgumentList.Add("-X"); psi.ArgumentList.Add("utf8"); psi.ArgumentList.Add(script); psi.ArgumentList.Add(dir);
            psi.Environment["PYTHONIOENCODING"] = "utf-8";
            using var p = Process.Start(psi) ?? throw new InvalidOperationException("Python could not be started (set Drawings:Python).");
            var outT = p.StandardOutput.ReadToEndAsync(stop); var errT = p.StandardError.ReadToEndAsync(stop);
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(stop); cts.CancelAfter(limit);
            try { await p.WaitForExitAsync(cts.Token); }
            catch (OperationCanceledException) when (!stop.IsCancellationRequested) { try { p.Kill(true); } catch { } sb.AppendLine("Timed out."); return false; }
            sb.AppendLine(Tail(await outT, 4000)); var err = await errT; if (err.Length > 0) sb.AppendLine(Tail(err, 4000));
            return p.ExitCode == 0;
        }

        // ---------------------------------------------------------------- what the drawing says

        /// <summary>The figures the website shows from one drawing (camelCase JSON).</summary>
        public static JsonObject Summarise(string dir)
        {
            var u = JsonNode.Parse(File.ReadAllText(Path.Combine(dir, "utility.json")))!.AsObject();
            var s = File.Exists(Path.Combine(dir, "utility_summary.json")) ? JsonNode.Parse(File.ReadAllText(Path.Combine(dir, "utility_summary.json")))!.AsObject() : new JsonObject();
            var piles = u["piles"]!.AsArray();
            int Count(string st) => piles.Count(p => (string)p!["s"]! == st);
            var piers = new JsonObject();
            foreach (var g in piles.GroupBy(p => (string)p!["pier"] ?? "").Where(g => g.Key.Length > 0).OrderBy(g => g.Key))
                piers[g.Key] = new JsonObject
                {
                    ["finished"] = g.Count(p => (string)p!["s"]! == "done"), ["darkGreen"] = g.Count(p => (string)p!["s"]! == "done84"),
                    ["blocked"] = g.Count(p => (string)p!["s"]! == "blocked"), ["total"] = g.Count(),
                };
            var table = s["status_table"]?.AsObject() ?? new JsonObject();
            int? T(string prefix) { foreach (var kv in table) if (kv.Key.StartsWith(prefix)) return (int?)kv.Value; return null; }
            var inRow = s["in_proposed_row"]?.AsObject();
            var byType = new JsonObject(); int total = 0, row = 0;
            foreach (var kv in s["field_counts"]?.AsObject() ?? new JsonObject())
            {
                var c = (int)kv.Value!; var r = (int?)inRow?[kv.Key]?["inside"] ?? 0;
                byType[kv.Key] = new JsonObject { ["count"] = c, ["inRow"] = r }; total += c; row += r;
            }
            var pipe = u["summary"]?["pipe"]; var near = s["reconciliation"]?["red_piles_near_pipeline"];
            return new JsonObject
            {
                ["statusTable"] = new JsonObject { ["totalCompleted"] = T("TOTAL COMPLETED"), ["workFront"] = T("WORK FRONT") },
                ["piles"] = new JsonObject { ["finished"] = Count("done"), ["darkGreen"] = Count("done84"), ["blocked"] = Count("blocked"), ["noStatus"] = Count("none"), ["total"] = piles.Count },
                ["blockedNearPipe"] = new JsonObject { ["within1m"] = (int?)near?["within_1m"], ["within3m"] = (int?)near?["within_3m"] },
                ["utilities"] = new JsonObject { ["total"] = total, ["inRow"] = row, ["byType"] = byType },
                ["pipeline"] = new JsonObject { ["totalM"] = (double?)pipe?["total"], ["inRowM"] = (double?)pipe?["inRow"], ["capsCrossed"] = pipe?["capsCrossed"]?.AsArray().Count },
                ["hasSheet"] = File.Exists(Path.Combine(dir, "sheet.jpg")),
                ["piers"] = piers,
            };
        }

        /// <summary>The change since the previous drawing: piles finished and blocked, utilities in the road, piers that moved.</summary>
        public static JsonObject Compare(JsonObject a, JsonObject b, DateOnly prevDate)
        {
            int I(JsonObject o, string x, string y) => (int?)o[x]?[y] ?? 0;
            var started = new JsonArray(); var cleared = new JsonArray(); var blockedNew = new JsonArray();
            var pa = a["piers"]?.AsObject() ?? new JsonObject(); var pb = b["piers"]?.AsObject() ?? new JsonObject();
            foreach (var kv in pb)
            {
                var o = pa[kv.Key];
                int fb = (int)kv.Value!["finished"]!, fa = (int?)o?["finished"] ?? 0, bb = (int)kv.Value!["blocked"]!, ba = (int?)o?["blocked"] ?? 0;
                if (fb > fa) started.Add(kv.Key);
                if (bb < ba) cleared.Add(kv.Key);
                if (bb > ba) blockedNew.Add(kv.Key);
            }
            return new JsonObject
            {
                ["previous"] = prevDate.ToString("yyyy-MM-dd"),
                ["pilesFinished"] = I(b, "piles", "finished") - I(a, "piles", "finished"),
                ["pilesBlocked"] = I(b, "piles", "blocked") - I(a, "piles", "blocked"),
                ["utilitiesInRow"] = I(b, "utilities", "inRow") - I(a, "utilities", "inRow"),
                ["piersWithNewPiles"] = started, ["piersUnblocked"] = cleared, ["piersNewlyBlocked"] = blockedNew,
            };
        }

        /// <summary>
        /// When the drawing shows more finished piles than the website has recorded, the difference becomes a draft entry on
        /// "Piles": it counts only after a PMC engineer verifies it. Fewer piles than recorded is reported, never applied.
        /// </summary>
        async Task<int?> DraftPilesAsync(PMCSSPDbContext db, DailyDrawing d, JsonObject summary, StringBuilder sb, CancellationToken stop)
        {
            var target = (int?)summary["statusTable"]!["totalCompleted"] ?? (int?)summary["piles"]!["finished"];
            if (target is null) return null;
            var w = await db.WorkItems.FirstOrDefaultAsync(x => x.Code == PilesCode && !x.IsDeleted, stop);
            if (w is null) { sb.AppendLine($"No item {PilesCode} (Piles): no draft entry made."); return null; }
            var done = await db.ProgressEntries.Where(e => e.WorkItemId == w.Id && e.State != EntryState.Rejected).SumAsync(e => e.Qty ?? 0, stop);
            var diff = target.Value - done;
            if (diff == 0) { sb.AppendLine($"Piles: the drawing ({target}) matches the website."); return null; }
            if (diff < 0) { sb.AppendLine($"Piles: the drawing shows {target}, the website has {done:0.###} recorded. Nothing was changed; check with the site."); return null; }
            if (w.TotalQty is decimal tot && done + diff > tot) diff = tot - done;
            var today = MonitorSnapshot.IndiaToday();
            var e = new ProgressEntry
            {
                WorkItemId = w.Id, Date = d.Date > today ? today : d.Date, Qty = diff, State = EntryState.Draft, EnteredBy = "drawing",
                Remarks = $"From the drawing of {d.Date:dd-MM-yyyy}: TOTAL COMPLETED {target} piles, {done:0.###} recorded before. Verify before it counts.",
            };
            db.ProgressEntries.Add(e);
            await db.SaveChangesAsync(stop);
            sb.AppendLine($"Piles: draft entry of {diff:0.###} piles made for PMC to verify.");
            return e.Id;
        }
    }
}

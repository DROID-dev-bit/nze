using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    public sealed record DrawingDto(int Id, DateOnly Date, string State, string DxfName, string PdfName, long DxfSize, long PdfSize,
        JsonNode Summary, JsonNode Change, string UploadedBy, DateTime UploadedAt, DateTime? ProcessedAt, int? DraftEntryId, string Log);

    /// <summary>
    /// The daily site drawing. Engineers upload the day's DXF (and its PDF); the website reads it by itself and every
    /// view (utility 3D, construction 3D, the sheet, the dashboard) follows the latest one. Anyone can see the figures
    /// and the view-only pictures; the source files are never served.
    /// </summary>
    [ApiController]
    [Route("api/drawings")]
    public partial class DrawingsController(PMCSSPDbContext db, DrawingStore store, DrawingPipeline pipeline, MonitorService monitor) : ControllerBase
    {
        string Me => User.Identity?.Name ?? "system";
        bool Staff => User.IsInRole("Admin") || User.IsInRole("Engineer");

        DrawingDto Dto(DailyDrawing d) => new(d.Id, d.Date, d.State.ToString(), d.DxfName, d.PdfName, d.DxfSize, d.PdfSize,
            d.SummaryJson is null ? null : JsonNode.Parse(d.SummaryJson), d.ChangeJson is null ? null : JsonNode.Parse(d.ChangeJson),
            d.UploadedBy, DateTime.SpecifyKind(d.UploadedAt, DateTimeKind.Utc), d.ProcessedAt is DateTime p ? DateTime.SpecifyKind(p, DateTimeKind.Utc) : null,
            d.DraftEntryId, Staff ? d.Log : null);

        [HttpGet]
        public async Task<IEnumerable<DrawingDto>> List() =>
            (await db.DailyDrawings.AsNoTracking().Where(d => !d.IsDeleted).OrderByDescending(d => d.Date).Take(400).ToListAsync()).Select(Dto);

        /// <summary>The latest drawing that has been read (204 when there is none yet).</summary>
        [HttpGet("latest")]
        public async Task<IActionResult> Latest()
        {
            var d = await LatestReady();
            return d is null ? NoContent() : Ok(Dto(d));
        }

        Task<DailyDrawing> LatestReady() => db.DailyDrawings.AsNoTracking().Where(d => !d.IsDeleted && d.State == DrawingState.Ready).OrderByDescending(d => d.Date).FirstOrDefaultAsync();

        /// <summary>A view-only file built from a drawing: the 3D scene data or the sheet pictures ("latest" = the latest ready drawing).</summary>
        [HttpGet("{key}/files/{name}")]
        public async Task<IActionResult> File(string key, string name)
        {
            if (!DrawingStore.Public.TryGetValue(name, out var type)) return NotFound();
            var d = key == "latest" ? await LatestReady()
                  : int.TryParse(key, out var id) ? await db.DailyDrawings.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted && x.State == DrawingState.Ready) : null;
            if (d is null) return NotFound();
            var path = Path.Combine(store.Dir(d.Date), name);
            if (!System.IO.File.Exists(path)) return NotFound();
            Response.Headers.CacheControl = key == "latest" ? "no-cache" : "public, max-age=86400";
            return PhysicalFile(path, type, enableRangeProcessing: false);
        }

        /// <summary>
        /// What the construction 3D shows today: each pier's piles from the latest drawing (finished / cannot be done) and the
        /// verified progress of the construction items from the schedule. The 3D maps it onto its own parts.
        /// </summary>
        [HttpGet("site-state")]
        public async Task<IActionResult> SiteState()
        {
            var d = await LatestReady();
            var rows = await monitor.GanttAsync(null, null, 10);
            var items = new JsonObject();
            foreach (var r in rows.Where(r => r.Code.StartsWith("8.") || r.Code.StartsWith("7.") || r.Code is "7" or "8")) items[r.Code] = Math.Round(r.Ev, 4);
            var s = d?.SummaryJson is null ? null : JsonNode.Parse(d.SummaryJson);
            var piers = s?["piers"]?.DeepClone() as JsonObject;
            // the DPR's pile quantities per pier (site content "dpr-elements", written by the DPR sync): where the DPR is as new as
            // the drawing or newer, its finished piles are shown (a drawing's blocked piles are kept)
            var dprJson = await db.SiteContents.AsNoTracking().Where(c => c.Key == "dpr-elements").Select(c => c.Json).FirstOrDefaultAsync();
            JsonObject dpr = null;
            try { dpr = dprJson is null ? null : JsonNode.Parse(dprJson) as JsonObject; } catch { }
            var dprDate = (string)dpr?["dprDate"] ?? (string)dpr?["asOf"];
            bool useDpr = dpr?["piers"] is JsonObject && (d is null || string.CompareOrdinal(dprDate ?? "", d.Date.ToString("yyyy-MM-dd")) >= 0);
            if (useDpr)
            {
                piers ??= new JsonObject();
                foreach (var kv in dpr!["piers"]!.AsObject())
                {
                    int fin = (int?)kv.Value?["pilesFinished"] ?? 0, tot = (int?)kv.Value?["pilesTotal"] ?? 0;
                    if (tot == 0) continue;
                    if (piers[kv.Key] is JsonObject p)
                    {
                        p["finished"] = Math.Max(fin, (int?)p["finished"] ?? 0);
                        p["total"] = Math.Max(tot, (int?)p["total"] ?? 0);
                        p["source"] = "dpr+drawing";
                    }
                    else piers[kv.Key] = new JsonObject { ["finished"] = fin, ["darkGreen"] = 0, ["blocked"] = 0, ["total"] = tot, ["source"] = "dpr" };
                }
            }
            var piles = s?["piles"]?.DeepClone();
            if (piles is null && useDpr && dpr!["piles"] is JsonObject dp)
            {
                int fin = (int?)dp["finished"] ?? 0, tot = (int?)dp["total"] ?? 0;
                piles = new JsonObject { ["finished"] = fin, ["darkGreen"] = 0, ["blocked"] = 0, ["noStatus"] = Math.Max(0, tot - fin), ["total"] = tot, ["source"] = "dpr" };
            }
            return Ok(new JsonObject
            {
                ["asOf"] = Services.Monitor.MonitorSnapshot.IndiaToday().ToString("yyyy-MM-dd"),
                ["drawingDate"] = d?.Date.ToString("yyyy-MM-dd"),
                ["piers"] = piers, ["piles"] = piles, ["statusTable"] = s?["statusTable"]?.DeepClone(),
                ["items"] = items,
                // the DPR (daily progress report) figures per pier: piles, pile cap and pier steps
                ["dprDate"] = dprDate,
                ["dpr"] = dpr?["piers"]?.DeepClone(),
            });
        }

        [GeneratedRegex(@"(\d{1,2})[-._](\d{1,2})[-._](\d{4})")] private static partial Regex DateInName();

        /// <summary>Uploads the day's drawing. The date is taken from the file name ("Utility Details 04-12-2026.dxf") unless given.</summary>
        [HttpPost]
        [Authorize(Roles = "Admin,Engineer")]
        [RequestSizeLimit(160_000_000)]
        [RequestFormLimits(MultipartBodyLengthLimit = 160_000_000)]
        public async Task<IActionResult> Upload([FromForm] DateOnly? date, IFormFile dxf, IFormFile pdf)
        {
            if (dxf is null || dxf.Length == 0) return BadRequest("Choose the drawing's DXF file.");
            if (!dxf.FileName.EndsWith(".dxf", StringComparison.OrdinalIgnoreCase)) return BadRequest("The drawing must be a .dxf file (save the DWG as DXF in AutoCAD).");
            if (pdf is not null && !pdf.FileName.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase)) return BadRequest("The sheet must be a .pdf file.");
            if (dxf.Length > 120_000_000 || pdf?.Length > 40_000_000) return BadRequest("The DXF can be up to 120 MB and the PDF up to 40 MB.");
            var day = date;
            if (day is null && DateInName().Match(dxf.FileName) is { Success: true } m &&
                DateOnly.TryParseExact($"{int.Parse(m.Groups[1].Value):00}-{int.Parse(m.Groups[2].Value):00}-{m.Groups[3].Value}", "dd-MM-yyyy", CultureInfo.InvariantCulture, DateTimeStyles.None, out var fromName))
                day = fromName;
            if (day is null) return BadRequest("Give the date of the drawing (it is not in the file name).");
            var today = Services.Monitor.MonitorSnapshot.IndiaToday();
            if (day > today) return BadRequest("The drawing date cannot be in the future.");

            // a new upload for the same date replaces the earlier one (kept in the audit log)
            var old = await db.DailyDrawings.Where(x => x.Date == day && !x.IsDeleted).ToListAsync();
            foreach (var o in old) o.IsDeleted = true;
            var dir = store.Dir(day.Value);
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
            Directory.CreateDirectory(dir);
            await using (var fs = System.IO.File.Create(Path.Combine(dir, "source.dxf"))) await dxf.CopyToAsync(fs);
            if (pdf is not null) await using (var fs = System.IO.File.Create(Path.Combine(dir, "source.pdf"))) await pdf.CopyToAsync(fs);

            var d = new DailyDrawing
            {
                Date = day.Value, DxfName = Path.GetFileName(dxf.FileName), PdfName = pdf is null ? null : Path.GetFileName(pdf.FileName),
                DxfSize = dxf.Length, PdfSize = pdf?.Length ?? 0, State = DrawingState.Queued, UploadedBy = Me,
            };
            db.DailyDrawings.Add(d);
            await db.SaveChangesAsync();
            Audit.Add(db, User, old.Count > 0 ? "drawing-replace" : "drawing-upload", "DailyDrawing", d.Id, old.Count > 0 ? new { Replaced = old.Select(o => o.Id) } : null, new { d.Date, d.DxfName, d.PdfName });
            await db.SaveChangesAsync();
            pipeline.Enqueue(d.Id);
            return Ok(Dto(d));
        }

        [HttpPost("{id:int}/reprocess")]
        [Authorize(Roles = "Admin")]
        public async Task<IActionResult> Reprocess(int id)
        {
            var d = await db.DailyDrawings.FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted);
            if (d is null) return NotFound();
            if (!System.IO.File.Exists(Path.Combine(store.Dir(d.Date), "source.dxf"))) return BadRequest("The drawing's files are no longer on the server; upload it again.");
            d.State = DrawingState.Queued; await db.SaveChangesAsync();
            Audit.Add(db, User, "drawing-reprocess", "DailyDrawing", d.Id, null, null); await db.SaveChangesAsync();
            pipeline.Enqueue(d.Id);
            return Ok(Dto(d));
        }

        [HttpDelete("{id:int}")]
        [Authorize(Roles = "Admin")]
        public async Task<IActionResult> Delete(int id)
        {
            var d = await db.DailyDrawings.FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted);
            if (d is null) return NotFound();
            d.IsDeleted = true;
            Audit.Add(db, User, "drawing-delete", "DailyDrawing", d.Id, new { d.Date, d.DxfName }, null);
            await db.SaveChangesAsync();
            return NoContent();
        }
    }
}

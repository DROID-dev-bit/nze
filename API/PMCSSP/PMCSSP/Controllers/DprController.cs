using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    /// <summary>
    /// The DPR workbooks as editable sheets, for the PMC administrator only (role Admin and organisation PMC: policy "PmcAdmin").
    /// Every change is saved to the workbook (a copy of the previous file is kept), recalculated, written to the history, and
    /// carried into the website's figures (DprSync).
    /// </summary>
    [ApiController]
    [Route("api/dpr")]
    [Authorize(Policy = PmcAdmin)]
    public class DprController(DprStore store, DprSync sync, PMCSSPDbContext db) : ControllerBase
    {
        public const string PmcAdmin = "PmcAdmin";
        string Me => User.Identity?.Name ?? "system";

        async Task<IActionResult> Guard(Func<Task<IActionResult>> body)
        {
            try { return await body(); }
            catch (DprConflictException ex) { return Conflict(new { message = ex.Message }); }
            catch (DprBadRequestException ex) { return ex.NotFound ? NotFound(new { message = ex.Message }) : BadRequest(new { message = ex.Message }); }
        }

        [HttpGet("workbooks")]
        public Task<IActionResult> Workbooks() => Guard(async () => Ok(await store.ListAsync()));

        [HttpGet("{key}/sheet")]
        public Task<IActionResult> Sheet(string key, [FromQuery] string name) => Guard(async () => Ok(await store.SheetAsync(key, name)));

        [HttpPut("{key}/cells")]
        [RequestSizeLimit(5_000_000)]
        public Task<IActionResult> Cells(string key, [FromBody] DprCellsRequest req) => Guard(async () =>
        {
            store.DefOf(key);
            var change = await store.EditAsync(key, req, Me);
            AuditChange(key, req.Sheet, "dpr-edit", new { req.Edits.Count, Cells = req.Edits.Take(50).Select(e => new { e.R, e.C, e.Value }) });
            await db.SaveChangesAsync();
            var report = await sync.RunAsync(db, User);
            return Ok(new { sheet = change.Sheet, changedSheets = change.ChangedSheets, sync = report });
        });

        [HttpPost("{key}/rows")]
        public Task<IActionResult> Rows(string key, [FromBody] DprRowsRequest req) => Guard(async () =>
        {
            store.DefOf(key);
            var change = await store.RowsAsync(key, req, Me);
            AuditChange(key, req.Sheet, "dpr-rows", new { req.At, req.Count, req.Delete });
            await db.SaveChangesAsync();
            var report = await sync.RunAsync(db, User);
            return Ok(new { sheet = change.Sheet, changedSheets = change.ChangedSheets, sync = report });
        });

        [HttpGet("{key}/download")]
        public Task<IActionResult> Download(string key) => Guard(async () =>
        {
            var (bytes, name) = await store.DownloadAsync(key);
            return File(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name);
        });

        [HttpPost("{key}/upload")]
        [RequestSizeLimit(120_000_000)]
        [RequestFormLimits(MultipartBodyLengthLimit = 120_000_000)]
        public Task<IActionResult> Upload(string key, IFormFile file) => Guard(async () =>
        {
            store.DefOf(key);
            if (file is null || file.Length == 0) return BadRequest(new { message = "Choose the day's DPR workbook (.xlsx)." });
            if (!file.FileName.EndsWith(".xlsx", StringComparison.OrdinalIgnoreCase) && !file.FileName.EndsWith(".xlsm", StringComparison.OrdinalIgnoreCase))
                return BadRequest(new { message = "The DPR must be an Excel workbook (.xlsx)." });
            await using var st = file.OpenReadStream();
            var (info, warnings) = await store.ReplaceAsync(key, st, file.FileName, Me);
            AuditChange(key, null, "dpr-upload", new { file.FileName, file.Length, Warnings = warnings });
            await db.SaveChangesAsync();
            var report = await sync.RunAsync(db, User);
            foreach (var w in warnings) report.Rows.Insert(0, new DprSyncRow { Key = key, Status = "error", Message = w });
            report.Errors += warnings.Count;
            return Ok(new { workbook = info, sync = report });
        });

        [HttpGet("history")]
        public IActionResult History([FromQuery] string key = null, [FromQuery] int take = 100)
        {
            if (!string.IsNullOrEmpty(key) && !DprStore.IsKey(key)) return NotFound(new { message = $"Unknown workbook '{key}'." });
            return Ok(store.History(key, take));
        }

        [HttpPost("sync")]
        public async Task<IActionResult> SyncNow() => Ok(await sync.RunAsync(db, User));

        [HttpGet("sync")]
        public IActionResult LastSync() => sync.Last is { } r ? Ok(r) : NoContent();

        /// <summary>The mapping table used by the sync (DPR row → website item).</summary>
        [HttpGet("mapping")]
        public IActionResult Mapping() => Ok(DprSync.MappingTable());

        void AuditChange(string key, string sheet, string action, object after) =>
            Audit.Add(db, User, action, ("DprWorkbook:" + key + (sheet is null ? "" : ":" + sheet)) is var e && e.Length > 60 ? e[..60] : e, null, null, after);
    }
}

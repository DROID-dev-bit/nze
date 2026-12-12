using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    /// <summary>Public, read-only progress figures. Everything is calculated from the database on each request.</summary>
    [Route("api/monitor")]
    [ApiController]
    [AllowAnonymous]
    public class MonitorController(MonitorService monitor, DailyService daily, PMCSSPDbContext db, IWebHostEnvironment env) : ControllerBase
    {
        bool LoggedIn => User.Identity?.IsAuthenticated == true;

        /// <summary>Home / abstract page: overall progress, the 11 phases, alerts, money, S-curve.</summary>
        [HttpGet("summary")]
        public async Task<IActionResult> Summary([FromQuery] DateOnly? asOf) => Ok(await monitor.SummaryAsync(asOf, LoggedIn));

        /// <summary>Any node of the tree: abstract, sub-items, rates, series, entries, issues, photos.</summary>
        [HttpGet("items/{id:int}")]
        public async Task<IActionResult> Item(int id, [FromQuery] DateOnly? asOf)
        {
            var d = await monitor.NodeAsync(id, asOf, LoggedIn);
            return d is null ? NotFound() : Ok(d);
        }

        /// <summary>Finds a node by its code (e.g. 8.1.1) so pages can link by code.</summary>
        [HttpGet("code/{code}")]
        public async Task<IActionResult> ByCode(string code)
        {
            var w = await db.WorkItems.AsNoTracking().Where(x => !x.IsDeleted && x.Code == code).Select(x => new { x.Id }).FirstOrDefaultAsync();
            return w is null ? NotFound() : Ok(w);
        }

        [HttpGet("gantt")]
        public async Task<IActionResult> Gantt([FromQuery] DateOnly? asOf, [FromQuery] int? root, [FromQuery] int depth = 1) =>
            Ok(await monitor.GanttAsync(asOf, root, Math.Clamp(depth, 0, 10)));

        /// <summary>Time of the last change to public data (every page shows "Last updated", as GIGW 3.0 asks).</summary>
        [HttpGet("updated")]
        public async Task<IActionResult> Updated()
        {
            var at = await db.AuditLogs.AsNoTracking().Where(a => a.Entity != "AppUser").Select(a => (DateTime?)a.At).MaxAsync();
            // Stamp: open pages poll it and reload their figures when it moves. It takes the latest change of every table that
            // feeds a page, so work not in the audit trail (a drawing read in the background, a diary saved) also refreshes them.
            var times = new[]
            {
                at,
                await db.ProgressEntries.AsNoTracking().Select(e => (DateTime?)(e.VerifiedAt ?? e.EnteredAt)).MaxAsync(),
                await db.SiteDiaries.AsNoTracking().Select(d => (DateTime?)d.UpdatedAt).MaxAsync(),
                await db.MonthlyReports.AsNoTracking().Select(r => (DateTime?)r.UpdatedAt).MaxAsync(),
                await db.SiteContents.AsNoTracking().Select(c => (DateTime?)c.UpdatedAt).MaxAsync(),
                await db.SiteDocuments.AsNoTracking().Select(d => (DateTime?)d.UploadedAt).MaxAsync(),
                await db.DailyDrawings.AsNoTracking().Select(d => d.ProcessedAt).MaxAsync(),
            };
            var stamp = times.Max();
            DateTime? Utc(DateTime? d) => d is DateTime t ? DateTime.SpecifyKind(t, DateTimeKind.Utc) : null;
            return Ok(new { At = Utc(at), Stamp = Utc(stamp) });
        }

        [HttpGet("stages")]
        public async Task<IActionResult> Stages([FromQuery] DateOnly? asOf) => Ok(await monitor.StagesAsync(asOf));

        [HttpGet("scurve")]
        public async Task<IActionResult> SCurve([FromQuery] DateOnly? asOf, [FromQuery] int? id) => Ok(await monitor.SCurveAsync(asOf, id));

        [HttpGet("alerts")]
        public async Task<IActionResult> Alerts([FromQuery] DateOnly? asOf) => Ok(await monitor.AlertsAsync(asOf));

        [HttpGet("money")]
        public async Task<IActionResult> Money([FromQuery] DateOnly? asOf) => Ok(await monitor.MoneyAsync(await monitor.SnapshotAsync(asOf)));

        /// <summary>Report types: daily, weekly, monthly, lookahead, delayed, milestones, status.</summary>
        [HttpGet("reports/{type}")]
        public async Task<IActionResult> Report(string type, [FromQuery] DateOnly? asOf, [FromQuery] DateOnly? from, [FromQuery] DateOnly? to)
        {
            if (from > to) return BadRequest("'from' must be on or before 'to'.");
            return Ok(await monitor.ReportAsync(type, asOf, from, to));
        }

        /// <summary>Issue / hindrance register. Details and escalation are shown only to logged-in users.</summary>
        [HttpGet("issues")]
        public async Task<IActionResult> Issues([FromQuery] bool open = false)
        {
            var s = await monitor.SnapshotAsync();
            var q = db.Issues.AsNoTracking();
            if (open) q = q.Where(i => i.ClosedOn == null);
            var list = await q.OrderBy(i => i.ClosedOn != null).ThenByDescending(i => i.RaisedOn).ToListAsync();
            return Ok(list.Select(i => MonitorService.ToDto(s, i, LoggedIn)));
        }

        /// <summary>Latest verified updates across the project (activity feed and calendar heat-map).</summary>
        [HttpGet("updates")]
        public async Task<IActionResult> Updates([FromQuery] DateOnly? from, [FromQuery] DateOnly? to, [FromQuery] int take = 200)
        {
            var s = await monitor.SnapshotAsync();
            var rows = s.Entries.Where(e => e.State == Models.Monitor.EntryState.Verified && (from == null || e.Date >= from) && (to == null || e.Date <= to));
            return Ok(MonitorService.EntryList(s, rows).Take(Math.Clamp(take, 1, 2000)));
        }

        /// <summary>Everything recorded on one day: diaries, progress entries, value added, issues, photos.</summary>
        [HttpGet("day/{date}")]
        public async Task<IActionResult> Day(DateOnly date) => Ok(await daily.DayAsync(date, LoggedIn));

        /// <summary>
        /// Daily register: the written progress of each day (work done, hindrances, plan for tomorrow, delay reason), newest first, all days by default.
        /// Rejected entries are left out; each line says whether PMC has verified it yet.
        /// </summary>
        [HttpGet("register")]
        public async Task<IActionResult> Register([FromQuery] DateOnly? from, [FromQuery] DateOnly? to)
        {
            var q = db.SiteDiaries.AsNoTracking().Where(d => d.State != Models.Monitor.EntryState.Rejected
                && ((d.WorkSummary != null && d.WorkSummary != "") || (d.Hindrances != null && d.Hindrances != "") || (d.PlanTomorrow != null && d.PlanTomorrow != "") || (d.LostReason != null && d.LostReason != "")
                    || d.Attachments.Any()));
            if (from is DateOnly f) q = q.Where(d => d.Date >= f);
            if (to is DateOnly t) q = q.Where(d => d.Date <= t);
            // every day of the project (the register shows every month back to the start; the hosted copy captures this one answer)
            var rows = await q.OrderByDescending(d => d.Date).ThenBy(d => d.Organisation).Take(5000)
                .Select(d => new
                {
                    d.Id, d.Date, d.Organisation, d.WorkSummary, d.Hindrances, d.PlanTomorrow, DelayReason = d.LostReason, State = d.State.ToString(), d.EnteredBy, d.EnteredAt, d.VerifiedBy, d.VerifiedAt,
                    Attachments = d.Attachments.OrderBy(a => a.Id).Select(a => new { a.Id, a.FileName, a.ContentType, a.Caption, a.UploadedAt, a.UploadedBy }).ToList(),
                })
                .ToListAsync();
            // the files of an entry PMC has not verified yet are shown to logged-in users only; a line left with nothing to show is dropped
            bool Text(string s) => !string.IsNullOrEmpty(s);
            return Ok(rows
                .Select(r => LoggedIn || r.State == "Verified" ? r : r with { Attachments = [] })
                .Where(r => Text(r.WorkSummary) || Text(r.Hindrances) || Text(r.PlanTomorrow) || Text(r.DelayReason) || r.Attachments.Count > 0));
        }

        /// <summary>
        /// Monthly progress reports of PMC and EPC (one each per month), newest first, with their files.
        /// Visitors see verified reports only; logged-in users also see those awaiting verification or sent back.
        /// </summary>
        [HttpGet("monthly")]
        public async Task<IActionResult> Monthly()
        {
            var q = db.MonthlyReports.AsNoTracking().Include(r => r.Attachments).AsQueryable();
            if (!LoggedIn) q = q.Where(r => r.State == Models.Monitor.EntryState.Verified);
            var list = await q.OrderByDescending(r => r.Month).ThenBy(r => r.Organisation).ToListAsync();
            return Ok(list.Select(MonthlyDto.From));
        }

        /// <summary>Daily trend: manpower, machines, rain, hours lost, entries and progress added per day.</summary>
        [HttpGet("daily")]
        public async Task<IActionResult> Daily([FromQuery] DateOnly? from, [FromQuery] DateOnly? to)
        {
            var t = to ?? MonitorSnapshot.IndiaToday();
            var f = from ?? t.AddDays(-59);
            if (f > t) return BadRequest("'from' must be on or before 'to'.");
            return Ok(await daily.SeriesAsync(f, t));
        }

        [HttpGet("attachments/{id:int}")]
        public async Task<IActionResult> Attachment(int id)
        {
            var a = await db.Attachments.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id);
            if (a is null) return NotFound();
            // attachments of unverified entries are visible only to logged-in users
            if (!LoggedIn && a.ProgressEntryId is int eid && !await db.ProgressEntries.AnyAsync(e => e.Id == eid && e.State == Models.Monitor.EntryState.Verified))
                return NotFound();
            if (!LoggedIn && a.SiteDiaryId is int did && !await db.SiteDiaries.AnyAsync(d => d.Id == did && d.State == Models.Monitor.EntryState.Verified))
                return NotFound();
            if (!LoggedIn && a.MonthlyReportId is int mid && !await db.MonthlyReports.AnyAsync(r => r.Id == mid && r.State == Models.Monitor.EntryState.Verified))
                return NotFound();
            var path = Path.Combine(env.ContentRootPath, "uploads", a.StoredName);
            if (!System.IO.File.Exists(path)) return NotFound();
            // shown in the browser (a PDF opens in its own tab), under its own name when saved
            var cd = new Microsoft.Net.Http.Headers.ContentDispositionHeaderValue("inline");
            cd.SetHttpFileName(a.FileName ?? "file");
            Response.Headers.ContentDisposition = cd.ToString();
            return PhysicalFile(path, a.ContentType ?? "application/octet-stream");
        }
    }
}

using System.Globalization;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    public sealed class MonthlyDto
    {
        public int Id { get; set; }
        /// <summary>yyyy-MM</summary>
        public string Month { get; set; }
        public string Organisation { get; set; }
        public string Summary { get; set; }
        public string Achievements { get; set; }
        public string Hindrances { get; set; }
        public string PlanNextMonth { get; set; }
        public string DelayReason { get; set; }
        public string State { get; set; }
        public string EnteredBy { get; set; }
        public DateTime EnteredAt { get; set; }
        public DateTime UpdatedAt { get; set; }
        public string VerifiedBy { get; set; }
        public DateTime? VerifiedAt { get; set; }
        public string RejectReason { get; set; }
        public List<AttachmentDto> Attachments { get; set; } = new();
        /// <summary>request only: why an existing report is being changed (kept in the audit log)</summary>
        public string Reason { get; set; }

        public static MonthlyDto From(MonthlyReport r) => new()
        {
            Id = r.Id, Month = r.Month.ToString("yyyy-MM", CultureInfo.InvariantCulture), Organisation = r.Organisation, Summary = r.Summary,
            Achievements = r.Achievements, Hindrances = r.Hindrances, PlanNextMonth = r.PlanNextMonth, DelayReason = r.DelayReason, State = r.State.ToString(),
            EnteredBy = r.EnteredBy, EnteredAt = r.EnteredAt, UpdatedAt = r.UpdatedAt, VerifiedBy = r.VerifiedBy, VerifiedAt = r.VerifiedAt,
            RejectReason = r.RejectReason, Attachments = r.Attachments.OrderBy(a => a.Id).Select(MonitorService.ToDto).ToList(),
        };
    }

    /// <summary>
    /// Monthly progress reports: one per organisation (PMC, EPC) per month from June 2026. Engineers submit their own
    /// organisation's report (an admin either), PMC verifies it (someone other than the author), changes and deletions need a
    /// reason, and every change is in the audit log. The public list is GET /api/monitor/monthly.
    /// </summary>
    [Route("api/monthly")]
    [ApiController]
    [Authorize]
    public class MonthlyController(PMCSSPDbContext db, IWebHostEnvironment env) : ControllerBase
    {
        public static readonly DateOnly FirstMonth = new(2026, 6, 1);
        public static readonly string[] Orgs = { "PMC", "EPC" };

        string Me => User.Identity!.Name;
        string Org => User.FindFirstValue("org") ?? "";
        bool Admin => User.IsInRole("Admin");
        bool CanVerify => Admin || (User.IsInRole("Engineer") && Org == "PMC");
        bool MayWrite(string org) => Admin || (User.IsInRole("Engineer") && Org == org);

        static string Clip(string s, int n) { s = s?.Trim(); return string.IsNullOrEmpty(s) ? null : s.Length > n ? s[..n] : s; }

        /// <summary>Creates the organisation's report for a month, or changes it (a reason is required for a change).</summary>
        [HttpPost]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Save([FromBody] MonthlyDto req)
        {
            if (req is null) return BadRequest("Nothing to save.");
            if (!DateOnly.TryParseExact((req.Month ?? "").Length >= 7 ? req.Month[..7] + "-01" : "", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var month))
                return BadRequest("Choose the month (yyyy-MM).");
            var today = MonitorSnapshot.IndiaToday();
            var current = new DateOnly(today.Year, today.Month, 1);
            if (month < FirstMonth || month > current) return BadRequest($"The month must be between {FirstMonth:MMM yyyy} and {current:MMM yyyy}.");
            var org = Admin ? (req.Organisation ?? "").Trim().ToUpperInvariant() : Org;
            if (!Orgs.Contains(org)) return BadRequest(Admin ? "Choose PMC or EPC." : "Only PMC and EPC engineers submit monthly progress reports.");
            if (!MayWrite(org)) return Forbid();
            if (string.IsNullOrWhiteSpace(req.Summary)) return BadRequest("Write the work done in the month.");

            var r = await db.MonthlyReports.Include(x => x.Attachments).FirstOrDefaultAsync(x => x.Month == month && x.Organisation == org);
            MonthlyDto before = null;
            if (r is null) { r = new MonthlyReport { Month = month, Organisation = org, EnteredBy = Me }; db.MonthlyReports.Add(r); }
            else
            {
                if (req.Id != 0 && req.Id != r.Id) return BadRequest($"The {org} report for {month:MMM yyyy} was submitted meanwhile. Reload the page.");
                if (r.State == EntryState.Verified && !Admin) return BadRequest($"The {org} report for {month:MMM yyyy} is verified. Ask PMC to reject it if it needs a correction.");
                if (string.IsNullOrWhiteSpace(req.Reason)) return BadRequest("Give the reason for changing this report.");
                before = MonthlyDto.From(r);
            }
            r.Summary = Clip(req.Summary, 6000); r.Achievements = Clip(req.Achievements, 4000); r.Hindrances = Clip(req.Hindrances, 4000); r.PlanNextMonth = Clip(req.PlanNextMonth, 4000); r.DelayReason = Clip(req.DelayReason, 4000);
            r.State = EntryState.Draft; r.RejectReason = null; r.VerifiedBy = null; r.VerifiedAt = null; r.UpdatedAt = DateTime.UtcNow; r.EnteredBy = Me;
            await db.SaveChangesAsync();
            Audit.Add(db, User, before is null ? "monthly-create" : "monthly-update", "MonthlyReport", r.Id, before,
                before is null ? MonthlyDto.From(r) : new { After = MonthlyDto.From(r), Reason = Clip(req.Reason, 500) });
            await db.SaveChangesAsync();
            return Ok(MonthlyDto.From(r));
        }

        [HttpPost("{id:int}/verify")]
        public async Task<IActionResult> Verify(int id)
        {
            if (!CanVerify) return Forbid();
            var r = await db.MonthlyReports.FindAsync(id);
            if (r is null) return NotFound();
            if (r.State != EntryState.Draft) return BadRequest("Only reports awaiting verification can be verified.");
            if (r.EnteredBy == Me) return BadRequest("A report must be verified by someone other than its author.");
            r.State = EntryState.Verified; r.VerifiedBy = Me; r.VerifiedAt = DateTime.UtcNow; r.UpdatedAt = DateTime.UtcNow;
            Audit.Add(db, User, "monthly-verify", "MonthlyReport", r.Id, "Draft", "Verified");
            await db.SaveChangesAsync();
            return NoContent();
        }

        [HttpPost("{id:int}/reject")]
        public async Task<IActionResult> Reject(int id, [FromBody] RejectRequest req)
        {
            if (!CanVerify) return Forbid();
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give a reason.");
            var r = await db.MonthlyReports.FindAsync(id);
            if (r is null) return NotFound();
            if (r.EnteredBy == Me && !Admin) return BadRequest("A report must be checked by someone other than its author.");
            var before = r.State.ToString();
            r.State = EntryState.Rejected; r.VerifiedBy = Me; r.VerifiedAt = DateTime.UtcNow; r.RejectReason = Clip(req.Reason, 500); r.UpdatedAt = DateTime.UtcNow;
            Audit.Add(db, User, "monthly-reject", "MonthlyReport", r.Id, before, new { State = "Rejected", r.RejectReason });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>Deletes a report with its files (an admin; or an engineer of its organisation while it is not verified). A reason is required.</summary>
        [HttpDelete("{id:int}")]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Delete(int id, [FromBody] RemovalReason req)
        {
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for deleting this report.");
            var r = await db.MonthlyReports.Include(x => x.Attachments).FirstOrDefaultAsync(x => x.Id == id);
            if (r is null) return NotFound();
            if (!MayWrite(r.Organisation)) return Forbid();
            if (r.State == EntryState.Verified && !Admin) return BadRequest("A verified report can be deleted only by an admin.");
            Audit.Add(db, User, "monthly-delete", "MonthlyReport", r.Id, MonthlyDto.From(r), new { Reason = Clip(req.Reason, 500) });
            var files = r.Attachments.ToList();
            db.Attachments.RemoveRange(files);
            db.MonthlyReports.Remove(r);
            await db.SaveChangesAsync();
            foreach (var a in files) UploadStore.Retire(env, a);
            return NoContent();
        }

        [HttpPost("{id:int}/attachments")]
        [Authorize(Roles = "Admin,Engineer")]
        [RequestSizeLimit(15_000_000)]
        public async Task<IActionResult> Upload(int id, IFormFile file, [FromForm] string caption)
        {
            var r = await db.MonthlyReports.FindAsync(id);
            if (r is null) return NotFound();
            if (!MayWrite(r.Organisation)) return BadRequest($"Files can be attached only to your own organisation's report.");
            if (r.State == EntryState.Verified && !Admin) return BadRequest("This report is verified; ask PMC to reject it before adding files.");
            if (UploadStore.Check(file) is string bad) return BadRequest(bad);
            var stored = await UploadStore.Save(env, file);
            var name = Path.GetFileName(file.FileName);
            if (name.Length > 260) name = name[^260..];
            var a = new Attachment { MonthlyReportId = r.Id, FileName = name, StoredName = stored, ContentType = file.ContentType, Caption = Clip(caption, 300), TakenAt = DateTime.UtcNow, UploadedBy = Me };
            db.Attachments.Add(a);
            r.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync();
            Audit.Add(db, User, "attachment-add", "Attachment", a.Id, null, new { a.FileName, a.MonthlyReportId });
            await db.SaveChangesAsync();
            return Ok(MonitorService.ToDto(a));
        }

        /// <summary>Removes a file of a report (its uploader, or an admin), with the reason; the file is moved to uploads/removed/.</summary>
        [HttpDelete("attachments/{id:int}")]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> RemoveAttachment(int id, [FromBody] RemovalReason req)
        {
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for removing this file.");
            var a = await db.Attachments.FirstOrDefaultAsync(x => x.Id == id && x.MonthlyReportId != null);
            if (a is null) return NotFound();
            if (!Admin && a.UploadedBy != Me) return BadRequest("Only the person who uploaded this file, or an admin, can remove it.");
            Audit.Add(db, User, "attachment-remove", "Attachment", a.Id, MonitorService.ToDto(a), new { Reason = Clip(req.Reason, 500), a.MonthlyReportId });
            db.Attachments.Remove(a);
            var r = await db.MonthlyReports.FindAsync(a.MonthlyReportId);
            if (r is not null) r.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync();
            UploadStore.Retire(env, a);
            return NoContent();
        }
    }
}

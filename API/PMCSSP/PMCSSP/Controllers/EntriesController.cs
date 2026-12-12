using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    public sealed record EntryRequest(int WorkItemId, DateOnly Date, decimal? Qty, int? StatusStep, string Remarks);
    public sealed record RejectRequest(string Reason);
    /// <summary>A correction of an entry: the new date, quantity / stage and remarks, and the reason for the change.</summary>
    public sealed record EntryEditRequest(DateOnly Date, decimal? Qty, int? StatusStep, string Remarks, string Reason);

    /// <summary>
    /// Daily progress: an engineer records it as a Draft, a PMC user other than the author verifies it,
    /// and only then does it count in the public figures.
    /// </summary>
    [Route("api/entries")]
    [ApiController]
    [Authorize]
    public class EntriesController(PMCSSPDbContext db, MonitorService monitor, IWebHostEnvironment env) : ControllerBase
    {
        static readonly string[] AllowedTypes = { "image/jpeg", "image/png", "image/webp", "application/pdf" };
        string Me => User.Identity!.Name;
        bool IsAdmin => User.IsInRole("Admin");
        bool CanVerify => IsAdmin || (User.IsInRole("Engineer") && User.FindFirstValue("org") == "PMC");

        [HttpGet]
        public async Task<IActionResult> List([FromQuery] string state, [FromQuery] int? workItemId, [FromQuery] bool mine = false)
        {
            var s = await monitor.SnapshotAsync();
            var rows = s.Entries.AsEnumerable();
            if (Enum.TryParse<EntryState>(state, true, out var st)) rows = rows.Where(e => e.State == st);
            if (workItemId is int w) rows = rows.Where(e => e.WorkItemId == w);
            if (mine) rows = rows.Where(e => e.EnteredBy == Me);
            return Ok(MonitorService.EntryList(s, rows).Take(500));
        }

        [HttpPost]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Create([FromBody] EntryRequest req)
        {
            var w = await db.WorkItems.Include(x => x.Children).FirstOrDefaultAsync(x => x.Id == req.WorkItemId && !x.IsDeleted);
            if (w is null) return NotFound("Item not found.");
            if (w.Children.Any(c => !c.IsDeleted) || w.Kind is WorkItemKind.Group or WorkItemKind.Summary)
                return BadRequest("Progress is entered on the lowest-level items; this item is made up of sub-items.");
            var err = await Check(w, req.Date, req.Qty, req.StatusStep, null);
            if (err is not null) return BadRequest(err);

            var e = new ProgressEntry
            {
                WorkItemId = w.Id, Date = req.Date, Qty = w.Kind == WorkItemKind.Quantity ? req.Qty : null,
                StatusStep = w.Kind == WorkItemKind.Status ? req.StatusStep : null, Remarks = req.Remarks?.Trim(),
                EnteredBy = Me, State = EntryState.Draft,
            };
            db.ProgressEntries.Add(e);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "entry-create", "ProgressEntry", e.Id, null, new { e.WorkItemId, e.Date, e.Qty, e.StatusStep, e.Remarks });
            await db.SaveChangesAsync();
            return Ok(new { e.Id, State = e.State.ToString() });
        }

        /// <summary>
        /// Corrects an entry's date, quantity / stage or remarks, with a reason (kept in the audit trail). The author can correct
        /// a draft of their own; an admin any entry. The entry keeps its state: a draft still waits for PMC verification.
        /// </summary>
        [HttpPut("{id:int}")]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Edit(int id, [FromBody] EntryEditRequest req)
        {
            var e = await db.ProgressEntries.FindAsync(id);
            if (e is null) return NotFound();
            if (!IsAdmin && (e.EnteredBy != Me || e.State != EntryState.Draft)) return Forbid();
            if (e.IsOpeningBalance) return BadRequest("The opening balance carried over from the old site is not changed here.");
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for the correction.");
            var w = await db.WorkItems.Include(x => x.Children).FirstOrDefaultAsync(x => x.Id == e.WorkItemId);
            if (w is null) return NotFound("Item not found.");
            var err = await Check(w, req.Date, req.Qty, req.StatusStep, e.Id);
            if (err is not null) return BadRequest(err);
            var before = new { e.Date, e.Qty, e.StatusStep, e.Remarks, State = e.State.ToString() };
            e.Date = req.Date;
            if (w.Kind == WorkItemKind.Quantity) e.Qty = req.Qty; else e.StatusStep = req.StatusStep;
            e.Remarks = req.Remarks?.Trim();
            Audit.Add(db, User, "entry-update", "ProgressEntry", e.Id, before, new { e.Date, e.Qty, e.StatusStep, e.Remarks, State = e.State.ToString(), Reason = req.Reason.Trim() });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>The checks of every entry: lowest-level item, a date from the contract start to today, the total never negative or above the item total.</summary>
        async Task<string> Check(WorkItem w, DateOnly date, decimal? qty, int? step, int? self)
        {
            if (w.Children.Any(c => !c.IsDeleted) || w.Kind is WorkItemKind.Group or WorkItemKind.Summary)
                return "Progress is entered on the lowest-level items; this item is made up of sub-items.";
            if (date > MonitorSnapshot.IndiaToday()) return "The date cannot be in the future.";
            var start = await db.ProjectSettings.AsNoTracking().Where(s => s.Key == "ContractStart").Select(s => s.Value).FirstOrDefaultAsync();
            if (DateOnly.TryParse(start, System.Globalization.CultureInfo.InvariantCulture, out var cs) && date < cs) return $"The date cannot be before the start of the contract ({cs:dd-MM-yyyy}).";
            if (w.Kind == WorkItemKind.Quantity)
            {
                if (qty is null || qty == 0) return "Enter the quantity done.";
                var done = await db.ProgressEntries.Where(x => x.WorkItemId == w.Id && x.State != EntryState.Rejected && x.Id != (self ?? 0)).SumAsync(x => x.Qty ?? 0);
                if (done + qty < 0) return "This would make the total done negative.";
                if (w.TotalQty is decimal tot && done + qty > tot * 1.0001m)
                    return $"This would exceed the total quantity ({tot:0.###} {w.Unit}); {done:0.###} is already recorded.";
            }
            else if (step is null or < 0 or > 4) return "Choose the current stage.";
            return null;
        }

        [HttpPost("{id:int}/verify")]
        public async Task<IActionResult> Verify(int id)
        {
            if (!CanVerify) return Forbid();
            var e = await db.ProgressEntries.FindAsync(id);
            if (e is null) return NotFound();
            if (e.State != EntryState.Draft) return BadRequest("Only draft entries can be verified.");
            if (e.EnteredBy == Me) return BadRequest("An entry must be verified by someone other than the person who entered it.");
            e.State = EntryState.Verified; e.VerifiedBy = Me; e.VerifiedAt = DateTime.UtcNow;
            Audit.Add(db, User, "entry-verify", "ProgressEntry", e.Id, "Draft", "Verified");
            await db.SaveChangesAsync();
            return NoContent();
        }

        [HttpPost("{id:int}/reject")]
        public async Task<IActionResult> Reject(int id, [FromBody] RejectRequest req)
        {
            if (!CanVerify) return Forbid();
            var e = await db.ProgressEntries.FindAsync(id);
            if (e is null) return NotFound();
            if (e.State != EntryState.Draft) return BadRequest("Only draft entries can be rejected.");
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give a reason so the engineer can correct it.");
            e.State = EntryState.Rejected; e.VerifiedBy = Me; e.VerifiedAt = DateTime.UtcNow; e.RejectReason = req.Reason.Trim();
            Audit.Add(db, User, "entry-reject", "ProgressEntry", e.Id, "Draft", new { State = "Rejected", e.RejectReason });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>The author can withdraw a draft; an admin can remove any entry. The reason is required; the audit log keeps the entry.</summary>
        [HttpDelete("{id:int}")]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Delete(int id, [FromQuery] string reason)
        {
            var e = await db.ProgressEntries.Include(x => x.Attachments).FirstOrDefaultAsync(x => x.Id == id);
            if (e is null) return NotFound();
            if (!IsAdmin && (e.EnteredBy != Me || e.State != EntryState.Draft)) return Forbid();
            if (string.IsNullOrWhiteSpace(reason)) return BadRequest("Give the reason for deleting the entry.");
            Audit.Add(db, User, "entry-delete", "ProgressEntry", e.Id, new { e.WorkItemId, e.Date, e.Qty, e.StatusStep, e.Remarks, State = e.State.ToString(), e.EnteredBy }, new { Reason = reason.Trim() });
            foreach (var a in e.Attachments) a.ProgressEntryId = null;
            db.ProgressEntries.Remove(e);
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>Photo or document evidence for an entry, with optional location.</summary>
        [HttpPost("{id:int}/attachments")]
        [Authorize(Roles = "Admin,Engineer")]
        [RequestSizeLimit(15_000_000)]
        public async Task<IActionResult> Upload(int id, IFormFile file, [FromForm] string caption, [FromForm] double? lat, [FromForm] double? lng)
        {
            var e = await db.ProgressEntries.FindAsync(id);
            if (e is null) return NotFound();
            if (file is null || file.Length == 0) return BadRequest("Choose a file.");
            if (file.Length > 10_000_000) return BadRequest("Files up to 10 MB.");
            if (!AllowedTypes.Contains(file.ContentType)) return BadRequest("Photos (JPG, PNG, WEBP) or PDF only.");
            var dir = Path.Combine(env.ContentRootPath, "uploads");
            Directory.CreateDirectory(dir);
            var stored = $"{Guid.NewGuid():N}{Path.GetExtension(file.FileName).ToLowerInvariant()}";
            await using (var fs = System.IO.File.Create(Path.Combine(dir, stored))) await file.CopyToAsync(fs);
            var a = new Attachment
            {
                WorkItemId = e.WorkItemId, ProgressEntryId = e.Id, FileName = Path.GetFileName(file.FileName), StoredName = stored,
                ContentType = file.ContentType, Caption = caption, Lat = lat, Lng = lng, TakenAt = DateTime.UtcNow, UploadedBy = Me,
            };
            db.Attachments.Add(a);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "attachment-add", "Attachment", a.Id, null, new { a.FileName, a.ProgressEntryId });
            await db.SaveChangesAsync();
            return Ok(MonitorService.ToDto(a));
        }
    }
}

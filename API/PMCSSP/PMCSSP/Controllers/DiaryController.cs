using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    public sealed record CrewLine(string Trade, int Count);
    public sealed record MachineLine(string Type, int Count, double? Hours, double? IdleHours);
    public sealed record MaterialLine(string Material, double Qty, string Unit, string Supplier);

    public sealed class DiaryDto
    {
        public int Id { get; set; }
        public DateOnly Date { get; set; }
        public string Organisation { get; set; }
        public string Weather { get; set; }
        public double? RainMm { get; set; }
        public double? TempMaxC { get; set; }
        public double? WorkingHours { get; set; }
        public double? HoursLost { get; set; }
        public string LostReason { get; set; }
        public string Shift { get; set; }
        public List<CrewLine> Manpower { get; set; } = new();
        public List<MachineLine> Machinery { get; set; } = new();
        public List<MaterialLine> Materials { get; set; } = new();
        public string WorkSummary { get; set; }
        public string Hindrances { get; set; }
        public int SafetyIncidents { get; set; }
        public int NearMisses { get; set; }
        public bool ToolboxTalk { get; set; }
        public string SafetyNotes { get; set; }
        public string QualityTests { get; set; }
        public string Visitors { get; set; }
        public string Instructions { get; set; }
        public string PlanTomorrow { get; set; }
        public string State { get; set; }
        public string EnteredBy { get; set; }
        public DateTime EnteredAt { get; set; }
        public string VerifiedBy { get; set; }
        public DateTime? VerifiedAt { get; set; }
        public string RejectReason { get; set; }
        public int TotalManpower => Manpower.Sum(m => m.Count);
        public int TotalMachines => Machinery.Sum(m => m.Count);
        public List<AttachmentDto> Attachments { get; set; } = new();

        static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
        static List<T> Read<T>(string s) { try { return string.IsNullOrEmpty(s) ? new() : JsonSerializer.Deserialize<List<T>>(s, Json) ?? new(); } catch (JsonException) { return new(); } }
        public static string Write<T>(List<T> v) => JsonSerializer.Serialize(v ?? new(), Json);

        public static DiaryDto From(SiteDiary d) => new()
        {
            Id = d.Id, Date = d.Date, Organisation = d.Organisation, Weather = d.Weather, RainMm = d.RainMm, TempMaxC = d.TempMaxC,
            WorkingHours = d.WorkingHours, HoursLost = d.HoursLost, LostReason = d.LostReason, Shift = d.Shift,
            Manpower = Read<CrewLine>(d.Manpower), Machinery = Read<MachineLine>(d.Machinery), Materials = Read<MaterialLine>(d.Materials),
            WorkSummary = d.WorkSummary, Hindrances = d.Hindrances, SafetyIncidents = d.SafetyIncidents, NearMisses = d.NearMisses,
            ToolboxTalk = d.ToolboxTalk, SafetyNotes = d.SafetyNotes, QualityTests = d.QualityTests, Visitors = d.Visitors,
            Instructions = d.Instructions, PlanTomorrow = d.PlanTomorrow, State = d.State.ToString(), EnteredBy = d.EnteredBy,
            EnteredAt = d.EnteredAt, VerifiedBy = d.VerifiedBy, VerifiedAt = d.VerifiedAt, RejectReason = d.RejectReason,
            Attachments = d.Attachments.Select(MonitorService.ToDto).ToList(),
        };
    }

    /// <summary>
    /// Daily site diary (DPR): weather, labour, machines, materials, safety, visitors, instructions and tomorrow's plan.
    /// One diary per organisation per day; entered as a draft and verified by a PMC user other than the author.
    /// </summary>
    [Route("api/diary")]
    [ApiController]
    [Authorize]
    public class DiaryController(PMCSSPDbContext db, IWebHostEnvironment env) : ControllerBase
    {
        string Me => User.Identity!.Name;
        string Org => User.FindFirstValue("org") is { Length: > 0 } o ? o : "EPC";
        bool CanVerify => User.IsInRole("Admin") || (User.IsInRole("Engineer") && User.FindFirstValue("org") == "PMC");

        [HttpGet]
        public async Task<IActionResult> List([FromQuery] DateOnly? from, [FromQuery] DateOnly? to, [FromQuery] string state)
        {
            var q = db.SiteDiaries.AsNoTracking().Include(d => d.Attachments).AsQueryable();
            if (from is DateOnly f) q = q.Where(d => d.Date >= f);
            if (to is DateOnly t) q = q.Where(d => d.Date <= t);
            if (Enum.TryParse<EntryState>(state, true, out var st)) q = q.Where(d => d.State == st);
            return Ok((await q.OrderByDescending(d => d.Date).Take(400).ToListAsync()).Select(DiaryDto.From));
        }

        /// <summary>Creates or updates the diary of the user's organisation for a date (only while it is a draft or rejected).</summary>
        [HttpPost]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Save([FromBody] DiaryDto req)
        {
            var today = MonitorSnapshot.IndiaToday();
            if (req.Date > today) return BadRequest("The diary date cannot be in the future.");
            if (req.Date < today.AddDays(-30) && !User.IsInRole("Admin")) return BadRequest("Diaries older than 30 days can only be entered by an admin.");
            if (req.Manpower?.Any(m => m.Count < 0) == true || req.Machinery?.Any(m => m.Count < 0 || m.Hours < 0) == true || req.RainMm < 0 || req.HoursLost < 0)
                return BadRequest("Numbers cannot be negative.");
            var admin = User.IsInRole("Admin");
            // an admin may write any organisation's diary (the daily register's corrections); everyone else writes their own
            var org = admin && !string.IsNullOrWhiteSpace(req.Organisation) ? req.Organisation.Trim()[..Math.Min(60, req.Organisation.Trim().Length)] : Org;
            var d = await db.SiteDiaries.FirstOrDefaultAsync(x => x.Date == req.Date && x.Organisation == org);
            var before = d is null ? null : DiaryDto.From(d);
            if (d is null) { d = new SiteDiary { Date = req.Date, Organisation = org, EnteredBy = Me }; db.SiteDiaries.Add(d); }
            // an admin's correction of a verified diary sends it back to draft, to be verified again by someone else
            else if (d.State == EntryState.Verified && !admin) return BadRequest($"The {org} diary for {req.Date:dd-MM-yyyy} is already verified. Ask a PMC verifier to reject it if it needs a correction.");
            d.Weather = req.Weather; d.RainMm = req.RainMm; d.TempMaxC = req.TempMaxC; d.WorkingHours = req.WorkingHours; d.HoursLost = req.HoursLost;
            d.LostReason = req.LostReason; d.Shift = req.Shift;
            d.Manpower = DiaryDto.Write(req.Manpower?.Where(m => !string.IsNullOrWhiteSpace(m.Trade) && m.Count > 0).ToList());
            d.Machinery = DiaryDto.Write(req.Machinery?.Where(m => !string.IsNullOrWhiteSpace(m.Type) && m.Count > 0).ToList());
            d.Materials = DiaryDto.Write(req.Materials?.Where(m => !string.IsNullOrWhiteSpace(m.Material)).ToList());
            d.WorkSummary = req.WorkSummary; d.Hindrances = req.Hindrances; d.SafetyIncidents = req.SafetyIncidents; d.NearMisses = req.NearMisses;
            d.ToolboxTalk = req.ToolboxTalk; d.SafetyNotes = req.SafetyNotes; d.QualityTests = req.QualityTests; d.Visitors = req.Visitors;
            d.Instructions = req.Instructions; d.PlanTomorrow = req.PlanTomorrow;
            d.State = EntryState.Draft; d.RejectReason = null; d.UpdatedAt = DateTime.UtcNow; d.EnteredBy = Me;
            await db.SaveChangesAsync();
            Audit.Add(db, User, before is null ? "diary-create" : "diary-update", "SiteDiary", d.Id, before, DiaryDto.From(d));
            await db.SaveChangesAsync();
            return Ok(new { d.Id, State = d.State.ToString() });
        }

        /// <summary>Reads the site's DPR workbook into a diary for review. Nothing is saved: the engineer checks it and saves it as a draft.</summary>
        [HttpPost("import")]
        [Authorize(Roles = "Admin,Engineer")]
        [RequestSizeLimit(20_000_000)]
        public IActionResult Import(IFormFile file)
        {
            if (file is null || file.Length == 0) return BadRequest("Choose the DPR Excel file.");
            if (!file.FileName.EndsWith(".xlsx", StringComparison.OrdinalIgnoreCase) && !file.FileName.EndsWith(".xlsm", StringComparison.OrdinalIgnoreCase))
                return BadRequest("The DPR must be an Excel workbook (.xlsx). Save an older .xls as .xlsx first.");
            try
            {
                using var s = file.OpenReadStream();
                var r = DprReader.Read(s, file.FileName);
                if (r.Found.Count == 0) return BadRequest("Nothing could be read from this workbook: no date, weather, manpower, machinery, materials or work-done section was found.");
                return Ok(r);
            }
            catch (Exception e) when (e is not OutOfMemoryException) { return BadRequest("The workbook could not be opened: " + e.Message); }
        }

        [HttpPost("{id:int}/verify")]
        public async Task<IActionResult> Verify(int id)
        {
            if (!CanVerify) return Forbid();
            var d = await db.SiteDiaries.FindAsync(id);
            if (d is null) return NotFound();
            if (d.State != EntryState.Draft) return BadRequest("Only draft diaries can be verified.");
            if (d.EnteredBy == Me) return BadRequest("A diary must be verified by someone other than its author.");
            d.State = EntryState.Verified; d.VerifiedBy = Me; d.VerifiedAt = DateTime.UtcNow;
            Audit.Add(db, User, "diary-verify", "SiteDiary", d.Id, "Draft", "Verified");
            await db.SaveChangesAsync();
            return NoContent();
        }

        [HttpPost("{id:int}/reject")]
        public async Task<IActionResult> Reject(int id, [FromBody] RejectRequest req)
        {
            if (!CanVerify) return Forbid();
            var d = await db.SiteDiaries.FindAsync(id);
            if (d is null) return NotFound();
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give a reason.");
            var before = d.State.ToString();
            d.State = EntryState.Rejected; d.VerifiedBy = Me; d.VerifiedAt = DateTime.UtcNow; d.RejectReason = req.Reason.Trim();
            Audit.Add(db, User, "diary-reject", "SiteDiary", d.Id, before, new { State = "Rejected", d.RejectReason });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>
        /// Admin: deletes a day's written progress from the daily register (work done, hindrances, plan for tomorrow, delay reason),
        /// e.g. one entered against the wrong date. A reason is required; the diary as it was is kept in the audit log. The rest of
        /// that day's site diary (weather, manpower, machines, photos...) is kept; a diary with nothing else in it is removed.
        /// </summary>
        [HttpDelete("{id:int}")]
        [Authorize(Roles = "Admin")]
        public async Task<IActionResult> Delete(int id, [FromBody] RemovalReason req)
        {
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for deleting this day's entry.");
            var d = await db.SiteDiaries.Include(x => x.Attachments).FirstOrDefaultAsync(x => x.Id == id);
            if (d is null) return NotFound();
            var before = DiaryDto.From(d);
            bool other = d.Weather != null || d.RainMm != null || d.TempMaxC != null || d.WorkingHours != null || d.HoursLost != null || d.Shift != null
                || before.Manpower.Count > 0 || before.Machinery.Count > 0 || before.Materials.Count > 0 || d.SafetyIncidents > 0 || d.NearMisses > 0 || d.ToolboxTalk
                || !string.IsNullOrWhiteSpace(d.SafetyNotes) || !string.IsNullOrWhiteSpace(d.QualityTests) || !string.IsNullOrWhiteSpace(d.Visitors)
                || !string.IsNullOrWhiteSpace(d.Instructions) || d.Attachments.Count > 0;
            if (other)
            {
                d.WorkSummary = null; d.Hindrances = null; d.PlanTomorrow = null; d.LostReason = null; d.UpdatedAt = DateTime.UtcNow;
                Audit.Add(db, User, "diary-register-delete", "SiteDiary", d.Id, before, new { Reason = req.Reason.Trim(), Kept = "rest of the site diary" });
            }
            else
            {
                Audit.Add(db, User, "diary-delete", "SiteDiary", d.Id, before, new { Reason = req.Reason.Trim() });
                db.SiteDiaries.Remove(d);
            }
            await db.SaveChangesAsync();
            return NoContent();
        }

        [HttpPost("{id:int}/attachments")]
        [Authorize(Roles = "Admin,Engineer")]
        [RequestSizeLimit(15_000_000)]
        public async Task<IActionResult> Upload(int id, IFormFile file, [FromForm] string caption, [FromForm] double? lat, [FromForm] double? lng)
        {
            var d = await db.SiteDiaries.FindAsync(id);
            if (d is null) return NotFound();
            // engineers attach files to their own organisation's diary; an admin to any
            if (!User.IsInRole("Admin") && d.Organisation != Org) return BadRequest($"Files can be attached only to your own organisation's ({Org}) entry.");
            if (UploadStore.Check(file) is string bad) return BadRequest(bad);
            var stored = await UploadStore.Save(env, file);
            var name = Path.GetFileName(file.FileName);
            if (name.Length > 260) name = name[^260..];
            var a = new Attachment { SiteDiaryId = d.Id, FileName = name, StoredName = stored, ContentType = file.ContentType, Caption = caption?.Length > 300 ? caption[..300] : caption, Lat = lat, Lng = lng, TakenAt = DateTime.UtcNow, UploadedBy = Me };
            db.Attachments.Add(a);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "attachment-add", "Attachment", a.Id, null, new { a.FileName, a.SiteDiaryId });
            await db.SaveChangesAsync();
            return Ok(MonitorService.ToDto(a));
        }

        /// <summary>
        /// Removes a file attached to a day's entry (its uploader, or an admin). A reason is required and kept in the audit log;
        /// the file is moved to uploads/removed/. An entry that was created only to hold files and has nothing else left is removed too.
        /// </summary>
        [HttpDelete("attachments/{id:int}")]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> RemoveAttachment(int id, [FromBody] RemovalReason req)
        {
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for removing this file.");
            var a = await db.Attachments.FirstOrDefaultAsync(x => x.Id == id && x.SiteDiaryId != null);
            if (a is null) return NotFound();
            if (!User.IsInRole("Admin") && a.UploadedBy != Me) return BadRequest("Only the person who uploaded this file, or an admin, can remove it.");
            var reason = req.Reason.Trim(); if (reason.Length > 500) reason = reason[..500];
            Audit.Add(db, User, "attachment-remove", "Attachment", a.Id, MonitorService.ToDto(a), new { Reason = reason, a.SiteDiaryId });
            db.Attachments.Remove(a);
            await db.SaveChangesAsync();
            UploadStore.Retire(env, a);
            // the entry was opened only for its files: with the last one gone and nothing written, it goes too
            var d = await db.SiteDiaries.Include(x => x.Attachments).FirstOrDefaultAsync(x => x.Id == a.SiteDiaryId);
            if (d is not null && IsEmpty(d))
            {
                Audit.Add(db, User, "diary-delete", "SiteDiary", d.Id, DiaryDto.From(d), new { Reason = "nothing left in the entry after its last file was removed" });
                db.SiteDiaries.Remove(d);
                await db.SaveChangesAsync();
            }
            return NoContent();
        }

        /// <summary>true when a diary holds nothing at all (no text, figures, lists or files)</summary>
        static bool IsEmpty(SiteDiary d)
        {
            var x = DiaryDto.From(d);
            return d.Attachments.Count == 0 && d.Weather == null && d.RainMm == null && d.TempMaxC == null && d.WorkingHours == null && d.HoursLost == null && d.Shift == null
                && x.Manpower.Count == 0 && x.Machinery.Count == 0 && x.Materials.Count == 0 && d.SafetyIncidents == 0 && d.NearMisses == 0 && !d.ToolboxTalk
                && new[] { d.LostReason, d.WorkSummary, d.Hindrances, d.SafetyNotes, d.QualityTests, d.Visitors, d.Instructions, d.PlanTomorrow }.All(string.IsNullOrWhiteSpace);
        }
    }
}

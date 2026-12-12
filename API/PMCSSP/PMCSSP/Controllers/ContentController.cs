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
    public sealed record DocumentDto(int Id, string Section, string Title, string Description, string Reference, DateOnly? DocDate,
                                     string PrintSize, string FileName, string ContentType, long Size, int SortOrder, string UploadedBy, DateTime UploadedAt, string Url);
    public sealed record DocumentEdit(string Title, string Description, string Reference, string PrintSize, DateOnly? DocDate, int? SortOrder, string Section);

    /// <summary>
    /// Information pages and the document library. Anyone can read. Admin and Engineer users change the information pages;
    /// admins and PMC engineers publish, rename and remove documents and correspondence; only admins change the contact lists
    /// and the website's headline figures. Every change is written to the audit log with the old and new value (and the reason
    /// for a removal).
    /// </summary>
    [ApiController]
    [Route("api")]
    public class ContentController(PMCSSPDbContext db, IWebHostEnvironment env) : ControllerBase
    {
        static readonly string[] Sections = ["contract", "drawings", "land", "bills", "asbuilt", "epcscope", "kride", "swr", "defence", "bescom", "bwssb", "other", "notices"];
        static readonly string[] Types = ["application/pdf", "image/jpeg", "image/png", "image/webp",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/msword", "application/dwg", "image/vnd.dwg", "application/octet-stream"];

        string Me => User.Identity?.Name ?? "system";
        /// <summary>admins and PMC engineers: documents and the correspondence register</summary>
        bool CanPublish => User.IsInRole("Admin") || (User.IsInRole("Engineer") && User.FindFirstValue("org") == "PMC");

        // ---------- page content ----------

        /// <summary>The saved content of a page, or 404 when it has never been edited (the page then shows its built-in content).</summary>
        [HttpGet("content/{key}")]
        public async Task<IActionResult> GetContent(string key)
        {
            var c = await db.SiteContents.AsNoTracking().FirstOrDefaultAsync(x => x.Key == key);
            if (c is null) return NoContent();   // nothing saved yet: the site shows the published text
            return Ok(new { c.Key, Data = JsonDocument.Parse(c.Json).RootElement, c.UpdatedBy, UpdatedAt = DateTime.SpecifyKind(c.UpdatedAt, DateTimeKind.Utc) });
        }

        [HttpPut("content/{key}")]
        [Authorize(Roles = "Admin,Engineer")]
        [RequestSizeLimit(2_000_000)]
        public async Task<IActionResult> PutContent(string key, [FromBody] JsonElement data, [FromQuery] string reason = null)
        {
            if (string.IsNullOrWhiteSpace(key) || key.Length > 64) return BadRequest("Unknown page.");
            // the website's headline figures (ui-*), the admin's edits of fixed page text (edits-*) and the contact lists (contacts-*) are for admins only
            if ((key.StartsWith("ui-") || key.StartsWith("edits-") || key.StartsWith("contacts-")) && !User.IsInRole("Admin")) return Forbid();
            // the correspondence register: admins and PMC engineers
            if (key == "notices" && !CanPublish) return Forbid();
            var json = data.GetRawText();
            var c = await db.SiteContents.FirstOrDefaultAsync(x => x.Key == key);
            var before = c?.Json;
            if (c is null) { c = new SiteContent { Key = key }; db.SiteContents.Add(c); }
            c.Json = json; c.UpdatedBy = Me; c.UpdatedAt = DateTime.UtcNow;
            // a save that removes something (a contact, a notice) carries the reason, kept with the old and new content
            var why = string.IsNullOrWhiteSpace(reason) ? null : reason.Trim()[..Math.Min(500, reason.Trim().Length)];
            Audit.Add(db, User, why is not null ? "content-remove" : before is null ? "content-create" : "content-update", "SiteContent:" + key, null, before, json);
            if (why is not null) Audit.Add(db, User, "content-remove-reason", "SiteContent:" + key, null, null, new { Reason = why });
            await db.SaveChangesAsync();
            return Ok(new { c.Key, c.UpdatedBy, UpdatedAt = DateTime.SpecifyKind(c.UpdatedAt, DateTimeKind.Utc) });
        }

        // ---------- document library ----------

        [HttpGet("docs")]
        public async Task<IEnumerable<DocumentDto>> ListDocs([FromQuery] string section)
        {
            var q = db.SiteDocuments.AsNoTracking().Where(d => !d.IsDeleted);
            // the files of the correspondence register are listed there, not in the document library
            q = string.IsNullOrWhiteSpace(section) ? q.Where(d => d.Section != "notices") : q.Where(d => d.Section == section);
            var list = await q.OrderBy(d => d.SortOrder).ThenByDescending(d => d.DocDate).ThenByDescending(d => d.UploadedAt).ToListAsync();
            return list.Select(ToDto);
        }

        [HttpGet("docs/{id:int}/file")]
        public async Task<IActionResult> File(int id, [FromQuery] bool download = false)
        {
            var d = await db.SiteDocuments.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted);
            if (d is null) return NotFound();
            if (d.StoredName.StartsWith("asset:")) return NotFound();
            var path = Path.Combine(env.ContentRootPath, "uploads", d.StoredName);
            if (!System.IO.File.Exists(path)) return NotFound();
            var stream = System.IO.File.OpenRead(path);
            return download ? File(stream, d.ContentType, d.FileName) : File(stream, d.ContentType);
        }

        [HttpPost("docs")]
        [Authorize(Roles = "Admin,Engineer")]
        [RequestSizeLimit(60_000_000)]
        public async Task<IActionResult> Upload(IFormFile file, [FromForm] string section, [FromForm] string title, [FromForm] string description,
                                                [FromForm] string reference, [FromForm] string printSize, [FromForm] DateOnly? docDate)
        {
            if (!CanPublish) return Forbid();
            if (!Sections.Contains(section)) return BadRequest("Choose a section.");
            if (file is null || file.Length == 0 || file.Length > 50_000_000) return BadRequest("Choose a file up to 50 MB.");
            var type = string.IsNullOrWhiteSpace(file.ContentType) ? "application/octet-stream" : file.ContentType;
            if (!Types.Contains(type)) return BadRequest("PDF, image, Excel, Word or drawing files only.");
            var dir = Path.Combine(env.ContentRootPath, "uploads");
            Directory.CreateDirectory(dir);
            var stored = $"{Guid.NewGuid():N}{Path.GetExtension(file.FileName).ToLowerInvariant()}";
            await using (var fs = System.IO.File.Create(Path.Combine(dir, stored))) await file.CopyToAsync(fs);
            var next = (await db.SiteDocuments.Where(x => x.Section == section).MaxAsync(x => (int?)x.SortOrder) ?? 0) + 10;
            var d = new SiteDocument
            {
                Section = section, Title = string.IsNullOrWhiteSpace(title) ? Path.GetFileNameWithoutExtension(file.FileName) : title.Trim(),
                Description = description?.Trim(), Reference = reference?.Trim(), PrintSize = printSize?.Trim(), DocDate = docDate,
                FileName = Path.GetFileName(file.FileName), StoredName = stored, ContentType = type, Size = file.Length,
                SortOrder = next, UploadedBy = Me, UploadedAt = DateTime.UtcNow,
            };
            db.SiteDocuments.Add(d);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "document-add", "SiteDocument", d.Id, null, new { d.Section, d.Title, d.FileName });
            await db.SaveChangesAsync();
            return Ok(ToDto(d));
        }

        [HttpPut("docs/{id:int}")]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Edit(int id, [FromBody] DocumentEdit req)
        {
            if (!CanPublish) return Forbid();
            var d = await db.SiteDocuments.FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted);
            if (d is null) return NotFound();
            var before = new { d.Section, d.Title, d.Description, d.Reference, d.PrintSize, d.DocDate, d.SortOrder };
            if (!string.IsNullOrWhiteSpace(req.Title)) d.Title = req.Title.Trim();
            d.Description = req.Description?.Trim(); d.Reference = req.Reference?.Trim(); d.PrintSize = req.PrintSize?.Trim(); d.DocDate = req.DocDate;
            if (req.SortOrder.HasValue) d.SortOrder = req.SortOrder.Value;
            if (!string.IsNullOrWhiteSpace(req.Section) && Sections.Contains(req.Section)) d.Section = req.Section;
            Audit.Add(db, User, "document-update", "SiteDocument", d.Id, before, new { d.Section, d.Title, d.Description, d.Reference, d.PrintSize, d.DocDate, d.SortOrder });
            await db.SaveChangesAsync();
            return Ok(ToDto(d));
        }

        /// <summary>Removes a document from the site (a reason is required). The file and its record are kept for the audit trail.</summary>
        [HttpDelete("docs/{id:int}")]
        [Authorize(Roles = "Admin,Engineer")]
        public async Task<IActionResult> Delete(int id, [FromBody] RemovalReason req)
        {
            if (!CanPublish) return Forbid();
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for removing the document.");
            var d = await db.SiteDocuments.FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted);
            if (d is null) return NotFound();
            d.IsDeleted = true;
            Audit.Add(db, User, "document-remove", "SiteDocument", d.Id, new { d.Section, d.Title, d.FileName }, new { Reason = req.Reason.Trim() });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>Url: "/api/docs/{id}/file" for an upload, or the website path of a document published with the site.</summary>
        static DocumentDto ToDto(SiteDocument d) => new(d.Id, d.Section, d.Title, d.Description, d.Reference, d.DocDate, d.PrintSize, d.FileName, d.ContentType, d.Size,
            d.SortOrder, d.UploadedBy, DateTime.SpecifyKind(d.UploadedAt, DateTimeKind.Utc),
            d.StoredName.StartsWith("asset:") ? d.StoredName[6..] : $"/api/docs/{d.Id}/file");
    }
}

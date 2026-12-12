using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>
    /// The uploads folder of the site diary and monthly report files (photos and PDFs).
    /// A removed file is moved to uploads/removed/ (not deleted), so the audit trail can still be followed to it.
    /// </summary>
    public static class UploadStore
    {
        public static readonly string[] Types = { "image/jpeg", "image/png", "image/webp", "application/pdf" };
        public const long MaxBytes = 10_000_000;

        /// <summary>Null when the file can be stored, else the reason it cannot.</summary>
        public static string Check(IFormFile file)
        {
            if (file is null || file.Length == 0 || file.Length > MaxBytes) return "Choose a file up to 10 MB.";
            if (!Types.Contains(file.ContentType)) return "Photos (JPG, PNG, WEBP) or PDF only.";
            return null;
        }

        /// <summary>Writes the file into the uploads folder under a new name and returns that name.</summary>
        public static async Task<string> Save(IWebHostEnvironment env, IFormFile file)
        {
            var dir = Path.Combine(env.ContentRootPath, "uploads");
            Directory.CreateDirectory(dir);
            var ext = Path.GetExtension(file.FileName).ToLowerInvariant();
            if (ext.Length > 8) ext = "";
            var stored = $"{Guid.NewGuid():N}{ext}";
            await using var fs = File.Create(Path.Combine(dir, stored));
            await file.CopyToAsync(fs);
            return stored;
        }

        /// <summary>Moves a removed attachment's file to uploads/removed/.</summary>
        public static void Retire(IWebHostEnvironment env, Attachment a)
        {
            try
            {
                var src = Path.Combine(env.ContentRootPath, "uploads", a.StoredName ?? "");
                if (string.IsNullOrEmpty(a.StoredName) || !File.Exists(src)) return;
                var dir = Path.Combine(env.ContentRootPath, "uploads", "removed");
                Directory.CreateDirectory(dir);
                File.Move(src, Path.Combine(dir, a.StoredName), overwrite: true);
            }
            catch (IOException) { /* the record is removed either way; the file stays where it was */ }
        }
    }
}

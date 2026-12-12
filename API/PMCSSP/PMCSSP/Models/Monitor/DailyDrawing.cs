using System.ComponentModel.DataAnnotations;

namespace PMCSSP.Models.Monitor
{
    public enum DrawingState { Queued, Processing, Ready, Failed }

    /// <summary>
    /// The day's site drawing ("Utility Details dd-MM-yyyy": DXF + PDF). Each upload is read automatically: pile status
    /// (finished / cannot be done), the drawing's own status table, utilities in the road, the BWSSB pipeline. The 3D
    /// utility model, the construction 3D and the sheet image are rebuilt from it, and a rise in finished piles becomes
    /// a draft progress entry for a PMC engineer to verify.
    /// </summary>
    public class DailyDrawing
    {
        public int Id { get; set; }
        /// <summary>The date the drawing shows (from its title), one drawing per date.</summary>
        public DateOnly Date { get; set; }
        [MaxLength(260)] public string DxfName { get; set; }
        [MaxLength(260)] public string PdfName { get; set; }
        public long DxfSize { get; set; }
        public long PdfSize { get; set; }
        public DrawingState State { get; set; }
        /// <summary>The figures read from the drawing (JSON: piles, status table, utilities, pipeline, per-pier pile status).</summary>
        public string SummaryJson { get; set; }
        /// <summary>What changed since the previous ready drawing (JSON).</summary>
        public string ChangeJson { get; set; }
        public string Log { get; set; }
        [MaxLength(100)] public string UploadedBy { get; set; }
        public DateTime UploadedAt { get; set; } = DateTime.UtcNow;
        public DateTime? ProcessedAt { get; set; }
        /// <summary>The draft progress entry created from this drawing, if any.</summary>
        public int? DraftEntryId { get; set; }
        public bool IsDeleted { get; set; }
    }
}

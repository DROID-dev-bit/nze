using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace PMCSSP.Models.Monitor
{
    /// <summary>How a work item's progress is measured.</summary>
    public enum WorkItemKind
    {
        /// <summary>Has sub-items; its progress is the weighted average of theirs.</summary>
        Group = 0,
        /// <summary>Measured by quantity done out of a total (piles, metres, acres).</summary>
        Quantity = 1,
        /// <summary>Measured by steps: not started / in progress / submitted / under review / completed.</summary>
        Status = 2,
        /// <summary>A summary page (Physical / Financial progress) that carries no weight of its own.</summary>
        Summary = 3,
    }

    public enum EntryState { Draft = 0, Verified = 1, Rejected = 2 }

    public enum UserRole { Viewer = 0, Engineer = 1, Admin = 2 }

    /// <summary>One node of the work breakdown tree: a phase, a sub-item, or a measurable activity at any depth.</summary>
    public class WorkItem
    {
        public int Id { get; set; }
        public int? ParentId { get; set; }
        public WorkItem Parent { get; set; }
        public List<WorkItem> Children { get; set; } = new();

        [MaxLength(32)] public string Code { get; set; }
        [MaxLength(300)] public string Name { get; set; }
        [MaxLength(2000)] public string Description { get; set; }
        public WorkItemKind Kind { get; set; }
        [MaxLength(20)] public string Unit { get; set; }
        [Column(TypeName = "decimal(18,3)")] public decimal? TotalQty { get; set; }
        /// <summary>Work upfront: the quantity the site can take up now (work front available). Null = the page's default.</summary>
        [Column(TypeName = "decimal(18,3)")] public decimal? WorkUpfront { get; set; }

        /// <summary>Share of the parent, relative to its siblings. Null = share equally with the other unweighted siblings.</summary>
        [Column(TypeName = "decimal(9,4)")] public decimal? Weight { get; set; }

        /// <summary>Current planned dates (may be revised). The frozen baseline is in BaselineItem.</summary>
        public DateOnly? PlannedStart { get; set; }
        public DateOnly? PlannedFinish { get; set; }

        public int SortOrder { get; set; }
        public bool IsDeleted { get; set; }

        /// <summary>Serial number in the Excel work plan, used to match rows when the schedule is imported again.</summary>
        public int? ExcelSl { get; set; }
        /// <summary>Activity id on the old bsmile.skylineele.in site.</summary>
        public int? LegacyActId { get; set; }

        public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
        public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

        public List<ProgressEntry> Entries { get; set; } = new();
    }

    /// <summary>A progress report for one measurable item. Only Verified entries count in the public figures.</summary>
    public class ProgressEntry
    {
        public int Id { get; set; }
        public int WorkItemId { get; set; }
        public WorkItem WorkItem { get; set; }
        public DateOnly Date { get; set; }
        /// <summary>Quantity done on this date (an increment, not a running total).</summary>
        [Column(TypeName = "decimal(18,3)")] public decimal? Qty { get; set; }
        /// <summary>For Status items: 0 not started, 1 in progress, 2 submitted, 3 under review, 4 completed.</summary>
        public int? StatusStep { get; set; }
        [MaxLength(1000)] public string Remarks { get; set; }
        /// <summary>The opening balance carried over from the old site's master data; excluded from work-rate figures.</summary>
        public bool IsOpeningBalance { get; set; }
        public EntryState State { get; set; }
        [MaxLength(100)] public string EnteredBy { get; set; }
        public DateTime EnteredAt { get; set; } = DateTime.UtcNow;
        [MaxLength(100)] public string VerifiedBy { get; set; }
        public DateTime? VerifiedAt { get; set; }
        [MaxLength(500)] public string RejectReason { get; set; }
        public List<Attachment> Attachments { get; set; } = new();
    }

    /// <summary>A frozen copy of the plan. Planned progress is measured against the current baseline, so delays are never hidden by moving dates.</summary>
    public class Baseline
    {
        public int Id { get; set; }
        [MaxLength(200)] public string Name { get; set; }
        [MaxLength(1000)] public string Reason { get; set; }
        public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
        [MaxLength(100)] public string CreatedBy { get; set; }
        public bool IsCurrent { get; set; }
        public List<BaselineItem> Items { get; set; } = new();
    }

    public class BaselineItem
    {
        public int Id { get; set; }
        public int BaselineId { get; set; }
        public int WorkItemId { get; set; }
        public DateOnly? PlannedStart { get; set; }
        public DateOnly? PlannedFinish { get; set; }
        [Column(TypeName = "decimal(18,3)")] public decimal? TotalQty { get; set; }
        [Column(TypeName = "decimal(9,4)")] public decimal? Weight { get; set; }
    }

    public class Attachment
    {
        public int Id { get; set; }
        public int? WorkItemId { get; set; }
        public int? ProgressEntryId { get; set; }
        public int? SiteDiaryId { get; set; }
        public int? MonthlyReportId { get; set; }
        [MaxLength(260)] public string FileName { get; set; }
        [MaxLength(400)] public string StoredName { get; set; }
        [MaxLength(100)] public string ContentType { get; set; }
        [MaxLength(300)] public string Caption { get; set; }
        public double? Lat { get; set; }
        public double? Lng { get; set; }
        public DateTime? TakenAt { get; set; }
        [MaxLength(100)] public string UploadedBy { get; set; }
        public DateTime UploadedAt { get; set; } = DateTime.UtcNow;
    }

    /// <summary>
    /// Daily site diary (daily progress report): everything about one day on site that is not a quantity of a
    /// work item: weather, labour, machines, materials, safety, visitors, instructions. One per organisation per day.
    /// Lists are stored as JSON arrays: Manpower [{trade,count}], Machinery [{type,count,hours,idleHours}], Materials [{material,qty,unit,supplier}].
    /// </summary>
    public class SiteDiary
    {
        public int Id { get; set; }
        public DateOnly Date { get; set; }
        [MaxLength(60)] public string Organisation { get; set; }
        [MaxLength(30)] public string Weather { get; set; }
        public double? RainMm { get; set; }
        public double? TempMaxC { get; set; }
        public double? WorkingHours { get; set; }
        /// <summary>Hours of work lost (rain, strike, stoppage by authority...).</summary>
        public double? HoursLost { get; set; }
        [MaxLength(300)] public string LostReason { get; set; }
        [MaxLength(60)] public string Shift { get; set; }
        public string Manpower { get; set; }
        public string Machinery { get; set; }
        public string Materials { get; set; }
        [MaxLength(4000)] public string WorkSummary { get; set; }
        [MaxLength(2000)] public string Hindrances { get; set; }
        public int SafetyIncidents { get; set; }
        public int NearMisses { get; set; }
        public bool ToolboxTalk { get; set; }
        [MaxLength(1000)] public string SafetyNotes { get; set; }
        [MaxLength(1000)] public string QualityTests { get; set; }
        [MaxLength(1000)] public string Visitors { get; set; }
        [MaxLength(2000)] public string Instructions { get; set; }
        [MaxLength(1000)] public string PlanTomorrow { get; set; }
        public EntryState State { get; set; }
        [MaxLength(100)] public string EnteredBy { get; set; }
        public DateTime EnteredAt { get; set; } = DateTime.UtcNow;
        public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
        [MaxLength(100)] public string VerifiedBy { get; set; }
        public DateTime? VerifiedAt { get; set; }
        [MaxLength(500)] public string RejectReason { get; set; }
        public List<Attachment> Attachments { get; set; } = new();
    }

    /// <summary>
    /// Monthly progress report of one organisation (PMC or EPC) for one month, with the daily register's fields one level up:
    /// the work done in the month (Summary), hindrances, the plan for the next month and the delay reason, with PDFs / photos
    /// attached. Achievements is kept for reports written before; the page folds it into the work done when one is edited.
    /// One per organisation per month; entered as a draft and verified by PMC (someone other than the author), like the site diary.
    /// </summary>
    public class MonthlyReport
    {
        public int Id { get; set; }
        /// <summary>The first day of the month reported on.</summary>
        public DateOnly Month { get; set; }
        [MaxLength(60)] public string Organisation { get; set; }
        [MaxLength(6000)] public string Summary { get; set; }
        [MaxLength(4000)] public string Achievements { get; set; }
        [MaxLength(4000)] public string Hindrances { get; set; }
        [MaxLength(4000)] public string PlanNextMonth { get; set; }
        /// <summary>Why work was held up or behind plan in the month (the register's "Delay reason").</summary>
        [MaxLength(4000)] public string DelayReason { get; set; }
        public EntryState State { get; set; }
        [MaxLength(100)] public string EnteredBy { get; set; }
        public DateTime EnteredAt { get; set; } = DateTime.UtcNow;
        public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
        [MaxLength(100)] public string VerifiedBy { get; set; }
        public DateTime? VerifiedAt { get; set; }
        [MaxLength(500)] public string RejectReason { get; set; }
        public List<Attachment> Attachments { get; set; } = new();
    }

    /// <summary>A hindrance or issue holding up work (land not handed over, approval awaited, ...).</summary>
    public class Issue
    {
        public int Id { get; set; }
        public int? WorkItemId { get; set; }
        [MaxLength(300)] public string Title { get; set; }
        [MaxLength(2000)] public string Details { get; set; }
        [MaxLength(150)] public string Owner { get; set; }
        /// <summary>Low / Medium / High / Critical.</summary>
        [MaxLength(20)] public string Severity { get; set; }
        public DateOnly RaisedOn { get; set; }
        public DateOnly? DueOn { get; set; }
        public DateOnly? ClosedOn { get; set; }
        /// <summary>Who it has been escalated to (PMC, B-SMILE, Government ...).</summary>
        [MaxLength(150)] public string EscalatedTo { get; set; }
        [MaxLength(100)] public string RaisedBy { get; set; }
    }

    /// <summary>A contract payment milestone (9 in this EPC contract).</summary>
    public class Milestone
    {
        public int Id { get; set; }
        public int No { get; set; }
        [MaxLength(1000)] public string Description { get; set; }
        [Column(TypeName = "decimal(18,2)")] public decimal Amount { get; set; }
        public DateOnly TargetDate { get; set; }
        /// <summary>Value certified as achieved in the latest milestone statement.</summary>
        [Column(TypeName = "decimal(18,2)")] public decimal AchievedAmount { get; set; }
        public DateOnly? AchievedAsOn { get; set; }
        /// <summary>Revised target date of the balance, from the latest "Progress as per Milestone" statement (null = not revised).</summary>
        public DateOnly? RevisedTargetDate { get; set; }
    }

    /// <summary>
    /// A planned quantity for one period (a week of the contractor's monthly action plan). When an item has targets,
    /// its planned progress follows them instead of a straight line from start to finish.
    /// </summary>
    public class PlanTarget
    {
        public int Id { get; set; }
        public int WorkItemId { get; set; }
        public DateOnly From { get; set; }
        public DateOnly To { get; set; }
        [Column(TypeName = "decimal(18,3)")] public decimal Qty { get; set; }
        /// <summary>Where the figure comes from, e.g. "Action Plan 04-12-2026, Nov 2026 W1".</summary>
        [MaxLength(200)] public string Source { get; set; }
    }

    /// <summary>A bill raised by the EPC contractor.</summary>
    public class Payment
    {
        public int Id { get; set; }
        [MaxLength(40)] public string BillNo { get; set; }
        public DateOnly BillDate { get; set; }
        [MaxLength(500)] public string Description { get; set; }
        [Column(TypeName = "decimal(18,2)")] public decimal Amount { get; set; }
        public DateOnly? PaidOn { get; set; }
        [Column(TypeName = "decimal(18,2)")] public decimal? PaidAmount { get; set; }
        /// <summary>Submitted, Certified or Paid (null: Submitted, or Paid once a paid date is recorded).</summary>
        [MaxLength(20)] public string Status { get; set; }
    }

    public class AppUser
    {
        public int Id { get; set; }
        [MaxLength(100)] public string UserName { get; set; }
        [MaxLength(150)] public string DisplayName { get; set; }
        [MaxLength(150)] public string Organisation { get; set; }
        public UserRole Role { get; set; }
        [MaxLength(400)] public string PasswordHash { get; set; }
        public bool IsActive { get; set; } = true;
        public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    }

    /// <summary>Every change made by a logged-in user: who, when, and the value before and after.</summary>
    public class AuditLog
    {
        public long Id { get; set; }
        public DateTime At { get; set; } = DateTime.UtcNow;
        [MaxLength(100)] public string User { get; set; }
        [MaxLength(60)] public string Action { get; set; }
        [MaxLength(60)] public string Entity { get; set; }
        public int? EntityId { get; set; }
        public string Before { get; set; }
        public string After { get; set; }
    }

    /// <summary>
    /// Editable content of an information page (About the project, milestones, payment schedule, ...),
    /// stored as JSON so the page's sections and tables can be changed by logged-in staff without a release.
    /// </summary>
    public class SiteContent
    {
        [Key, MaxLength(64)] public string Key { get; set; }
        public string Json { get; set; }
        [MaxLength(100)] public string UpdatedBy { get; set; }
        public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
    }

    /// <summary>A file in the document library (contract documents, drawings, bills, as-built drawings).</summary>
    public class SiteDocument
    {
        public int Id { get; set; }
        [MaxLength(40)] public string Section { get; set; }
        [MaxLength(300)] public string Title { get; set; }
        [MaxLength(1000)] public string Description { get; set; }
        [MaxLength(60)] public string Reference { get; set; }
        [MaxLength(10)] public string PrintSize { get; set; }
        public DateOnly? DocDate { get; set; }
        [MaxLength(260)] public string FileName { get; set; }
        /// <summary>File name in the uploads folder, or "asset:" + the path of a file published with the website.</summary>
        [MaxLength(300)] public string StoredName { get; set; }
        [MaxLength(100)] public string ContentType { get; set; }
        public long Size { get; set; }
        public int SortOrder { get; set; }
        public bool IsDeleted { get; set; }
        [MaxLength(100)] public string UploadedBy { get; set; }
        public DateTime UploadedAt { get; set; } = DateTime.UtcNow;
    }

    /// <summary>Project-wide settings: contract value, dates, RAG thresholds.</summary>
    public class ProjectSetting
    {
        [Key, MaxLength(60)] public string Key { get; set; }
        [MaxLength(1000)] public string Value { get; set; }
    }
}

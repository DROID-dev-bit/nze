namespace PMCSSP.Services.Monitor
{
    /// <summary>One row of any progress table: a phase, a sub-item, or a measurable activity.</summary>
    public sealed class NodeRowDto
    {
        public int Id { get; set; }
        public int? ParentId { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public string Description { get; set; }
        public string Kind { get; set; }
        public string Unit { get; set; }
        public double? Total { get; set; }
        public double? Done { get; set; }
        public double? Balance { get; set; }
        /// <summary>Work upfront set on the activity (null = not set; the page uses its default).</summary>
        public double? WorkUpfront { get; set; }
        /// <summary>Latest step for Status items (Not started ... Completed).</summary>
        public string Step { get; set; }
        /// <summary>Share of the parent, % (siblings add up to 100).</summary>
        public double WeightPct { get; set; }
        /// <summary>Share of the whole contract, %.</summary>
        public double ProjectWeightPct { get; set; }
        public bool WeightSet { get; set; }
        public double Ev { get; set; }
        public double Pv { get; set; }
        public double Sv { get; set; }
        public double? Spi { get; set; }
        public int? DelayDays { get; set; }
        [System.Text.Json.Serialization.JsonIgnore] public DateOnly? ForecastFinish { get; set; }
        public string Rag { get; set; }
        public string Status { get; set; }
        public bool Overdue { get; set; }
        public int OverdueDays { get; set; }
        public DateOnly? PlannedStart { get; set; }
        public DateOnly? PlannedFinish { get; set; }
        /// <summary>Current (revised) dates when they differ from the baseline.</summary>
        public DateOnly? RevisedStart { get; set; }
        public DateOnly? RevisedFinish { get; set; }
        public DateOnly? ActualStart { get; set; }
        public DateOnly? LastUpdate { get; set; }
        public int ChildCount { get; set; }
        public int LeafCount { get; set; }
        /// <summary>Measurable activities under this node that are 100% done.</summary>
        public int CompletedLeaves { get; set; }
        /// <summary>The phase's main measure as the original site showed it (Nos, Km, Acres, mtr, Rs Cr); null below phase level.</summary>
        public HeadlineDto Headline { get; set; }
        public int? ExcelSl { get; set; }
        /// <summary>Value of the work done, in rupees (EV × this item's share of the contract).</summary>
        public double EarnedRs { get; set; }
        public double BudgetRs { get; set; }
        /// <summary>One plain-English sentence for cards.</summary>
        public string OneLiner { get; set; }
        public int SortOrder { get; set; }
        public int Depth { get; set; }
        /// <summary>Target and achievement for the day, week, month and year that hold the as-of date.</summary>
        public List<PeriodDto> Periods { get; set; }
    }

    /// <summary>
    /// One period of a row: Target = share of the item planned for the whole period (0..1),
    /// Achieved = share actually done inside the period up to the as-of date (0..1); quantities in the row's unit when it has one.
    /// </summary>
    public sealed class PeriodDto
    {
        public string Key { get; set; }
        public DateOnly From { get; set; }
        public DateOnly To { get; set; }
        public double Target { get; set; }
        public double Achieved { get; set; }
        public double? TargetQty { get; set; }
        public double? AchievedQty { get; set; }
    }

    public sealed record Crumb(int Id, string Code, string Name);

    public sealed class Counts
    {
        public int Completed { get; set; }
        public int InProgress { get; set; }
        public int NotStarted { get; set; }
        public int Overdue { get; set; }
        public int Total => Completed + InProgress + NotStarted;
    }

    public sealed record SeriesPoint(DateOnly Date, double Pv, double? Ev, double? OriginalPv);

    public sealed class EntryDto
    {
        public int Id { get; set; }
        public int WorkItemId { get; set; }
        public string ItemCode { get; set; }
        public string ItemName { get; set; }
        public string Unit { get; set; }
        public DateOnly Date { get; set; }
        public double? Qty { get; set; }
        public double? Cumulative { get; set; }
        public string Step { get; set; }
        public string Remarks { get; set; }
        public string State { get; set; }
        public bool Opening { get; set; }
        public string EnteredBy { get; set; }
        public DateTime EnteredAt { get; set; }
        public string VerifiedBy { get; set; }
        public DateTime? VerifiedAt { get; set; }
        public string RejectReason { get; set; }
        public List<AttachmentDto> Attachments { get; set; } = new();
    }

    public sealed record AttachmentDto(int Id, string FileName, string ContentType, string Caption, double? Lat, double? Lng, DateTime UploadedAt, string UploadedBy);

    public sealed class IssueDto
    {
        public int Id { get; set; }
        public int? WorkItemId { get; set; }
        public string ItemCode { get; set; }
        public string ItemName { get; set; }
        public string Title { get; set; }
        public string Details { get; set; }
        public string Owner { get; set; }
        public string Severity { get; set; }
        public DateOnly RaisedOn { get; set; }
        public DateOnly? DueOn { get; set; }
        public DateOnly? ClosedOn { get; set; }
        public string EscalatedTo { get; set; }
        public bool Open => ClosedOn is null;
        public int AgeDays { get; set; }
        public bool PastDue { get; set; }
    }

    public sealed class RatesDto
    {
        public double Done { get; set; }
        public double Remaining { get; set; }
        public int DaysLeft { get; set; }
        public double? RequiredPerDay { get; set; }
        public double? Last7PerDay { get; set; }
        public double? Last30PerDay { get; set; }
        public double? RateUsed { get; set; }
        public string RateBasis { get; set; }
        [System.Text.Json.Serialization.JsonIgnore] public DateOnly? ForecastFinish { get; set; }
        [System.Text.Json.Serialization.JsonIgnore] public int? ForecastSlipDays { get; set; }
    }

    public sealed class NodeDetailDto
    {
        public DateOnly AsOf { get; set; }
        public NodeRowDto Node { get; set; }
        public List<Crumb> Breadcrumb { get; set; } = new();
        public List<NodeRowDto> Children { get; set; } = new();
        public List<string> Abstract { get; set; } = new();
        public Counts Counts { get; set; }
        public RatesDto Rates { get; set; }
        public List<SeriesPoint> Series { get; set; } = new();
        public List<EntryDto> Entries { get; set; } = new();
        public List<IssueDto> Issues { get; set; } = new();
        public List<AttachmentDto> Photos { get; set; } = new();
        /// <summary>Designs phase: completed / approved / pending buckets.</summary>
        public List<BucketDto> Buckets { get; set; }
        public string View { get; set; }
    }

    public sealed record BucketDto(string Label, int Count, List<string> Items, string Tone);

    public sealed class MilestoneDto
    {
        public int No { get; set; }
        public string Description { get; set; }
        public double Amount { get; set; }
        public double Percent { get; set; }
        public DateOnly TargetDate { get; set; }
        public double AchievedAmount { get; set; }
        public double AchievedPct { get; set; }
        public DateOnly? AchievedAsOn { get; set; }
        /// <summary>Revised target date for the balance (Progress as per Milestone statement); null when not revised.</summary>
        public DateOnly? RevisedTargetDate { get; set; }
        public string Status { get; set; }
        public int? DaysToTarget { get; set; }
    }

    public sealed record PaymentDto(int Id, string BillNo, DateOnly BillDate, string Description, double Amount, DateOnly? PaidOn, double? PaidAmount, string Status);

    public sealed class MoneyDto
    {
        public double ContractValue { get; set; }
        public double EarnedRs { get; set; }
        public double EarnedPct { get; set; }
        public double PlannedRs { get; set; }
        public double BilledRs { get; set; }
        public double BilledPct { get; set; }
        public double PaidRs { get; set; }
        public double CertifiedRs { get; set; }
        public double CertifiedPct { get; set; }
        public DateOnly? CertifiedAsOn { get; set; }
        public List<MilestoneDto> Milestones { get; set; } = new();
        public List<PaymentDto> Payments { get; set; } = new();
        public List<string> Notes { get; set; } = new();
    }

    public sealed class SummaryDto
    {
        public DateOnly AsOf { get; set; }
        public Dictionary<string, string> Project { get; set; } = new();
        public NodeRowDto Overall { get; set; }
        [System.Text.Json.Serialization.JsonIgnore] public DateOnly? WorksForecastFinish { get; set; }
        public DateOnly? WorksPlannedFinish { get; set; }
        public int? WorksDelayDays { get; set; }
        public List<string> Abstract { get; set; } = new();
        public List<NodeRowDto> Phases { get; set; } = new();
        public Counts Counts { get; set; }
        public MoneyDto Money { get; set; }
        public List<SeriesPoint> Series { get; set; } = new();
        public List<EntryDto> RecentUpdates { get; set; } = new();
        public int OpenIssues { get; set; }
        public int PendingVerification { get; set; }
        public List<NodeRowDto> Critical { get; set; } = new();
        public List<AlertDto> Alerts { get; set; } = new();
    }

    public sealed class GanttRowDto
    {
        public int Id { get; set; }
        public int? ParentId { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public int Depth { get; set; }
        public bool IsLeaf { get; set; }
        public DateOnly? BaselineStart { get; set; }
        public DateOnly? BaselineFinish { get; set; }
        public DateOnly? RevisedStart { get; set; }
        public DateOnly? RevisedFinish { get; set; }
        public DateOnly? ActualStart { get; set; }
        /// <summary>Work upfront set on the activity (null = not set).</summary>
        public double? WorkUpfront { get; set; }
        /// <summary>The day the item was recorded complete; null while unfinished or when only an opening balance completed it (date unknown).</summary>
        public DateOnly? ActualFinish { get; set; }
        [System.Text.Json.Serialization.JsonIgnore] public DateOnly? ForecastFinish { get; set; }
        public double Ev { get; set; }
        public double Pv { get; set; }
        public string Rag { get; set; }
    }

    public sealed class ReportDto
    {
        public string Type { get; set; }
        public string Title { get; set; }
        public DateOnly From { get; set; }
        public DateOnly To { get; set; }
        public List<string> Columns { get; set; } = new();
        public List<List<object>> Rows { get; set; } = new();
        public List<string> Notes { get; set; } = new();
    }

    /// <summary>One quantity that sums up a phase: unit, total scope and completed, with how it was worked out.</summary>
    public sealed class HeadlineDto
    {
        public string Unit { get; set; }
        public double Total { get; set; }
        public double Done { get; set; }
        public string Basis { get; set; }
    }
}


using Microsoft.EntityFrameworkCore;
using PMCSSP.Models.DomainModels;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Data
{
    public class PMCSSPDbContext : DbContext
    {
        public PMCSSPDbContext(DbContextOptions<PMCSSPDbContext> options)
            : base(options)
        {
        }

        public DbSet<Department> Departments { get; set; }

        public DbSet<Contact> Contacts { get; set; }

        // Progress monitoring
        public DbSet<WorkItem> WorkItems { get; set; }
        public DbSet<ProgressEntry> ProgressEntries { get; set; }
        public DbSet<Baseline> Baselines { get; set; }
        public DbSet<BaselineItem> BaselineItems { get; set; }
        public DbSet<Attachment> Attachments { get; set; }
        public DbSet<Issue> Issues { get; set; }
        public DbSet<SiteDiary> SiteDiaries { get; set; }
        public DbSet<MonthlyReport> MonthlyReports { get; set; }
        public DbSet<Milestone> Milestones { get; set; }
        public DbSet<Payment> Payments { get; set; }
        public DbSet<AppUser> Users { get; set; }
        public DbSet<AuditLog> AuditLogs { get; set; }
        public DbSet<ProjectSetting> ProjectSettings { get; set; }
        public DbSet<SiteContent> SiteContents { get; set; }
        public DbSet<SiteDocument> SiteDocuments { get; set; }
        public DbSet<DailyDrawing> DailyDrawings { get; set; }
        public DbSet<PlanTarget> PlanTargets { get; set; }

        protected override void OnModelCreating(ModelBuilder modelBuilder)
        {
            base.OnModelCreating(modelBuilder);
            modelBuilder.Entity<SiteDocument>().HasIndex(d => new { d.Section, d.IsDeleted });
            modelBuilder.Entity<DailyDrawing>().HasIndex(d => d.Date);

            modelBuilder.Entity<Department>().HasKey(d => d.Id);

            modelBuilder.Entity<Department>()
                .HasIndex(d => d.DepartmentName)
                .IsUnique(true);

            modelBuilder.Entity<Department>()
                .HasIndex(d => d.SlNo)
                .IsUnique(true);

            modelBuilder.Entity<WorkItem>()
                .HasOne(w => w.Parent).WithMany(w => w.Children)
                .HasForeignKey(w => w.ParentId).OnDelete(DeleteBehavior.Restrict);
            modelBuilder.Entity<WorkItem>().HasIndex(w => w.ParentId);
            modelBuilder.Entity<WorkItem>().HasIndex(w => w.ExcelSl);
            modelBuilder.Entity<ProgressEntry>().HasIndex(e => new { e.WorkItemId, e.Date });
            modelBuilder.Entity<ProgressEntry>()
                .HasMany(e => e.Attachments).WithOne()
                .HasForeignKey(a => a.ProgressEntryId).OnDelete(DeleteBehavior.Restrict);
            modelBuilder.Entity<BaselineItem>().HasIndex(b => new { b.BaselineId, b.WorkItemId }).IsUnique();
            modelBuilder.Entity<Baseline>().HasMany(b => b.Items).WithOne().HasForeignKey(i => i.BaselineId);
            modelBuilder.Entity<AppUser>().HasIndex(u => u.UserName).IsUnique();
            modelBuilder.Entity<SiteDiary>().HasIndex(d => new { d.Date, d.Organisation }).IsUnique();
            modelBuilder.Entity<SiteDiary>()
                .HasMany(d => d.Attachments).WithOne()
                .HasForeignKey(a => a.SiteDiaryId).OnDelete(DeleteBehavior.Restrict);
            modelBuilder.Entity<MonthlyReport>().HasIndex(r => new { r.Month, r.Organisation }).IsUnique();
            modelBuilder.Entity<MonthlyReport>()
                .HasMany(r => r.Attachments).WithOne()
                .HasForeignKey(a => a.MonthlyReportId).OnDelete(DeleteBehavior.Restrict);
            modelBuilder.Entity<Milestone>().HasIndex(m => m.No).IsUnique();
            modelBuilder.Entity<PlanTarget>().HasIndex(t => new { t.WorkItemId, t.From });
        }
    }
}

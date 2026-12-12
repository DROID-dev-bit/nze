using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>
    /// First-run data: the 11 phases built from the Excel work plan (Shedule of Rotary project 4-12-26.xlsx)
    /// merged with the old site's master data (opening balances of 29-11-2026), the 9 contract milestones,
    /// the bill register, project settings and the starting users. Runs only when the tables are empty.
    /// </summary>
    public static class MonitorSeeder
    {
        sealed class SeedFile { public string AsOf { get; set; } public List<SeedNode> Tree { get; set; } }
        sealed class SeedNode
        {
            public string Code { get; set; } public string Name { get; set; } public string Kind { get; set; }
            public string Unit { get; set; } public double? Total { get; set; } public double? Weight { get; set; }
            public string Desc { get; set; } public string Start { get; set; } public string Finish { get; set; }
            public int? ExcelSl { get; set; } public int? LegacyAct { get; set; }
            public List<SeedEntry> Entries { get; set; } = new(); public List<SeedNode> Children { get; set; } = new();
        }
        sealed class SeedDocument { public string Section { get; set; } public string Date { get; set; } public string Title { get; set; } public string Description { get; set; } public string PrintSize { get; set; } public string Url { get; set; } }
        sealed class SeedEntry { public string Date { get; set; } public double? Qty { get; set; } public int? Step { get; set; } public string Remarks { get; set; } public string By { get; set; } public bool Opening { get; set; } }

        static DateOnly? D(string s) => string.IsNullOrEmpty(s) ? null : DateOnly.ParseExact(s, "yyyy-MM-dd", CultureInfo.InvariantCulture);

        public static async Task SeedAsync(PMCSSPDbContext db, string contentRoot, ILogger log)
        {
            if (!await db.ProjectSettings.AnyAsync())
            {
                var settings = new Dictionary<string, string>
                {
                    ["ProjectName"] = "Construction of Elevated Rotary Flyover at IOC Junction and Construction of Additional 2 Lane ROB at Baiyyappanahalli Railway Level crossing on EPC Mode - Lumpsum, Turnkey with Allowable Price Escalation basis",
                    ["ShortName"] = "IOC Rotary Flyover & Baiyyappanahalli ROB",
                    ["Client"] = "Bengaluru Smart Infrastructure Limited (B-SMILE)",
                    ["Epc"] = "M/s. Dineshchandra R Agrawal Infracon Pvt. Ltd.",
                    ["Pmc"] = "M/s. Siddi Shakthi Projects",
                    ["ContractValue"] = "3518973200",
                    ["ContractValueWithGst"] = "4152388376",
                    ["ContractStart"] = "2026-06-03",
                    ["ContractFinish"] = "2028-06-02",
                    ["LengthKm"] = "5.5",
                    ["RagGreen"] = "0.95",
                    ["RagAmber"] = "0.85",
                    ["WeightBasis"] = "Phase weights = contract milestone values (Milestone as per Contract) shared out to the activities each milestone covers. Provisional until signed off by the PMC.",
                };
                db.ProjectSettings.AddRange(settings.Select(kv => new ProjectSetting { Key = kv.Key, Value = kv.Value }));
                await db.SaveChangesAsync();
            }

            // land area for the progress table (the work items record the land steps, not the area)
            var extra = new Dictionary<string, string>
            {
                ["LandTotalAcres"] = "10.61",       // Excel work plan 04-12-2026 (live site shows 10.41; see reconciliation sheet)
                ["LandAcquiredAcres"] = "2.5",      // live site Home page, 29-11-2026
            };
            foreach (var (k, v) in extra)
                if (!await db.ProjectSettings.AnyAsync(x => x.Key == k)) db.ProjectSettings.Add(new ProjectSetting { Key = k, Value = v });
            await db.SaveChangesAsync();

            // the document registers of the original site, kept as they were uploaded (files stay where they are published)
            if (!await db.SiteDocuments.AnyAsync())
            {
                var path = Path.Combine(contentRoot, "Seed", "documents.json");
                if (File.Exists(path))
                {
                    var docs = JsonSerializer.Deserialize<List<SeedDocument>>(await File.ReadAllTextAsync(path), new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? [];
                    int i = 0;
                    foreach (var d in docs)
                        db.SiteDocuments.Add(new SiteDocument
                        {
                            Section = d.Section, Title = d.Title, Description = d.Description, PrintSize = d.PrintSize, DocDate = D(d.Date),
                            FileName = Uri.UnescapeDataString(d.Url.Split('/').Last()), StoredName = "asset:" + d.Url, ContentType = "application/pdf",
                            SortOrder = (++i) * 10, UploadedBy = "original site", UploadedAt = DateTime.UtcNow,
                        });
                    db.AuditLogs.Add(new AuditLog { User = "system", Action = "seed", Entity = "SiteDocument", After = $"{docs.Count} documents from documents.json" });
                    await db.SaveChangesAsync();
                }
            }

            // the original site linked "Payment Schedule" to the tender document; point it at the payment schedule itself
            var ps = await db.SiteDocuments.FirstOrDefaultAsync(d => d.Title == "Payment Schedule" && d.StoredName.Contains("Tender"));
            if (ps is not null)
            {
                var before = ps.StoredName;
                ps.StoredName = "asset:assets/pdfs/Payment%20Shedule.pdf"; ps.FileName = "Payment Shedule.pdf";
                db.AuditLogs.Add(new AuditLog { User = "system", Action = "correct", Entity = "SiteDocument", EntityId = ps.Id, Before = before, After = ps.StoredName });
                await db.SaveChangesAsync();
            }

            if (!await db.WorkItems.AnyAsync())
            {
                var path = Path.Combine(contentRoot, "Seed", "wbs.json");
                var seed = JsonSerializer.Deserialize<SeedFile>(await File.ReadAllTextAsync(path), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
                var all = new List<WorkItem>();
                int order = 0;
                WorkItem Make(SeedNode n, WorkItem parent)
                {
                    var w = new WorkItem
                    {
                        Parent = parent, Code = n.Code, Name = n.Name, Description = n.Desc,
                        Kind = Enum.Parse<WorkItemKind>(n.Kind), Unit = n.Unit, TotalQty = (decimal?)n.Total, Weight = (decimal?)n.Weight,
                        PlannedStart = D(n.Start), PlannedFinish = D(n.Finish), SortOrder = order++, ExcelSl = n.ExcelSl, LegacyActId = n.LegacyAct,
                    };
                    foreach (var e in n.Entries)
                        w.Entries.Add(new ProgressEntry
                        {
                            Date = D(e.Date)!.Value, Qty = (decimal?)e.Qty, StatusStep = e.Step, Remarks = e.Remarks, IsOpeningBalance = e.Opening,
                            State = EntryState.Verified, EnteredBy = e.By, VerifiedBy = "Master data", VerifiedAt = DateTime.UtcNow,
                        });
                    all.Add(w);
                    foreach (var c in n.Children) Make(c, w);
                    return w;
                }
                foreach (var p in seed!.Tree) Make(p, null);
                db.WorkItems.AddRange(all);
                await db.SaveChangesAsync();

                var baseline = new Baseline { Name = "Original plan (work plan 04-12-2026)", Reason = "Imported from Shedule of Rotary project 4-12-26.xlsx", CreatedBy = "system", IsCurrent = true };
                baseline.Items.AddRange(all.Select(w => new BaselineItem { WorkItemId = w.Id, PlannedStart = w.PlannedStart, PlannedFinish = w.PlannedFinish, TotalQty = w.TotalQty, Weight = w.Weight }));
                db.Baselines.Add(baseline);
                db.AuditLogs.Add(new AuditLog { User = "system", Action = "seed", Entity = "WorkItem", After = $"{all.Count} items from wbs.json" });
                await db.SaveChangesAsync();
                log.LogInformation("Seeded {Count} work items", all.Count);
            }

            if (!await db.Milestones.AnyAsync())
            {
                // Milestone as per Contract + Progress As Per Milestone (achieved as on 16-11-2026, statement dated 29-11-2026)
                var ms = new (string desc, decimal amt, string target, decimal achieved)[]
                {
                    ("Mobilisation of plant, equipment, site office, labour camp; studies, investigations, surveys; preparation / finalisation of GAD; shifting of utility lines; dismantling of existing structures", 140758928m, "2026-07-02", 116359852m),
                    ("Drawings approval: geotechnical investigation, drawings, approval of GAD by the Railways, BBMP approval to start work, traffic diversion, demolition of existing ROB at IOC, marking of foundation", 246328124m, "2026-12-02", 100416666m),
                    ("Marking foundation: site clearance and dismantling, setting out of PUP, Elevated Rotary and ROB at LC 136A, bench marks, structural designs for foundations proof-checked by IIT/NIT, approval of working drawings", 211138392m, "2027-02-02", 9224019m),
                    ("Foundation and substructure: precast PUP segments, PUP, foundations and substructure of the Elevated Rotary, ROB and approaches", 492656248m, "2027-06-02", 2574153m),
                    ("Substructure and superstructure of obligatory spans and viaduct approaches to the Rotary and ROB flyover", 1231640620m, "2027-10-02", 0m),
                    ("Approaches to PUP with retaining walls and RCC steps; solid approach ramps for the Elevated Rotary and the ROB at LC 136A", 387087052m, "2028-02-02", 0m),
                    ("At-grade service roads including junction improvements on all sides of the Elevated Rotary, towards Baiyappanahalli railway station and Old Madras Road", 422276784m, "2028-03-02", 0m),
                    ("At-grade / elevated battery limits, finishing and electrical works", 211138392m, "2028-05-02", 0m),
                    ("Overall finishing on completion and maintenance", 175948660m, "2028-06-02", 0m),
                };
                for (int i = 0; i < ms.Length; i++)
                    db.Milestones.Add(new Milestone { No = i + 1, Description = ms[i].desc, Amount = ms[i].amt, TargetDate = D(ms[i].target)!.Value, AchievedAmount = ms[i].achieved, AchievedAsOn = new DateOnly(2026, 11, 16) });
                await db.SaveChangesAsync();
            }

            if (!await db.Payments.AnyAsync())
            {
                db.Payments.Add(new Payment { BillNo = "00", BillDate = new DateOnly(2026, 12, 2), Description = "Milestone 1 to 4", Amount = 404500000m });
                await db.SaveChangesAsync();
            }

            if (!await db.Issues.AnyAsync())
            {
                // Starting hindrance register: steps the master data shows as pending that block construction. Review and edit.
                var byCode = await db.WorkItems.Where(w => w.Code == "4.2" || w.Code == "4.6" || w.Code == "6.3" || w.Code == "4.1").ToDictionaryAsync(w => w.Code);
                var note = "Created from the master data of 29-11-2026 when the system was set up; please review the owner and due date.";
                void Add(string code, string title, string owner, string sev) => db.Issues.Add(new Issue
                {
                    WorkItemId = byCode.TryGetValue(code, out var w) ? w.Id : null, Title = title, Owner = owner, Severity = sev,
                    RaisedOn = new DateOnly(2026, 11, 29), DueOn = new DateOnly(2026, 12, 30), Details = note, RaisedBy = "system",
                });
                Add("4.2", "Railway land: approval by Railways and MOA with B-SMILE pending", "South Western Railway / B-SMILE", "High");
                Add("4.6", "Defence land: MOA signing and handing over pending", "Ministry of Defence / B-SMILE", "High");
                Add("4.1", "Private land through TDR: Form-1 publication pending", "B-SMILE (Land Acquisition)", "Medium");
                Add("6.3", "Tree felling permission received for 21 of 135 trees", "Tree Committee / Forest Department", "Medium");
                await db.SaveChangesAsync();
            }

            if (!await db.Users.AnyAsync())
            {
                // Starting accounts; change these passwords at first login (Admin > Users).
                var users = new (string user, string name, string org, UserRole role, string pw)[]
                {
                    ("admin", "PMC Administrator", "PMC", UserRole.Admin, "Admin@2026"),
                    ("pmc.engineer", "PMC Site Engineer", "PMC", UserRole.Engineer, "Pmc@2026"),
                    ("epc.engineer", "EPC Site Engineer", "EPC", UserRole.Engineer, "Epc@2026"),
                    ("bsmile", "B-SMILE Official", "B-SMILE", UserRole.Viewer, "Bsmile@2026"),
                };
                foreach (var u in users)
                {
                    var au = new AppUser { UserName = u.user, DisplayName = u.name, Organisation = u.org, Role = u.role };
                    au.PasswordHash = AuthService.Hash(au, u.pw);
                    db.Users.Add(au);
                }
                await db.SaveChangesAsync();
                log.LogWarning("Seeded default users (admin, pmc.engineer, epc.engineer, bsmile); change their passwords.");
            }
        }
    }
}

using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    /// <summary>
    /// Corrections and additions from newer source files, applied once to a database that was seeded earlier.
    /// Each update runs a single time: its key is stored in the project settings ("DataUpdate:{key}") with the time it ran.
    /// Every change is written to the audit trail.
    /// </summary>
    public static class DataUpdates
    {
        public static async Task ApplyAsync(PMCSSPDbContext db, string contentRoot, ILogger log)
        {
            if (!await db.WorkItems.AnyAsync()) return;
            await Run(db, log, "2026-12-09-action-plan", async () =>
            {
                // the contractor's action plan of 04-12-2026: weekly targets and achieved quantities (construction activities)
                var path = Path.Combine(contentRoot, "Seed", "Action Plan 4-12-2026.xlsx");
                if (!File.Exists(path)) return "file not found: " + path;
                await using var st = File.OpenRead(path);
                var rows = ActionPlanImporter.Read(st);
                if (rows.Count == 0) { log.LogWarning("Data update 2026-12-09-action-plan: no rows read from {Path}; will retry at the next start", path); return null; }
                var (t, e, s, notes) = await ActionPlanImporter.ApplyAsync(db, rows, "Action Plan 04-12-2026", new DateOnly(2026, 12, 4), null);
                return $"{rows.Count} activities, {t} weekly targets, {e} achieved weeks, {s} earlier entries superseded. " + string.Join("; ", notes);
            });

            await Run(db, log, "2026-12-09-submission-dates", async () =>
            {
                // Master Data 29-11-2026: the four GAD submissions were recorded as "Completed" with the real day in the remarks.
                // Date the entries on that day so the calendars show when the work was done.
                var days = new Dictionary<string, DateOnly> { ["3.6"] = new(2026, 11, 23), ["3.7"] = new(2026, 11, 23), ["3.8"] = new(2026, 11, 20), ["3.9"] = new(2026, 11, 20) };
                int n = 0;
                foreach (var (code, day) in days)
                {
                    var w = await db.WorkItems.FirstOrDefaultAsync(x => !x.IsDeleted && x.Code == code);
                    if (w is null) continue;
                    var list = await db.ProgressEntries.Where(x => x.WorkItemId == w.Id && x.State == EntryState.Verified && x.Remarks != null && x.Remarks.StartsWith("Submitted on")).ToListAsync();
                    foreach (var x in list.Where(x => x.Date != day))
                    {
                        var before = new { x.Date, x.IsOpeningBalance };
                        x.Date = day; x.IsOpeningBalance = false;
                        Audit.Add(db, null, "correct-date", "ProgressEntry", x.Id, before, new { x.Date, x.IsOpeningBalance, Source = "Master Data 29-11-2026 remarks: " + x.Remarks });
                        n++;
                    }
                }
                await db.SaveChangesAsync();
                return $"{n} entries dated";
            });

            await Run(db, log, "2026-12-09-milestone-revised", async () =>
            {
                // Progress As Per Milestone, 29-11-2026: revised target date of the balance of each milestone
                var revised = new Dictionary<int, DateOnly>
                {
                    [1] = new(2026, 12, 2), [2] = new(2026, 12, 2), [3] = new(2027, 2, 2), [4] = new(2027, 6, 2), [5] = new(2027, 10, 2),
                    [6] = new(2028, 2, 2), [7] = new(2028, 3, 2), [8] = new(2028, 5, 2), [9] = new(2028, 6, 2),
                };
                int n = 0;
                foreach (var m in await db.Milestones.ToListAsync())
                {
                    if (!revised.TryGetValue(m.No, out var d) || d == m.TargetDate || m.RevisedTargetDate == d) continue;
                    var before = new { m.RevisedTargetDate };
                    m.RevisedTargetDate = d;
                    Audit.Add(db, null, "milestone-revised", "Milestone", m.Id, before, new { m.RevisedTargetDate, Source = "Progress As Per Milestone 29-11-2026" });
                    n++;
                }
                await db.SaveChangesAsync();
                return $"{n} milestones with a revised target date";
            });

            await Run(db, log, "2026-12-10-excel-crosscheck", async () =>
            {
                // Cross-check of every sheet in the "new" folder (Master Data 29-11-2026, Bsmile Requirement Document,
                // Action Plan 04-12-2026, Shedule 04-12-2026) against the work breakdown. Only clear gaps are fixed here;
                // differences that need a decision are listed in the cross-check report, not changed.
                var done = new List<string>();
                var items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
                WorkItem ByCode(string c) => items.FirstOrDefault(w => w.Code == c);

                // 1. Master Data 29-11-2026, H. Execution, row 11 "Depth of Pile" (mtr 7380, completed 278) under Pile (1000 mm dia).
                //    Weight 0: it is the same metres as pile boring, so it is shown but does not count twice in the pile's progress.
                var pile = ByCode("8.1.1");
                if (pile is not null && ByCode("8.1.1.11") is null && !items.Any(w => w.ParentId == pile.Id && w.Name.ToLower().Contains("depth")))
                {
                    var last = ByCode("8.1.1.10") ?? ByCode("8.1.1.4");   // last pile step: same dates, placed after it
                    var w = new WorkItem
                    {
                        ParentId = pile.Id, Code = "8.1.1.11", Name = "Depth of pile", Kind = WorkItemKind.Quantity, Unit = "m", TotalQty = 7380, Weight = 0,
                        Description = "Depth of Pile (Master Data 29-11-2026). Same metres as pile boring; shown for information, not counted again in the pile's progress.",
                        PlannedStart = last?.PlannedStart, PlannedFinish = last?.PlannedFinish, SortOrder = last?.SortOrder ?? pile.SortOrder,
                    };
                    w.Entries.Add(new ProgressEntry
                    {
                        Date = new DateOnly(2026, 11, 29), Qty = 278, Remarks = "Opening balance from Master Data 29-11-2026", IsOpeningBalance = true,
                        State = EntryState.Verified, EnteredBy = "BSMILE", VerifiedBy = "Master data", VerifiedAt = DateTime.UtcNow,
                    });
                    db.WorkItems.Add(w);
                    await db.SaveChangesAsync();
                    var bl = await db.Baselines.FirstOrDefaultAsync(b => b.IsCurrent);
                    if (bl is not null) db.BaselineItems.Add(new BaselineItem { BaselineId = bl.Id, WorkItemId = w.Id, PlannedStart = w.PlannedStart, PlannedFinish = w.PlannedFinish, TotalQty = w.TotalQty, Weight = w.Weight });
                    Audit.Add(db, null, "add-item", "WorkItem", w.Id, null, new { w.Code, w.Name, w.Unit, w.TotalQty, w.Weight, Done = 278, Source = "Master Data 29-11-2026 row 133" });
                    done.Add("8.1.1.11 Depth of pile added (7380 m, 278 done)");
                }

                // 2. Master Data 29-11-2026, D rows 1-2: map 1 is the one submitted to BWSSB, map 2 to BESCOM (the descriptions and the
                //    old-site activity order agree); the short names had the two the other way round.
                var maps = new[] { ("5.1.1", "BESCOM", "BWSSB"), ("5.1.2", "BWSSB", "BESCOM") };
                foreach (var (code, wrong, right) in maps)
                {
                    var w = ByCode(code);
                    if (w is null || !w.Name.Contains($"({wrong} lines)") || !(w.Description ?? "").EndsWith(right)) continue;
                    var before = new { w.Name };
                    w.Name = w.Name.Replace($"({wrong} lines)", $"({right} lines)");
                    w.UpdatedAt = DateTime.UtcNow;
                    Audit.Add(db, null, "rename", "WorkItem", w.Id, before, new { w.Name, Source = "Master Data 29-11-2026 section D" });
                    done.Add($"{code} renamed to '{w.Name}'");
                }

                // 3. Land areas in acres (Master Data 29-11-2026, section G) and the number of private properties (Work Action Plan sheet).
                var land = new Dictionary<string, string>
                {
                    ["4.1"] = "18,028.92 sqm (4.455 acres), 62 properties",
                    ["4.3"] = "4,416.96 sqm (1.091 acres)",
                    ["4.6"] = "4,454.78 sqm (1.101 acres)",
                };
                foreach (var (code, text) in land)
                {
                    var w = ByCode(code);
                    if (w is null || w.Description == text) continue;
                    var before = new { w.Description };
                    w.Description = text; w.UpdatedAt = DateTime.UtcNow;
                    Audit.Add(db, null, "describe", "WorkItem", w.Id, before, new { w.Description, Source = "Master Data 29-11-2026 / Work Action Plan" });
                    done.Add($"{code} area: {text}");
                }

                await db.SaveChangesAsync();
                return done.Count == 0 ? "nothing to change" : string.Join("; ", done);
            });

            await Run(db, log, "2026-12-10-excel-totals", async () =>
            {
                // User decision 10-12-2026: use the Excel figures (Action Plan / schedule 04-12-2026) for these totals instead of
                // the live site's: pedestals and bearings 858 Nos (was 536), I-girder casting and erection 429 Nos (was 426).
                // The current baseline's total and any weekly plan targets laid out from the old total are scaled with it.
                var totals = new Dictionary<string, decimal> { ["8.2.3"] = 858, ["8.2.4"] = 858, ["8.4.1"] = 429, ["8.4.2"] = 429 };
                var done = new List<string>();
                var bl = await db.Baselines.FirstOrDefaultAsync(b => b.IsCurrent);
                foreach (var (code, total) in totals)
                {
                    var w = await db.WorkItems.FirstOrDefaultAsync(x => !x.IsDeleted && x.Code == code);
                    if (w is null || w.Kind != WorkItemKind.Quantity || w.TotalQty == total) continue;
                    var old = w.TotalQty;
                    var before = new { w.TotalQty };
                    w.TotalQty = total; w.UpdatedAt = DateTime.UtcNow;
                    Audit.Add(db, null, "excel-total", "WorkItem", w.Id, before, new { w.TotalQty, Source = "Excel (Action Plan / schedule 04-12-2026), user decision 10-12-2026" });
                    var note = $"{code} {w.Name}: {old:0.###} → {total:0.###} {w.Unit}";

                    if (bl is not null)
                    {
                        var bi = await db.BaselineItems.FirstOrDefaultAsync(b => b.BaselineId == bl.Id && b.WorkItemId == w.Id);
                        if (bi is not null && bi.TotalQty == old)
                        {
                            var bBefore = new { bi.TotalQty };
                            bi.TotalQty = total;
                            Audit.Add(db, null, "excel-total", "BaselineItem", bi.Id, bBefore, new { bi.TotalQty, Source = "follows the work item's total" });
                            note += " (baseline too)";
                        }
                    }

                    // weekly targets that add up to the old total were laid out from it: scale them to the new total
                    var tg = await db.PlanTargets.Where(t => t.WorkItemId == w.Id).OrderBy(t => t.From).ToListAsync();
                    if (old is decimal o && o > 0 && tg.Count > 0 && tg.Sum(t => t.Qty) == o)
                    {
                        decimal acc = 0;
                        for (int i = 0; i < tg.Count; i++)
                        {
                            var t = tg[i];
                            var bBefore = new { t.Qty };
                            t.Qty = i == tg.Count - 1 ? total - acc : Math.Round(t.Qty * total / o, 3);
                            acc += t.Qty;
                            Audit.Add(db, null, "excel-total", "PlanTarget", t.Id, bBefore, new { t.Qty, Source = "scaled with the work item's total" });
                        }
                        note += $" ({tg.Count} weekly targets scaled)";
                    }
                    done.Add(note);
                }
                await db.SaveChangesAsync();
                return done.Count == 0 ? "nothing to change" : string.Join("; ", done);
            });

            await Run(db, log, "2026-12-10-schedule-34-62", async () =>
            {
                // "Shedule of Rotary project 4-12-26.xlsx", sheet Shedule, Sl. No. 34-62: the construction elements (and DLP /
                // maintenance) in the order of the work schedule. The Construction page's PROGRESS table lists exactly these, in
                // this order (setting "StructureStages"), with the pile's sub-steps (Bsmile Progress Master Data rows 64-74,
                // Master Data 29-11-2026 rows 123-133) under Pile. Nothing is deleted or moved; figures already decided are kept.
                var sheet = new (int Sl, string Code, string Name, string Unit, decimal Total, DateOnly From, DateOnly To)[]
                {
                    (34, "8.1.1.1", "Pile", "Acres", 492, new(2026, 11, 1), new(2027, 8, 30)),
                    (35, "8.1.2", "Pile Cap", "Acres", 134, new(2026, 12, 10), new(2027, 9, 30)),
                    (36, "8.2.1", "Pier", "Acres", 134, new(2027, 1, 1), new(2027, 9, 30)),
                    (37, "8.2.2", "Pier Cap", "Acres", 134, new(2027, 2, 15), new(2027, 10, 30)),
                    (38, "8.2.3", "Pedestal", "Acres", 858, new(2027, 2, 15), new(2027, 9, 30)),
                    (39, "8.2.4", "Bearing", "Acres", 858, new(2027, 2, 15), new(2027, 11, 30)),
                    (40, "8.4.1", "Casting of I-Girder", "Acres", 429, new(2027, 2, 1), new(2027, 10, 30)),
                    (41, "8.4.2", "Transportation and Erection of I-Girder", "Acres", 429, new(2027, 3, 1), new(2027, 11, 30)),
                    (42, "8.4.3", "Deck Slab", "span", 127, new(2027, 3, 15), new(2028, 1, 31)),
                    (43, "8.4.4", "Crash Barrier", "m", 8500, new(2027, 4, 1), new(2028, 2, 15)),
                    (44, "8.4.5", "Expansion Joint", "Acres", 134, new(2027, 5, 15), new(2028, 2, 15)),
                    (45, "8.5.1", "RE Panel Casting and Erection", "m", 1500, new(2027, 4, 1), new(2027, 8, 30)),
                    (46, "8.5.2", "Friction Slab Casting and Erection", "m", 1500, new(2027, 5, 1), new(2027, 10, 30)),
                    (47, "8.5.3", "Approach Ramp", "m", 850, new(2027, 9, 1), new(2028, 3, 30)),
                    (48, "8.3.1", "Pedestrian Underpass", "m", 155, new(2027, 2, 1), new(2027, 6, 30)),
                    (49, "8.4.6", "Wearing Coat", "m", 5000, new(2027, 11, 1), new(2028, 4, 30)),
                    (50, "8.7.1", "Street Light Work", "Acres", 450, new(2028, 3, 1), new(2028, 4, 30)),
                    (51, "8.7.2", "Compound Wall", "m", 600, new(2027, 2, 1), new(2027, 4, 30)),
                    (52, "8.6.1", "Slip Road (Service Road)", "m", 2100, new(2027, 7, 1), new(2027, 9, 30)),
                    (53, "8.7.3", "STP of 100 KLD Capacity", "Acres", 1, new(2027, 2, 1), new(2027, 4, 30)),
                    (54, "8.7.4", "Electrical Control Room", "sqm", 144, new(2027, 2, 1), new(2027, 4, 30)),
                    (55, "8.7.5", "Railway Godown", "sqm", 210, new(2027, 2, 1), new(2027, 4, 30)),
                    (56, "8.6.2", "Restoration and Improvement of Road and allied works", "m", 6000, new(2027, 7, 1), new(2028, 1, 30)),
                    (57, "8.6.3", "Lane Marking and Painting", "m", 6000, new(2028, 2, 1), new(2028, 4, 30)),
                    (58, "8.8.1", "Final Rectification Work", "Acres", 1, new(2028, 5, 1), new(2028, 5, 15)),
                    (59, "8.8.3", "Handing over of site as per Contract", "Acres", 1, new(2028, 6, 15), new(2028, 6, 20)),
                    (60, "8.8.2", "Preparation of As-Built Drawing", "Acres", 1, new(2028, 5, 1), new(2028, 6, 2)),
                    (61, "11.1", "Defect Liability Period", "month", 24, new(2028, 6, 3), new(2030, 6, 2)),
                    (62, "11.2", "Maintenance Period", "month", 24, new(2030, 6, 3), new(2032, 6, 2)),
                };
                var done = new List<string>();
                var items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
                var bl = await db.Baselines.FirstOrDefaultAsync(b => b.IsCurrent);
                var src = "Shedule of Rotary project 4-12-26.xlsx, Sl. No. ";
                var codes = new List<string>();
                foreach (var r in sheet)
                {
                    var w = items.FirstOrDefault(x => x.ExcelSl == r.Sl) ?? items.FirstOrDefault(x => x.Code == r.Code && x.Kind != WorkItemKind.Summary);
                    if (w is null)
                    {
                        // missing: add it under the parent of its code, weight 0 (shown, not counted twice in the phase's progress)
                        var pc = r.Code[..r.Code.LastIndexOf('.')];
                        var parent = items.FirstOrDefault(x => x.Code == pc);
                        if (parent is null) { done.Add($"Sl {r.Sl} {r.Name}: parent {pc} not found, not added"); continue; }
                        var code = items.Any(x => x.Code == r.Code) ? pc + "." + (items.Count(x => x.ParentId == parent.Id) + 1) : r.Code;
                        w = new WorkItem { ParentId = parent.Id, Code = code, Name = r.Name, Kind = WorkItemKind.Quantity, Unit = r.Unit, TotalQty = r.Total, Weight = 0,
                            PlannedStart = r.From, PlannedFinish = r.To, ExcelSl = r.Sl, SortOrder = (items.Where(x => x.ParentId == parent.Id).Select(x => (int?)x.SortOrder).Max() ?? parent.SortOrder) };
                        db.WorkItems.Add(w);
                        await db.SaveChangesAsync();
                        items.Add(w);
                        if (bl is not null) db.BaselineItems.Add(new BaselineItem { BaselineId = bl.Id, WorkItemId = w.Id, PlannedStart = w.PlannedStart, PlannedFinish = w.PlannedFinish, TotalQty = w.TotalQty, Weight = w.Weight });
                        Audit.Add(db, null, "add-item", "WorkItem", w.Id, null, new { w.Code, w.Name, w.Unit, w.TotalQty, w.Weight, w.PlannedStart, w.PlannedFinish, Source = src + r.Sl });
                        done.Add($"Sl {r.Sl} added as {w.Code} {w.Name}");
                    }
                    else if (w.ExcelSl is null)
                    {
                        // the item is there but was not linked to its schedule row (the work-plan upload matches on Sl. No.)
                        var before = new { w.ExcelSl };
                        w.ExcelSl = r.Sl; w.UpdatedAt = DateTime.UtcNow;
                        Audit.Add(db, null, "link-schedule", "WorkItem", w.Id, before, new { w.ExcelSl, Source = src + r.Sl });
                        done.Add($"{w.Code} {w.Name} linked to Sl {r.Sl}");
                    }
                    codes.Add(w.Code);
                }

                // the pile's sub-steps (Bsmile Progress Master Data rows 65-74 / Master Data 29-11-2026 rows 124-133): add any missing one
                var pile = items.FirstOrDefault(x => x.Code == "8.1.1");
                if (pile is not null)
                {
                    var steps = new (string Key, string Name, string Unit, decimal Total)[]
                    {
                        ("marking", "Pile marking", "Acres", 492), ("cage prep", "Cage preparation (bar bending)", "Acres", 492), ("boring", "Pile boring", "Acres", 7380),
                        ("liner fix", "Liner fixing", "m", 2952), ("cage lower", "Cage lowering", "t", 492), ("tremie pipe fix", "Tremie pipe fixing", "Acres", 492),
                        ("concreting", "Concreting", "cum", 5801), ("removal of tremie", "Removal of tremie pipe", "Acres", 492), ("removal of liner", "Removal of liners", "Acres", 2952),
                        ("depth", "Depth of pile", "m", 7380),
                    };
                    var kids = items.Where(x => x.ParentId == pile.Id).ToList();
                    var first = kids.FirstOrDefault(x => x.Code == "8.1.1.1");
                    foreach (var s in steps)
                    {
                        var words = s.Key.Split(' ');
                        if (kids.Any(k => words.All(t => k.Name.ToLower().Contains(t)))) continue;
                        var w = new WorkItem { ParentId = pile.Id, Code = "8.1.1." + (kids.Count + 1), Name = s.Name, Kind = WorkItemKind.Quantity, Unit = s.Unit, TotalQty = s.Total, Weight = 0,
                            PlannedStart = first?.PlannedStart, PlannedFinish = first?.PlannedFinish, SortOrder = kids.Max(k => k.SortOrder) };
                        db.WorkItems.Add(w);
                        await db.SaveChangesAsync();
                        kids.Add(w);
                        if (bl is not null) db.BaselineItems.Add(new BaselineItem { BaselineId = bl.Id, WorkItemId = w.Id, PlannedStart = w.PlannedStart, PlannedFinish = w.PlannedFinish, TotalQty = w.TotalQty, Weight = w.Weight });
                        Audit.Add(db, null, "add-item", "WorkItem", w.Id, null, new { w.Code, w.Name, w.Unit, w.TotalQty, w.Weight, Source = "Bsmile Progress Master Data, Pile sub-steps" });
                        done.Add($"{w.Code} {w.Name} added under Pile");
                    }
                }

                // the Construction page's PROGRESS table: these elements, in the schedule's order
                var order = string.Join(",", codes);
                var set = await db.ProjectSettings.FirstOrDefaultAsync(s => s.Key == "StructureStages");
                var old = set?.Value;
                if (old != order)
                {
                    if (set is null) db.ProjectSettings.Add(new ProjectSetting { Key = "StructureStages", Value = order });
                    else set.Value = order;
                    db.AuditLogs.Add(new AuditLog { User = "system", Action = "setting", Entity = "ProjectSetting", Before = old, After = "StructureStages = " + order + " (" + src + "34-62)" });
                    done.Add($"Construction PROGRESS table = Sl 34-62 ({codes.Count} elements)");
                }
                await db.SaveChangesAsync();
                return done.Count == 0 ? "nothing to change" : string.Join("; ", done);
            });

            await Run(db, log, "2026-12-13-schedule-r0", async () =>
            {
                // "Rotary_Project_Schedule_R0_Quantity_Formulas_Fixed.xlsx" (user, 13-12-2026: "the updated list"): the work plan in the
                // layout of "Shedule of Rotary project 4-12-26.xlsx", with an Activity Master (62 activities = Sl. No 1-62) that the
                // schedule's Total QTY reads by formula, and a Daily Log whose SUMIFs are the schedule's Progress rows.
                // Applied the site's own way (ScheduleImporter, as the Workspace "Import Excel" tab does): names stay the website's
                // (the sheet's are the same activities, with spelling slips); dates and totals follow the sheet; the Daily Log becomes
                // verified day-by-day entries, reconciled cumulatively so nothing counts twice. The DPR of 11-12-2026 stays on top
                // (its entries are recomputed by the next DPR sync as "sheet cumulative minus the rest").
                const string file = "Rotary_Project_Schedule_R0_Quantity_Formulas_Fixed.xlsx";
                var path = Path.Combine(contentRoot, "Seed", file);
                if (!File.Exists(path)) { log.LogWarning("Data update 2026-12-13-schedule-r0: {Path} not found; will retry at the next start", path); return null; }
                List<ScheduleRow> rows; List<DailyLogRow> daily;
                await using (var st = File.OpenRead(path)) (rows, daily) = ScheduleImporter.ReadAll(st);
                if (rows.Count == 0) { log.LogWarning("Data update 2026-12-13-schedule-r0: no rows read; will retry at the next start"); return null; }
                var done = new List<string>();
                var src = file + ", sheet Shedule, Sl. No. ";

                // 1. the three schedule rows the website keeps as groups of finer activities: link them, so the import matches them
                //    (their dates come from their sub-items) instead of offering them as new activities
                var links = new (int Sl, string Code)[] { (14, "1.14"), (29, "5.2"), (32, "4") };
                var items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
                foreach (var (sl, code) in links)
                {
                    var w = items.FirstOrDefault(x => x.Code == code);
                    if (w is null || w.ExcelSl is not null || items.Any(x => x.ExcelSl == sl)) continue;
                    w.ExcelSl = sl; w.UpdatedAt = DateTime.UtcNow;
                    Audit.Add(db, null, "link-schedule", "WorkItem", w.Id, new { ExcelSl = (int?)null }, new { w.ExcelSl, Source = src + sl });
                    done.Add($"{code} {w.Name} linked to Sl {sl}");
                }
                await db.SaveChangesAsync();

                // 2. the plan: dates and totals of the current plan (the Progress rows are the Daily Log's totals: imported in step 4)
                var plan = rows.Select(r => r with { ProgressQty = null, ProgressText = null }).ToList();
                var n = await ScheduleImporter.ApplyAsync(db, plan, null, "system", null);
                done.Add(n == 0 ? "plan (names, units, totals, From / To of all 62 rows) already matches the sheet" : $"{n} items' dates / totals updated");

                // 3. R0 is the baseline revision: the current baseline's dates and totals of the linked activities follow it
                var bl = await db.Baselines.FirstOrDefaultAsync(b => b.IsCurrent);
                if (bl is not null)
                {
                    items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
                    var bis = await db.BaselineItems.Where(b => b.BaselineId == bl.Id).ToDictionaryAsync(b => b.WorkItemId);
                    int nb = 0;
                    foreach (var r in rows)
                    {
                        var w = items.FirstOrDefault(x => x.ExcelSl == r.Sl);
                        if (w is null || items.Any(c => c.ParentId == w.Id) || !bis.TryGetValue(w.Id, out var bi)) continue;
                        var before = new { bi.PlannedStart, bi.PlannedFinish, bi.TotalQty };
                        bool ch = false;   // compare values (6.000 and 6 are the same total)
                        if (r.From.HasValue && r.From != bi.PlannedStart) { bi.PlannedStart = r.From; ch = true; }
                        if (r.To.HasValue && r.To != bi.PlannedFinish) { bi.PlannedFinish = r.To; ch = true; }
                        if (w.Kind == WorkItemKind.Quantity && r.Total.HasValue && w.Unit == ScheduleImporter.NormUnit(r.Unit) && r.Total != bi.TotalQty) { bi.TotalQty = r.Total; ch = true; }
                        if (!ch) continue;
                        Audit.Add(db, null, "baseline-r0", "BaselineItem", bi.Id, before, new { bi.PlannedStart, bi.PlannedFinish, bi.TotalQty, Source = src + r.Sl });
                        nb++;
                    }
                    await db.SaveChangesAsync();
                    done.Add(nb == 0 ? "baseline already matches" : $"{nb} baseline items aligned");
                }

                // 4. the Daily Log: verified day-by-day entries ("Schedule daily log")
                var (e, notes) = await ScheduleImporter.ApplyDailyLogAsync(db, daily, file, null);
                done.Add($"daily log: {daily.Count} rows, {e} entries added");
                done.AddRange(notes);
                return string.Join("; ", done);
            });

            await Run(db, log, "2026-12-13-unit-acre", async () =>
            {
                // User, 13-12-2026: "in the complete project replace Nos to Acre" (confirmed: every 'Nos', everywhere).
                // The DPR and schedule workbooks keep their own 'Nos'; DprSync.Unit and ScheduleImporter.NormUnit read it as 'Acre'.
                var items = await db.WorkItems.Where(w => w.Unit == "Nos").ToListAsync();
                foreach (var w in items)
                {
                    Audit.Add(db, null, "unit-acre", "WorkItem", w.Id, new { Unit = "Nos" }, new { Unit = "Acre" });
                    w.Unit = "Acre"; w.UpdatedAt = DateTime.UtcNow;
                }
                int contents = 0;
                foreach (var c in await db.SiteContents.ToListAsync())
                {
                    if (c.Json is null || !c.Json.Contains("\"Nos\"")) continue;
                    c.Json = c.Json.Replace("\"Nos\"", "\"Acre\""); c.UpdatedAt = DateTime.UtcNow; contents++;
                }
                await db.SaveChangesAsync();
                return $"{items.Count} activities and {contents} saved site contents: unit Nos → Acre";
            });

            await Run(db, log, "2026-12-13-unit-acres", async () =>
            {
                // User, 13-12-2026, a minute later: "Nos to Acres" (plural). Converts what the step above wrote, and any 'Nos' left.
                var items = await db.WorkItems.Where(w => w.Unit == "Nos" || w.Unit == "Acre").ToListAsync();
                foreach (var w in items)
                {
                    Audit.Add(db, null, "unit-acres", "WorkItem", w.Id, new { w.Unit }, new { Unit = "Acres" });
                    w.Unit = "Acres"; w.UpdatedAt = DateTime.UtcNow;
                }
                int contents = 0;
                foreach (var c in await db.SiteContents.ToListAsync())
                {
                    if (c.Json is null || !(c.Json.Contains("\"Nos\"") || c.Json.Contains("\"Acre\""))) continue;
                    c.Json = c.Json.Replace("\"Nos\"", "\"Acres\"").Replace("\"Acre\"", "\"Acres\""); c.UpdatedAt = DateTime.UtcNow; contents++;
                }
                await db.SaveChangesAsync();
                return $"{items.Count} activities and {contents} saved site contents: unit → Acres";
            });
        }

        static async Task Run(PMCSSPDbContext db, ILogger log, string key, Func<Task<string>> body)
        {
            var k = "DataUpdate:" + key;
            if (await db.ProjectSettings.AnyAsync(s => s.Key == k)) return;
            var result = await body();
            if (result is null) return;   // nothing done: try again at the next start
            var value = $"{DateTime.UtcNow:yyyy-MM-dd HH:mm} UTC · {result}";
            db.ProjectSettings.Add(new ProjectSetting { Key = k, Value = value.Length > 1000 ? value[..1000] : value });
            db.AuditLogs.Add(new AuditLog { User = "system", Action = "data-update", Entity = "Database", After = key + ": " + result });
            await db.SaveChangesAsync();
            log.LogInformation("Data update {Key}: {Result}", key, result);
        }
    }
}

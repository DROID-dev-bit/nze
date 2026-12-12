using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    public sealed record ItemRequest(int? ParentId, string Name, string Description, string Kind, string Unit, decimal? TotalQty,
                                     decimal? Weight, DateOnly? PlannedStart, DateOnly? PlannedFinish, string Code, string Reason);
    public sealed record MoveRequest(int? ParentId, int? Index);
    /// <summary>The activity master: unit, total quantity and work upfront (null = the page's default), with the reason for the change.</summary>
    public sealed record MasterRequest(string Unit, decimal? TotalQty, decimal? WorkUpfront, string Reason);
    /// <summary>Revised (current) dates of an activity; the baseline is never moved.</summary>
    public sealed record RevisedRequest(DateOnly? RevisedStart, DateOnly? RevisedFinish, string Reason);
    public sealed record BaselineRequest(string Name, string Reason);
    public sealed record UserRequest(string UserName, string DisplayName, string Organisation, string Role, string Password, bool? IsActive);
    public sealed record PaymentRequest(string BillNo, DateOnly BillDate, string Description, decimal Amount, DateOnly? PaidOn, decimal? PaidAmount);
    public sealed record MilestoneRequest(decimal AchievedAmount, DateOnly? AchievedAsOn, DateOnly? TargetDate);
    public sealed record IssueRequest(int? WorkItemId, string Title, string Details, string Owner, string Severity, DateOnly? RaisedOn, DateOnly? DueOn, DateOnly? ClosedOn, string EscalatedTo);

    /// <summary>Tree editor, baselines, Excel import, users, money and audit (PMC administrators).</summary>
    [Route("api/admin")]
    [ApiController]
    [Authorize]   // roles are set per action: a role attribute on the class would also apply to every action (both must pass)
    public class AdminController(PMCSSPDbContext db) : ControllerBase
    {
        static object View(WorkItem w) => new { w.Id, w.ParentId, w.Code, w.Name, w.Description, Kind = w.Kind.ToString(), w.Unit, w.TotalQty, w.WorkUpfront, w.Weight, w.PlannedStart, w.PlannedFinish, w.SortOrder, w.IsDeleted };
        /// <summary>Admins and PMC engineers keep the activity master and the revised dates.</summary>
        bool CanPlan => User.IsInRole("Admin") || (User.IsInRole("Engineer") && User.FindFirst("org")?.Value == "PMC");

        /// <summary>The whole tree as a flat list (including deleted items when asked).</summary>
        [HttpGet("items")]
        [Authorize(Roles = "Admin,Engineer,Viewer")]
        public async Task<IActionResult> Items([FromQuery] bool deleted = false) =>
            Ok((await db.WorkItems.AsNoTracking().Where(w => deleted || !w.IsDeleted).OrderBy(w => w.SortOrder).ThenBy(w => w.Id).ToListAsync()).Select(View));

        [Authorize(Roles = "Admin")]
        [HttpPost("items")]
        public async Task<IActionResult> Create([FromBody] ItemRequest req)
        {
            if (string.IsNullOrWhiteSpace(req.Name)) return BadRequest("Name is required.");
            if (!Enum.TryParse<WorkItemKind>(req.Kind ?? "Quantity", true, out var kind)) return BadRequest("Kind must be Group, Quantity or Status.");
            if (req.PlannedStart > req.PlannedFinish) return BadRequest("Planned start must be on or before the finish.");
            WorkItem parent = null;
            if (req.ParentId is int pid)
            {
                parent = await db.WorkItems.Include(p => p.Entries).FirstOrDefaultAsync(p => p.Id == pid && !p.IsDeleted);
                if (parent is null) return BadRequest("Parent not found.");
                if (parent.Kind == WorkItemKind.Summary) return BadRequest("Summary phases cannot have sub-items.");
                if (parent.Kind != WorkItemKind.Group)
                {
                    // a measured item becomes a group when it gets its first sub-item; its own entries stop counting
                    if (parent.Entries.Any(e => e.State != EntryState.Rejected))
                        return BadRequest($"{parent.Code} already has progress entries. Add the sub-items to its parent, or move its entries first.");
                    Audit.Add(db, User, "kind-change", "WorkItem", parent.Id, parent.Kind.ToString(), "Group");
                    parent.Kind = WorkItemKind.Group;
                }
            }
            var siblings = await db.WorkItems.Where(w => w.ParentId == req.ParentId && !w.IsDeleted).ToListAsync();
            var code = string.IsNullOrWhiteSpace(req.Code) ? NextCode(parent?.Code, siblings) : req.Code.Trim();
            var w = new WorkItem
            {
                ParentId = req.ParentId, Name = req.Name.Trim(), Description = req.Description, Kind = kind,
                Unit = kind == WorkItemKind.Quantity ? req.Unit : null, TotalQty = kind == WorkItemKind.Quantity ? req.TotalQty : null,
                Weight = req.Weight, PlannedStart = req.PlannedStart, PlannedFinish = req.PlannedFinish, Code = code,
                SortOrder = siblings.Count == 0 ? (parent?.SortOrder ?? 0) * 100 + 1 : siblings.Max(x => x.SortOrder) + 1,
            };
            if (kind == WorkItemKind.Quantity && (w.TotalQty is null or <= 0)) return BadRequest("Give the total quantity for a measured item.");
            db.WorkItems.Add(w);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "item-create", "WorkItem", w.Id, null, View(w));
            await db.SaveChangesAsync();
            return Ok(View(w));
        }

        static string NextCode(string parentCode, List<WorkItem> siblings)
        {
            int n = 1;
            foreach (var s in siblings)
            {
                var last = s.Code?.Split('.').LastOrDefault();
                if (int.TryParse(last, out var k) && k >= n) n = k + 1;
            }
            return parentCode is null ? n.ToString() : $"{parentCode}.{n}";
        }

        [Authorize(Roles = "Admin")]
        [HttpPut("items/{id:int}")]
        public async Task<IActionResult> Update(int id, [FromBody] ItemRequest req)
        {
            var w = await db.WorkItems.Include(x => x.Children).FirstOrDefaultAsync(x => x.Id == id);
            if (w is null) return NotFound();
            if (req.PlannedStart > req.PlannedFinish) return BadRequest("Planned start must be on or before the finish.");
            var before = View(w);
            if (!string.IsNullOrWhiteSpace(req.Name)) w.Name = req.Name.Trim();
            w.Description = req.Description;
            if (!string.IsNullOrWhiteSpace(req.Code)) w.Code = req.Code.Trim();
            if (req.Kind is not null && Enum.TryParse<WorkItemKind>(req.Kind, true, out var kind) && kind != w.Kind)
            {
                if (w.Children.Any(c => !c.IsDeleted) && kind != WorkItemKind.Group) return BadRequest("An item with sub-items must stay a group.");
                if (w.Kind == WorkItemKind.Summary || kind == WorkItemKind.Summary) return BadRequest("Summary phases cannot be changed.");
                w.Kind = kind;
            }
            var newTotal = w.Kind == WorkItemKind.Quantity ? req.TotalQty : null;
            // a total or a date is changed only with a reason (kept in the audit trail)
            if ((newTotal != w.TotalQty || req.PlannedStart != w.PlannedStart || req.PlannedFinish != w.PlannedFinish) && string.IsNullOrWhiteSpace(req.Reason))
                return BadRequest("Give the reason for changing the total or the dates.");
            w.Unit = w.Kind == WorkItemKind.Quantity ? req.Unit : null;
            w.TotalQty = newTotal;
            w.Weight = req.Weight;
            w.PlannedStart = req.PlannedStart; w.PlannedFinish = req.PlannedFinish;
            w.UpdatedAt = DateTime.UtcNow;
            Audit.Add(db, User, "item-update", "WorkItem", w.Id, before, new { Item = View(w), Reason = req.Reason?.Trim() });
            await db.SaveChangesAsync();
            return Ok(View(w));
        }

        /// <summary>Moves an item under another parent and/or to another position among its siblings.</summary>
        [Authorize(Roles = "Admin")]
        [HttpPost("items/{id:int}/move")]
        public async Task<IActionResult> Move(int id, [FromBody] MoveRequest req)
        {
            var w = await db.WorkItems.FindAsync(id);
            if (w is null) return NotFound();
            for (int? p = req.ParentId; p is int pid;)
            {
                if (pid == id) return BadRequest("An item cannot be moved inside itself.");
                p = (await db.WorkItems.FindAsync(pid))?.ParentId;
            }
            var before = new { w.ParentId, w.SortOrder };
            if (req.ParentId is int np)
            {
                var parent = await db.WorkItems.FindAsync(np);
                if (parent is null || parent.IsDeleted) return BadRequest("Parent not found.");
                if (parent.Kind == WorkItemKind.Summary) return BadRequest("Summary phases cannot have sub-items.");
                if (parent.Kind != WorkItemKind.Group)
                {
                    if (await db.ProgressEntries.AnyAsync(e => e.WorkItemId == np && e.State != EntryState.Rejected))
                        return BadRequest("The new parent has its own progress entries.");
                    parent.Kind = WorkItemKind.Group;
                }
            }
            w.ParentId = req.ParentId;
            var siblings = await db.WorkItems.Where(x => x.ParentId == req.ParentId && !x.IsDeleted && x.Id != id).OrderBy(x => x.SortOrder).ToListAsync();
            int index = Math.Clamp(req.Index ?? siblings.Count, 0, siblings.Count);
            siblings.Insert(index, w);
            int baseOrder = siblings.Min(x => x.SortOrder);
            for (int i = 0; i < siblings.Count; i++) siblings[i].SortOrder = baseOrder + i;
            Audit.Add(db, User, "item-move", "WorkItem", w.Id, before, new { w.ParentId, w.SortOrder });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>Removes an item and its sub-items from the figures. Nothing is erased; it can be restored.</summary>
        [Authorize(Roles = "Admin")]
        [HttpDelete("items/{id:int}")]
        public async Task<IActionResult> Delete(int id)
        {
            var all = await db.WorkItems.ToListAsync();
            var w = all.FirstOrDefault(x => x.Id == id);
            if (w is null) return NotFound();
            if (w.ParentId is null) return BadRequest("Phases cannot be removed; remove their sub-items instead.");
            var ids = new List<int>();
            void Collect(WorkItem x) { ids.Add(x.Id); foreach (var c in all.Where(c => c.ParentId == x.Id && !c.IsDeleted)) Collect(c); }
            Collect(w);
            foreach (var x in all.Where(x => ids.Contains(x.Id))) x.IsDeleted = true;
            Audit.Add(db, User, "item-delete", "WorkItem", id, new { w.Code, w.Name, SubItems = ids.Count - 1 }, null);
            await db.SaveChangesAsync();
            return NoContent();
        }

        [Authorize(Roles = "Admin")]
        [HttpPost("items/{id:int}/restore")]
        public async Task<IActionResult> Restore(int id)
        {
            var all = await db.WorkItems.ToListAsync();
            var w = all.FirstOrDefault(x => x.Id == id);
            if (w is null) return NotFound();
            if (w.ParentId is int p && all.First(x => x.Id == p).IsDeleted) return BadRequest("Restore its parent first.");
            void Undo(WorkItem x) { x.IsDeleted = false; foreach (var c in all.Where(c => c.ParentId == x.Id)) Undo(c); }
            Undo(w);
            Audit.Add(db, User, "item-restore", "WorkItem", id, null, new { w.Code, w.Name });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>
        /// The activity master (admins and PMC engineers): unit and total quantity of a measured activity, and its work upfront
        /// (null = the page's default). The reason is required and kept in the audit trail; every figure is recalculated from it.
        /// </summary>
        [Authorize(Roles = "Admin,Engineer")]
        [HttpPut("items/{id:int}/master")]
        public async Task<IActionResult> SetMaster(int id, [FromBody] MasterRequest req)
        {
            if (!CanPlan) return Forbid();
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for the change.");
            var w = await db.WorkItems.FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted);
            if (w is null) return NotFound();
            var before = new { w.Unit, w.TotalQty, w.WorkUpfront };
            if (w.Kind == WorkItemKind.Quantity)
            {
                if (req.TotalQty is null or <= 0) return BadRequest("Give the total quantity (more than 0).");
                var done = await db.ProgressEntries.Where(e => e.WorkItemId == id && e.State != EntryState.Rejected).SumAsync(e => e.Qty ?? 0);
                if (req.TotalQty < done) return BadRequest($"The total cannot be less than the {done:0.###} {w.Unit} already recorded.");
                w.TotalQty = req.TotalQty;
                if (!string.IsNullOrWhiteSpace(req.Unit)) w.Unit = req.Unit.Trim();
            }
            if (req.WorkUpfront is < 0) return BadRequest("Work upfront cannot be negative.");
            w.WorkUpfront = req.WorkUpfront;
            var after = new { w.Unit, w.TotalQty, w.WorkUpfront };
            if (Audit.Snap(before) == Audit.Snap(after)) return BadRequest("Nothing was changed.");
            w.UpdatedAt = DateTime.UtcNow;
            Audit.Add(db, User, "item-master", "WorkItem", id, before, new { w.Unit, w.TotalQty, w.WorkUpfront, Reason = req.Reason.Trim() });
            await db.SaveChangesAsync();
            return Ok(View(w));
        }

        /// <summary>
        /// Revised start / finish of an activity (admins and PMC engineers), with the reason. The baseline (contract plan) dates stay
        /// locked: targets and delays are still measured against them. An item missing from the baseline has its present dates frozen first.
        /// </summary>
        [Authorize(Roles = "Admin,Engineer")]
        [HttpPut("items/{id:int}/revised")]
        public async Task<IActionResult> SetRevised(int id, [FromBody] RevisedRequest req)
        {
            if (!CanPlan) return Forbid();
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for revising the dates (e.g. extension of time approved).");
            if (req.RevisedStart is null || req.RevisedFinish is null) return BadRequest("Give both the revised start and the revised finish.");
            if (req.RevisedStart > req.RevisedFinish) return BadRequest("The revised start must be on or before the revised finish.");
            var w = await db.WorkItems.Include(x => x.Children).FirstOrDefaultAsync(x => x.Id == id && !x.IsDeleted);
            if (w is null) return NotFound();
            if (w.Children.Any(c => !c.IsDeleted) || w.Kind is WorkItemKind.Group or WorkItemKind.Summary)
                return BadRequest("Dates are revised on the activities; this item takes its dates from its sub-items.");
            var current = await db.Baselines.Where(b => b.IsCurrent).OrderByDescending(b => b.Id).FirstOrDefaultAsync()
                          ?? await db.Baselines.OrderByDescending(b => b.Id).FirstOrDefaultAsync();
            if (current is null) return BadRequest("No baseline has been frozen: dates cannot be revised without one.");
            var bi = await db.BaselineItems.FirstOrDefaultAsync(b => b.BaselineId == current.Id && b.WorkItemId == id);
            if (bi is null) db.BaselineItems.Add(new BaselineItem { BaselineId = current.Id, WorkItemId = id, PlannedStart = w.PlannedStart, PlannedFinish = w.PlannedFinish, TotalQty = w.TotalQty, Weight = w.Weight });
            else if (bi.PlannedStart is null && bi.PlannedFinish is null) { bi.PlannedStart = w.PlannedStart; bi.PlannedFinish = w.PlannedFinish; }
            if (w.PlannedStart == req.RevisedStart && w.PlannedFinish == req.RevisedFinish) return BadRequest("Nothing was changed.");
            var before = new { RevisedStart = w.PlannedStart, RevisedFinish = w.PlannedFinish };
            w.PlannedStart = req.RevisedStart; w.PlannedFinish = req.RevisedFinish; w.UpdatedAt = DateTime.UtcNow;
            Audit.Add(db, User, "revised-dates", "WorkItem", id, before, new { RevisedStart = w.PlannedStart, RevisedFinish = w.PlannedFinish, Baseline = current.Name, Reason = req.Reason.Trim() });
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>The item's dates in the current baseline (locked; shown beside the revised dates).</summary>
        [Authorize(Roles = "Admin,Engineer,Viewer")]
        [HttpGet("items/{id:int}/baseline")]
        public async Task<IActionResult> GetBaseline(int id)
        {
            var current = await db.Baselines.AsNoTracking().Where(b => b.IsCurrent).OrderByDescending(b => b.Id).FirstOrDefaultAsync()
                          ?? await db.Baselines.AsNoTracking().OrderByDescending(b => b.Id).FirstOrDefaultAsync();
            if (current is null) return Ok(new { Baseline = (string)null, PlannedStart = (DateOnly?)null, PlannedFinish = (DateOnly?)null });
            var bi = await db.BaselineItems.AsNoTracking().FirstOrDefaultAsync(b => b.BaselineId == current.Id && b.WorkItemId == id);
            return Ok(new { Baseline = current.Name, bi?.PlannedStart, bi?.PlannedFinish });
        }

        // ---------------------------------------------------------------- baselines

        [HttpGet("baselines")]
        [Authorize(Roles = "Admin,Engineer,Viewer")]
        public async Task<IActionResult> Baselines() =>
            Ok(await db.Baselines.AsNoTracking().OrderBy(b => b.Id).Select(b => new { b.Id, b.Name, b.Reason, b.CreatedAt, b.CreatedBy, b.IsCurrent, Items = b.Items.Count }).ToListAsync());

        /// <summary>Freezes the current plan as a new baseline. Earlier baselines are kept and the original plan stays visible on the S-curve.</summary>
        [Authorize(Roles = "Admin")]
        [HttpPost("baselines")]
        public async Task<IActionResult> Rebaseline([FromBody] BaselineRequest req)
        {
            if (string.IsNullOrWhiteSpace(req.Reason)) return BadRequest("Give the reason for re-baselining (e.g. approved extension of time).");
            var items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
            foreach (var b in await db.Baselines.Where(b => b.IsCurrent).ToListAsync()) b.IsCurrent = false;
            var nb = new Baseline { Name = string.IsNullOrWhiteSpace(req.Name) ? $"Baseline {DateTime.Now:dd-MM-yyyy}" : req.Name, Reason = req.Reason, CreatedBy = User.Identity!.Name, IsCurrent = true };
            nb.Items.AddRange(items.Select(w => new BaselineItem { WorkItemId = w.Id, PlannedStart = w.PlannedStart, PlannedFinish = w.PlannedFinish, TotalQty = w.TotalQty, Weight = w.Weight }));
            db.Baselines.Add(nb);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "rebaseline", "Baseline", nb.Id, null, new { nb.Name, nb.Reason, Items = nb.Items.Count });
            await db.SaveChangesAsync();
            return Ok(new { nb.Id, nb.Name });
        }

        // ---------------------------------------------------------------- Excel import

        [Authorize(Roles = "Admin")]
        [HttpPost("import/preview")]
        [RequestSizeLimit(20_000_000)]
        public async Task<IActionResult> ImportPreview(IFormFile file)
        {
            if (file is null) return BadRequest("Choose the work plan Excel file.");
            try
            {
                await using var st = file.OpenReadStream();
                var (rows, log) = ScheduleImporter.ReadAll(st);
                if (rows.Count == 0) return BadRequest("No activity rows found. The sheet needs Sl. No, Activity, Unit, Total QTY, From, To columns.");
                return Ok(new { rows = rows.Count, logRows = log.Count, changes = await ScheduleImporter.CompareAsync(db, rows, log) });
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                return BadRequest("Could not read the Excel file: " + ex.Message);
            }
        }

        [Authorize(Roles = "Admin")]
        [HttpPost("import/apply")]
        [RequestSizeLimit(20_000_000)]
        public async Task<IActionResult> ImportApply(IFormFile file, [FromForm] int? newParentId)
        {
            if (file is null) return BadRequest("Choose the work plan Excel file.");
            await using var st = file.OpenReadStream();
            var (rows, log) = ScheduleImporter.ReadAll(st);
            var n = await ScheduleImporter.ApplyAsync(db, rows, newParentId, User.Identity!.Name, User, log, file.FileName);
            Audit.Add(db, User, "import", "Schedule", null, null, new { file.FileName, Rows = rows.Count, LogRows = log.Count, Changes = n });
            await db.SaveChangesAsync();
            return Ok(new { changes = n });
        }

        /// <summary>
        /// The contractor's monthly action plan (weekly Target / Achieved rows): weekly targets become the items' planned progress,
        /// achieved weeks become verified entries. <paramref name="planDate"/> is the date of the plan (default today).
        /// </summary>
        [Authorize(Roles = "Admin")]
        [HttpPost("import/action-plan")]
        [RequestSizeLimit(20_000_000)]
        public async Task<IActionResult> ImportActionPlan(IFormFile file, [FromForm] DateOnly? planDate)
        {
            if (file is null) return BadRequest("Choose the action plan Excel file.");
            List<ActionPlanRow> rows;
            try { await using var st = file.OpenReadStream(); rows = ActionPlanImporter.Read(st); }
            catch (Exception ex) when (ex is not OperationCanceledException) { return BadRequest("Could not read the Excel file: " + ex.Message); }
            if (rows.Count == 0) return BadRequest("No activity rows found. The sheet needs a month heading row with W1..W4 under each month and Target / Achieved rows.");
            var d = planDate ?? MonitorSnapshot.IndiaToday();
            var (t, e, s, notes) = await ActionPlanImporter.ApplyAsync(db, rows, $"Action Plan {d:dd-MM-yyyy}", d, User);
            Audit.Add(db, User, "import", "ActionPlan", null, null, new { file.FileName, Rows = rows.Count, Targets = t, Entries = e, Superseded = s });
            await db.SaveChangesAsync();
            return Ok(new { rows = rows.Count, targets = t, entries = e, superseded = s, notes });
        }

        // ---------------------------------------------------------------- users

        [Authorize(Roles = "Admin")]
        [HttpGet("users")]
        public async Task<IActionResult> Users() =>
            Ok(await db.Users.AsNoTracking().OrderBy(u => u.Role).ThenBy(u => u.UserName).Select(u => new { u.Id, u.UserName, u.DisplayName, u.Organisation, Role = u.Role.ToString(), u.IsActive, u.CreatedAt }).ToListAsync());

        [Authorize(Roles = "Admin")]
        [HttpPost("users")]
        public async Task<IActionResult> CreateUser([FromBody] UserRequest req)
        {
            if (string.IsNullOrWhiteSpace(req.UserName) || string.IsNullOrEmpty(req.Password) || req.Password.Length < 8) return BadRequest("User name and a password of at least 8 characters are required.");
            if (!Enum.TryParse<UserRole>(req.Role, true, out var role)) return BadRequest("Role must be Admin, Engineer or Viewer.");
            if (await db.Users.AnyAsync(u => u.UserName == req.UserName.Trim())) return BadRequest("That user name is taken.");
            var u = new AppUser { UserName = req.UserName.Trim(), DisplayName = req.DisplayName, Organisation = req.Organisation, Role = role };
            u.PasswordHash = AuthService.Hash(u, req.Password);
            db.Users.Add(u);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "user-create", "AppUser", u.Id, null, new { u.UserName, Role = role.ToString(), u.Organisation });
            await db.SaveChangesAsync();
            return Ok(new { u.Id });
        }

        [Authorize(Roles = "Admin")]
        [HttpPut("users/{id:int}")]
        public async Task<IActionResult> UpdateUser(int id, [FromBody] UserRequest req)
        {
            var u = await db.Users.FindAsync(id);
            if (u is null) return NotFound();
            var before = new { u.DisplayName, u.Organisation, Role = u.Role.ToString(), u.IsActive };
            if (req.DisplayName is not null) u.DisplayName = req.DisplayName;
            if (req.Organisation is not null) u.Organisation = req.Organisation;
            if (req.Role is not null && Enum.TryParse<UserRole>(req.Role, true, out var role)) u.Role = role;
            if (req.IsActive is bool a) u.IsActive = a;
            if (!string.IsNullOrEmpty(req.Password)) { if (req.Password.Length < 8) return BadRequest("Use at least 8 characters."); u.PasswordHash = AuthService.Hash(u, req.Password); }
            if (u.UserName == User.Identity!.Name && (u.Role != UserRole.Admin || !u.IsActive)) return BadRequest("You cannot remove your own admin access.");
            Audit.Add(db, User, "user-update", "AppUser", u.Id, before, new { u.DisplayName, u.Organisation, Role = u.Role.ToString(), u.IsActive, PasswordChanged = !string.IsNullOrEmpty(req.Password) });
            await db.SaveChangesAsync();
            return NoContent();
        }

        // ---------------------------------------------------------------- audit, settings, money

        [HttpGet("audit")]
        [Authorize(Roles = "Admin,Viewer")]
        public async Task<IActionResult> AuditLog([FromQuery] int take = 300, [FromQuery] string entity = null, [FromQuery] int? entityId = null)
        {
            var q = db.AuditLogs.AsNoTracking();
            if (entity is not null) q = q.Where(a => a.Entity == entity);
            if (entityId is int eid) q = q.Where(a => a.EntityId == eid);
            return Ok(await q.OrderByDescending(a => a.Id).Take(Math.Clamp(take, 1, 2000)).ToListAsync());
        }

        [Authorize(Roles = "Admin")]
        [HttpGet("settings")]
        public async Task<IActionResult> Settings() => Ok(await db.ProjectSettings.AsNoTracking().ToDictionaryAsync(s => s.Key, s => s.Value));

        [Authorize(Roles = "Admin")]
        [HttpPut("settings")]
        public async Task<IActionResult> SaveSettings([FromBody] Dictionary<string, string> values)
        {
            var all = await db.ProjectSettings.ToDictionaryAsync(s => s.Key);
            foreach (var (k, v) in values)
            {
                if (all.TryGetValue(k, out var s)) { if (s.Value != v) { Audit.Add(db, User, "setting", "ProjectSetting", null, $"{k}={s.Value}", $"{k}={v}"); s.Value = v; } }
                else { db.ProjectSettings.Add(new ProjectSetting { Key = k, Value = v }); Audit.Add(db, User, "setting", "ProjectSetting", null, null, $"{k}={v}"); }
            }
            await db.SaveChangesAsync();
            return NoContent();
        }

        [Authorize(Roles = "Admin")]
        [HttpPost("payments")]
        public async Task<IActionResult> AddPayment([FromBody] PaymentRequest req)
        {
            if (req.Amount <= 0) return BadRequest("Amount must be positive.");
            var p = new Payment { BillNo = req.BillNo, BillDate = req.BillDate, Description = req.Description, Amount = req.Amount, PaidOn = req.PaidOn, PaidAmount = req.PaidAmount };
            db.Payments.Add(p);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "payment-add", "Payment", p.Id, null, req);
            await db.SaveChangesAsync();
            return Ok(new { p.Id });
        }

        [Authorize(Roles = "Admin")]
        [HttpPut("payments/{id:int}")]
        public async Task<IActionResult> UpdatePayment(int id, [FromBody] PaymentRequest req)
        {
            var p = await db.Payments.FindAsync(id);
            if (p is null) return NotFound();
            var before = new { p.BillNo, p.BillDate, p.Description, p.Amount, p.PaidOn, p.PaidAmount };
            p.BillNo = req.BillNo; p.BillDate = req.BillDate; p.Description = req.Description; p.Amount = req.Amount; p.PaidOn = req.PaidOn; p.PaidAmount = req.PaidAmount;
            Audit.Add(db, User, "payment-update", "Payment", p.Id, before, req);
            await db.SaveChangesAsync();
            return NoContent();
        }

        [Authorize(Roles = "Admin")]
        [HttpDelete("payments/{id:int}")]
        public async Task<IActionResult> DeletePayment(int id)
        {
            var p = await db.Payments.FindAsync(id);
            if (p is null) return NotFound();
            Audit.Add(db, User, "payment-delete", "Payment", p.Id, new { p.BillNo, p.BillDate, p.Amount }, null);
            db.Payments.Remove(p);
            await db.SaveChangesAsync();
            return NoContent();
        }

        [Authorize(Roles = "Admin")]
        [HttpPut("milestones/{no:int}")]
        public async Task<IActionResult> UpdateMilestone(int no, [FromBody] MilestoneRequest req)
        {
            var m = await db.Milestones.FirstOrDefaultAsync(x => x.No == no);
            if (m is null) return NotFound();
            if (req.AchievedAmount < 0 || req.AchievedAmount > m.Amount) return BadRequest("Certified amount must be between 0 and the milestone amount.");
            var before = new { m.AchievedAmount, m.AchievedAsOn, m.TargetDate };
            m.AchievedAmount = req.AchievedAmount; m.AchievedAsOn = req.AchievedAsOn ?? MonitorSnapshot.IndiaToday();
            if (req.TargetDate is DateOnly td) m.TargetDate = td;
            Audit.Add(db, User, "milestone-update", "Milestone", m.Id, before, new { m.AchievedAmount, m.AchievedAsOn, m.TargetDate });
            await db.SaveChangesAsync();
            return NoContent();
        }
    }

    /// <summary>Issue / hindrance register: engineers and admins raise and close issues.</summary>
    [Route("api/issues")]
    [ApiController]
    [Authorize(Roles = "Admin,Engineer")]
    public class IssuesController(PMCSSPDbContext db) : ControllerBase
    {
        [HttpPost]
        public async Task<IActionResult> Create([FromBody] IssueRequest req)
        {
            if (string.IsNullOrWhiteSpace(req.Title)) return BadRequest("Title is required.");
            var i = new Issue
            {
                WorkItemId = req.WorkItemId, Title = req.Title.Trim(), Details = req.Details, Owner = req.Owner, Severity = req.Severity ?? "Medium",
                RaisedOn = req.RaisedOn ?? MonitorSnapshot.IndiaToday(), DueOn = req.DueOn, EscalatedTo = req.EscalatedTo, RaisedBy = User.Identity!.Name,
            };
            db.Issues.Add(i);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "issue-create", "Issue", i.Id, null, req);
            await db.SaveChangesAsync();
            return Ok(new { i.Id });
        }

        [HttpPut("{id:int}")]
        public async Task<IActionResult> Update(int id, [FromBody] IssueRequest req)
        {
            var i = await db.Issues.FindAsync(id);
            if (i is null) return NotFound();
            var before = new { i.WorkItemId, i.Title, i.Details, i.Owner, i.Severity, i.DueOn, i.ClosedOn, i.EscalatedTo };
            i.WorkItemId = req.WorkItemId; i.Title = req.Title ?? i.Title; i.Details = req.Details; i.Owner = req.Owner;
            i.Severity = req.Severity ?? i.Severity; i.DueOn = req.DueOn; i.ClosedOn = req.ClosedOn; i.EscalatedTo = req.EscalatedTo;
            Audit.Add(db, User, "issue-update", "Issue", i.Id, before, req);
            await db.SaveChangesAsync();
            return NoContent();
        }
    }
}

using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    public sealed record BillRequest(string BillNo, DateOnly BillDate, string Description, decimal Amount, string Status, DateOnly? PaidOn, decimal? PaidAmount);
    public sealed record RemovalReason(string Reason);

    /// <summary>
    /// The bill register (running bills of the EPC contractor): what the bill status page, the money panel and the
    /// Financial Progress figure are read from. PMC users and admins add, correct and delete bills; every change is in the
    /// audit log, and a deletion needs a reason.
    /// </summary>
    [Route("api/bills")]
    [ApiController]
    [Authorize(Roles = "Admin,Engineer")]
    public class BillsController(PMCSSPDbContext db) : ControllerBase
    {
        static readonly string[] States = ["Submitted", "Certified", "Paid"];
        /// <summary>admins, and PMC engineers (who check and certify the bills)</summary>
        bool CanManage => User.IsInRole("Admin") || (User.IsInRole("Engineer") && User.FindFirstValue("org") == "PMC");
        static object Snap(Payment p) => new { p.BillNo, p.BillDate, p.Description, p.Amount, p.Status, p.PaidOn, p.PaidAmount };

        /// <summary>Checks a bill and returns the problem, or null when it can be saved.</summary>
        static string Check(BillRequest r, out string status)
        {
            status = States.FirstOrDefault(s => s.Equals(r?.Status?.Trim(), StringComparison.OrdinalIgnoreCase)) ?? "Submitted";
            if (r is null || string.IsNullOrWhiteSpace(r.BillNo)) return "Give the bill number.";
            if (r.BillNo.Trim().Length > 40) return "The bill number is too long (40 characters at most).";
            if ((r.Description ?? "").Trim().Length > 500) return "The description is too long (500 characters at most).";
            if (r.Amount <= 0) return "The amount must be more than zero.";
            if (r.BillDate > MonitorSnapshot.IndiaToday()) return "The bill date cannot be in the future.";
            if (r.PaidOn is DateOnly pd && pd < r.BillDate) return "The paid date cannot be before the bill date.";
            if (r.PaidAmount is decimal pa && (pa <= 0 || pa > r.Amount)) return "The paid amount must be more than zero and not more than the bill amount.";
            if (status == "Paid" && r.PaidOn is null) return "Give the date the bill was paid.";
            if (status != "Paid" && (r.PaidOn is not null || r.PaidAmount is not null)) return "A paid date or amount is given: set the status to Paid, or clear them.";
            return null;
        }

        [HttpPost]
        public async Task<IActionResult> Add([FromBody] BillRequest req)
        {
            if (!CanManage) return Forbid();
            if (Check(req, out var status) is string bad) return BadRequest(bad);
            var p = new Payment { BillNo = req.BillNo.Trim(), BillDate = req.BillDate, Description = req.Description?.Trim(), Amount = req.Amount, Status = status, PaidOn = req.PaidOn, PaidAmount = req.PaidAmount };
            db.Payments.Add(p);
            await db.SaveChangesAsync();
            Audit.Add(db, User, "bill-add", "Payment", p.Id, null, Snap(p));
            await db.SaveChangesAsync();
            return Ok(new { p.Id });
        }

        [HttpPut("{id:int}")]
        public async Task<IActionResult> Update(int id, [FromBody] BillRequest req)
        {
            if (!CanManage) return Forbid();
            var p = await db.Payments.FindAsync(id);
            if (p is null) return NotFound();
            if (Check(req, out var status) is string bad) return BadRequest(bad);
            var before = Snap(p);
            p.BillNo = req.BillNo.Trim(); p.BillDate = req.BillDate; p.Description = req.Description?.Trim(); p.Amount = req.Amount;
            // an untouched bill keeps its stored status (null = submitted / paid by date), so nothing changes until it is edited
            p.Status = p.Status is null && status == (req.PaidOn != null ? "Paid" : "Submitted") ? null : status;
            p.PaidOn = req.PaidOn; p.PaidAmount = req.PaidAmount;
            Audit.Add(db, User, "bill-update", "Payment", p.Id, before, Snap(p));
            await db.SaveChangesAsync();
            return NoContent();
        }

        /// <summary>Deletes a bill entered by mistake. The reason and the bill as it was are kept in the audit log.</summary>
        [HttpDelete("{id:int}")]
        public async Task<IActionResult> Delete(int id, [FromBody] RemovalReason req)
        {
            if (!CanManage) return Forbid();
            if (string.IsNullOrWhiteSpace(req?.Reason)) return BadRequest("Give the reason for deleting the bill.");
            var p = await db.Payments.FindAsync(id);
            if (p is null) return NotFound();
            Audit.Add(db, User, "bill-delete", "Payment", p.Id, Snap(p), new { Reason = req.Reason.Trim() });
            db.Payments.Remove(p);
            await db.SaveChangesAsync();
            return NoContent();
        }
    }
}

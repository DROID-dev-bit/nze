using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Services.Monitor;

namespace PMCSSP.Controllers
{
    public sealed record LoginRequest(string UserName, string Password);
    public sealed record ChangePasswordRequest(string CurrentPassword, string NewPassword);

    [Route("api/auth")]
    [ApiController]
    public class AuthController(PMCSSPDbContext db, AuthService auth) : ControllerBase
    {
        [HttpPost("login")]
        [AllowAnonymous]
        public async Task<IActionResult> Login([FromBody] LoginRequest req)
        {
            if (string.IsNullOrWhiteSpace(req?.UserName) || string.IsNullOrEmpty(req.Password)) return BadRequest("Enter user name and password.");
            var u = await db.Users.FirstOrDefaultAsync(x => x.UserName == req.UserName.Trim() && x.IsActive);
            if (u is null || !AuthService.Check(u, req.Password))
            {
                await Task.Delay(400); // slow down guessing
                return Unauthorized("Wrong user name or password.");
            }
            db.AuditLogs.Add(new() { User = u.UserName, Action = "login", Entity = "AppUser", EntityId = u.Id });
            await db.SaveChangesAsync();
            return Ok(new { token = auth.Token(u), user = new { u.Id, u.UserName, u.DisplayName, u.Organisation, Role = u.Role.ToString(),
                // the DPR workbook editor is for the PMC administrator only
                CanEditDpr = u.Role == Models.Monitor.UserRole.Admin && u.Organisation == "PMC" } });
        }

        [HttpGet("me")]
        [Authorize]
        public IActionResult Me() => Ok(new
        {
            UserName = User.Identity!.Name,
            DisplayName = User.FindFirstValue("display"),
            Organisation = User.FindFirstValue("org"),
            Role = User.FindFirstValue(ClaimTypes.Role),
            CanEditDpr = User.IsInRole("Admin") && User.FindFirstValue("org") == "PMC",
        });

        [HttpPost("password")]
        [Authorize]
        public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordRequest req)
        {
            var u = await db.Users.FirstOrDefaultAsync(x => x.UserName == User.Identity!.Name);
            if (u is null || !AuthService.Check(u, req.CurrentPassword)) return BadRequest("Current password is wrong.");
            if (string.IsNullOrEmpty(req.NewPassword) || req.NewPassword.Length < 8) return BadRequest("Use at least 8 characters.");
            u.PasswordHash = AuthService.Hash(u, req.NewPassword);
            Audit.Add(db, User, "password", "AppUser", u.Id, null, null);
            await db.SaveChangesAsync();
            return NoContent();
        }
    }
}

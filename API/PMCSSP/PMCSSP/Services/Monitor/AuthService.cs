using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.IdentityModel.Tokens;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    public sealed class JwtOptions
    {
        public string Key { get; set; }
        public string Issuer { get; set; } = "PMCSSP";
        public int Hours { get; set; } = 12;
    }

    public sealed class AuthService(JwtOptions options)
    {
        static readonly PasswordHasher<AppUser> Hasher = new();

        public static string Hash(AppUser u, string password) => Hasher.HashPassword(u, password);

        public static bool Check(AppUser u, string password) =>
            !string.IsNullOrEmpty(u.PasswordHash) && Hasher.VerifyHashedPassword(u, u.PasswordHash, password) != PasswordVerificationResult.Failed;

        public static SymmetricSecurityKey SigningKey(string key) => new(Encoding.UTF8.GetBytes(key));

        public string Token(AppUser u)
        {
            var claims = new[]
            {
                new Claim(ClaimTypes.NameIdentifier, u.Id.ToString()),
                new Claim(ClaimTypes.Name, u.UserName),
                new Claim(ClaimTypes.Role, u.Role.ToString()),
                new Claim("display", u.DisplayName ?? u.UserName),
                new Claim("org", u.Organisation ?? ""),
            };
            var token = new JwtSecurityToken(options.Issuer, options.Issuer, claims,
                expires: DateTime.UtcNow.AddHours(options.Hours),
                signingCredentials: new SigningCredentials(SigningKey(options.Key), SecurityAlgorithms.HmacSha256));
            return new JwtSecurityTokenHandler().WriteToken(token);
        }
    }

    /// <summary>Writes the audit trail: who changed what, and the value before and after.</summary>
    public static class Audit
    {
        static readonly JsonSerializerOptions Json = new() { WriteIndented = false, ReferenceHandler = System.Text.Json.Serialization.ReferenceHandler.IgnoreCycles };

        public static string Snap(object o) => o is null ? null : JsonSerializer.Serialize(o, Json);

        public static void Add(PMCSSPDbContext db, ClaimsPrincipal user, string action, string entity, int? id, object before, object after) =>
            db.AuditLogs.Add(new AuditLog
            {
                User = user?.Identity?.Name ?? "system", Action = action, Entity = entity, EntityId = id,
                Before = before as string ?? Snap(before), After = after as string ?? Snap(after),
            });
    }
}

using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using PMCSSP.Data;
using PMCSSP.Repositories.Interface;
using PMCSSP.Repositories.Implementation;
using PMCSSP.Services.Monitor;

var builder = WebApplication.CreateBuilder(args);

// Add services to the container.
builder.Services.AddControllers()
    .AddJsonOptions(o => o.JsonSerializerOptions.NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals);

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

// Database configuration
builder.Services.AddDbContext<PMCSSPDbContext>(options =>
    options.UseSqlServer(
        builder.Configuration.GetConnectionString("PMCSSPConnectionString")
    )
);

// Dependency Injection - Repository
builder.Services.AddScoped<IContactRepository, ContactRepository>();

// Progress monitoring
builder.Services.AddScoped<MonitorService>();
builder.Services.AddScoped<DailyService>();
// daily site drawings: read in the background, one at a time
builder.Services.AddSingleton<DrawingStore>();
builder.Services.AddSingleton<DrawingPipeline>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<DrawingPipeline>());
var jwt = builder.Configuration.GetSection("Jwt").Get<JwtOptions>() ?? new JwtOptions();
if (string.IsNullOrEmpty(jwt.Key) || jwt.Key.Length < 32)
    throw new InvalidOperationException("Set Jwt:Key (at least 32 characters) in appsettings or the environment.");
builder.Services.AddSingleton(jwt);
builder.Services.AddSingleton<AuthService>();
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(o => o.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuer = true, ValidIssuer = jwt.Issuer,
        ValidateAudience = true, ValidAudience = jwt.Issuer,
        ValidateIssuerSigningKey = true, IssuerSigningKey = AuthService.SigningKey(jwt.Key),
        ValidateLifetime = true, ClockSkew = TimeSpan.FromMinutes(2),
    });
builder.Services.AddAuthorization();

var app = builder.Build();

// Bring the database up to date and load the first-run data (11 phases, milestones, users).
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<PMCSSPDbContext>();
    await db.Database.MigrateAsync();
    await MonitorSeeder.SeedAsync(db, app.Environment.ContentRootPath, app.Logger);
    await DataUpdates.ApplyAsync(db, app.Environment.ContentRootPath, app.Logger);
}

// Configure the HTTP request pipeline.
if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI();
}

app.UseHttpsRedirection();

app.UseCors(options => options
    .AllowAnyOrigin()
    .AllowAnyMethod()
    .AllowAnyHeader());

app.UseAuthentication();
app.UseAuthorization();

app.MapControllers();

app.Run();

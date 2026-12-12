using Microsoft.EntityFrameworkCore;
using PMCSSP.Controllers;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    public sealed record PhaseGain(int Id, string Code, string Name, double GainPct, double GainRs);

    public sealed class DayDto
    {
        public DateOnly Date { get; set; }
        public DateOnly? Previous { get; set; }
        public DateOnly? Next { get; set; }
        public List<DiaryDto> Diaries { get; set; } = new();
        public List<EntryDto> Entries { get; set; } = new();
        /// <summary>Whole-project progress added on this day (fraction of contract) and its value.</summary>
        public double GainPct { get; set; }
        public double GainRs { get; set; }
        public double EvEndOfDay { get; set; }
        public double PvEndOfDay { get; set; }
        public List<PhaseGain> Phases { get; set; } = new();
        public List<IssueDto> IssuesRaised { get; set; } = new();
        public List<IssueDto> IssuesClosed { get; set; } = new();
        public List<AttachmentDto> Photos { get; set; } = new();
        public List<string> Summary { get; set; } = new();
    }

    public sealed record DailyPoint(
        DateOnly Date, int Manpower, int Machines, double MachineHours, double IdleHours, double? RainMm, double HoursLost,
        int Entries, double GainPct, double GainRs, double Ev, double Pv, int Incidents, int NearMisses, bool HasDiary);

    /// <summary>Day-by-day view of the site: what happened on one date, and daily trends over a period.</summary>
    public sealed class DailyService(PMCSSPDbContext db, MonitorService monitor)
    {
        public async Task<DayDto> DayAsync(DateOnly date, bool loggedIn)
        {
            var s = await monitor.SnapshotAsync(date);
            var diaries = await db.SiteDiaries.AsNoTracking().Include(d => d.Attachments)
                .Where(d => d.Date == date && (loggedIn ? d.State != EntryState.Rejected : d.State == EntryState.Verified)).ToListAsync();
            var entries = s.Entries.Where(e => e.Date == date && (loggedIn ? e.State != EntryState.Rejected : e.State == EntryState.Verified));
            var issues = await db.Issues.AsNoTracking().Where(i => i.RaisedOn == date || i.ClosedOn == date).ToListAsync();

            var phases = s.WeightedPhases;
            double evEnd = ProgressCalculator.Ev(phases, date), evStart = ProgressCalculator.Ev(phases, date.AddDays(-1));
            var dto = new DayDto
            {
                Date = date,
                Diaries = diaries.Select(DiaryDto.From).ToList(),
                Entries = MonitorService.EntryList(s, entries),
                GainPct = evEnd - evStart, GainRs = (evEnd - evStart) * s.ContractValue,
                EvEndOfDay = evEnd, PvEndOfDay = ProgressCalculator.Pv(phases, date),
                Phases = phases.Select(p => new { p, g = ProgressCalculator.Ev(p, date) - ProgressCalculator.Ev(p, date.AddDays(-1)) })
                    .Where(x => Math.Abs(x.g) > 1e-12)
                    .Select(x => new PhaseGain(x.p.Id, x.p.Code, x.p.Name, x.g, x.g * s.ProjectShare[x.p.Id] * s.ContractValue)).ToList(),
                IssuesRaised = issues.Where(i => i.RaisedOn == date).Select(i => MonitorService.ToDto(s, i, loggedIn)).ToList(),
                IssuesClosed = issues.Where(i => i.ClosedOn == date).Select(i => MonitorService.ToDto(s, i, loggedIn)).ToList(),
            };
            dto.Photos = dto.Entries.Where(e => e.State == "Verified" || loggedIn).SelectMany(e => e.Attachments)
                .Concat(dto.Diaries.SelectMany(d => d.Attachments)).Where(a => a.ContentType?.StartsWith("image/") == true).ToList();

            // nearest days with any record, for previous / next buttons
            var entryDates = s.Entries.Where(e => e.State == EntryState.Verified || loggedIn).Select(e => e.Date);
            var diaryDates = await db.SiteDiaries.AsNoTracking().Where(d => loggedIn || d.State == EntryState.Verified).Select(d => d.Date).ToListAsync();
            var all = entryDates.Concat(diaryDates).Distinct().OrderBy(d => d).ToList();
            dto.Previous = all.LastOrDefault(d => d < date) is var p && p != default ? p : null;
            dto.Next = all.FirstOrDefault(d => d > date) is var n && n != default ? n : null;

            // plain-language summary of the day
            var sum = dto.Summary;
            int crew = dto.Diaries.Sum(d => d.TotalManpower), machines = dto.Diaries.Sum(d => d.TotalMachines);
            if (dto.Diaries.Count > 0)
            {
                var w = dto.Diaries.Select(d => d.Weather).FirstOrDefault(x => !string.IsNullOrEmpty(x));
                var rain = dto.Diaries.Max(d => d.RainMm ?? 0);
                sum.Add($"{crew} workers and {machines} machines on site" + (w is null ? "" : $"; weather {w.ToLowerInvariant()}") + (rain > 0 ? $", {rain:0.#} mm rain" : "") + ".");
                var lost = dto.Diaries.Sum(d => d.HoursLost ?? 0);
                if (lost > 0) sum.Add($"{lost:0.#} working hours lost: {string.Join("; ", dto.Diaries.Where(d => !string.IsNullOrEmpty(d.LostReason)).Select(d => d.LostReason))}.");
                int inc = dto.Diaries.Sum(d => d.SafetyIncidents), nm = dto.Diaries.Sum(d => d.NearMisses);
                sum.Add(inc > 0 ? $"{inc} safety incident{(inc == 1 ? "" : "s")} reported." : nm > 0 ? $"No safety incidents; {nm} near miss{(nm == 1 ? "" : "es")} reported." : "No safety incidents reported.");
            }
            else sum.Add("No site diary has been recorded for this day.");
            var real = dto.Entries.Where(e => !e.Opening).ToList();
            sum.Add(real.Count == 0 ? "No progress entries for this day."
                : $"{real.Count} progress entr{(real.Count == 1 ? "y" : "ies")} on {real.Select(e => e.WorkItemId).Distinct().Count()} activit{(real.Select(e => e.WorkItemId).Distinct().Count() == 1 ? "y" : "ies")}.");
            if (Math.Abs(dto.GainPct) > 1e-9) sum.Add($"Verified work recorded for this day adds {AbstractWriter.Pct(dto.GainPct)} to the project, worth about {AbstractWriter.Crore(dto.GainRs)}.");
            return dto;
        }

        public async Task<List<DailyPoint>> SeriesAsync(DateOnly from, DateOnly to)
        {
            if ((to.DayNumber - from.DayNumber) > 800) from = to.AddDays(-800);
            var s = await monitor.SnapshotAsync(to);
            var diaries = (await db.SiteDiaries.AsNoTracking().Where(d => d.Date >= from && d.Date <= to && d.State == EntryState.Verified).ToListAsync())
                .Select(DiaryDto.From).GroupBy(d => d.Date).ToDictionary(g => g.Key, g => g.ToList());
            var entryCount = s.Entries.Where(e => e.State == EntryState.Verified && !e.IsOpeningBalance && e.Date >= from && e.Date <= to)
                .GroupBy(e => e.Date).ToDictionary(g => g.Key, g => g.Count());
            var phases = s.WeightedPhases;
            var list = new List<DailyPoint>();
            double prev = ProgressCalculator.Ev(phases, from.AddDays(-1));
            for (var d = from; d <= to; d = d.AddDays(1))
            {
                double ev = ProgressCalculator.Ev(phases, d);
                diaries.TryGetValue(d, out var ds); ds ??= new();
                list.Add(new DailyPoint(d,
                    ds.Sum(x => x.TotalManpower), ds.Sum(x => x.TotalMachines),
                    ds.SelectMany(x => x.Machinery).Sum(m => (m.Hours ?? 0) * m.Count), ds.SelectMany(x => x.Machinery).Sum(m => (m.IdleHours ?? 0) * m.Count),
                    ds.Count == 0 ? null : ds.Max(x => x.RainMm ?? 0), ds.Sum(x => x.HoursLost ?? 0),
                    entryCount.GetValueOrDefault(d), ev - prev, (ev - prev) * s.ContractValue, ev, ProgressCalculator.Pv(phases, d),
                    ds.Sum(x => x.SafetyIncidents), ds.Sum(x => x.NearMisses), ds.Count > 0));
                prev = ev;
            }
            return list;
        }
    }
}

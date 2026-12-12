using System.Globalization;
using System.Text.RegularExpressions;
using ClosedXML.Excel;
using PMCSSP.Controllers;

namespace PMCSSP.Services.Monitor
{
    /// <summary>What was read from a DPR workbook: the diary to review, and plain notes on what was found or skipped.</summary>
    public sealed record DprImport(DiaryDto Diary, List<string> Found, List<string> Skipped);

    /// <summary>
    /// Reads a daily progress report (DPR) workbook as the site keeps it, without a fixed template: labelled cells
    /// (Date, Weather, Rain, Working hours…) and sections found by their headings (Manpower, Machinery, Materials,
    /// Work done, Hindrances, Safety, Visitors, Instructions, Plan for tomorrow). Nothing is saved here: the result fills
    /// the diary form, the engineer checks it and saves it as a draft, and a PMC verifier verifies it as usual.
    /// </summary>
    public static partial class DprReader
    {
        enum Sec { None, Manpower, Machinery, Materials, Work, Hindrances, Safety, Quality, Visitors, Instructions, Plan }

        static readonly (Sec sec, Regex re, string name)[] Heads =
        [
            (Sec.Manpower, new(@"^(man\s*power|labou?r|work\s*force|staff|personnel|crew)", RegexOptions.IgnoreCase), "manpower"),
            (Sec.Machinery, new(@"^(machiner|equipment|plant|machines)", RegexOptions.IgnoreCase), "machinery"),
            (Sec.Materials, new(@"^(materials?)\b", RegexOptions.IgnoreCase), "materials"),
            (Sec.Work, new(@"^(work\s*done|works?\s*(carried|executed|progress)|activit|progress\s*of\s*work|today'?s?\s*(work|progress)|daily\s*progress(?!\s*report))", RegexOptions.IgnoreCase), "work done"),
            (Sec.Hindrances, new(@"^(hindrance|constraint|issues?|bottleneck|problems?)", RegexOptions.IgnoreCase), "hindrances"),
            (Sec.Safety, new(@"^(safety|hse|ehs)", RegexOptions.IgnoreCase), "safety"),
            (Sec.Quality, new(@"^(quality|tests?\b|qa\s*/?\s*qc|qc)", RegexOptions.IgnoreCase), "quality tests"),
            (Sec.Visitors, new(@"^(visitors?|inspections?)", RegexOptions.IgnoreCase), "visitors"),
            (Sec.Instructions, new(@"^(instructions?|directions?)", RegexOptions.IgnoreCase), "instructions"),
            (Sec.Plan, new(@"^(plan\s*for\s*(tomorrow|next)|tomorrow|next\s*day|programme\s*for)", RegexOptions.IgnoreCase), "plan for tomorrow"),
        ];

        public static DprImport Read(Stream xlsx, string fileName)
        {
            using var wb = new XLWorkbook(xlsx);
            var d = new DiaryDto { Weather = null, Shift = "Day" };
            var found = new List<string>(); var skipped = new List<string>();
            var text = new Dictionary<Sec, List<string>>();
            var seen = new HashSet<string>();

            foreach (var ws in wb.Worksheets.Where(w => w.Visibility == XLWorksheetVisibility.Visible))
            {
                var used = ws.RangeUsed(); if (used is null) continue;
                var sec = Sec.None; string[] header = null;
                foreach (var row in used.Rows())
                {
                    var cells = row.Cells().Select(c => (c, s: Cell(c))).Where(x => x.s.Length > 0).ToList();
                    if (cells.Count == 0) { if (sec is Sec.Manpower or Sec.Machinery or Sec.Materials) { sec = Sec.None; header = null; } continue; }
                    var first = Clean(cells[0].s);

                    // labelled single values anywhere: "Date: 05-12-2026", "Weather | Sunny", "Rain (mm) | 12"
                    if (Labels(cells, d, found)) continue;

                    // a section heading
                    var h = Heads.FirstOrDefault(x => x.re.IsMatch(first) && first.Length < 70);
                    if (h.name is not null && cells.Count <= 2 + (Num(cells.Skip(1).FirstOrDefault().s) is null ? 0 : 1))
                    {
                        sec = h.sec; header = null; seen.Add(h.name);
                        var rest = cells.Count > 1 ? string.Join(" · ", cells.Skip(1).Select(x => x.s)) : "";
                        if (rest.Length > 0 && sec is not (Sec.Manpower or Sec.Machinery or Sec.Materials)) Add(text, sec, rest);
                        continue;
                    }
                    if (sec == Sec.None) continue;
                    if (Regex.IsMatch(first, @"^(s\.?\s*no|sl\.?\s*no|sr\.?\s*no|#)$", RegexOptions.IgnoreCase) && cells.Count > 1) first = Clean(cells[1].s);

                    // a header row of a table: remember the column names
                    if (header is null && cells.All(x => Num(x.s) is null) && cells.Any(x => Regex.IsMatch(x.s, @"\b(no\.?s?|nos|qty|quantity|count|unit|hours?|hrs|idle|trade|category|type|description|material|supplier|item)\b", RegexOptions.IgnoreCase)))
                    {
                        header = new string[row.Cells().Count() + 2];
                        foreach (var (c, s) in cells) { var i = c.Address.ColumnNumber - row.FirstCell().Address.ColumnNumber; if (i < header.Length) header[i] = s.ToLowerInvariant(); }
                        continue;
                    }
                    if (Regex.IsMatch(first, @"^(total|grand\s*total|sub\s*total)\b", RegexOptions.IgnoreCase)) continue;

                    string Col(string pattern) => header is null ? null : cells.FirstOrDefault(x => { var i = x.c.Address.ColumnNumber - row.FirstCell().Address.ColumnNumber; return i < header.Length && header[i] is { } hh && !Serial().IsMatch(hh) && Regex.IsMatch(hh, pattern, RegexOptions.IgnoreCase); }).s;
                    var texts = cells.Where(x => Num(x.s) is null && !Regex.IsMatch(x.s, @"^\d+\.?$")).Select(x => x.s).ToList();
                    var nums = cells.Select(x => Num(x.s)).Where(n => n is not null).Select(n => n!.Value).ToList();
                    if (Regex.IsMatch(cells[0].s, @"^\d+\.?$") && nums.Count > 0) nums.RemoveAt(0); // serial number column

                    switch (sec)
                    {
                        case Sec.Manpower:
                            {
                                var trade = texts.FirstOrDefault(); var n = Num(Col(@"\b(no|nos|count|qty|quantity|strength|total)\b")) ?? nums.LastOrDefault();
                                if (trade is null || n <= 0) { skipped.Add($"Manpower row \"{string.Join(" ", cells.Select(x => x.s))}\""); break; }
                                d.Manpower.Add(new CrewLine(trade, (int)Math.Round(n)));
                                break;
                            }
                        case Sec.Machinery:
                            {
                                var type = texts.FirstOrDefault(); if (type is null) break;
                                var count = Num(Col(@"\b(no|nos|count|qty|quantity)\b")) ?? (nums.Count > 0 ? nums[0] : 1);
                                var hours = Num(Col(@"\b(working\s*)?(hours?|hrs)\b(?!.*idle)")) ?? (nums.Count > 1 ? nums[1] : null);
                                var idle = Num(Col(@"idle|break\s*down")) ?? (nums.Count > 2 ? nums[2] : null);
                                if (count <= 0) break;
                                d.Machinery.Add(new MachineLine(type, (int)Math.Round(count), hours, idle));
                                break;
                            }
                        case Sec.Materials:
                            {
                                var mat = texts.FirstOrDefault(); if (mat is null) break;
                                var qty = Num(Col(@"\b(qty|quantity|received|nos)\b")) ?? (nums.Count > 0 ? nums[0] : 0);
                                var unit = Col(@"\bunit|uom\b") ?? texts.Skip(1).FirstOrDefault(t => t.Length <= 8) ?? "";
                                var sup = Col(@"supplier|vendor|source|from") ?? "";
                                d.Materials.Add(new MaterialLine(mat, qty, unit, sup));
                                break;
                            }
                        default:
                            Add(text, sec, string.Join(" · ", cells.Where(x => !Regex.IsMatch(x.s, @"^\d+\.?$") || cells.Count == 1).Select(x => x.s)));
                            break;
                    }
                }
            }

            string Join(Sec s, int max) { var t = text.TryGetValue(s, out var l) ? string.Join("\n", l) : null; return t is null ? null : t.Length > max ? t[..(max - 1)] + "…" : t; }
            d.WorkSummary = Join(Sec.Work, 4000); d.Hindrances = Join(Sec.Hindrances, 2000); d.SafetyNotes = Join(Sec.Safety, 1000);
            d.QualityTests = Join(Sec.Quality, 1000); d.Visitors = Join(Sec.Visitors, 1000); d.Instructions = Join(Sec.Instructions, 2000); d.PlanTomorrow = Join(Sec.Plan, 1000);
            if (d.SafetyNotes is { } sn)
            {
                if (Regex.Match(sn, @"near\s*miss\w*\D{0,12}(\d+)", RegexOptions.IgnoreCase) is { Success: true } nm) d.NearMisses = int.Parse(nm.Groups[1].Value);
                if (Regex.Match(sn, @"(incident|accident)\w*\D{0,12}(\d+)", RegexOptions.IgnoreCase) is { Success: true } ic) d.SafetyIncidents = int.Parse(ic.Groups[2].Value);
                d.ToolboxTalk = Regex.IsMatch(sn, @"tool\s*box", RegexOptions.IgnoreCase);
            }
            if (d.Date == default && FileDate().Match(fileName ?? "") is { Success: true } m
                && DateOnly.TryParseExact($"{m.Groups[1].Value.PadLeft(2, '0')}-{m.Groups[2].Value.PadLeft(2, '0')}-{m.Groups[3].Value}", "dd-MM-yyyy", out var fd)) { d.Date = fd; found.Add($"date {fd:dd-MM-yyyy} (from the file name)"); }

            if (d.Manpower.Count > 0) found.Add($"{d.Manpower.Count} trades, {d.Manpower.Sum(x => x.Count)} people");
            if (d.Machinery.Count > 0) found.Add($"{d.Machinery.Count} machine types, {d.Machinery.Sum(x => x.Count)} machines");
            if (d.Materials.Count > 0) found.Add($"{d.Materials.Count} materials");
            foreach (var (s, n) in new[] { (Sec.Work, "work done"), (Sec.Hindrances, "hindrances"), (Sec.Safety, "safety"), (Sec.Quality, "quality tests"), (Sec.Visitors, "visitors"), (Sec.Instructions, "instructions"), (Sec.Plan, "plan for tomorrow") })
                if (text.ContainsKey(s)) found.Add($"{n} ({text[s].Count} line{(text[s].Count == 1 ? "" : "s")})");
            foreach (var h in Heads.Select(x => x.name).Where(n => !seen.Contains(n))) skipped.Add($"no \"{h}\" section");
            return new DprImport(d, found, skipped);
        }

        static void Add(Dictionary<Sec, List<string>> t, Sec s, string line) { line = line.Trim(); if (line.Length == 0) return; if (!t.TryGetValue(s, out var l)) t[s] = l = new(); l.Add(line); }

        /// <summary>Single labelled values: the label in one cell, the value in the next (or after a colon).</summary>
        static bool Labels(List<(IXLCell c, string s)> cells, DiaryDto d, List<string> found)
        {
            bool any = false;
            for (int i = 0; i < cells.Count; i++)
            {
                var raw = cells[i].s; var lab = Clean(raw.Split(':')[0]);
                string Val() => raw.Contains(':') && raw.Split(':', 2)[1].Trim() is { Length: > 0 } v ? v : i + 1 < cells.Count ? cells[i + 1].s : null;
                if (lab.Length > 40) continue;
                if (d.Date == default && Regex.IsMatch(lab, @"^(date|report\s*date|dpr\s*date|date\s*of\s*report|for\s*the\s*date)$", RegexOptions.IgnoreCase))
                {
                    var c = raw.Contains(':') ? null : i + 1 < cells.Count ? cells[i + 1].c : null;
                    if (c is not null && c.DataType == XLDataType.DateTime) d.Date = DateOnly.FromDateTime(c.GetDateTime());
                    else if (Val() is { } v && ParseDate(v) is { } pd) d.Date = pd;
                    if (d.Date != default) { found.Add($"date {d.Date:dd-MM-yyyy}"); any = true; }
                }
                else if (d.Weather is null && Regex.IsMatch(lab, @"^weather(\s*condition)?$", RegexOptions.IgnoreCase) && Val() is { } w)
                {
                    d.Weather = Regex.IsMatch(w, "heavy", RegexOptions.IgnoreCase) ? "Heavy rain" : Regex.IsMatch(w, "rain|shower|drizzl", RegexOptions.IgnoreCase) ? "Rain"
                        : Regex.IsMatch(w, "cloud|overcast", RegexOptions.IgnoreCase) ? "Cloudy" : Regex.IsMatch(w, "sun|clear|fair|dry", RegexOptions.IgnoreCase) ? "Sunny" : w.Length <= 30 ? w : w[..30];
                    found.Add($"weather \"{w}\""); any = true;
                }
                else if (Regex.IsMatch(lab, @"^rain(fall)?(\s*\(?mm\)?)?$", RegexOptions.IgnoreCase) && Num(Val()) is { } r) { d.RainMm = r; found.Add($"rain {r} mm"); any = true; }
                else if (Regex.IsMatch(lab, @"^(max\.?\s*)?temp(erature)?(\s*\(?°?c\)?)?$", RegexOptions.IgnoreCase) && Num(Val()) is { } t) { d.TempMaxC = t; any = true; }
                else if (Regex.IsMatch(lab, @"^(working|work)\s*hours?$", RegexOptions.IgnoreCase) && Num(Val()) is { } wh) { d.WorkingHours = wh; found.Add($"{wh} working hours"); any = true; }
                else if (Regex.IsMatch(lab, @"^(hours?\s*lost|lost\s*hours?|idle\s*time)$", RegexOptions.IgnoreCase) && Num(Val()) is { } hl) { d.HoursLost = hl; any = true; }
                else if (Regex.IsMatch(lab, @"^(reason|reason\s*for\s*loss|cause)$", RegexOptions.IgnoreCase) && Val() is { } lr) { d.LostReason = lr.Length > 300 ? lr[..300] : lr; any = true; }
                else if (Regex.IsMatch(lab, @"^shift$", RegexOptions.IgnoreCase) && Val() is { } sh) { d.Shift = sh.Length > 60 ? sh[..60] : sh; any = true; }
            }
            return any && cells.Count <= 4;
        }

        static string Cell(IXLCell c)
        {
            try
            {
                if (c.DataType == XLDataType.DateTime) return c.GetDateTime().ToString("dd-MM-yyyy");
                if (c.DataType == XLDataType.Number) return c.GetDouble().ToString(CultureInfo.InvariantCulture);
                return (c.GetFormattedString() ?? "").Replace('\n', ' ').Trim();
            }
            catch { return (c.Value.ToString() ?? "").Trim(); }
        }
        static string Clean(string s) => Regex.Replace(s ?? "", @"^[\d\.\)\(\s]+(?=[A-Za-z])|[:\-–\s]+$", "").Trim();
        static double? Num(string s) => s is not null && double.TryParse(s.Replace(",", "").Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : null;
        static DateOnly? ParseDate(string s) =>
            DateOnly.TryParseExact(s.Trim(), ["dd-MM-yyyy", "d-M-yyyy", "dd/MM/yyyy", "d/M/yyyy", "dd.MM.yyyy", "yyyy-MM-dd", "dd-MMM-yyyy", "d MMM yyyy", "dd MMM yyyy", "d MMMM yyyy"], CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d : null;
        [GeneratedRegex(@"(\d{1,2})[-._](\d{1,2})[-._](\d{4})")] private static partial Regex FileDate();
        [GeneratedRegex(@"^\s*(s|sl|sr)\.?\s*no\.?\s*$|^#$", RegexOptions.IgnoreCase)] private static partial Regex Serial();
    }
}

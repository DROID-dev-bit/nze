using System.Globalization;
using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using PMCSSP.Data;
using PMCSSP.Models.Monitor;

namespace PMCSSP.Services.Monitor
{
    public sealed class DprSyncRow
    {
        public string Key { get; set; }
        public string Sheet { get; set; }
        public string Label { get; set; }
        public double? Value { get; set; }
        public string Unit { get; set; }
        public string ItemCode { get; set; }
        public string ItemName { get; set; }
        public double? Before { get; set; }
        public double? After { get; set; }
        /// <summary>updated | unchanged | unmatched | error</summary>
        public string Status { get; set; }
        public string Message { get; set; }
    }

    public sealed class DprSyncReport
    {
        public DateTime At { get; set; }
        public string By { get; set; }
        public string DprDate { get; set; }
        public int Updated { get; set; }
        public int Unchanged { get; set; }
        public int Unmatched { get; set; }
        public int Errors { get; set; }
        public List<DprSyncRow> Rows { get; set; } = new();
    }

    /// <summary>
    /// Carries the figures of the two DPR workbooks into the website, the site's own way, so every page (home abstract, phase
    /// pages, board, register, day page, monthly, reports, Gantt, alerts, 3D) follows them:
    ///  • the cumulative quantity of each matching activity becomes a verified progress entry dated the DPR date, entered by
    ///    "DPR sheet", holding the difference between the sheet and what the system already had (one such entry per item per
    ///    date, updated in place, so saving the same sheet again changes nothing);
    ///  • the scope becomes the item's total where it differs (same unit);
    ///  • activities the DPR tracks that the website has no item for (test piles, barricading, site office, the steps of pile
    ///    caps / piers / pier caps / girders / deck slab) are added as items of weight 0 (shown, not counted twice) once the sheet
    ///    gives them a figure;
    ///  • the admin's headline figures ("ui-overrides") of the phases the DPR reports are set to the sheet's figures;
    ///  • the key observations become issues (raised by "DPR sheet"; closed when they leave the sheet);
    ///  • the pile / pile cap / pier status of each pier (quantity sheets) is published as the site content "dpr-elements",
    ///    which the construction 3D (site-state) uses.
    /// </summary>
    public sealed class DprSync(DprStore store, ILogger<DprSync> log)
    {
        public const string Source = "DPR sheet";
        static readonly SemaphoreSlim Gate = new(1, 1);
        static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { WriteIndented = false };
        DprSyncReport last;

        string LastFile => Path.Combine(store.Dir, "last-sync.json");

        public DprSyncReport Last
        {
            get
            {
                if (last is not null) return last;
                try { if (File.Exists(LastFile)) last = JsonSerializer.Deserialize<DprSyncReport>(File.ReadAllText(LastFile), Json); } catch { }
                return last;
            }
        }

        // ------------------------------------------------------------------ the mapping table

        enum Mode { Qty, Pct }

        /// <summary>
        /// A website item a DPR row feeds. Code = an existing work item; Create = an item added (weight 0) under ParentCode when the
        /// row first has a figure; Group = the "… steps" group it goes in (created under ParentCode). Phase = the headline figure
        /// ("ui-overrides" phase key) that follows the row; Unit = the headline's unit.
        /// </summary>
        sealed record Target(string Code = null, Mode Mode = Mode.Qty, string ParentCode = null, string Create = null, string Group = null, string Phase = null);

        /// <summary>A rule: workbook, section (regex on the section heading, null = any), row label (regex), what it feeds, priority (lower wins).</summary>
        sealed record Rule(string Wb, string Section, string Label, Target[] Targets, int Priority);

        static Target T(string code, Mode m = Mode.Qty, string phase = null) => new(code, m, Phase: phase);
        static Target New(string parent, string name) => new(ParentCode: parent, Create: name);
        static Target Step(string parent, string group) => new(ParentCode: parent, Group: group);

        /// <summary>
        /// DPR row → website item. "DPR For PMS" (the sheet made for this website, fed by the quantity sheets) comes first for the
        /// construction elements; the IOC DPR abstract for everything else (and for an element when the PMS sheet has no figure).
        /// </summary>
        static readonly Rule[] Rules =
        [
            // ---- DPR Details for PMS, sheet "DPR For PMS": pile and its steps (Bsmile master data rows 64-74 = 8.1.1.x)
            new("pms", "^pile$", @"^pile(\s+\d.*)?$", [T("8.1.1.1")], 0),
            new("pms", "^pile$", @"marking", [T("8.1.1.2")], 0),
            new("pms", "^pile$", @"prep.*cage|cage.*prep|bar\s*bend", [T("8.1.1.3")], 0),
            new("pms", "^pile$", @"boring", [T("8.1.1.4")], 0),
            new("pms", "^pile$", @"liner\s*fix", [T("8.1.1.5")], 0),
            new("pms", "^pile$", @"cage\s*lo", [T("8.1.1.6")], 0),
            new("pms", "^pile$", @"tremie.*fix", [T("8.1.1.7")], 0),
            new("pms", "^pile$", @"^concret", [T("8.1.1.8")], 0),
            new("pms", "^pile$", @"remov.*tremie", [T("8.1.1.9")], 0),
            new("pms", "^pile$", @"remov.*liner", [T("8.1.1.10")], 0),
            new("pms", "^pile$", @"depth", [T("8.1.1.11")], 0),
            // pile cap, pier, pier cap, I-girder, deck slab: the element itself, then its steps (added as items when they get a figure)
            new("pms", @"^pile\s*cap$", @"^pile\s*cap$", [T("8.1.2")], 0),
            new("pms", @"^pile\s*cap$", @".", [Step("8.1", "Pile cap steps")], 0),
            new("pms", @"^pier$", @"^pier$", [T("8.2.1")], 0),
            new("pms", @"^pier$", @".", [Step("8.2", "Pier steps")], 0),
            new("pms", @"^pier\s*cap$", @"^pier\s*cap$", [T("8.2.2")], 0),
            new("pms", @"^pier\s*cap$", @".", [Step("8.2", "Pier cap steps")], 0),
            new("pms", @"^i\s*-?\s*girder", @"^i\s*-?\s*girder$", [T("8.4.1")], 0),
            new("pms", @"^i\s*-?\s*girder", @".", [Step("8.4", "I-girder steps")], 0),
            new("pms", @"^deck\s*slab", @"^deck\s*slab$", [T("8.4.3")], 0),
            new("pms", @"^deck\s*slab", @"girder\s*erection", [T("8.4.2")], 0),
            new("pms", @"^deck\s*slab", @".", [Step("8.4", "Deck slab steps")], 0),
            new("pms", @"barricad", @"barricad", [New("8", "Barricading and traffic diversion")], 0),

            // ---- IOC Rotary Flyover DPR, sheet "DPR Abst.": pre-construction
            new("ioc", null, @"topograph", [T("1.2", Mode.Pct)], 1),
            new("ioc", null, @"\bgpr\b", [T("5.1.1", Mode.Pct), T("5.1.2", Mode.Pct)], 1),
            new("ioc", null, @"traffic\s*survey", [T("1.4", Mode.Pct)], 1),
            new("ioc", null, @"geo\s*tech", [T("1.3")], 1),
            new("ioc", null, @"casting\s*yard", [T("1.7", Mode.Pct)], 1),
            new("ioc", null, @"site\s*office|labou?r\s*camp", [New("1", "Site office and labour camp")], 1),
            new("ioc", null, @"utility", [new(Phase: "5")], 1),
            new("ioc", null, @"tree\s*cut", [T("6.4", phase: "6")], 1),
            new("ioc", null, @"dismant", [T("7.2", Mode.Pct, "7")], 1),
            // construction
            new("ioc", null, @"test\s*pile", [New("8.1", "Test piles")], 1),
            new("ioc", null, @"^piles?$", [T("8.1.1.1")], 1),
            new("ioc", null, @"^pile\s*caps?$", [T("8.1.2")], 1),
            new("ioc", null, @"^piers?$", [T("8.2.1")], 1),
            new("ioc", null, @"^pier\s*caps?$", [T("8.2.2")], 1),
            new("ioc", null, @"^i\s*-?\s*girders?$", [T("8.4.1")], 1),
            new("ioc", null, @"^deck\s*slab", [T("8.4.3")], 1),
            new("ioc", null, @"barricad", [New("8", "Barricading and traffic diversion")], 1),
            // key observation with a count: "Permission for Tree Cutting  21/135"
            new("ioc-obs", null, @"permission.*tree", [T("6.3")], 1),
        ];

        /// <summary>The mapping table as text (for the report / documentation).</summary>
        public static IEnumerable<string> MappingTable() => Rules.Select(r =>
            $"{r.Wb}{(r.Section is null ? "" : " [" + r.Section + "]")} /{r.Label}/ → " + string.Join(", ", r.Targets.Select(t =>
                t.Code is not null ? t.Code + (t.Mode == Mode.Pct ? " (% of item total)" : "") + (t.Phase is null ? "" : $" + headline {t.Phase}")
                : t.Create is not null ? $"new item under {t.ParentCode}: {t.Create}" : t.Group is not null ? $"new step under {t.ParentCode} / {t.Group}" : $"headline {t.Phase}")));

        // ------------------------------------------------------------------ what the sheets say

        sealed record Row(string Key, string Sheet, int Line, string Section, string Label, string Unit, double? Scope, double? Value, string State, string Note, bool Header);
        sealed record Obs(string Key, string Sheet, int Line, string Text, string Status);
        sealed record Note(string Key, string Label, string Text);
        sealed class Extract
        {
            public DateOnly? Date;
            public List<Row> Rows = new();
            public List<Obs> Obs = new();
            public List<Note> Notes = new();
            public List<string> Problems = new();
            public JsonObject Elements;
        }

        static string Txt(IXLCell c)
        {
            try
            {
                if (c.HasFormula && c.NeedsRecalculation) { var v = c.Value; return v.IsText ? v.GetText().Trim() : c.GetFormattedString().Trim(); }
                var cv = c.CachedValue;
                if (cv.IsText) return cv.GetText().Trim();
                if (cv.IsBlank) return "";
                return c.GetFormattedString().Trim();
            }
            catch { return ""; }
        }

        static double? Num(IXLCell c)
        {
            try
            {
                var v = c.HasFormula && c.NeedsRecalculation ? c.Value : c.CachedValue;
                if (v.IsNumber) return v.GetNumber();
                if (v.IsText && double.TryParse(v.GetText().Replace(",", "").Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d)) return d;
                return null;
            }
            catch { return null; }
        }

        static DateTime? DateOf(IXLCell c)
        {
            try
            {
                var v = c.HasFormula && c.NeedsRecalculation ? c.Value : c.CachedValue;
                if (v.IsDateTime) return v.GetDateTime();
                if (v.IsNumber && v.GetNumber() is > 40000 and < 60000 && (c.Style.NumberFormat.NumberFormatId is >= 14 and <= 22)) return DateTime.FromOADate(v.GetNumber());
                if (v.IsText) { var m = DateRx.Match(v.GetText()); if (m.Success) return ParseDate(m).ToDateTime(TimeOnly.MinValue); }
            }
            catch { }
            return null;
        }

        static readonly Regex DateRx = new(@"(\d{1,2})[./-](\d{1,2})[./-](\d{4})");
        static DateOnly ParseDate(Match m) => new(int.Parse(m.Groups[3].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[1].Value));

        static DateOnly? FindDate(IXLWorksheet ws, int maxRow)
        {
            foreach (var c in ws.Range(1, 1, maxRow, Math.Max(1, ws.LastColumnUsed()?.ColumnNumber() ?? 1)).CellsUsed(XLCellsUsedOptions.Contents))
            {
                var t = Txt(c);
                if (Regex.IsMatch(t, @"\bdated?\b|progress\s*as\s*on", RegexOptions.IgnoreCase) && DateRx.Match(t) is { Success: true } m)
                    try { return ParseDate(m); } catch { }
                if (Regex.IsMatch(t, @"^date\b", RegexOptions.IgnoreCase) && DateOf(c.CellRight()) is DateTime dt) return DateOnly.FromDateTime(dt);
            }
            return null;
        }

        static string Norm(string s) => Regex.Replace((s ?? "").ToLowerInvariant().Replace("dismantalling", "dismantling").Replace("lovering", "lowering"), @"[^a-z0-9]+", " ").Trim();

        static IXLWorksheet FindSheet(XLWorkbook wb, string pattern) =>
            wb.Worksheets.FirstOrDefault(w => Regex.IsMatch(w.Name.Trim(), pattern, RegexOptions.IgnoreCase));

        /// <summary>"DPR Details for PMS": the "DPR For PMS" sheet, its "Progress as on" block, and the per-pier quantity sheets.</summary>
        static Extract ReadPms(XLWorkbook wb)
        {
            var x = new Extract();
            var ws = FindSheet(wb, @"^dpr\s*for\s*pms$");
            if (ws is null) { x.Problems.Add("sheet 'DPR For PMS' not found"); return x; }
            int lastRow = ws.LastRowUsed()?.RowNumber() ?? 0, lastCol = ws.LastColumnUsed()?.ColumnNumber() ?? 0;
            x.Date = FindDate(ws, 4);

            // header: "Up to Date Completed" (value), the label column is right of "Sl no"
            int head = 0, valCol = 0, slCol = 0, remCol = 0;
            for (int r = 1; r <= Math.Min(lastRow, 8) && head == 0; r++)
                for (int c = 1; c <= lastCol; c++)
                {
                    var t = Txt(ws.Cell(r, c));
                    if (Regex.IsMatch(t, @"up\s*to\s*date\s*completed", RegexOptions.IgnoreCase)) { head = r; valCol = c; }
                }
            if (head == 0) { x.Problems.Add("'DPR For PMS': no 'Up to Date Completed' column"); return x; }
            for (int r = 1; r <= head && slCol == 0; r++)
                for (int c = 1; c < valCol; c++) if (Regex.IsMatch(Txt(ws.Cell(r, c)), @"^s[il]\.?\s*no", RegexOptions.IgnoreCase)) { slCol = c; break; }
            if (slCol == 0) slCol = Math.Max(1, valCol - 4);
            for (int c = valCol + 1; c <= Math.Min(lastCol, valCol + 3); c++) if (Regex.IsMatch(Txt(ws.Cell(head, c)), @"remark", RegexOptions.IgnoreCase)) remCol = c;
            int labCol = slCol + 1, unitCol = valCol - 2, scopeCol = valCol - 1;
            // the "Progress as on" block to the right: description, progress text, total completed
            int pDesc = 0, pText = 0;
            for (int c = valCol + 1; c <= lastCol; c++)
            {
                var t = Txt(ws.Cell(head, c));
                if (Regex.IsMatch(t, @"description", RegexOptions.IgnoreCase)) pDesc = c;
                else if (Regex.IsMatch(t, @"progress\s*as\s*on", RegexOptions.IgnoreCase)) { pText = c; if (DateRx.Match(t) is { Success: true } m && x.Date is null) try { x.Date = ParseDate(m); } catch { } }
            }

            string section = null;
            for (int r = head; r <= lastRow; r++)
            {
                var label = Txt(ws.Cell(r, labCol));
                if (label.Length > 0)
                {
                    var sl = ws.Cell(r, slCol);
                    bool header = Num(sl) is double n && Math.Abs(n - Math.Round(n)) < 1e-9;
                    if (header) section = Norm(label);
                    var vc = ws.Cell(r, valCol);
                    double? val = r == head ? null : Num(vc);
                    x.Rows.Add(new Row("pms", ws.Name, r, section, label, Txt(ws.Cell(r, unitCol)), Num(ws.Cell(r, scopeCol)), val,
                        remCol > 0 ? Txt(ws.Cell(r, remCol)) : null, null, header));
                }
                if (pDesc > 0 && pText > 0 && r > head)
                {
                    var d = Txt(ws.Cell(r, pDesc)); var t = Txt(ws.Cell(r, pText));
                    if (d.Length > 0 && t.Length > 0) x.Notes.Add(new Note("pms", d, t));
                }
            }
            x.Elements = Elements(wb, x);
            return x;
        }

        /// <summary>Per pier (pile group N = PDM-N): piles finished, pile cap and pier steps, from the quantity sheets.</summary>
        static JsonObject Elements(XLWorkbook wb, Extract x)
        {
            var piers = new JsonObject();
            JsonObject Pier(int g)
            {
                var k = $"PDM-{g}";
                if (piers[k] is JsonObject o) return o;
                o = new JsonObject { ["group"] = g, ["piles"] = new JsonArray(), ["pilesFinished"] = 0, ["pilesTotal"] = 0 };
                piers[k] = o; return o;
            }
            (int head, Dictionary<string, int> cols) Header(IXLWorksheet ws, string first)
            {
                for (int r = 1; r <= 6; r++)
                {
                    var cols = new Dictionary<string, int>();
                    foreach (var c in ws.Row(r).CellsUsed(XLCellsUsedOptions.Contents)) cols[Norm(Txt(c))] = c.Address.ColumnNumber;
                    if (cols.Keys.Any(k => k.StartsWith(first))) return (r, cols);
                }
                return (0, null);
            }
            int Col(Dictionary<string, int> cols, string start) => cols.FirstOrDefault(kv => kv.Key.StartsWith(start)).Value;

            // piles
            var pq = FindSheet(wb, @"pile\s*quantity");
            if (pq is not null)
            {
                var (h, cols) = Header(pq, "pile group");
                if (h > 0)
                {
                    int cg = Col(cols, "pile group"), cid = Col(cols, "pile id"), cd = Col(cols, "pile no");
                    var steps = cols.Where(kv => kv.Value > Math.Max(cid, cg)).OrderBy(kv => kv.Value).ToList();
                    int last = pq.LastRowUsed()?.RowNumber() ?? 0, group = 0;
                    for (int r = h + 1; r <= last; r++)
                    {
                        if (Regex.IsMatch(Txt(pq.Cell(r, cg)), "total", RegexOptions.IgnoreCase)) break;
                        if (Num(pq.Cell(r, cg)) is double gv) group = (int)gv;
                        var id = Txt(pq.Cell(r, cid));
                        if (group <= 0 || id.Length == 0) continue;
                        var p = Pier(group);
                        var pile = new JsonObject { ["id"] = id };
                        foreach (var (name, col) in steps) if (Num(pq.Cell(r, col)) is double v && v != 0) pile[Camel(name)] = Math.Round(v, 3);
                        bool done = cd > 0 && Num(pq.Cell(r, cd)) is >= 1;
                        pile["finished"] = done;
                        p["piles"]!.AsArray().Add(pile);
                        p["pilesTotal"] = (int)p["pilesTotal"]! + 1;
                        if (done) p["pilesFinished"] = (int)p["pilesFinished"]! + 1;
                    }
                }
            }
            // pile caps and piers: one row per group, a column per step
            void PerGroup(string sheetRx, string first, string node)
            {
                var ws = FindSheet(wb, sheetRx); if (ws is null) return;
                var (h, cols) = Header(ws, first); if (h == 0) return;
                int cg = Col(cols, first);
                var steps = cols.Where(kv => kv.Value > cg).OrderBy(kv => kv.Value).ToList();
                int last = ws.LastRowUsed()?.RowNumber() ?? 0;
                for (int r = h + 1; r <= last; r++)
                {
                    if (Regex.IsMatch(Txt(ws.Cell(r, cg)), "total", RegexOptions.IgnoreCase)) break;
                    if (Num(ws.Cell(r, cg)) is not double gv) continue;
                    var st = new JsonObject();
                    foreach (var (name, col) in steps) if (Num(ws.Cell(r, col)) is double v && v != 0) st[Camel(name)] = Math.Round(v, 3);
                    if (st.Count == 0) continue;
                    var main = steps.Count > 0 ? Num(ws.Cell(r, steps[0].Value)) : null;
                    Pier((int)gv)[node] = new JsonObject { ["done"] = main is >= 1, ["steps"] = st };
                }
            }
            PerGroup(@"pile\s*cap\s*quantity", "pile cap group", "pileCap");
            PerGroup(@"^pier\s*quantity", "pier no", "pier");

            // casting dates from "Piling work" are in the IOC workbook; the pile details sheet has the lengths (already in the quantities)
            int fin = 0, tot = 0;
            foreach (var kv in piers) { fin += (int)kv.Value!["pilesFinished"]!; tot += (int)kv.Value!["pilesTotal"]!; }
            return new JsonObject
            {
                ["asOf"] = x.Date?.ToString("yyyy-MM-dd"),
                ["source"] = "DPR Details for PMS: IOC PIle Quantity, IOC Pile Cap Quantity, Pier Quantity",
                ["pierKey"] = "pile group N = pier PDM-N",
                ["piles"] = new JsonObject { ["finished"] = fin, ["total"] = tot },
                ["piers"] = piers,
            };
        }

        static string Camel(string norm)
        {
            var parts = norm.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length == 0) return "x";
            return parts[0] + string.Concat(parts.Skip(1).Select(p => char.ToUpperInvariant(p[0]) + p[1..]));
        }

        /// <summary>"IOC Rotary Flyover DPR": the abstract (DPR Abst.), its key observations and "Progress as on" block, pile casting dates.</summary>
        static Extract ReadIoc(XLWorkbook wb)
        {
            var x = new Extract();
            var ws = FindSheet(wb, @"^dpr\s*abst");
            if (ws is null) { x.Problems.Add("sheet 'DPR Abst.' not found"); return x; }
            int lastRow = Math.Min(ws.LastRowUsed()?.RowNumber() ?? 0, 400), lastCol = Math.Min(ws.LastColumnUsed()?.ColumnNumber() ?? 0, 60);
            x.Date = FindDate(ws, 6);

            int head = 0, cDesc = 0, cUnit = 0, cScope = 0, cProg = 0, cRem = 0, cStat = 0;
            for (int r = 1; r <= Math.Min(lastRow, 15) && head == 0; r++)
            {
                for (int c = 1; c <= lastCol; c++)
                {
                    var t = Norm(Txt(ws.Cell(r, c)));
                    if (t.StartsWith("description")) cDesc = c;
                    else if (t == "unit") cUnit = c;
                    else if (t == "scope") cScope = c;
                    else if (t.StartsWith("current progress") || t == "cumulative" || t.StartsWith("progress")) cProg = c;
                    else if (t.StartsWith("remark")) cRem = c;
                    else if (t == "status") cStat = c;
                }
                if (cDesc > 0 && cProg > 0) head = r; else { cDesc = cUnit = cScope = cProg = cRem = cStat = 0; }
            }
            if (head == 0) { x.Problems.Add("'DPR Abst.': no 'Description of Work' / 'Current Progress' header"); return x; }

            string section = null; int obsRow = 0;
            for (int r = head + 1; r <= lastRow; r++)
            {
                var rowText = string.Join(" ", ws.Row(r).CellsUsed(XLCellsUsedOptions.Contents).Select(Txt));
                if (Regex.IsMatch(rowText, @"key\s*observation", RegexOptions.IgnoreCase)) { obsRow = r; break; }
                var label = Txt(ws.Cell(r, cDesc));
                if (label.Length == 0)
                {
                    var sec = ws.Row(r).CellsUsed(XLCellsUsedOptions.Contents).Select(Txt).FirstOrDefault(t => Regex.IsMatch(t, "activit", RegexOptions.IgnoreCase));
                    if (sec is not null) section = Norm(sec);
                    continue;
                }
                x.Rows.Add(new Row("ioc", ws.Name, r, section, label, cUnit > 0 ? Txt(ws.Cell(r, cUnit)) : null, cScope > 0 ? Num(ws.Cell(r, cScope)) : null,
                    Num(ws.Cell(r, cProg)), cRem > 0 ? Txt(ws.Cell(r, cRem)) : null, cStat > 0 ? Txt(ws.Cell(r, cStat)) : null, false));
            }
            if (obsRow > 0)
            {
                // left: KEY OBSERVATIONS / ISSUES + Status; right: Description of Work + "Progress as on dd-mm-yyyy"
                int oText = 0, oStat = 0, pDesc = 0, pText = 0;
                foreach (var c in ws.Row(obsRow).CellsUsed(XLCellsUsedOptions.Contents))
                {
                    var t = Norm(Txt(c)); int k = c.Address.ColumnNumber;
                    if (t.StartsWith("key observation")) oText = k;
                    else if (t == "status" && oText > 0 && oStat == 0) oStat = k;
                    else if (t.StartsWith("description")) pDesc = k;
                    else if (t.StartsWith("progress as on")) { pText = k; if (x.Date is null && DateRx.Match(Txt(c)) is { Success: true } m) try { x.Date = ParseDate(m); } catch { } }
                }
                int blank = 0;
                for (int r = obsRow + 1; r <= lastRow && blank < 6; r++)
                {
                    bool any = false;
                    if (oText > 0 && Txt(ws.Cell(r, oText)) is { Length: > 0 } ot) { x.Obs.Add(new Obs("ioc", ws.Name, r, ot, oStat > 0 ? Txt(ws.Cell(r, oStat)) : null)); any = true; }
                    if (pDesc > 0 && pText > 0 && Txt(ws.Cell(r, pDesc)) is { Length: > 0 } pd && Txt(ws.Cell(r, pText)) is { Length: > 0 } pt) { x.Notes.Add(new Note("ioc", pd, pt)); any = true; }
                    blank = any ? 0 : blank + 1;
                }
            }

            // pile casting dates per pier, from "Piling work" (pile group N = PDM-N)
            var pw = FindSheet(wb, @"^piling\s*work");
            if (pw is not null)
            {
                var casting = new JsonObject();
                int last = pw.LastRowUsed()?.RowNumber() ?? 0, group = 0, cConc = 0;
                for (int c = 1; c <= 15; c++) if (Norm(Txt(pw.Cell(2, c))) == "concrete") cConc = c;
                for (int r = 3; r <= last && cConc > 0; r++)
                {
                    if (Regex.IsMatch(Txt(pw.Cell(r, 2)), "total", RegexOptions.IgnoreCase)) break;
                    if (Num(pw.Cell(r, 2)) is double g) group = (int)g;
                    var id = Txt(pw.Cell(r, 3));
                    if (group <= 0 || id.Length == 0) continue;
                    if (DateOf(pw.Cell(r, cConc)) is DateTime d) casting[$"PDM-{group} {id}"] = d.ToString("yyyy-MM-dd");
                }
                x.Elements = new JsonObject { ["castOn"] = casting };
            }
            return x;
        }

        // ------------------------------------------------------------------ the sync

        sealed class Cand
        {
            public Row Row; public Rule Rule; public Target Target; public double? Value; public double? Scope;
        }

        public async Task<DprSyncReport> RunAsync(PMCSSPDbContext db, ClaimsPrincipal principal)
        {
            await Gate.WaitAsync();
            try { return await Run(db, principal); }
            finally { Gate.Release(); }
        }

        async Task<DprSyncReport> Run(PMCSSPDbContext db, ClaimsPrincipal principal)
        {
            var user = principal?.Identity?.Name ?? "system";
            var report = new DprSyncReport { At = DateTime.UtcNow, By = user };
            var pms = await store.ReadAsync("pms", ReadPms);
            var ioc = await store.ReadAsync("ioc", ReadIoc);
            var today = MonitorSnapshot.IndiaToday();
            var date = ioc.Date ?? pms.Date ?? today;
            var dateNote = date > today ? $" The sheet date {date:dd-MM-yyyy} is in the future; entries are dated today." : "";
            if (date > today) date = today;
            report.DprDate = date.ToString("yyyy-MM-dd");
            if (ioc.Date is DateOnly di) store.RenameForDate("ioc", di);
            foreach (var p in pms.Problems) report.Rows.Add(new DprSyncRow { Key = "pms", Status = "error", Message = p });
            foreach (var p in ioc.Problems) report.Rows.Add(new DprSyncRow { Key = "ioc", Status = "error", Message = p });
            if (ioc.Date is DateOnly a && pms.Date is DateOnly b && a != b)
                report.Rows.Add(new DprSyncRow { Key = "pms", Sheet = "DPR For PMS", Label = "Date", Status = "unchanged", Message = $"The PMS sheet is dated {b:dd-MM-yyyy}, the IOC DPR {a:dd-MM-yyyy}; entries are dated {date:dd-MM-yyyy}." });

            // candidates: each row matched to its rule (first rule that fits), observation counts too
            var rows = pms.Rows.Concat(ioc.Rows).ToList();
            var cands = new List<Cand>();
            var rowStatus = new Dictionary<Row, List<DprSyncRow>>();
            foreach (var r in rows)
            {
                var rule = Rules.FirstOrDefault(x => x.Wb == r.Key && (x.Section is null || (r.Section is not null && Regex.IsMatch(r.Section, x.Section, RegexOptions.IgnoreCase)))
                                                     && Regex.IsMatch(Norm(r.Label), x.Label, RegexOptions.IgnoreCase));
                if (rule is null)
                {
                    report.Rows.Add(new DprSyncRow
                    {
                        Key = r.Key, Sheet = r.Sheet, Label = $"{r.Label} (row {r.Line})", Value = r.Value, Unit = r.Unit, Status = "unmatched",
                        Message = r.Value is null ? "no website item; no figure in the sheet" : "no website item matches this row",
                    });
                    continue;
                }
                foreach (var t in rule.Targets) cands.Add(new Cand { Row = r, Rule = rule, Target = t, Value = r.Value, Scope = r.Scope });
            }
            foreach (var o in ioc.Obs)
            {
                var rule = Rules.FirstOrDefault(x => x.Wb == "ioc-obs" && Regex.IsMatch(Norm(o.Text), x.Label, RegexOptions.IgnoreCase));
                if (rule is null) continue;
                var m = Regex.Match(o.Status ?? "", @"^\s*(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)");
                var row = new Row("ioc", o.Sheet, o.Line, "key observations", o.Text, "Acres", m.Success ? double.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture) : null,
                    m.Success ? double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) : null, null, o.Status, false);
                foreach (var t in rule.Targets) cands.Add(new Cand { Row = row, Rule = rule, Target = t, Value = row.Value, Scope = row.Scope });
            }

            // progress text of the day per activity (the "Progress as on" blocks), by the abstract's rules
            var notes = new Dictionary<string, string>();
            foreach (var n in ioc.Notes.Concat(pms.Notes))
            {
                var rule = Rules.FirstOrDefault(x => x.Wb == "ioc" && Regex.IsMatch(Norm(n.Label), x.Label, RegexOptions.IgnoreCase));
                var code = rule?.Targets.FirstOrDefault()?.Code ?? (rule?.Targets.FirstOrDefault()?.Phase is string ph ? "phase:" + ph : null);
                if (code is null || notes.ContainsKey(code) || double.TryParse(n.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out _)) continue;
                notes[code] = n.Text;
            }

            var items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
            var bl = await db.Baselines.FirstOrDefaultAsync(x => x.IsCurrent);

            // ---- resolve each candidate to a work item (creating weight-0 items for figures the website has no item for)
            async Task<WorkItem> Resolve(Cand c, bool create)
            {
                var t = c.Target;
                if (t.Code is not null) return items.FirstOrDefault(w => w.Code == t.Code);
                if (t.Create is null && t.Group is null) return null;
                var parent = items.FirstOrDefault(w => w.Code == t.ParentCode);
                if (parent is null) return null;
                if (t.Group is not null)
                {
                    var g = items.FirstOrDefault(w => w.ParentId == parent.Id && string.Equals(w.Name, t.Group, StringComparison.OrdinalIgnoreCase));
                    var leafName = StepName(c.Row);
                    if (g is not null)
                    {
                        var leaf = items.FirstOrDefault(w => w.ParentId == g.Id && string.Equals(w.Name, leafName, StringComparison.OrdinalIgnoreCase));
                        if (leaf is not null || !create) return leaf;
                    }
                    else if (!create) return null;
                    g ??= await Add(parent, t.Group, WorkItemKind.Group, null, null, c);
                    return await Add(g, leafName, WorkItemKind.Quantity, Unit(c.Row.Unit), c.Scope, c);
                }
                var found = items.FirstOrDefault(w => w.ParentId == parent.Id && string.Equals(w.Name, t.Create, StringComparison.OrdinalIgnoreCase));
                if (found is not null || !create) return found;
                return await Add(parent, t.Create, WorkItemKind.Quantity, Unit(c.Row.Unit) ?? "Acres", c.Scope, c);
            }

            async Task<WorkItem> Add(WorkItem parent, string name, WorkItemKind kind, string unit, double? total, Cand c)
            {
                var kids = items.Where(w => w.ParentId == parent.Id).ToList();
                int next = kids.Select(k => int.TryParse(k.Code[(k.Code.LastIndexOf('.') + 1)..], out var n) ? n : 0).DefaultIfEmpty(0).Max() + 1;
                var code = parent.Code + "." + next;
                // dates: those of the element the step belongs to (or none: the parent's apply)
                var refItem = c.Rule.Targets.Length > 0 ? items.FirstOrDefault(w => w.Code == ElementOf(c)) : null;
                var w = new WorkItem
                {
                    ParentId = parent.Id, Code = code, Name = name, Kind = kind, Unit = kind == WorkItemKind.Quantity ? unit : null,
                    TotalQty = kind == WorkItemKind.Quantity && total is > 0 ? (decimal)Math.Round(total.Value, 3) : null, Weight = 0,
                    PlannedStart = refItem?.PlannedStart, PlannedFinish = refItem?.PlannedFinish,
                    SortOrder = kids.Select(k => (int?)k.SortOrder).Max() ?? parent.SortOrder,
                    Description = $"Added from the DPR ({store.DefOf(c.Row.Key).Title}, {c.Row.Sheet} row {c.Row.Line}: \"{c.Row.Label}\"). Weight 0: shown, not counted again in the progress of {parent.Name}.",
                };
                db.WorkItems.Add(w);
                await db.SaveChangesAsync();
                items.Add(w);
                if (bl is not null) db.BaselineItems.Add(new BaselineItem { BaselineId = bl.Id, WorkItemId = w.Id, PlannedStart = w.PlannedStart, PlannedFinish = w.PlannedFinish, TotalQty = w.TotalQty, Weight = w.Weight });
                Audit.Add(db, principal, "add-item", "WorkItem", w.Id, null, new { w.Code, w.Name, w.Unit, w.TotalQty, w.Weight, Source = $"{Source}: {c.Row.Sheet} row {c.Row.Line}" });
                await db.SaveChangesAsync();
                return w;
            }

            // group candidates by the item they feed; the lowest priority number with a figure wins
            var byItem = new Dictionary<string, List<Cand>>();
            var headlineCands = new List<Cand>();
            foreach (var c in cands)
            {
                if (c.Target.Phase is not null) headlineCands.Add(c);
                if (c.Target.Code is null && c.Target.Create is null && c.Target.Group is null) continue;
                var key = c.Target.Code ?? $"{c.Target.ParentCode}/{c.Target.Group}/{(c.Target.Group is null ? c.Target.Create : StepName(c.Row))}".ToLowerInvariant();
                if (!byItem.TryGetValue(key, out var l)) byItem[key] = l = new();
                l.Add(c);
            }

            var late = new List<(Cand C, int Index)>();   // rows reported before their item was added in this run
            foreach (var (key, list) in byItem)
            {
                var ordered = list.OrderBy(c => c.Rule.Priority).ThenBy(c => c.Row.Header ? 1 : 0).ThenBy(c => c.Row.Line).ToList();
                var win = ordered.FirstOrDefault(c => c.Value is not null);
                foreach (var c in ordered.Where(c => c != win))
                {
                    var w0 = await Resolve(c, false);
                    if (w0 is null && win is not null) late.Add((c, report.Rows.Count));
                    var same = win is not null && c.Value is double v && Math.Abs(v - win.Value!.Value) < 1e-6;
                    report.Rows.Add(new DprSyncRow
                    {
                        Key = c.Row.Key, Sheet = c.Row.Sheet, Label = $"{c.Row.Label} (row {c.Row.Line})", Value = c.Value, Unit = c.Row.Unit,
                        ItemCode = w0?.Code ?? c.Target.Code, ItemName = w0?.Name, Status = "unchanged",
                        Message = win is null ? (w0 is null ? "no figure in the sheet yet; a website item is added when one is entered" : "no figure in the sheet")
                            : c.Value is null ? $"no figure here; the website takes this item from {win.Row.Sheet} row {win.Row.Line}"
                            : $"the website takes this item from {store.DefOf(win.Row.Key).Title}, {win.Row.Sheet} row {win.Row.Line} ({Fmt(win.Value)})" + (same ? "" : $"; this sheet says {Fmt(c.Value)}"),
                    });
                }
                if (win is null) continue;
                var r = new DprSyncRow { Key = win.Row.Key, Sheet = win.Row.Sheet, Label = $"{win.Row.Label} (row {win.Row.Line})", Value = win.Value, Unit = win.Row.Unit };
                report.Rows.Add(r);
                try
                {
                    if (win.Target.Code is null && (win.Value ?? 0) == 0 && await Resolve(win, false) is null)
                    {
                        r.Status = "unchanged"; r.ItemCode = win.Target.ParentCode;
                        r.Message = "0 in the sheet; a website item is added when the sheet gives a figure";
                        continue;
                    }
                    var w = await Resolve(win, true);
                    if (w is null) { r.Status = "unmatched"; r.ItemCode = win.Target.Code; r.Message = $"work item {win.Target.Code ?? win.Target.ParentCode} not found on the website"; continue; }
                    r.ItemCode = w.Code; r.ItemName = w.Name;
                    if (w.Kind != WorkItemKind.Quantity) { r.Status = "unmatched"; r.Message = $"{w.Code} is not measured by quantity"; continue; }
                    var msgs = new List<string>();

                    // scope → total (same unit only)
                    if (win.Target.Mode == Mode.Qty && win.Scope is double sc && sc > 0 && Unit(win.Row.Unit) is var su && (su is null || UnitsMatch(su, w.Unit)))
                    {
                        var newTotal = (decimal)Math.Round(sc, 3);
                        if (w.TotalQty != newTotal)
                        {
                            var old = w.TotalQty;
                            Audit.Add(db, principal, "dpr-total", "WorkItem", w.Id, new { w.TotalQty }, new { TotalQty = newTotal, Source = $"{Source}: {win.Row.Sheet} row {win.Row.Line}" });
                            w.TotalQty = newTotal; w.UpdatedAt = DateTime.UtcNow;
                            if (bl is not null)
                            {
                                var bi = await db.BaselineItems.FirstOrDefaultAsync(x => x.BaselineId == bl.Id && x.WorkItemId == w.Id);
                                if (bi is not null && (bi.TotalQty == old || bi.TotalQty is null)) bi.TotalQty = newTotal;
                            }
                            msgs.Add($"total {Fmt((double?)old)} → {Fmt(sc)}");
                        }
                    }
                    // the sheet's unit where the item's was wrong (pile boring and liner removal are metres)
                    if (win.Target.Mode == Mode.Qty && Unit(win.Row.Unit) is string nu && !UnitsMatch(nu, w.Unit) && w.TotalQty is decimal tq && win.Scope is double sc2 && Math.Abs((double)tq - sc2) < 1e-6)
                    {
                        Audit.Add(db, principal, "dpr-unit", "WorkItem", w.Id, new { w.Unit }, new { Unit = nu, Source = $"{Source}: {win.Row.Sheet} row {win.Row.Line}" });
                        msgs.Add($"unit {w.Unit} → {nu}");
                        w.Unit = nu; w.UpdatedAt = DateTime.UtcNow;
                    }

                    double target;
                    if (win.Target.Mode == Mode.Pct)
                    {
                        var scope = win.Scope is > 0 ? win.Scope.Value : (Regex.IsMatch(win.Row.Unit ?? "", "%") ? 100 : 0);
                        if (scope <= 0 || w.TotalQty is not > 0) { r.Status = "error"; r.Message = "the sheet has no scope to work out the share done"; continue; }
                        target = Math.Round(Math.Clamp(win.Value!.Value / scope, 0, 1) * (double)w.TotalQty.Value, 3);
                        msgs.Add($"{Fmt(win.Value)} of {Fmt(scope)} {win.Row.Unit} = {Fmt(100 * win.Value!.Value / scope)}% of {Fmt((double)w.TotalQty.Value)} {w.Unit}");
                    }
                    else target = Math.Round(win.Value!.Value, 3);
                    if (w.TotalQty is decimal tot && target > (double)tot + 1e-6) { msgs.Add($"capped at the total {Fmt((double)tot)}"); target = (double)tot; }

                    var all = await db.ProgressEntries.Where(e => e.WorkItemId == w.Id && e.State == EntryState.Verified).ToListAsync();
                    var mine = all.Where(e => e.EnteredBy == Source && e.Date == date).OrderBy(e => e.Id).ToList();
                    foreach (var extra in mine.Skip(1)) { db.ProgressEntries.Remove(extra); all.Remove(extra); }
                    var my = mine.FirstOrDefault();
                    double before = (double)all.Where(e => e.Date <= today).Sum(e => e.Qty ?? 0);
                    double others = (double)all.Where(e => e != my && e.Date <= date).Sum(e => e.Qty ?? 0);
                    double later = (double)all.Where(e => e != my && e.Date > date).Sum(e => e.Qty ?? 0);
                    if (Math.Abs(later) > 1e-9) msgs.Add($"{Fmt(later)} recorded after {date:dd-MM-yyyy} is kept on top of the sheet's figure");
                    var diff = (decimal)Math.Round(target - others, 3);
                    var remark = Remark(win, w, date, notes);
                    if (diff == 0)
                    {
                        if (my is not null)
                        {
                            Audit.Add(db, principal, "dpr-entry-remove", "ProgressEntry", my.Id, new { my.Date, my.Qty, my.Remarks }, null);
                            db.ProgressEntries.Remove(my);
                        }
                    }
                    else if (my is null)
                    {
                        my = new ProgressEntry
                        {
                            WorkItemId = w.Id, Date = date, Qty = diff, Remarks = remark, State = EntryState.Verified,
                            EnteredBy = Source, EnteredAt = DateTime.UtcNow, VerifiedBy = Source, VerifiedAt = DateTime.UtcNow,
                        };
                        db.ProgressEntries.Add(my);
                        await db.SaveChangesAsync();
                        Audit.Add(db, principal, "dpr-entry", "ProgressEntry", my.Id, null, new { w.Code, my.Date, my.Qty, Cumulative = target, my.Remarks });
                    }
                    else if (my.Qty != diff || my.Remarks != remark)
                    {
                        Audit.Add(db, principal, "dpr-entry", "ProgressEntry", my.Id, new { my.Date, my.Qty, my.Remarks }, new { my.Date, Qty = diff, Cumulative = target, Remarks = remark });
                        my.Qty = diff; my.Remarks = remark; my.VerifiedAt = DateTime.UtcNow;
                    }
                    await db.SaveChangesAsync();
                    r.Before = Math.Round(before, 3); r.After = Math.Round(target + later, 3);
                    bool changed = Math.Abs(r.Before.Value - r.After.Value) > 1e-6 || msgs.Any(m => m.StartsWith("total") || m.StartsWith("unit"));
                    r.Status = changed ? "updated" : "unchanged";
                    r.Message = string.Join("; ", msgs.Prepend(diff == 0 ? "matches the website" : $"DPR entry of {date:dd-MM-yyyy}: {Fmt((double)diff)} {w.Unit}").Where(m => m.Length > 0)) + dateNote;
                }
                catch (Exception ex)
                {
                    log.LogError(ex, "DPR sync row {Label}", win.Row.Label);
                    r.Status = "error"; r.Message = ex.Message;
                    db.ChangeTracker.Clear();
                    items = await db.WorkItems.Where(w => !w.IsDeleted).ToListAsync();
                    bl = await db.Baselines.FirstOrDefaultAsync(x => x.IsCurrent);
                }
            }

            foreach (var (c, i) in late)
                if (await Resolve(c, false) is WorkItem lw) { report.Rows[i].ItemCode = lw.Code; report.Rows[i].ItemName = lw.Name; }

            // ---- the admin's headline figures ("ui-overrides") of the phases the DPR reports
            await Headlines(db, principal, headlineCands, items, report);
            // ---- key observations → issues
            await Issues(db, principal, ioc, date, items, report);
            // ---- per-pier elements → site content "dpr-elements"
            await ElementsContent(db, principal, pms, ioc, report);

            await db.SaveChangesAsync();
            foreach (var r in report.Rows)
            {
                r.Value = Round6(r.Value); r.Before = Round6(r.Before); r.After = Round6(r.After);
            }
            report.Updated = report.Rows.Count(r => r.Status == "updated");
            report.Unchanged = report.Rows.Count(r => r.Status == "unchanged");
            report.Unmatched = report.Rows.Count(r => r.Status == "unmatched");
            report.Errors = report.Rows.Count(r => r.Status == "error");
            db.AuditLogs.Add(new AuditLog { User = user, Action = "dpr-sync", Entity = "DprWorkbook", After = $"DPR {report.DprDate}: {report.Updated} updated, {report.Unchanged} unchanged, {report.Unmatched} unmatched, {report.Errors} errors" });
            await db.SaveChangesAsync();
            last = report;
            try { File.WriteAllText(LastFile, JsonSerializer.Serialize(report, Json)); } catch { }
            store.AppendHistory([new DprHistoryItem(DateTime.UtcNow, user, null, null, null, null,
                $"sync: {report.Updated} updated, {report.Unchanged} unchanged, {report.Unmatched} unmatched, {report.Errors} errors (DPR {report.DprDate})", "sync")]);
            return report;
        }

        static string ElementOf(Cand c) => c.Target.Group switch
        {
            "Pile cap steps" => "8.1.2", "Pier steps" => "8.2.1", "Pier cap steps" => "8.2.2", "I-girder steps" => "8.4.1", "Deck slab steps" => "8.4.3",
            _ => c.Target.Create == "Test piles" ? "8.1.1.1" : null,
        };

        /// <summary>The name of a step item: the section's element in front, unless the label says it already.</summary>
        static string StepName(Row r)
        {
            var label = Regex.Replace(r.Label.Trim(), @"\s+", " ");
            var sec = r.Section switch
            {
                var s when s is null => "",
                var s when s.StartsWith("pile cap") => "Pile cap", var s when s.StartsWith("pier cap") => "Pier cap", var s when s.StartsWith("pier") => "Pier",
                var s when Regex.IsMatch(s, @"^i\s*girder") => "I-girder", var s when s.StartsWith("deck") => "Deck slab", _ => "",
            };
            if (sec.Length == 0 || Norm(label).Contains(Norm(sec))) return label.Length > 0 ? char.ToUpperInvariant(label[0]) + label[1..] : label;
            return $"{sec}: {label}";
        }

        static string Remark(Cand c, WorkItem w, DateOnly date, Dictionary<string, string> notes)
        {
            var text = notes.GetValueOrDefault(w.Code) ?? (c.Target.Phase is string ph ? notes.GetValueOrDefault("phase:" + ph) : null);
            var parts = new List<string> { $"{Source} {date:dd.MM.yyyy}: {c.Row.Sheet} row {c.Row.Line} \"{c.Row.Label.Trim()}\" = {Fmt(c.Value)}{(string.IsNullOrEmpty(c.Row.Unit) ? "" : " " + c.Row.Unit)}" + (c.Scope is > 0 ? $" of {Fmt(c.Scope)}" : "") };
            if (!string.IsNullOrWhiteSpace(c.Row.State)) parts.Add(c.Row.State.Trim());
            if (!string.IsNullOrWhiteSpace(c.Row.Note)) parts.Add(c.Row.Note.Trim());
            if (!string.IsNullOrWhiteSpace(text) && !parts.Contains(text.Trim())) parts.Add("Progress: " + text.Trim());
            var s = string.Join(". ", parts.Select(p => p.TrimEnd('.')));
            return s.Length > 1000 ? s[..999] + "…" : s;
        }

        static string Unit(string u)
        {
            if (u?.Trim() == "%") return "%";
            var n = Norm(u);
            return n switch
            {
                "" => null, "nos" or "no" or "number" or "numbers" or "acre" or "acres" => "Acres", "mtr" or "m" or "mtrs" or "metre" or "meter" or "rmt" => "m", "km" => "km",
                "ton" or "t" or "tons" or "mt" or "tonne" => "t", "cum" or "cu m" or "m3" => "cum", "sqm" or "sq m" or "m2" => "sqm", "span" or "spans" => "span",
                _ => u.Trim() == "%" ? "%" : u.Trim(),
            };
        }

        static bool UnitsMatch(string a, string b) => string.Equals(Unit(a) ?? "", Unit(b) ?? "", StringComparison.OrdinalIgnoreCase);

        static double? Round6(double? v) => v is double d ? Math.Round(d, 6) : null;

        static string Fmt(double? v) => v is double d ? d.ToString("0.###", CultureInfo.InvariantCulture) : "—";

        // ------------------------------------------------------------------ headline figures

        /// <summary>The website's built-in headline figures (UI/PMC/src/app/monitor/overrides.ts DEFAULT_OVERRIDES), used when none were saved.</summary>
        const string DefaultOverrides = """
        {"asOf":"2026-12-08","contractRs":3518973200,"phases":{
          "1":{"match":"pre.?construction","done":17,"total":17,"unit":"Acres"},
          "2":{"match":"design","done":5000,"total":5000,"unit":"m"},
          "3":{"match":"approval","done":4000,"total":5000,"unit":"m","name":"Approvals (P&P / GAD)"},
          "5":{"match":"utility","done":90,"total":3500},
          "6":{"match":"tree","also":["6.4"],"done":23,"total":135},
          "7":{"match":"dismantl","also":["7.2"],"done":327.25,"total":6545,"start":"2026-11-27"},
          "8":{"match":"construction","done":22.86,"total":351.9,"name":"Work Progress (Physical Progress)"},
          "9":{"match":"physical","done":42.23},
          "10":{"match":"financial"}}}
        """;

        async Task Headlines(PMCSSPDbContext db, ClaimsPrincipal principal, List<Cand> cands, List<WorkItem> items, DprSyncReport report)
        {
            var content = await db.SiteContents.FirstOrDefaultAsync(c => c.Key == "ui-overrides");
            bool existed = content is not null;
            var root = JsonNode.Parse(content?.Json ?? DefaultOverrides)!.AsObject();
            var before = root.ToJsonString();
            if (root["phases"] is not JsonObject phases) root["phases"] = phases = new JsonObject();
            var snap = await MonitorSnapshot.LoadAsync(db);

            foreach (var g in cands.Where(c => c.Value is not null).GroupBy(c => c.Target.Phase))
            {
                var c = g.OrderBy(x => x.Rule.Priority).First();
                var key = g.Key;
                var r = new DprSyncRow { Key = c.Row.Key, Sheet = c.Row.Sheet, Label = $"{c.Row.Label} (row {c.Row.Line}) → headline", Value = c.Value, Unit = c.Row.Unit, ItemCode = key };
                report.Rows.Add(r);
                var phaseItem = items.FirstOrDefault(w => w.Code == key && w.ParentId == null);
                r.ItemName = phaseItem?.Name;
                if (phases[key] is not JsonObject f) { phases[key] = f = new JsonObject(); }
                double? oldDone = Dbl(f["done"]), oldTotal = Dbl(f["total"]);
                double done, total; string unit = null;
                var w = c.Target.Code is null ? null : items.FirstOrDefault(x => x.Code == c.Target.Code);
                if (c.Target.Code is not null && w is not null && snap.Nodes.TryGetValue(w.Id, out var node) && w.TotalQty is > 0)
                {
                    // the item's figures, as the sync just recorded them (dismantling: sqm of 6,545)
                    total = (double)w.TotalQty.Value;
                    done = Math.Round(node.Entries.Where(e => e.Date <= snap.AsOf).Sum(e => e.Qty ?? 0), 3);
                    unit = w.Unit;
                }
                else
                {
                    done = c.Value!.Value; total = c.Scope ?? oldTotal ?? 0; unit = Unit(c.Row.Unit);
                }
                if (total <= 0) { r.Status = "error"; r.Message = "no scope in the sheet"; continue; }
                bool changed = oldDone != done || oldTotal != total;
                f["done"] = done; f["total"] = total;
                if (unit is not null && c.Target.Code is null && (string)f["unit"] != unit) { f["unit"] = unit; changed = true; }
                r.Before = oldDone; r.After = done;
                r.Status = changed ? "updated" : "unchanged";
                r.Message = $"headline figure of phase {key}: {Fmt(oldDone)} of {Fmt(oldTotal)} → {Fmt(done)} of {Fmt(total)}{(unit is null ? "" : " " + unit)}";
            }

            // pre-construction is counted in activities completed: follow the system's count once the DPR has changed its items
            if (phases["1"] is JsonObject f1 && snap.Phases.FirstOrDefault(p => p.Code == "1") is CalcNode p1)
            {
                var row = MonitorService.Row(snap, p1);
                double? od = Dbl(f1["done"]), ot = Dbl(f1["total"]);
                var r = new DprSyncRow { Key = "ioc", Sheet = "DPR Abst.", Label = "Pre-construction activities → headline", Value = row.CompletedLeaves, Unit = "Acres", ItemCode = "1", ItemName = p1.Name, Before = od, After = row.CompletedLeaves };
                if (od != row.CompletedLeaves || ot != row.LeafCount)
                {
                    f1["done"] = row.CompletedLeaves; f1["total"] = row.LeafCount;
                    r.Status = "updated";
                }
                else r.Status = "unchanged";
                r.Message = $"headline figure of phase 1 (activities completed): {Fmt(od)} of {Fmt(ot)} → {row.CompletedLeaves} of {row.LeafCount}";
                report.Rows.Add(r);
            }

            var dprDate = report.DprDate;
            if (dprDate is not null && string.CompareOrdinal((string)root["asOf"] ?? "", dprDate) < 0 && root.ToJsonString() != before) root["asOf"] = dprDate;
            var json = root.ToJsonString();
            if (json == before && content is not null) return;
            if (content is null) { content = new SiteContent { Key = "ui-overrides" }; db.SiteContents.Add(content); }
            content.Json = json; content.UpdatedBy = principal?.Identity?.Name ?? "system"; content.UpdatedAt = DateTime.UtcNow;
            Audit.Add(db, principal, existed ? "content-update" : "content-create", "SiteContent:ui-overrides", null, existed ? before : null, json);
            await db.SaveChangesAsync();
        }

        static double? Dbl(JsonNode n) { try { return n is null ? null : n.GetValue<double>(); } catch { return null; } }

        // ------------------------------------------------------------------ issues and elements

        static readonly (string Rx, string Code)[] IssueItems =
        [
            (@"tree", "6"), (@"utility", "5"), (@"gad|approval|drawing", "3"), (@"\bgti\b|geo\s*tech", "1.3"), (@"land|acquisition", "4"), (@"dismant", "7"), (@"pile", "8.1"),
        ];

        async Task Issues(PMCSSPDbContext db, ClaimsPrincipal principal, Extract ioc, DateOnly date, List<WorkItem> items, DprSyncReport report)
        {
            var open = await db.Issues.Where(i => i.RaisedBy == Source).ToListAsync();
            var seen = new HashSet<int>();
            foreach (var o in ioc.Obs)
            {
                var title = Regex.Replace(o.Text, @"\s+", " ").Trim();
                if (title.Length > 300) title = title[..300];
                var details = $"Key observation in the DPR of {date:dd-MM-yyyy} ({o.Sheet} row {o.Line}). Status: {(string.IsNullOrWhiteSpace(o.Status) ? "—" : o.Status.Trim())}";
                if (details.Length > 2000) details = details[..2000];
                var code = IssueItems.FirstOrDefault(x => Regex.IsMatch(title, x.Rx, RegexOptions.IgnoreCase)).Code;
                var wid = code is null ? null : items.FirstOrDefault(w => w.Code == code)?.Id;
                var i = open.FirstOrDefault(x => string.Equals(x.Title, title, StringComparison.OrdinalIgnoreCase));
                var r = new DprSyncRow { Key = "ioc", Sheet = o.Sheet, Label = $"Key observation: {title} (row {o.Line})", ItemCode = code, ItemName = "issue" };
                if (i is null)
                {
                    i = new Issue { Title = title, Details = details, Severity = "Medium", RaisedOn = date, RaisedBy = Source, WorkItemId = wid };
                    db.Issues.Add(i); await db.SaveChangesAsync();
                    Audit.Add(db, principal, "issue-create", "Issue", i.Id, null, new { i.Title, i.Details, Source });
                    r.Status = "updated"; r.Message = "issue raised: " + (o.Status ?? "");
                }
                else
                {
                    var changed = i.Details != details || i.ClosedOn is not null;
                    if (changed)
                    {
                        Audit.Add(db, principal, "issue-update", "Issue", i.Id, new { i.Details, i.ClosedOn }, new { Details = details, ClosedOn = (DateOnly?)null, Source });
                        i.Details = details; i.ClosedOn = null; i.WorkItemId ??= wid;
                    }
                    r.Status = changed ? "updated" : "unchanged"; r.Message = (changed ? "issue updated: " : "issue open: ") + (o.Status ?? "");
                }
                seen.Add(i.Id);
                report.Rows.Add(r);
            }
            foreach (var i in open.Where(i => i.ClosedOn is null && !seen.Contains(i.Id) && i.Id != 0))
            {
                Audit.Add(db, principal, "issue-close", "Issue", i.Id, new { i.ClosedOn }, new { ClosedOn = date, Reason = "no longer among the DPR's key observations" });
                i.ClosedOn = date;
                report.Rows.Add(new DprSyncRow { Key = "ioc", Sheet = "DPR Abst.", Label = $"Key observation: {i.Title}", ItemName = "issue", Status = "updated", Message = "issue closed: no longer among the DPR's key observations" });
            }
            await db.SaveChangesAsync();
        }

        async Task ElementsContent(PMCSSPDbContext db, ClaimsPrincipal principal, Extract pms, Extract ioc, DprSyncReport report)
        {
            if (pms.Elements is null) return;
            var el = pms.Elements.DeepClone().AsObject();
            if (ioc.Elements?["castOn"] is JsonObject cast && el["piers"] is JsonObject piers)
                foreach (var kv in cast)
                {
                    var sp = kv.Key.Split(' ', 2);
                    if (piers[sp[0]]?["piles"] is JsonArray arr && arr.FirstOrDefault(p => (string)p!["id"] == sp[1]) is JsonObject pile) pile["castOn"] = kv.Value!.GetValue<string>();
                }
            el["dprDate"] = report.DprDate;
            var json = el.ToJsonString();
            var c = await db.SiteContents.FirstOrDefaultAsync(x => x.Key == "dpr-elements");
            var r = new DprSyncRow
            {
                Key = "pms", Sheet = "IOC PIle Quantity", Label = "Piles, pile caps and piers per pier (PDM-1…)", ItemCode = "8.1", ItemName = "construction 3D / site content dpr-elements",
                Value = (int?)el["piles"]?["finished"], Unit = "piles", After = (int?)el["piles"]?["finished"],
            };
            if (c is not null && c.Json == json) { r.Status = "unchanged"; r.Message = "per-pier figures unchanged"; report.Rows.Add(r); return; }
            if (c is null) { c = new SiteContent { Key = "dpr-elements" }; db.SiteContents.Add(c); }
            else r.Before = TryPiles(c.Json);
            Audit.Add(db, principal, c.Json is null ? "content-create" : "content-update", "SiteContent:dpr-elements", null, c.Json is null ? null : "(per-pier DPR figures)", $"{el["piers"]?.AsObject().Count} piers, {el["piles"]?["finished"]} of {el["piles"]?["total"]} piles finished");
            c.Json = json; c.UpdatedBy = principal?.Identity?.Name ?? "system"; c.UpdatedAt = DateTime.UtcNow;
            r.Status = "updated"; r.Message = $"{el["piers"]?.AsObject().Count} piers: {el["piles"]?["finished"]} of {el["piles"]?["total"]} listed piles finished";
            report.Rows.Add(r);
            await db.SaveChangesAsync();
        }

        static double? TryPiles(string json) { try { return (int?)JsonNode.Parse(json)?["piles"]?["finished"]; } catch { return null; } }
    }
}

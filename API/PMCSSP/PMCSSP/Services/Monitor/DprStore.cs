using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using ClosedXML.Excel;

namespace PMCSSP.Services.Monitor
{
    // ------------------------------------------------------------------ DTOs (camelCase on the wire)

    public sealed record DprSheetInfo(string Name, int Rows, int Cols);
    public sealed record DprWorkbookDto(string Key, string Title, string FileName, DateTime? UpdatedAt, string UpdatedBy, List<DprSheetInfo> Sheets);
    public sealed record DprMerge(int R, int C, int Rs, int Cs);

    public sealed class DprStyle
    {
        // only the formatting a cell has is sent (the rest are left out of the JSON)
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public bool? B { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public bool? I { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public string Bg { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public string Fg { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public string Al { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public string Va { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public bool? Wrap { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public double? Fs { get; set; }
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)] public bool? Bd { get; set; }
        public string Key() => $"{B}|{I}|{Bg}|{Fg}|{Al}|{Va}|{Wrap}|{Fs}|{Bd}";
    }

    public sealed class DprCell
    {
        public int R { get; set; }
        public int C { get; set; }
        public string V { get; set; }
        public object Raw { get; set; }
        public string F { get; set; }
        public int S { get; set; }
        public string T { get; set; }
    }

    public sealed class DprSheetDto
    {
        public string Name { get; set; }
        public int Rows { get; set; }
        public int Cols { get; set; }
        public List<double> ColWidths { get; set; } = new();
        public List<double> RowHeights { get; set; } = new();
        public int FrozenRows { get; set; }
        public int FrozenCols { get; set; }
        /// <summary>The workbook's default font size (pt): a style's Fs is sent only when it differs from this.</summary>
        public double FontSize { get; set; } = 11;
        public List<DprMerge> Merges { get; set; } = new();
        public List<DprStyle> Styles { get; set; } = new();
        public List<DprCell> Cells { get; set; } = new();
        public string Version { get; set; }
        public List<string> Warnings { get; set; } = new();
        /// <summary>0-based rows / columns hidden in Excel: they are sent at their normal size (and only marked in the headers).</summary>
        public List<int> HiddenRows { get; set; } = new();
        public List<int> HiddenCols { get; set; } = new();
    }

    public sealed record DprEdit(int R, int C, string Value);
    public sealed record DprCellsRequest(string Sheet, string Version, List<DprEdit> Edits);
    public sealed record DprRowsRequest(string Sheet, string Version, int At, int Count, bool Delete);
    public sealed record DprHistoryItem(DateTime At, string User, string Key, string Sheet, string Cell, string Before, string After, string Kind);

    /// <summary>Thrown when an edit is based on an older version of the workbook (HTTP 409).</summary>
    public sealed class DprConflictException(string message) : Exception(message);
    /// <summary>A request the store cannot carry out (HTTP 400 / 404).</summary>
    public sealed class DprBadRequestException(string message, bool notFound = false) : Exception(message) { public bool NotFound { get; } = notFound; }

    /// <summary>The result of changing a workbook: the edited sheet, the other sheets that changed through formulas.</summary>
    public sealed record DprChange(DprSheetDto Sheet, List<string> ChangedSheets);

    /// <summary>
    /// The two daily progress report (DPR) workbooks an administrator edits on the website as sheets:
    /// "DPR Details for PMS" (key pms) and "IOC Rotary Flyover DPR" (key ioc). The files live in {ContentRoot}/App_Data/dpr/
    /// (first copied from Seed/dpr/); each workbook is loaded once, on first use, and kept in memory behind its own lock.
    /// Every save keeps a timestamped copy of the file before the change in App_Data/dpr/history/ and appends to
    /// App_Data/dpr/history.jsonl (user, time, sheet, cell, value before and after).
    /// </summary>
    public sealed class DprStore
    {
        public sealed record Def(string Key, string Title, string StoreName, string DefaultFileName);
        public static readonly Def[] Defs =
        [
            new("pms", "DPR Details for PMS", "pms.xlsx", "DPR Details for PMS.xlsx"),
            new("ioc", "IOC Rotary Flyover DPR", "ioc.xlsx", "IOC Rotary Flyover DPR 11.12.2026.xlsx"),
        ];
        const int KeepBackups = 60;

        sealed class Meta { public string FileName { get; set; } public DateTime? UpdatedAt { get; set; } public string UpdatedBy { get; set; } }

        sealed class Book
        {
            public Def Def;
            public readonly SemaphoreSlim Lock = new(1, 1);
            public XLWorkbook Wb;
            /// <summary>The bytes the workbook was read from: ClosedXML writes a save over a copy of its source, so it stays open.</summary>
            public MemoryStream Source;
            public string Version;
            public Meta Meta;
            /// <summary>Formulas ClosedXML could not evaluate: "Sheet!A1" -> the reason (the value Excel saved is kept).</summary>
            public readonly Dictionary<string, string> FormulaWarnings = new();
            /// <summary>The value Excel saved for such a formula ("Sheet!A1"), shown instead of the server's error.</summary>
            public readonly Dictionary<string, XLCellValue> Pinned = new();
            /// <summary>Theme colours by ClosedXML's XLThemeColor (Background1 = lt1, Text1 = dk1, …), read from the file's theme.</summary>
            public Dictionary<XLThemeColor, System.Drawing.Color> Theme = new();
        }

        readonly Dictionary<string, Book> books;
        readonly ILogger<DprStore> log;
        readonly object historyLock = new();
        public string Dir { get; }
        public string HistoryDir => Path.Combine(Dir, "history");
        string HistoryFile => Path.Combine(Dir, "history.jsonl");
        readonly string seedDir;
        static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

        public DprStore(IWebHostEnvironment env, ILogger<DprStore> log)
        {
            this.log = log;
            Dir = Path.Combine(env.ContentRootPath, "App_Data", "dpr");
            seedDir = Path.Combine(env.ContentRootPath, "Seed", "dpr");
            if (!Directory.Exists(seedDir)) seedDir = Path.Combine(AppContext.BaseDirectory, "Seed", "dpr");
            books = Defs.ToDictionary(d => d.Key, d => new Book { Def = d });
        }

        public static bool IsKey(string key) => Defs.Any(d => d.Key == key);
        public Def DefOf(string key) => books.TryGetValue(key ?? "", out var b) ? b.Def : throw new DprBadRequestException($"Unknown workbook '{key}'.", true);
        public string PathOf(string key) => Path.Combine(Dir, DefOf(key).StoreName);

        // ------------------------------------------------------------------ files

        void EnsureFile(Def d)
        {
            Directory.CreateDirectory(Dir);
            Directory.CreateDirectory(HistoryDir);
            var path = Path.Combine(Dir, d.StoreName);
            if (File.Exists(path)) return;
            var seed = Path.Combine(seedDir, d.StoreName);
            if (!File.Exists(seed)) throw new DprBadRequestException($"The workbook file {d.StoreName} is missing (not in {seedDir}).", true);
            File.Copy(seed, path);
            log.LogInformation("DPR workbook {Key}: first copy from {Seed}", d.Key, seed);
        }

        Meta ReadMeta(Def d)
        {
            var p = Path.Combine(Dir, d.Key + ".meta.json");
            Meta m = null;
            try { if (File.Exists(p)) m = JsonSerializer.Deserialize<Meta>(File.ReadAllText(p), Json); } catch { }
            m ??= new Meta();
            m.FileName ??= d.DefaultFileName;
            m.UpdatedAt ??= File.GetLastWriteTimeUtc(Path.Combine(Dir, d.StoreName));
            return m;
        }

        void WriteMeta(Def d, Meta m) => File.WriteAllText(Path.Combine(Dir, d.Key + ".meta.json"), JsonSerializer.Serialize(m, Json));

        static string VersionOf(string path) => File.GetLastWriteTimeUtc(path).Ticks.ToString("x") + "-" + new FileInfo(path).Length.ToString("x");

        /// <summary>Loads the workbook on first use (the 25 MB one takes a few seconds), under the book's lock.</summary>
        void EnsureLoaded(Book b)
        {
            if (b.Wb is not null) return;
            EnsureFile(b.Def);
            var path = Path.Combine(Dir, b.Def.StoreName);
            var sw = Stopwatch.StartNew();
            (b.Wb, b.Source) = Open(path);
            b.Theme = ReadTheme(path);
            b.Version = VersionOf(path);
            b.Meta = ReadMeta(b.Def);
            b.FormulaWarnings.Clear(); b.Pinned.Clear();
            log.LogInformation("DPR workbook {Key} loaded in {Ms} ms ({Size:0.0} MB)", b.Def.Key, sw.ElapsedMilliseconds, new FileInfo(path).Length / 1048576.0);
        }

        static (XLWorkbook, MemoryStream) Open(string path)
        {
            var ms = new MemoryStream(File.ReadAllBytes(path));
            try { return (new XLWorkbook(ms), ms); }
            catch { ms.Dispose(); throw; }
        }

        /// <summary>Drops the workbook from memory (after a failed change), so it is read again from the last saved file.</summary>
        static void Discard(Book b)
        {
            try { b.Wb?.Dispose(); } catch { }
            b.Source?.Dispose();
            b.Wb = null; b.Source = null;
        }

        async Task<T> With<T>(string key, Func<Book, T> body)
        {
            if (!books.TryGetValue(key ?? "", out var b)) throw new DprBadRequestException($"Unknown workbook '{key}'.", true);
            await b.Lock.WaitAsync();
            try { EnsureLoaded(b); return body(b); }
            catch (Exception ex) when (ex is not DprConflictException and not DprBadRequestException)
            {
                // a change that failed half way must not stay in memory
                log.LogError(ex, "DPR workbook {Key}: change failed; reloading the last saved file", key);
                Discard(b);
                throw;
            }
            finally { b.Lock.Release(); }
        }

        /// <summary>Runs <paramref name="read"/> on the loaded workbook (read only), under its lock.</summary>
        public Task<T> ReadAsync<T>(string key, Func<XLWorkbook, T> read) => With(key, b => read(b.Wb));

        public Task<string> VersionAsync(string key) => With(key, b => b.Version);

        // ------------------------------------------------------------------ listing and reading

        public async Task<List<DprWorkbookDto>> ListAsync()
        {
            var list = new List<DprWorkbookDto>();
            foreach (var d in Defs) list.Add(await With(d.Key, Info));
            return list;
        }

        public Task<DprWorkbookDto> InfoAsync(string key) => With(key, Info);

        DprWorkbookDto Info(Book b) => new(b.Def.Key, b.Def.Title, b.Meta.FileName,
            b.Meta.UpdatedAt is DateTime t ? DateTime.SpecifyKind(t, DateTimeKind.Utc) : null, b.Meta.UpdatedBy,
            b.Wb.Worksheets.Select(w => { var (r, c) = Extent(w); return new DprSheetInfo(w.Name, r, c); }).ToList());

        public Task<DprSheetDto> SheetAsync(string key, string name) => With(key, b => Build(b, Sheet(b, name)));

        static IXLWorksheet Sheet(Book b, string name)
        {
            if (string.IsNullOrWhiteSpace(name)) throw new DprBadRequestException("Give the sheet name.");
            return b.Wb.Worksheets.FirstOrDefault(w => w.Name == name)
                ?? b.Wb.Worksheets.FirstOrDefault(w => string.Equals(w.Name.Trim(), name.Trim(), StringComparison.OrdinalIgnoreCase))
                ?? throw new DprBadRequestException($"There is no sheet '{name}' in {b.Def.Title}.", true);
        }

        /// <summary>Whether a cell holds anything: a value or a formula.</summary>
        static bool HasContent(IXLCell c)
        {
            if (c.HasFormula) return true;
            var v = c.CachedValue;
            return !(v.IsBlank || (v.IsText && v.GetText().Length == 0));
        }

        /// <summary>Formatting that shows on an empty cell: a fill or a border.</summary>
        static bool VisibleStyle(IXLStyle s)
        {
            if (s.Fill.PatternType != XLFillPatternValues.None) return true;
            var b = s.Border;
            return b.LeftBorder != XLBorderStyleValues.None || b.RightBorder != XLBorderStyleValues.None
                || b.TopBorder != XLBorderStyleValues.None || b.BottomBorder != XLBorderStyleValues.None;
        }

        /// <summary>Last row / column (1-based) that holds a value, a fill or a border, or a merge starting at such a cell.</summary>
        static (int Rows, int Cols) Extent(IXLWorksheet ws)
        {
            int mr = 0, mc = 0;
            foreach (var c in ws.CellsUsed(XLCellsUsedOptions.Contents))
            {
                var a = c.Address; if (a.RowNumber > mr) mr = a.RowNumber; if (a.ColumnNumber > mc) mc = a.ColumnNumber;
            }
            // formatted empty cells count only up to a little past the content (the IOC sheets carry borders down to row 1000)
            int fr = mr, fc = mc;
            foreach (var c in ws.CellsUsed(XLCellsUsedOptions.AllFormats))
            {
                var a = c.Address;
                if (a.RowNumber <= fr && a.ColumnNumber <= fc) continue;
                if (a.RowNumber > mr + 3 || a.ColumnNumber > mc + 3) continue;
                if (!VisibleStyle(c.Style)) continue;
                if (a.RowNumber > fr) fr = a.RowNumber; if (a.ColumnNumber > fc) fc = a.ColumnNumber;
            }
            foreach (var m in ws.MergedRanges)
            {
                var tl = m.RangeAddress.FirstAddress; var br = m.RangeAddress.LastAddress;
                if (tl.RowNumber > Math.Max(fr, 1) || tl.ColumnNumber > Math.Max(fc, 1)) continue;
                // a merged block that starts in the content is kept whole (Authority Assistance wraps its text across C:N), within reason
                if (br.RowNumber > fr) fr = Math.Min(br.RowNumber, mr + 60);
                if (br.ColumnNumber > fc) fc = Math.Min(br.ColumnNumber, mc + 30);
            }
            return (fr, fc);
        }

        /// <summary>The colour scheme of xl/theme/theme1.xml (Excel's theme indexes: 0 lt1, 1 dk1, 2 lt2, 3 dk2, 4-9 accents, 10-11 links).</summary>
        static Dictionary<XLThemeColor, System.Drawing.Color> ReadTheme(string path)
        {
            var d = new Dictionary<XLThemeColor, System.Drawing.Color>
            {
                [XLThemeColor.Background1] = System.Drawing.Color.White, [XLThemeColor.Text1] = System.Drawing.Color.Black,
                [XLThemeColor.Background2] = System.Drawing.ColorTranslator.FromHtml("#E7E6E6"), [XLThemeColor.Text2] = System.Drawing.ColorTranslator.FromHtml("#44546A"),
            };
            try
            {
                using var zip = System.IO.Compression.ZipFile.OpenRead(path);
                var e = zip.GetEntry("xl/theme/theme1.xml"); if (e is null) return d;
                using var st = e.Open();
                var x = System.Xml.Linq.XDocument.Load(st);
                System.Xml.Linq.XNamespace a = "http://schemas.openxmlformats.org/drawingml/2006/main";
                var scheme = x.Descendants(a + "clrScheme").FirstOrDefault(); if (scheme is null) return d;
                System.Drawing.Color? C(string n)
                {
                    var el = scheme.Element(a + n)?.Elements().FirstOrDefault(); if (el is null) return null;
                    var v = el.Name.LocalName == "sysClr" ? (string)el.Attribute("lastClr") : (string)el.Attribute("val");
                    return v is { Length: 6 } ? System.Drawing.ColorTranslator.FromHtml("#" + v) : null;
                }
                var map = new (XLThemeColor, string)[]
                {
                    (XLThemeColor.Background1, "lt1"), (XLThemeColor.Text1, "dk1"), (XLThemeColor.Background2, "lt2"), (XLThemeColor.Text2, "dk2"),
                    (XLThemeColor.Accent1, "accent1"), (XLThemeColor.Accent2, "accent2"), (XLThemeColor.Accent3, "accent3"), (XLThemeColor.Accent4, "accent4"),
                    (XLThemeColor.Accent5, "accent5"), (XLThemeColor.Accent6, "accent6"), (XLThemeColor.Hyperlink, "hlink"), (XLThemeColor.FollowedHyperlink, "folHlink"),
                };
                foreach (var (k, n) in map) if (C(n) is System.Drawing.Color c) d[k] = c;
            }
            catch { }
            return d;
        }

        static string Hex(XLColor c, Dictionary<XLThemeColor, System.Drawing.Color> theme)
        {
            try
            {
                if (c is null || !c.HasValue) return null;
                System.Drawing.Color col;
                if (c.ColorType == XLColorType.Theme)
                {
                    if (!theme.TryGetValue(c.ThemeColor, out col)) return null;
                    var tint = c.ThemeTint;
                    if (Math.Abs(tint) > 1e-6)
                    {
                        int T(int v) => (int)Math.Round(tint < 0 ? v * (1 + tint) : v + (255 - v) * tint);
                        col = System.Drawing.Color.FromArgb(Math.Clamp(T(col.R), 0, 255), Math.Clamp(T(col.G), 0, 255), Math.Clamp(T(col.B), 0, 255));
                    }
                }
                else col = c.Color;
                return $"#{col.R:x2}{col.G:x2}{col.B:x2}";
            }
            catch { return null; }
        }

        static DprStyle StyleOf(IXLStyle s, Dictionary<XLThemeColor, System.Drawing.Color> wb, double defaultSize)
        {
            var st = new DprStyle();
            if (s.Font.Bold) st.B = true;
            if (s.Font.Italic) st.I = true;
            if (s.Fill.PatternType != XLFillPatternValues.None)
            {
                var bg = Hex(s.Fill.BackgroundColor, wb) ?? Hex(s.Fill.PatternColor, wb);
                if (bg is not null && bg != "#ffffff") st.Bg = bg;
            }
            var fg = Hex(s.Font.FontColor, wb);
            if (fg is not null && fg != "#000000") st.Fg = fg;
            st.Al = s.Alignment.Horizontal switch
            {
                XLAlignmentHorizontalValues.Left => "left", XLAlignmentHorizontalValues.Center or XLAlignmentHorizontalValues.CenterContinuous => "center",
                XLAlignmentHorizontalValues.Right => "right", XLAlignmentHorizontalValues.Justify or XLAlignmentHorizontalValues.Distributed or XLAlignmentHorizontalValues.Fill => "left",
                _ => null,
            };
            st.Va = s.Alignment.Vertical switch { XLAlignmentVerticalValues.Top => "top", XLAlignmentVerticalValues.Center or XLAlignmentVerticalValues.Justify or XLAlignmentVerticalValues.Distributed => "middle", _ => null };
            if (s.Alignment.WrapText) st.Wrap = true;
            if (Math.Abs(s.Font.FontSize - defaultSize) > 0.01) st.Fs = s.Font.FontSize;
            var b = s.Border;
            if (b.LeftBorder != XLBorderStyleValues.None || b.RightBorder != XLBorderStyleValues.None || b.TopBorder != XLBorderStyleValues.None || b.BottomBorder != XLBorderStyleValues.None) st.Bd = true;
            return st;
        }

        /// <summary>The value a cell shows: a formula's value, or the value Excel saved when ClosedXML cannot evaluate it.</summary>
        static XLCellValue ValueOf(Book b, IXLCell c, List<string> warnings)
        {
            if (!c.HasFormula) return c.CachedValue;
            var at = $"{c.Worksheet.Name}!{c.Address.ToStringRelative()}";
            if (b.FormulaWarnings.TryGetValue(at, out var w)) { warnings?.Add(w); return b.Pinned.TryGetValue(at, out var pv) ? pv : c.CachedValue; }
            if (!c.NeedsRecalculation) return c.CachedValue;
            try { return c.Value; }
            catch (Exception ex)
            {
                var msg = $"{at}: ={c.FormulaA1} could not be evaluated ({ex.Message}); showing the value last saved by Excel.";
                b.FormulaWarnings[at] = msg; warnings?.Add(msg);
                return c.CachedValue;
            }
        }

        /// <summary>
        /// The text Excel shows for a cell. ClosedXML's GetFormattedString differs from Excel in three ways that showed on the
        /// DPR sheets, so those are done here: (1) the built-in short date (format 14) follows the PC's locale in Excel, which
        /// on the site's Indian Windows PCs is dd-mm-yyyy, not m/d/yyyy; (2) Excel rounds a number to 15 significant digits and
        /// then half away from zero (903.775 shows 903.78, not 903.77); (3) "General" shows at most 11 characters
        /// (8.816666667, not 8.81666666666667).
        /// </summary>
        static string Formatted(IXLCell c, XLCellValue v)
        {
            try
            {
                var nf = c.Style.NumberFormat; int id = nf.NumberFormatId; var fmt = nf.Format;
                if (v.Type == XLDataType.DateTime && string.IsNullOrEmpty(fmt) && (id == 14 || id == 22))
                    return v.GetDateTime().ToString(id == 14 ? "dd-MM-yyyy" : "dd-MM-yyyy HH:mm", CultureInfo.InvariantCulture);
                if (v.Type == XLDataType.Number)
                {
                    double x = v.GetNumber();
                    if (Math.Abs(x) < 1e-9) x = 0; // Excel's floating-point leftovers (-2.5E-14) show as 0.000, never "-0.000" (user, 13-12-2026)
                    var code = !string.IsNullOrEmpty(fmt) ? fmt : BuiltInNumberFormat(id);
                    if (code == "General") return General(x);
                    if (code is not null)
                    {
                        var f = new ExcelNumberFormat.NumberFormat(code);
                        if (f.IsValid) return f.Format(ExcelRound(x, code), CultureInfo.InvariantCulture);
                    }
                }
                return c.GetFormattedString();
            }
            catch
            {
                return v.Type switch
                {
                    XLDataType.Number => v.GetNumber().ToString("0.##########", CultureInfo.InvariantCulture),
                    XLDataType.DateTime => v.GetDateTime().ToString("dd-MM-yyyy"),
                    XLDataType.Boolean => v.GetBoolean() ? "TRUE" : "FALSE",
                    XLDataType.Error => ErrText(v.GetError()),
                    XLDataType.Blank => "",
                    _ => v.ToString(),
                };
            }
        }

        /// <summary>The code of a built-in number format (id only, no format code in the file); null for the ones left to ClosedXML.</summary>
        static string BuiltInNumberFormat(int id) => id switch
        {
            0 => "General", 1 => "0", 2 => "0.00", 3 => "#,##0", 4 => "#,##0.00", 9 => "0%", 10 => "0.00%", 11 => "0.00E+00",
            37 => "#,##0 ;(#,##0)", 38 => "#,##0 ;[Red](#,##0)", 39 => "#,##0.00;(#,##0.00)", 40 => "#,##0.00;[Red](#,##0.00)", 48 => "##0.0E+0",
            _ => null,
        };

        /// <summary>
        /// The number as Excel rounds it for display: to 15 significant digits (the decimal conversion does that), then to the
        /// format's decimals half away from zero. A value that rounds to zero keeps its sign (Excel shows -0.000 for -2E-14).
        /// </summary>
        static double ExcelRound(double x, string code)
        {
            try
            {
                // the first section, without quoted text, escaped characters and [..] parts
                var sec = Regex.Replace(code, "\"[^\"]*\"|\\\\.|\\[[^\\]]*\\]|_.|\\*.", "").Split(';')[0];
                if (sec.IndexOfAny(['E', 'e', '/']) >= 0) return x;
                int dot = sec.IndexOf('.'), n = 0;
                if (dot >= 0) for (int i = dot + 1; i < sec.Length && (sec[i] is '0' or '#' or '?'); i++) n++;
                int pct = sec.Count(ch => ch == '%');
                decimal m = 1; for (int i = 0; i < pct; i++) m *= 100;
                var r = (double)(Math.Round((decimal)x * m, n, MidpointRounding.AwayFromZero) / m);
                return r == 0 && x < 0 ? x : r;
            }
            catch { return x; }   // beyond decimal's range
        }

        /// <summary>Excel's "General" in a cell: at most 11 characters (10 significant digits with a decimal point), else 1.23457E+11.</summary>
        static string General(double x)
        {
            if (x == 0) return "0";
            double a = Math.Abs(x);
            if (a >= 1e11 || a < 1e-9) return x.ToString("0.#####E+00", CultureInfo.InvariantCulture);
            decimal d = (decimal)x; // 15 significant digits
            for (int n = 10; n >= 0; n--)
            {
                var s = Math.Round(d, n, MidpointRounding.AwayFromZero).ToString("0." + new string('#', Math.Max(n, 1)), CultureInfo.InvariantCulture).TrimEnd('.');
                if (s.TrimStart('-').Length <= 11) return s == "-0" ? "0" : s;
            }
            return Math.Round(d, 0, MidpointRounding.AwayFromZero).ToString("0", CultureInfo.InvariantCulture);
        }

        static string ErrText(XLError e) => e switch
        {
            XLError.DivisionByZero => "#DIV/0!", XLError.CellReference => "#REF!", XLError.IncompatibleValue => "#VALUE!", XLError.NameNotRecognized => "#NAME?",
            XLError.NoValueAvailable => "#N/A", XLError.NullValue => "#NULL!", XLError.NumberInvalid => "#NUM!", _ => "#ERROR",
        };

        static DprSheetDto Build(Book b, IXLWorksheet ws)
        {
            var (rows, cols) = Extent(ws);
            var dto = new DprSheetDto { Name = ws.Name, Rows = rows, Cols = cols, Version = b.Version };
            var wb = b.Wb;
            double defSize = wb.Style.Font.FontSize;
            dto.FontSize = defSize;
            for (int c = 1; c <= cols; c++)
            {
                var col = ws.Column(c);
                dto.ColWidths.Add(Math.Round(col.Width * 7 + 5)); // hidden columns are shown at their normal width (user request 13-12-2026)
                if (col.IsHidden) dto.HiddenCols.Add(c - 1);
            }
            for (int r = 1; r <= rows; r++)
            {
                var row = ws.Row(r);
                dto.RowHeights.Add(Math.Round(row.Height * 4 / 3.0)); // hidden rows are shown at their normal height (user request 13-12-2026)
                if (row.IsHidden) dto.HiddenRows.Add(r - 1);
            }
            dto.FrozenRows = ws.SheetView.SplitRow;
            dto.FrozenCols = ws.SheetView.SplitColumn;
            foreach (var m in ws.MergedRanges)
            {
                var tl = m.RangeAddress.FirstAddress; var br = m.RangeAddress.LastAddress;
                if (tl.RowNumber > rows || tl.ColumnNumber > cols) continue;
                int lr = Math.Min(br.RowNumber, rows), lc = Math.Min(br.ColumnNumber, cols);
                dto.Merges.Add(new DprMerge(tl.RowNumber - 1, tl.ColumnNumber - 1, lr - tl.RowNumber + 1, lc - tl.ColumnNumber + 1));
            }

            var styleIndex = new Dictionary<string, int>();
            dto.Styles.Add(new DprStyle()); styleIndex[new DprStyle().Key()] = 0;
            var warnings = new List<string>();
            foreach (var c in ws.CellsUsed(XLCellsUsedOptions.All).OrderBy(x => x.Address.RowNumber).ThenBy(x => x.Address.ColumnNumber))
            {
                int r = c.Address.RowNumber, k = c.Address.ColumnNumber;
                if (r > rows || k > cols) continue;
                bool content = HasContent(c);
                var st = StyleOf(c.Style, b.Theme, defSize);
                var sk = st.Key();
                if (!content && sk == dto.Styles[0].Key()) continue;
                if (!styleIndex.TryGetValue(sk, out var si)) { si = dto.Styles.Count; dto.Styles.Add(st); styleIndex[sk] = si; }
                var cell = new DprCell { R = r - 1, C = k - 1, S = si, F = c.HasFormula ? c.FormulaA1 : null };
                var v = content ? ValueOf(b, c, warnings) : Blank.Value;
                switch (v.Type)
                {
                    case XLDataType.Blank: cell.T = "z"; cell.Raw = null; cell.V = ""; break;
                    case XLDataType.Boolean: cell.T = "b"; cell.Raw = v.GetBoolean(); cell.V = Formatted(c, v); break;
                    case XLDataType.Number: cell.T = "n"; cell.Raw = v.GetNumber(); cell.V = Formatted(c, v); break;
                    case XLDataType.Text: cell.T = "s"; cell.Raw = v.GetText(); cell.V = v.GetText(); break;
                    case XLDataType.Error: cell.T = "e"; cell.Raw = ErrText(v.GetError()); cell.V = ErrText(v.GetError()); break;
                    case XLDataType.DateTime:
                        {
                            var d = v.GetDateTime(); cell.T = "d";
                            cell.Raw = d.TimeOfDay == TimeSpan.Zero ? d.ToString("yyyy-MM-dd") : d.ToString("yyyy-MM-ddTHH:mm:ss");
                            cell.V = Formatted(c, v); break;
                        }
                    case XLDataType.TimeSpan: cell.T = "d"; cell.Raw = v.GetTimeSpan().ToString(); cell.V = Formatted(c, v); break;
                }
                dto.Cells.Add(cell);
            }
            dto.Warnings = warnings.Distinct().ToList();
            return dto;
        }

        // ------------------------------------------------------------------ changes

        static readonly string[] DateFormats = ["dd-MM-yyyy", "d-M-yyyy", "dd.MM.yyyy", "d.M.yyyy", "yyyy-MM-dd"];

        /// <summary>Puts a typed value into a cell: "" clears, "=…" is a formula, numbers and dates are stored as such, the rest as text.</summary>
        static void SetCell(IXLCell c, string value)
        {
            value ??= "";
            if (value.Length == 0) { c.Clear(XLClearOptions.Contents); return; }
            if (value.StartsWith('=') && value.Length > 1) { c.FormulaA1 = value[1..]; return; }
            var t = value.Trim();
            if (Regex.IsMatch(t, @"^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?$") && t.Any(char.IsDigit)
                && double.TryParse(t.Replace(",", ""), NumberStyles.Float, CultureInfo.InvariantCulture, out var n))
            {
                c.Value = n; return;
            }
            if (DateTime.TryParseExact(t, DateFormats, CultureInfo.InvariantCulture, DateTimeStyles.None, out var d))
            {
                var fmt = c.Style.NumberFormat.Format; var id = c.Style.NumberFormat.NumberFormatId;
                bool isDateFmt = (id >= 14 && id <= 22) || Regex.IsMatch(fmt ?? "", "[dy]", RegexOptions.IgnoreCase);
                c.Value = d;
                if (!isDateFmt) c.Style.NumberFormat.Format = value.Contains('.') ? "dd.mm.yyyy" : value.Length == 10 && value[4] == '-' ? "yyyy-mm-dd" : "dd-mm-yyyy";
                return;
            }
            c.Value = value;
        }

        static string Show(IXLCell c)
        {
            try
            {
                if (c.HasFormula) return "=" + c.FormulaA1;
                var v = c.CachedValue;
                return v.Type switch
                {
                    XLDataType.Blank => "",
                    XLDataType.Number => v.GetNumber().ToString("0.##########", CultureInfo.InvariantCulture),
                    XLDataType.DateTime => v.GetDateTime().ToString("dd-MM-yyyy"),
                    XLDataType.Boolean => v.GetBoolean() ? "TRUE" : "FALSE",
                    XLDataType.Error => ErrText(v.GetError()),
                    _ => v.ToString(),
                };
            }
            catch { return ""; }
        }

        static bool Same(XLCellValue a, XLCellValue b)
        {
            if (a.IsNumber && b.IsNumber) { double x = a.GetNumber(), y = b.GetNumber(); return Math.Abs(x - y) <= 1e-9 * Math.Max(1, Math.Max(Math.Abs(x), Math.Abs(y))); }
            return Snap(a) == Snap(b);
        }

        static string Snap(XLCellValue v) => v.Type switch
        {
            XLDataType.Number => v.GetNumber().ToString("R", CultureInfo.InvariantCulture),
            XLDataType.Error => ErrText(v.GetError()),
            _ => v.ToString(),
        };

        /// <summary>
        /// Recalculates every formula after a change. A formula ClosedXML cannot evaluate keeps the value Excel saved (listed in
        /// the warnings) instead of turning into an error. Returns the sheets whose formula values changed.
        /// </summary>
        void Recalculate(Book b, Dictionary<(string, string), XLCellValue> before)
        {
            try { b.Wb.RecalculateAllFormulas(); }
            catch (Exception ex) { log.LogWarning(ex, "DPR {Key}: RecalculateAllFormulas failed; evaluating cell by cell", b.Def.Key); }
            foreach (var ws in b.Wb.Worksheets)
                foreach (var c in ws.CellsUsed(XLCellsUsedOptions.Contents).Where(x => x.HasFormula))
                {
                    var at = $"{ws.Name}!{c.Address.ToStringRelative()}";
                    XLCellValue now;
                    try { now = c.Value; }
                    catch (Exception ex)
                    {
                        if (before.TryGetValue((ws.Name, c.Address.ToStringRelative()), out var old)) b.Pinned[at] = old;
                        b.FormulaWarnings[at] = $"{at}: ={c.FormulaA1} could not be evaluated ({ex.Message}); showing the value last saved by Excel.";
                        continue;
                    }
                    if (now.IsError && before.TryGetValue((ws.Name, c.Address.ToStringRelative()), out var prev) && !prev.IsError && !prev.IsBlank
                        && now.GetError() == XLError.NameNotRecognized)
                    {
                        // a function ClosedXML does not know: keep Excel's value
                        b.Pinned[at] = prev;
                        b.FormulaWarnings[at] = $"{at}: ={c.FormulaA1} uses a function the server cannot evaluate; showing the value last saved by Excel.";
                    }
                    else { b.FormulaWarnings.Remove(at); b.Pinned.Remove(at); }
                }
        }

        static Dictionary<(string, string), XLCellValue> FormulaValues(XLWorkbook wb)
        {
            var d = new Dictionary<(string, string), XLCellValue>();
            foreach (var ws in wb.Worksheets)
                foreach (var c in ws.CellsUsed(XLCellsUsedOptions.Contents).Where(x => x.HasFormula))
                    d[(ws.Name, c.Address.ToStringRelative())] = c.CachedValue;
            return d;
        }

        /// <summary>Saves the workbook: a copy of the file before the change goes to history/ first.</summary>
        void Save(Book b, string user, string fileName = null)
        {
            var path = Path.Combine(Dir, b.Def.StoreName);
            Backup(b.Def, path);
            var tmp = path + ".saving.xlsx";
            var sw = Stopwatch.StartNew();
            b.Wb.SaveAs(tmp);
            File.Move(tmp, path, true);
            b.Version = VersionOf(path);
            b.Meta.UpdatedAt = DateTime.UtcNow; b.Meta.UpdatedBy = user;
            if (fileName is not null) b.Meta.FileName = fileName;
            WriteMeta(b.Def, b.Meta);
            log.LogInformation("DPR workbook {Key} saved in {Ms} ms by {User}", b.Def.Key, sw.ElapsedMilliseconds, user);
        }

        void Backup(Def d, string path)
        {
            if (!File.Exists(path)) return;
            Directory.CreateDirectory(HistoryDir);
            var name = $"{d.Key}-{DateTime.UtcNow:yyyyMMdd-HHmmssfff}.xlsx";
            File.Copy(path, Path.Combine(HistoryDir, name), true);
            // keep the latest copies of each workbook
            foreach (var old in Directory.GetFiles(HistoryDir, d.Key + "-*.xlsx").OrderByDescending(f => f).Skip(KeepBackups))
                try { File.Delete(old); } catch { }
        }

        /// <summary>The DPR date in the IOC file name follows the sheet ("IOC Rotary Flyover DPR 11.12.2026.xlsx").</summary>
        public void RenameForDate(string key, DateOnly date)
        {
            if (!books.TryGetValue(key, out var b) || b.Meta is null) return;
            var n = b.Meta.FileName ?? b.Def.DefaultFileName;
            var m = Regex.Match(n, @"(\d{1,2})([._-])(\d{1,2})\2(\d{4})");
            if (!m.Success) return;
            var sep = m.Groups[2].Value;
            var nn = n[..m.Index] + date.ToString($"dd'{sep}'MM'{sep}'yyyy") + n[(m.Index + m.Length)..];
            if (nn == n) return;
            b.Meta.FileName = nn;
            try { WriteMeta(b.Def, b.Meta); } catch { }
        }

        public async Task<DprChange> EditAsync(string key, DprCellsRequest req, string user)
        {
            if (req is null || req.Edits is null || req.Edits.Count == 0) throw new DprBadRequestException("No changes were sent.");
            if (req.Edits.Count > 5000) throw new DprBadRequestException("Send at most 5,000 cells at a time.");
            return await With(key, b =>
            {
                if (req.Version != b.Version) throw new DprConflictException("The workbook was changed by someone else (or in another tab) since you opened it. Reload the sheet and make your change again.");
                var ws = Sheet(b, req.Sheet);
                var before = FormulaValues(b.Wb);
                var log = new List<DprHistoryItem>();
                foreach (var e in req.Edits)
                {
                    if (e.R < 0 || e.C < 0 || e.R >= 1048576 || e.C >= 16384) throw new DprBadRequestException($"Cell ({e.R}, {e.C}) is outside the sheet.");
                    var c = ws.Cell(e.R + 1, e.C + 1);
                    if (c.IsMerged()) c = c.MergedRange().FirstCell();
                    var old = Show(c);
                    SetCell(c, e.Value);
                    var now = Show(c);
                    if (old != now) log.Add(new DprHistoryItem(DateTime.UtcNow, user, key, ws.Name, c.Address.ToStringRelative(), old, now, "edit"));
                }
                if (log.Count == 0) return new DprChange(Build(b, ws), new List<string>());   // nothing changed: no save
                Recalculate(b, before);
                var changed = ChangedSheets(b.Wb, before, ws.Name);
                Save(b, user);
                AppendHistory(log);
                return new DprChange(Build(b, ws), changed);
            });
        }

        static List<string> ChangedSheets(XLWorkbook wb, Dictionary<(string, string), XLCellValue> before, string except)
        {
            var after = FormulaValues(wb);
            var set = new HashSet<string>();
            foreach (var (k, v) in after)
                if (!before.TryGetValue(k, out var o) || !Same(o, v)) set.Add(k.Item1);
            foreach (var k in before.Keys) if (!after.ContainsKey(k)) set.Add(k.Item1);
            set.Remove(except);
            return wb.Worksheets.Select(w => w.Name).Where(set.Contains).ToList();
        }

        public async Task<DprChange> RowsAsync(string key, DprRowsRequest req, string user)
        {
            if (req is null) throw new DprBadRequestException("Nothing was sent.");
            if (req.Count < 1 || req.Count > 500) throw new DprBadRequestException("Insert or delete 1 to 500 rows at a time.");
            if (req.At < 0 || req.At >= 1048576) throw new DprBadRequestException("The row is outside the sheet.");
            return await With(key, b =>
            {
                if (req.Version != b.Version) throw new DprConflictException("The workbook was changed by someone else (or in another tab) since you opened it. Reload the sheet and try again.");
                var ws = Sheet(b, req.Sheet);
                var before = FormulaValues(b.Wb);
                string what;
                if (req.Delete)
                {
                    var gone = new List<string>();
                    for (int r = req.At + 1; r <= req.At + req.Count; r++)
                    {
                        var vals = ws.Row(r).CellsUsed(XLCellsUsedOptions.Contents).Select(c => $"{c.Address.ToStringRelative()}={Show(c)}").ToList();
                        if (vals.Count > 0) gone.Add(string.Join("; ", vals));
                    }
                    ws.Rows(req.At + 1, req.At + req.Count).Delete();
                    what = gone.Count == 0 ? "(empty rows)" : string.Join(" | ", gone);
                    if (what.Length > 4000) what = what[..4000] + "…";
                }
                else
                {
                    ws.Row(req.At + 1).InsertRowsAbove(req.Count);
                    what = null;
                }
                Recalculate(b, before);
                var changed = ChangedSheets(b.Wb, before, ws.Name);
                Save(b, user);
                var label = req.Count == 1 ? $"{req.At + 1}:{req.At + 1}" : $"{req.At + 1}:{req.At + req.Count}";
                AppendHistory([new DprHistoryItem(DateTime.UtcNow, user, key, ws.Name, label,
                    req.Delete ? what : null, req.Delete ? $"{req.Count} row(s) deleted" : $"{req.Count} row(s) inserted", "rows")]);
                return new DprChange(Build(b, ws), changed);
            });
        }

        /// <summary>Replaces a workbook with an uploaded file (the old one is kept in history/).</summary>
        public async Task<(DprWorkbookDto Info, List<string> Warnings)> ReplaceAsync(string key, Stream upload, string fileName, string user)
        {
            var def = DefOf(key);
            var tmp = Path.Combine(Dir, def.Key + ".upload.xlsx");
            Directory.CreateDirectory(Dir);
            await using (var fs = File.Create(tmp)) await upload.CopyToAsync(fs);
            XLWorkbook wb; MemoryStream src;
            try { (wb, src) = Open(tmp); }
            catch (Exception ex) { File.Delete(tmp); throw new DprBadRequestException("The file could not be read as an Excel workbook (.xlsx): " + ex.Message); }
            var warnings = new List<string>();
            var expected = key == "pms" ? new[] { "DPR For PMS", "IOC PIle Quantity", "IOC Pile Cap Quantity", "Pier Quantity" } : new[] { "DPR Abst." };
            foreach (var s in expected)
                if (!wb.Worksheets.Any(w => string.Equals(w.Name.Trim(), s, StringComparison.OrdinalIgnoreCase)))
                    warnings.Add($"The uploaded workbook has no sheet '{s}'; the website figures that come from it are not updated.");
            return await With(key, b =>
            {
                var path = Path.Combine(Dir, def.StoreName);
                Backup(def, path);
                Discard(b);
                File.Move(tmp, path, true);
                b.Wb = wb; b.Source = src;
                b.Theme = ReadTheme(path);
                b.Version = VersionOf(path);
                b.FormulaWarnings.Clear(); b.Pinned.Clear();
                b.Meta.UpdatedAt = DateTime.UtcNow; b.Meta.UpdatedBy = user;
                b.Meta.FileName = string.IsNullOrWhiteSpace(fileName) ? def.DefaultFileName : Path.GetFileName(fileName);
                WriteMeta(def, b.Meta);
                AppendHistory([new DprHistoryItem(DateTime.UtcNow, user, key, null, null, null, $"workbook replaced by upload '{b.Meta.FileName}'", "upload")]);
                return (Info(b), warnings);
            });
        }

        /// <summary>The current file and the name to download it as.</summary>
        public async Task<(byte[] Bytes, string FileName)> DownloadAsync(string key) =>
            await With(key, b => (File.ReadAllBytes(Path.Combine(Dir, b.Def.StoreName)), b.Meta.FileName ?? b.Def.DefaultFileName));

        // ------------------------------------------------------------------ history

        public void AppendHistory(IEnumerable<DprHistoryItem> items)
        {
            var lines = items.Select(i => JsonSerializer.Serialize(i, Json)).ToList();
            if (lines.Count == 0) return;
            lock (historyLock)
            {
                Directory.CreateDirectory(Dir);
                File.AppendAllLines(HistoryFile, lines);
            }
        }

        public List<DprHistoryItem> History(string key, int take)
        {
            take = Math.Clamp(take, 1, 5000);
            List<string> lines;
            lock (historyLock) { lines = File.Exists(HistoryFile) ? File.ReadAllLines(HistoryFile).ToList() : new(); }
            var list = new List<DprHistoryItem>();
            for (int i = lines.Count - 1; i >= 0 && list.Count < take; i--)
            {
                DprHistoryItem h;
                try { h = JsonSerializer.Deserialize<DprHistoryItem>(lines[i], Json); } catch { continue; }
                if (h is null) continue;
                if (!string.IsNullOrEmpty(key) && h.Key != key && !(h.Kind == "sync" && h.Key == null)) continue;
                list.Add(h with { At = DateTime.SpecifyKind(h.At, DateTimeKind.Utc) });
            }
            return list;
        }
    }
}

"""Bore logs (GTI report, Excel) -> public/assets/data/soil/borelogs.json for the "Soil profile 3D" view.

    python tools/soil/borelog_to_json.py ["C:/.../Bore Log Details Updated.xlsx"]

Reads every row of Sheet1 (Sl no, date, location, borehole no, UTM 43N easting / northing, top RL, and the depth range of
each stratum: filled up, soil / clay, weathered rock, hard rock). Nothing is invented: a missing top RL is estimated from the
nearest boreholes and flagged, overlaps / gaps / odd formats are kept as read and listed under "anomalies".

Frame: the borehole co-ordinates are real UTM 43N. The utility drawing (utility.json) is in the same UTM with local origin
[786000, 1438600], so x = E - 786000, y = N - 1438600 puts the boreholes in the utility drawing's own frame
(checked: boreholes lie a median 2.4 m from the OpenStreetMap road centrelines, the drawing's ROB 3 m from the OSM railway).
"""
import datetime as dt
import json
import math
import re
import sys
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parents[2]
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parents[3] / 'new' / 'Bore Log Details Updated.xlsx'
OUT = ROOT / 'public' / 'assets' / 'data' / 'soil' / 'borelogs.json'
UTIL = ROOT / 'public' / 'twin3d' / 'projects' / 'utility-shifting-omr' / 'utility.json'

STRATA = [
    {'k': 'fill', 'name': 'Filled up (road materials)', 'color': '#8b7d6b', 'col': 'H'},
    {'k': 'soil', 'name': 'Soil / clay', 'color': '#d59a52', 'col': 'I'},
    {'k': 'wr', 'name': 'Weathered rock', 'color': '#7c8b3a', 'col': 'J'},
    {'k': 'hr', 'name': 'Hard rock', 'color': '#3b4552', 'col': 'K'},
]
RANGE = re.compile(r'^\s*(\d+(?:\.\d+)?)\s*to\s*(\d+(?:\.\d+)?)\s*(m)?\s*$', re.I)


def merged_value(ws, cell):
    """the value of a cell, or of the top-left cell of the merged range it lies in"""
    for r in ws.merged_cells.ranges:
        if cell.coordinate in r:
            return ws.cell(r.min_row, r.min_col).value
    return cell.value


def main():
    wb = openpyxl.load_workbook(SRC, data_only=True)
    ws = wb['Sheet1'] if 'Sheet1' in wb.sheetnames else wb.active
    util = json.loads(UTIL.read_text(encoding='utf-8'))
    ox, oy = util['meta']['origin']
    title = str(ws['A1'].value or '').strip()

    holes, anomalies = [], []
    def flag(h, text):
        h['anomalies'].append(text)
        anomalies.append({'sl': h['sl'], 'id': h['name'], 'text': text})

    blank_rows = 0
    for row in range(4, ws.max_row + 1):
        name = ws[f'D{row}'].value
        if name is None or not str(name).strip():
            if any(ws.cell(row, c).value not in (None, '') for c in range(1, 12)):
                anomalies.append({'sl': ws[f'A{row}'].value, 'id': '', 'text': f'Excel row {row}: values but no borehole number (skipped)'})
            else:
                blank_rows += 1
            continue
        name = re.sub(r'\s+', ' ', str(name).strip())
        sl = ws[f'A{row}'].value
        date = ws[f'B{row}'].value
        loc_cell = ws[f'C{row}']
        loc = merged_value(ws, loc_cell)
        e, n, rl = ws[f'E{row}'].value, ws[f'F{row}'].value, ws[f'G{row}'].value
        h = {'sl': sl, 'row': row, 'name': name, 'id': re.sub(r'[^A-Za-z0-9]+', '', name.replace('(', '-').replace(')', '')),
             'date': date.date().isoformat() if isinstance(date, (dt.date, dt.datetime)) else None,
             'location': re.sub(r'\s+', ' ', str(loc)).replace('TowardsOld', 'Towards Old').strip() if loc else None,
             'e': float(e), 'n': float(n), 'x': round(float(e) - ox, 3), 'y': round(float(n) - oy, 3),
             'rl': float(rl) if isinstance(rl, (int, float)) else None, 'rlEstimated': False,
             'layers': [], 'end': 0.0, 'doubtful': False, 'anomalies': [], 'raw': {}}
        if loc and loc_cell.value is None:
            flag(h, f'Location blank in its own cell; taken from the merged cell above ("{h["location"]}")')
        if h['date'] is None:
            flag(h, 'Date of completion not given')
        if h['rl'] is None:
            flag(h, 'Bore hole top level (RL) not given: estimated from the nearest boreholes')
        for s in STRATA:
            # (where J:K is merged the weathered-rock cell spans the hard-rock column: no hard rock reached, K reads empty)
            v = ws[f'{s["col"]}{row}'].value
            if v is None or str(v).strip() == '':
                continue
            h['raw'][s['k']] = str(v)
            m = RANGE.match(str(v).replace('TO', 'to'))
            if not m:
                flag(h, f'{s["name"]}: "{v}" could not be read as "a To b m"')
                continue
            if not m.group(3):
                flag(h, f'{s["name"]}: "{v}" has no unit (read as metres)')
            h['layers'].append({'k': s['k'], 'top': float(m.group(1)), 'bot': float(m.group(2))})
        ks = [l['k'] for l in h['layers']]
        h['hrReached'] = 'hr' in ks
        for s in STRATA[:3]:
            if s['k'] not in ks:
                flag(h, f'{s["name"]} not logged')
        # order, gaps and overlaps
        for a, b in zip(h['layers'], h['layers'][1:]):
            if b['top'] > a['bot'] + 1e-6:
                flag(h, f'Gap {a["bot"]:.2f} to {b["top"]:.2f} m between {a["k"]} and {b["k"]} (not logged; shown blank)')
            elif b['top'] < a['bot'] - 1e-6:
                flag(h, f'{dict((s["k"], s["name"]) for s in STRATA)[b["k"]]} "{h["raw"][b["k"]]}" overlaps the stratum above (to {a["bot"]:.2f} m): '
                        f'drawn from {a["bot"]:.2f} m')
                b['readTop'] = b['top']; b['top'] = a['bot']
        for l in h['layers']:
            if l['bot'] <= l['top']:
                flag(h, f'{l["k"]}: bottom {l["bot"]} m not below top {l["top"]} m')
        if h['layers'] and h['layers'][0]['top'] != 0:
            flag(h, f'First stratum starts at {h["layers"][0]["top"]} m, not 0.00 m')
        h['end'] = max((l['bot'] for l in h['layers']), default=0.0)
        holes.append(h)

    # duplicate / doubtful positions: same easting or northing (to the mm) as another borehole, or far off its neighbours
    for i, a in enumerate(holes):
        for b in holes[i + 1:]:
            same_n, same_e = abs(a['n'] - b['n']) < 0.0005, abs(a['e'] - b['e']) < 0.0005
            same_rl = a['rl'] is not None and b['rl'] is not None and abs(a['rl'] - b['rl']) < 0.0005
            if same_n or same_e:
                # the out-of-sequence one is doubtful: the one farther from its own name-sequence neighbours
                def seq_gap(h):
                    j = holes.index(h); nb = [holes[k] for k in (j - 1, j + 1) if 0 <= k < len(holes) and holes[k] is not a and holes[k] is not b]
                    return min((math.hypot(h['x'] - q['x'], h['y'] - q['y']) for q in nb), default=0)
                bad = a if seq_gap(a) > seq_gap(b) else b
                other = b if bad is a else a
                bad['doubtful'] = True
                flag(bad, f'{"Northing" if same_n else "Easting"} and{"" if same_rl else " not"} top RL identical to {other["name"]} '
                          f'(N {bad["n"]}, RL {bad["rl"]}): position doubtful, likely copied; not used for the interpolated surfaces')

    # missing RL: inverse-distance from the 4 nearest boreholes with an RL (flagged)
    known = [h for h in holes if h['rl'] is not None and not h['doubtful']]
    for h in holes:
        if h['rl'] is None:
            near = sorted(known, key=lambda q: math.hypot(q['x'] - h['x'], q['y'] - h['y']))[:4]
            w = [1 / max(1.0, math.hypot(q['x'] - h['x'], q['y'] - h['y'])) ** 2 for q in near]
            h['rl'] = round(sum(wi * q['rl'] for wi, q in zip(w, near)) / sum(w), 3)
            h['rlEstimated'] = True
            h['rlFrom'] = [q['name'] for q in near]
    for h in holes:
        h.pop('raw', None)

    rls = [h['rl'] for h in holes]
    context = osm_context(holes, ox, oy)
    out = {
        'meta': {
            'title': title or 'GTI Report', 'source': SRC.name, 'sheet': ws.title, 'generated': dt.datetime.now().strftime('%Y-%m-%d %H:%M'),
            'crs': 'WGS84 / UTM zone 43N (EPSG:32643)', 'origin': [ox, oy],
            'frame': 'x = E - origin E, y = N - origin N: the local frame of the utility drawing (utility.json meta.origin)',
            'boreholes': len(holes), 'rlRange': [min(rls), max(rls)], 'deepest': max(h['end'] for h in holes),
            'blankRows': blank_rows,
        },
        'strata': [{k: v for k, v in s.items() if k != 'col'} for s in STRATA],
        'boreholes': holes,
        'anomalies': anomalies,
        'context': context,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'{len(holes)} boreholes -> {OUT}')
    print(f'RL {min(rls)} to {max(rls)} m, deepest {out["meta"]["deepest"]} m, {blank_rows} blank rows')
    for a in anomalies:
        print(f'  Sl {a["sl"]} {a["id"]}: {a["text"]}')


ROAD_W = {'primary': 14, 'primary_link': 7, 'secondary': 11, 'secondary_link': 6, 'tertiary': 9, 'tertiary_link': 6, 'trunk': 16}


def osm_context(holes, ox, oy, near=70.0):
    """today's main roads and the railway near the boreholes (OpenStreetMap, as used by the existing-road 3D), in the same
    local frame: shown under the boreholes only for orientation. Needs pyproj; without it the view has no roads."""
    osm = ROOT / 'public' / 'twin3d' / 'projects' / 'existing-road-3d'
    try:
        from pyproj import Transformer
    except ImportError:
        print('pyproj not installed: no road context')
        return {'roads': [], 'rail': []}
    T = Transformer.from_crs(4326, 32643, always_xy=True)
    def is_near(p):
        return any(math.hypot(p[0] - h['x'], p[1] - h['y']) <= near for h in holes)
    def clip(pts):
        out, cur = [], []
        for p in pts:
            if is_near(p):
                cur.append([round(p[0], 2), round(p[1], 2)])
            elif cur:
                cur.append([round(p[0], 2), round(p[1], 2)]); out.append(cur); cur = []
        if len(cur) > 1:
            out.append(cur)
        return [c for c in out if len(c) > 1]
    roads = []
    for el in json.loads((osm / 'osm_roads.json').read_text(encoding='utf-8'))['elements']:
        tg = el.get('tags', {})
        hw = tg.get('highway')
        if hw not in ROAD_W or tg.get('bridge') or tg.get('layer', '0') not in ('0', ''):
            continue
        pts = [[x - ox, y - oy] for x, y in (T.transform(g['lon'], g['lat']) for g in el['geometry'])]
        for c in clip(pts):
            roads.append({'name': tg.get('name') or '', 'w': ROAD_W[hw], 'pts': c})
    g = json.loads((osm / 'osm_ground.json').read_text(encoding='utf-8'))
    rail = [c for line in g.get('rail', []) for c in clip([[x - ox, y - oy] for x, y in line])]
    return {'source': 'OpenStreetMap contributors (ODbL)', 'roads': roads, 'rail': rail}


if __name__ == '__main__':
    main()

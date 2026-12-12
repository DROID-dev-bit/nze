"""Re-takes the 3D thumbnails (public/assets/plans/*.jpg) sharp and without panels, from the site on :4200.

python tools/hosting/thumbs.py [name ...]   (the old pictures are kept in tools/not-served/thumbs-before/)
"""
import io, shutil, sys, time
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PLANS = ROOT / 'public/assets/plans'
KEEP = ROOT / 'tools/not-served/thumbs-before'
BASE = 'http://localhost:4200'
ROAD = '/twin3d/web/existing-road.html?p=existing-road-3d'
DISM = '/twin3d/web/dismantling.html?p=existing-road-3d'
UTIL = '/twin3d/web/existing-road-utility.html?p=existing-road-3d'
TW = '/twin3d/twin/index.html?p=baiyyappanahalli-elevated-rotary'
SHOTS = {
    'existing-3d': f'{ROAD}&view=Bird%20view',
    'existing-top': f'{ROAD}&view=Top',
    'dismantling-plan': f'{DISM}&mode=plan&view=Bird%20view',
    'construction-plan': f'{TW}&construction',
    'twin-aerial': f'{TW}&v=fd#skip&rotary',
    'utility-today': f'{UTIL}&view=Junction',
    'utility-top': f'{UTIL}&view=Top',
    'trees-today': f'{UTIL}&only=tree&view=Junction',
}
OUT_W, OUT_H = 1280, 800

# the site's own "Hide panels": keep each canvas and what holds it, hide everything beside them
#  (frames included; only the big 3D canvas is kept, so minimaps and overlays go too)
BARE = """() => {
  const skip = new Set(['SCRIPT','STYLE','LINK']);
  const walk = doc => {
    if (!doc || !doc.body) return;
    const W = doc.documentElement.clientWidth, H = doc.documentElement.clientHeight;
    const big = el => { const r = el.getBoundingClientRect(); return r.width * r.height >= 0.4 * W * H; };
    const keep = new Set();
    doc.querySelectorAll('canvas, iframe').forEach(c => { if (!big(c)) return; for (let e = c; e && e !== doc.body; e = e.parentElement) keep.add(e); });
    const hide = p => { for (const x of p.children) if (!keep.has(x) && !skip.has(x.tagName)) { x.style.setProperty('visibility', 'hidden', 'important'); x.style.setProperty('opacity', '0', 'important'); } };
    hide(doc.body); keep.forEach(e => e.parentElement && hide(e.parentElement));
    doc.querySelectorAll('iframe').forEach(f => { try { walk(f.contentDocument); } catch (e) {} });
  };
  walk(document);
}"""

def main(names):
    KEEP.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch(channel='msedge', args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'])
        for name in names:
            pg = b.new_page(viewport={'width': OUT_W, 'height': OUT_H}, device_scale_factor=2)
            pg.goto(BASE + SHOTS[name], wait_until='load', timeout=120000)
            time.sleep(18)                       # models, textures and the camera fly-in
            pg.evaluate(BARE); time.sleep(3); pg.evaluate(BARE); time.sleep(1)   # again: panels a page adds late
            png = pg.screenshot(type='png')
            pg.close()
            im = Image.open(io.BytesIO(png)).convert('RGB').resize((OUT_W, OUT_H), Image.LANCZOS)
            dst = PLANS / f'{name}.jpg'
            if dst.exists() and not (KEEP / dst.name).exists(): shutil.copy2(dst, KEEP / dst.name)
            im.save(dst, quality=88, optimize=True, progressive=True)
            print(name, im.size, dst.stat().st_size // 1024, 'KB')
        b.close()

if __name__ == '__main__':
    main(sys.argv[1:] or list(SHOTS))

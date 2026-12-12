"""Port the construction progress viewer (rotary-live-progress-monitoring = work_progress/web) into the website as
public/progress3d, view-only, in its own colours. Adds the website feed (#site=) and the illustration mode (#demo).
Run with: python -I port_progress.py <work_progress/web> <public dir>
"""
import re, shutil, sys
from pathlib import Path

SRC, PUB = Path(sys.argv[1]), Path(sys.argv[2])
OUT = PUB / 'progress3d'
INJ = Path(__file__).parent / 'inject'
NL = '\n'


def must(s, old, new):
    if old not in s:
        raise SystemExit(f'pattern not found: {old[:90]!r}')
    return s.replace(old, new, 1)


if OUT.exists():
    shutil.rmtree(OUT)
shutil.copytree(SRC, OUT, ignore=shutil.ignore_patterns('.vercel', '.gitignore', 'app.webmanifest', '*.bak*'))

# ---- page: no install manifest, the website's screen-capture guard
s = (OUT / 'index.html').read_text(encoding='utf-8')
s = re.sub(r'\s*<link rel="manifest"[^>]*>', '', s)
s = must(s, '<body>', '<body>' + NL + '<script src="/assets/protect.js"></script>')
s = re.sub(r'\s*<div class="dev-credit">.*?</div>', '', s, flags=re.S)   # no developer credit on the website
s = re.sub(r'\s*<img class="brand-logo"[^>]*>', '', s)
s = re.sub(r'<div class="brand-co">[^<]*</div>', '', s)   # no company logo in the 3D view
(OUT / 'index.html').write_text(s, encoding='utf-8')
for f in OUT.rglob('swifel*'): f.unlink()

# ---- main.js: the website feed and the illustration mode; the inspector shows what is recorded, not simulated dates
s = (OUT / 'js' / 'main.js').read_text(encoding='utf-8')
i = s.index('      <dt>Completed on</dt>')
j = s.index('</dd>', s.index('      <dt>Variance</dt>')) + len('</dd>')
s = s[:i] + '      ${SITE ? siteRows(c, s) : `' + s[i:j].strip() + '`}' + s[j:]
s = s.rstrip() + NL + (INJ / 'progress_site.js').read_text(encoding='utf-8')
(OUT / 'js' / 'main.js').write_text(s, encoding='utf-8')
print('progress3d', sum(f.stat().st_size for f in OUT.rglob('*') if f.is_file()) // 1024, 'KB')

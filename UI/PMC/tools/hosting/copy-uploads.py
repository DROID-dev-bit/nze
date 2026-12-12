"""Ship the uploaded files with the hosted web copy (Vercel cannot reach the API's uploads folder).

Copies the files of the Attachments table (site photos, PDFs and photos of the daily register and the monthly progress
reports) and the uploaded documents of the SiteDocuments table from the API's uploads folder into public/assets/photos,
under the names the hosted build asks for (MonitorApi.attachmentUrl / docUrl in src/app/monitor/api.ts):

    attachment <id>  ->  public/assets/photos/att-<id>.<ext>   ext: pdf, png, webp by its type, else jpeg
    document   <id>  ->  public/assets/photos/doc-<id>.<ext>   ext: pdf by its type, else the file's own (lower case)

By default only the files a visitor may see are copied (the API shows them to everyone): files of verified progress
entries, verified site diaries and verified monthly reports, and documents not deleted. --all copies every file.
Run it before `npx ng build --configuration snapshot` (see README.md), from anywhere:

    python tools/hosting/copy-uploads.py [--all] [--server .\\SQLEXPRESS] [--db PmcDb]
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

APP = Path(__file__).resolve().parents[2]                       # PMC/UI/PMC
UPLOADS = APP.parents[1] / 'API' / 'PMCSSP' / 'PMCSSP' / 'uploads'  # PMC/API/PMCSSP/PMCSSP/uploads
OUT = APP / 'public' / 'assets' / 'photos'


def file_ext(content_type):
    """same rule as fileExt() in api.ts"""
    return {'application/pdf': 'pdf', 'image/png': 'png', 'image/webp': 'webp'}.get(content_type or '', 'jpeg')


def doc_ext(file_name, content_type):
    """same rule as docUrl() / docExt() in api.ts"""
    if content_type == 'application/pdf':
        return 'pdf'
    m = re.search(r'\.([A-Za-z0-9]{1,5})$', file_name or '')
    return m.group(1).lower() if m else file_ext(content_type)


def query(server, db, sql):
    """runs a FOR JSON query with sqlcmd (Windows login) and returns its rows"""
    r = subprocess.run(['sqlcmd', '-S', server, '-d', db, '-E', '-C', '-I', '-y', '0', '-Q', 'SET NOCOUNT ON; ' + sql],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0:
        sys.exit(f'sqlcmd failed: {r.stderr or r.stdout}')
    text = ''.join(line.rstrip('\r\n') for line in r.stdout.splitlines()).strip()
    return json.loads(text) if text else []


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--all', action='store_true', help='copy every file, also those of entries not verified yet')
    ap.add_argument('--server', default=r'.\SQLEXPRESS')
    ap.add_argument('--db', default='PmcDb')
    a = ap.parse_args()

    public = '' if a.all else """
      WHERE (x.ProgressEntryId IS NULL OR EXISTS (SELECT 1 FROM ProgressEntries e WHERE e.Id = x.ProgressEntryId AND e.State = 1))
        AND (x.SiteDiaryId IS NULL OR EXISTS (SELECT 1 FROM SiteDiaries d WHERE d.Id = x.SiteDiaryId AND d.State = 1))
        AND (x.MonthlyReportId IS NULL OR EXISTS (SELECT 1 FROM MonthlyReports r WHERE r.Id = x.MonthlyReportId AND r.State = 1))"""
    atts = query(a.server, a.db, f'SELECT x.Id, x.StoredName, x.ContentType, x.FileName FROM Attachments x {public} ORDER BY x.Id FOR JSON PATH')
    docs = query(a.server, a.db, "SELECT Id, StoredName, ContentType, FileName FROM SiteDocuments "
                                 "WHERE StoredName NOT LIKE 'asset:%' AND IsDeleted = 0 ORDER BY Id FOR JSON PATH")

    OUT.mkdir(parents=True, exist_ok=True)
    copied = same = missing = 0
    for rows, name in ((atts, lambda r: f"att-{r['Id']}.{file_ext(r.get('ContentType'))}"),
                       (docs, lambda r: f"doc-{r['Id']}.{doc_ext(r.get('FileName'), r.get('ContentType'))}")):
        for r in rows:
            src, dst = UPLOADS / (r.get('StoredName') or ''), OUT / name(r)
            if not r.get('StoredName') or not src.is_file():
                print(f'  missing: {r.get("FileName")} ({src.name})')
                missing += 1
                continue
            if dst.is_file() and dst.stat().st_size == src.stat().st_size:
                same += 1
                continue
            shutil.copy2(src, dst)
            print(f'  {dst.name}  <-  {r.get("FileName")}')
            copied += 1
    print(f'{len(atts)} attachment(s), {len(docs)} document(s): {copied} copied, {same} already there, {missing} missing -> {OUT}')


if __name__ == '__main__':
    main()

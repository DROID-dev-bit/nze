# The hosted web copy (Vercel)

The website is hosted on Vercel as **web pages only**: no login, no uploads. Vercel cannot run the .NET API or SQL
Server, so the figures the pages show are the API's public answers, captured on the day the copy is built.

## Update the hosted copy (after new progress is recorded on the office system)

With the office system running (API on https://localhost:7041, website on http://localhost:4200):

1. Capture the figures: `node capture.mjs <out dir>` (needs Microsoft Edge and `puppeteer-core`: run `npm i puppeteer-core` in this folder first). About 6 minutes.
   It opens every public page like a visitor and saves each answer under `<out dir>/api-snapshot/`.
2. Build the web copy: `npx ng build --configuration snapshot` (from `PMC/UI/PMC`). The output goes to `dist/snapshot/browser`.
   This build reads `/api-snapshot/...` instead of the API (see `snapKey()` and `HOSTED` in `src/app/monitor/api.ts`) and has no Login button.
3. Copy `<out dir>/api-snapshot` and `vercel.json` into `dist/snapshot/browser`.
4. Deploy from that folder: `vercel deploy --prod --yes` (Vercel project `ssp-project-monitoring`, linked by the `.vercel` folder of `dist/ssp-project-monitoring`).
   Vercel blocks a deploy made inside this git repo while the last commit's author is not on the Vercel team ("commit author doesn't have access").
   Either add that author to the team, or copy the folder outside the repo and deploy from the copy.

Sharper 3D thumbnails: `python tools/hosting/thumbs.py` (site on :4200) re-takes the pictures in `public/assets/plans/`.

Pages a visitor reaches that were not opened during the capture (for example a new date) show "could not load".
Re-run the capture to include them.

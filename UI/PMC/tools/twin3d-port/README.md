# Updating the website's 3D pages from the Corridor Twin Studio app

The 3D pages under `public/twin3d` and `public/progress3d` are view-only copies of the app at
`demo final project1 (1)/demo final project1/project1 final` (served at http://127.0.0.1:8000) and of the
construction progress viewer `demo final project1/work_progress/web` (rotary-live-progress-monitoring).

    python -I port_pmc.py "<...>/project1 final" "<...>/PMC/UI/PMC/public"
    python -I port_progress.py "<...>/work_progress/web" "<...>/PMC/UI/PMC/public"

port_pmc.py copies the five pages (existing road, dismantling, utilities on today's road, construction, finished
design), makes them view-only, and ships no demo records: the app's utility site reports and dismantling site log
are demo data, and the construction programme's forecast dates are replaced by the planned dates.
Which phase page shows which view is set in `src/app/monitor/pages/node-page.ts` (ROAD, DISM, UTIL, CON, TW, PG).

# SSP Project Monitoring

- `UI/PMC` – Angular website (source).
- `API/PMCSSP` – .NET 8 API (SQL Server).
  Copy `PMCSSP/appsettings.Development.example.json` to `appsettings.Development.json` and set a real `Jwt:Key`.
- `deploy` – the static build that is live at https://ssp-project-monitoring.vercel.app
  (snapshot build + `api-snapshot` data + `vercel.json`).

How to rebuild and redeploy the hosted copy: see `UI/PMC/tools/hosting/README.md`.

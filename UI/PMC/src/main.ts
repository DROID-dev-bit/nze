import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { environment } from './environments/environment';
import { pinTodayTo } from './app/monitor/ui';
import { installPrintHead } from './app/print-head';

// the hosted copy: "today" is the day its figures were captured
const ready = (environment as { snapshot?: boolean }).snapshot
  ? fetch(`${environment.apiBaseUrl}/monitor/summary.json?t=${Date.now()}`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null).then(s => pinTodayTo(s?.asOf), () => {})
  : Promise.resolve();

ready.then(() => { installPrintHead(); return bootstrapApplication(App, appConfig); })
  .catch((err) => console.error(err));

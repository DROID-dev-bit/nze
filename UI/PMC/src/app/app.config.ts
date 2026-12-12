import { ApplicationConfig, provideAppInitializer, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HOSTED, authInterceptor } from './monitor/api';
import { loadOverrides } from './monitor/overrides';
import { environment } from '../environments/environment.development';
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    provideHttpClient(withInterceptors([authInterceptor])),
    // the headline figures an admin set (site content "ui-overrides"; captured with the hosted copy) before the first page asks for figures
    provideAppInitializer(() => loadOverrides(environment.apiBaseUrl, HOSTED)),
  ]
};

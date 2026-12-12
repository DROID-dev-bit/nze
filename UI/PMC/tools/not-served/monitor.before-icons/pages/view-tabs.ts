import { Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { Auth } from '../api';

/** Set when "Overview" is chosen: the home page scrolls to its progress table once it has drawn. */
export const homeScroll = { toTable: false };

/** Scrolls the page's content pane so the element sits just below the sticky section bar. */
export function scrollToId(id: string): boolean {
  const el = document.getElementById(id); if (!el) return false;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true;
}

/** One row of links to each audience's view of the same live data. */
@Component({
  selector: 'm-view-tabs',
  imports: [RouterLink, RouterLinkActive],
  template: `
    <nav class="views no-print" aria-label="Views">
      <a routerLink="/" routerLinkActive="on" [routerLinkActiveOptions]="{ exact: true }" (click)="overview()"><i class="bi bi-speedometer2"></i>Overview</a>
      <a routerLink="/brief" routerLinkActive="on"><i class="bi bi-briefcase"></i>Executive brief</a>
      <a routerLink="/citizen" routerLinkActive="on"><i class="bi bi-people"></i>For citizens</a>
      <a routerLink="/gantt" routerLinkActive="on"><i class="bi bi-calendar3"></i>Work calendar</a>
      <a routerLink="/day" routerLinkActive="on"><i class="bi bi-calendar-day"></i>Day on site</a>
      <a routerLink="/alerts" routerLinkActive="on"><i class="bi bi-bell"></i>Alerts</a>
      <a routerLink="/reports" routerLinkActive="on"><i class="bi bi-file-earmark-bar-graph"></i>Reports</a>
      <a routerLink="/issues" routerLinkActive="on"><i class="bi bi-flag"></i>Issues</a>
      @if (auth.loggedIn()) { <a routerLink="/manage" routerLinkActive="on"><i class="bi bi-pencil-square"></i>Workspace</a> }
    </nav>`,
})
export class ViewTabs {
  protected readonly auth = inject(Auth);
  /** On the home page: go straight to the progress table. From another page: open home, then scroll there. */
  protected overview(): void { if (!scrollToId('progress')) homeScroll.toTable = true; }
}

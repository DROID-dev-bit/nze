// Pages the live site serves from one PHP file with a query parameter:
//   stakeholder.php?s=…   (group.php and reports.php are now live pages in src/app/monitor)
// Each wrapper shows the converted page for the current parameter and sets the browser title.
import { Component, Type, inject } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';

import { StakeholderBwssbPage } from './pages/stakeholder-bwssb/stakeholder-bwssb';
import { StakeholderBescomPage } from './pages/stakeholder-bescom/stakeholder-bescom';
import { StakeholderKridePage } from './pages/stakeholder-kride/stakeholder-kride';
import { StakeholderSwrPage } from './pages/stakeholder-swr/stakeholder-swr';
import { StakeholderDefencePage } from './pages/stakeholder-defence/stakeholder-defence';

type Variant = { page: Type<unknown>; title: string };

const STAKEHOLDERS: Record<string, Variant> = {
  bwssb: { page: StakeholderBwssbPage, title: 'BWSSB Documents | SSP Project Monitoring System' },
  bescom: { page: StakeholderBescomPage, title: 'BESCOM Documents | SSP Project Monitoring System' },
  kride: { page: StakeholderKridePage, title: 'K-RIDE Documents | SSP Project Monitoring System' },
  swr: { page: StakeholderSwrPage, title: 'SWR Documents | SSP Project Monitoring System' },
  defence: { page: StakeholderDefencePage, title: 'DEFENCE Documents | SSP Project Monitoring System' },
};

function variantFrom(param: string, variants: Record<string, Variant>, fallback: string, normalise: (v: string) => string) {
  const route = inject(ActivatedRoute), title = inject(Title);
  return toSignal(route.queryParamMap.pipe(map(p => {
    const v = variants[normalise(p.get(param) ?? '')] ?? variants[fallback];
    title.setTitle(v.title);
    return v.page;
  })), { initialValue: null });
}

const template = `@if (page(); as p) { <ng-container *ngComponentOutlet="p" /> }`;

@Component({ selector: 'site-stakeholder', imports: [NgComponentOutlet], template, host: { style: 'display: contents' } })
export class StakeholderPage {
  protected readonly page = variantFrom('s', STAKEHOLDERS, 'bwssb', v => v.toLowerCase());
}

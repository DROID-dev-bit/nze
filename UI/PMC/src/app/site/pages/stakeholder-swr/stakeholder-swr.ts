import { Component } from '@angular/core';
import { LegacyPage } from '../../legacy-page';

@Component({
  selector: 'site-stakeholder-swr',
  imports: [],
  templateUrl: './stakeholder-swr.html',
  host: { style: 'display: contents' },
})
export class StakeholderSwrPage extends LegacyPage {}

import { Component } from '@angular/core';
import { LegacyPage } from '../../legacy-page';

@Component({
  selector: 'site-bill-status',
  imports: [],
  templateUrl: './bill-status.html',
  host: { style: 'display: contents' },
})
export class BillStatusPage extends LegacyPage {}

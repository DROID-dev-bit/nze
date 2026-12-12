import { Component, ViewEncapsulation } from '@angular/core';
import { LegacyPage } from '../../legacy-page';

@Component({
  selector: 'site-organisation',
  imports: [],
  templateUrl: './organisation.html',
  styleUrl: '../../../../styles/org.css',
  encapsulation: ViewEncapsulation.None,
  host: { style: 'display: contents' },
})
export class OrganisationPage extends LegacyPage {}

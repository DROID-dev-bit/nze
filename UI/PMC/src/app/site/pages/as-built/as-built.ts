import { Component } from '@angular/core';
import { LegacyPage } from '../../legacy-page';

@Component({
  selector: 'site-as-built',
  imports: [],
  templateUrl: './as-built.html',
  host: { style: 'display: contents' },
})
export class AsBuiltPage extends LegacyPage {}

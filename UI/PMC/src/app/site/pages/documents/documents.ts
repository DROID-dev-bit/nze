import { Component } from '@angular/core';
import { LegacyPage } from '../../legacy-page';

@Component({
  selector: 'site-documents',
  imports: [],
  templateUrl: './documents.html',
  host: { style: 'display: contents' },
})
export class DocumentsPage extends LegacyPage {}

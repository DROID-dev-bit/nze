import { Component } from '@angular/core';
import { LegacyPage } from '../../legacy-page';

@Component({
  selector: 'site-gallery',
  imports: [],
  templateUrl: './gallery.html',
  host: { style: 'display: contents' },
})
export class GalleryPage extends LegacyPage {}

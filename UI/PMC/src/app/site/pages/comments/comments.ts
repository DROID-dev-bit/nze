import { Component } from '@angular/core';
import { LegacyPage } from '../../legacy-page';

@Component({
  selector: 'site-comments',
  imports: [],
  templateUrl: './comments.html',
  host: { style: 'display: contents' },
})
export class CommentsPage extends LegacyPage {}

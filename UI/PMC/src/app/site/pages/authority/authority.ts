import { Component } from '@angular/core';
import { ContactListPage } from '../../contact-editor';

@Component({
  selector: 'site-authority',
  imports: [],
  templateUrl: './authority.html',
  host: { style: 'display: contents' },
})
export class AuthorityPage extends ContactListPage {
  /** the saved list (admins add, edit and delete people here; nothing is stored until then) */
  protected readonly contentKey = 'contacts-authority';
}

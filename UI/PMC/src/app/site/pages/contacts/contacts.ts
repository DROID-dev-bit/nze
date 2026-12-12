import { Component } from '@angular/core';
import { ContactListPage } from '../../contact-editor';

@Component({
  selector: 'site-contacts',
  imports: [],
  templateUrl: './contacts.html',
  host: { style: 'display: contents' },
})
export class ContactsPage extends ContactListPage {
  /** the saved list (admins add, edit and delete people here; nothing is stored until then) */
  protected readonly contentKey = 'contacts-contacts';
}

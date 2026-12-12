import { Component } from '@angular/core';
import { ContactListPage } from '../../contact-editor';

@Component({
  selector: 'site-epc',
  imports: [],
  templateUrl: './epc.html',
  host: { style: 'display: contents' },
})
export class EpcPage extends ContactListPage {
  /** the saved list (admins add, edit and delete people here; nothing is stored until then) */
  protected readonly contentKey = 'contacts-epc';
  /** days left on the EPC contract: 03-06-2026 to 02-06-2028 (scheduled completion, as on the overview), never below 0 */
  protected epcDaysLeft(): string {
    const day = 86400000, end = Date.UTC(2028, 5, 2);
    const now = new Date(), today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.round((end - today) / day)).toLocaleString('en-IN');
  }
}

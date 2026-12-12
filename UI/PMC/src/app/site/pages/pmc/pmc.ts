import { Component } from '@angular/core';
import { ContactListPage } from '../../contact-editor';

@Component({
  selector: 'site-pmc',
  imports: [],
  templateUrl: './pmc.html',
  host: { style: 'display: contents' },
})
export class PmcPage extends ContactListPage {
  /** the saved list (admins add, edit and delete people here; nothing is stored until then) */
  protected readonly contentKey = 'contacts-pmc';
  /** days left on the PMC contract: appointed 24-07-2026 for 730 days (as on the overview), never below 0 */
  protected pmcDaysLeft(): string {
    const day = 86400000, end = Date.UTC(2026, 6, 24) + 730 * day;
    const now = new Date(), today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.round((end - today) / day)).toLocaleString('en-IN');
  }
}

import { Routes } from '@angular/router';

import { OrganisationPage } from './site/pages/organisation/organisation';
import { ContactsPage } from './site/pages/contacts/contacts';
import { GalleryPage } from './site/pages/gallery/gallery';
import { CommentsPage } from './site/pages/comments/comments';
import { AuthorityPage } from './site/pages/authority/authority';
import { PmcPage } from './site/pages/pmc/pmc';
import { EpcPage } from './site/pages/epc/epc';
import { adminGuard, loggedInGuard } from './monitor/api';
import { CodeRedirect } from './monitor/pages/code-redirect';
import { Contactpage } from './features/contact/contactpage/contactpage';

// Paths follow the live site's PHP pages (organisation.php -> /organisation, group.php?g=LAND -> /group?g=LAND).
// data.bodyClass is the <body> class each live page uses; the site's CSS depends on it.
// data.shell = false hides the sidebar (only the login page).
const SSP = ' | SSP Project Monitoring System';

const M = { bodyClass: 'mon' };

export const routes: Routes = [
  // Progress monitoring: every figure is calculated live from SQL Server by the API.
  { path: '', loadComponent: () => import('./monitor/pages/abstract-page').then(m => m.AbstractPage), title: 'Progress Overview' + SSP, data: M },
  { path: 'Home', redirectTo: '' },
  { path: 'phase/:id', loadComponent: () => import('./monitor/pages/node-page').then(m => m.NodePage), title: 'Progress' + SSP, data: M },
  { path: 'brief', loadComponent: () => import('./monitor/pages/brief-page').then(m => m.BriefPage), title: 'Executive Brief' + SSP, data: M },
  { path: 'citizen', loadComponent: () => import('./monitor/pages/citizen-page').then(m => m.CitizenPage), title: 'Summary' + SSP, data: M },
  { path: 'gantt', loadComponent: () => import('./monitor/pages/gantt-page').then(m => m.GanttPage), title: 'Project Schedule' + SSP, data: M },
  { path: 'alerts', loadComponent: () => import('./monitor/pages/alerts-page').then(m => m.AlertsPage), title: 'Alerts' + SSP, data: M },
  { path: 'reports', loadComponent: () => import('./monitor/pages/reports-page').then(m => m.ReportsPage), title: 'Reports' + SSP, data: M },
  { path: 'issues', loadComponent: () => import('./monitor/pages/issues-page').then(m => m.IssuesPage), title: 'Issues and Hindrances' + SSP, data: M },
  { path: 'day', loadComponent: () => import('./monitor/pages/day-page').then(m => m.DayPage), title: 'Day on Site' + SSP, data: M },
  { path: 'day/:date', loadComponent: () => import('./monitor/pages/day-page').then(m => m.DayPage), title: 'Day on Site' + SSP, data: M },
  { path: 'register', loadComponent: () => import('./monitor/pages/register-page').then(m => m.RegisterPage), title: 'Daily Register' + SSP, data: M },
  { path: 'monthly', loadComponent: () => import('./monitor/pages/monthly-page').then(m => m.MonthlyPage), title: 'Monthly Progress' + SSP, data: M },
  { path: 'diary', loadComponent: () => import('./monitor/pages/diary-page').then(m => m.DiaryPage), title: 'Site Diary' + SSP, data: M, canActivate: [loggedInGuard] },
  { path: 'diary/:date', loadComponent: () => import('./monitor/pages/diary-page').then(m => m.DiaryPage), title: 'Site Diary' + SSP, data: M, canActivate: [loggedInGuard] },
  { path: 'manage', loadComponent: () => import('./monitor/pages/manage-page').then(m => m.ManagePage), title: 'Workspace' + SSP, data: M, canActivate: [loggedInGuard] },
  // the DPR workbooks as Excel sheets (PMC administrator only); leaving with unsaved edits asks first
  { path: 'dpr', loadComponent: () => import('./monitor/pages/dpr-page').then(m => m.DprPage), title: 'DPR Sheet' + SSP, data: { bodyClass: 'mon dpr-full', shell: false },   // the whole window below the top bar, like a spreadsheet app
   
    canActivate: [adminGuard], canDeactivate: [(c: { canLeave?: () => boolean } | null) => c?.canLeave ? c.canLeave() : true] },
  { path: 'login', loadComponent: () => import('./monitor/pages/login-page').then(m => m.LoginPage), title: 'Login' + SSP, data: { bodyClass: 'login', shell: false } },
  // old addresses of the static site open the live pages
  { path: 'group', component: CodeRedirect, data: M },
  { path: 'financial', component: CodeRedirect, data: { ...M, code: '10' } },
  { path: 'physical', component: CodeRedirect, data: { ...M, code: '9' } },
  { path: 'dashboard', loadComponent: () => import('./monitor/pages/board-page').then(m => m.BoardPage), title: 'Progress board' + SSP, data: M },
  { path: 'notices', loadComponent: () => import('./monitor/pages/notices-page').then(m => m.NoticesPage), title: 'Notices and correspondence' + SSP, data: M },

  // Information pages kept from the original site
  { path: 'organisation', component: OrganisationPage, title: 'Organisation Chart' + SSP, data: { bodyClass: 'org' } },
  { path: 'contacts', component: ContactsPage, title: 'Contacts' + SSP, data: { bodyClass: 'contacts' } },
  { path: 'authority', component: AuthorityPage, title: 'Implementing Authority' + SSP, data: { bodyClass: 'sh_authority' } },
  { path: 'pmc', component: PmcPage, title: 'Project Management Consultant' + SSP, data: { bodyClass: 'sh_pmc' } },
  { path: 'epc', component: EpcPage, title: 'EPC Contractor' + SSP, data: { bodyClass: 'sh_epc' } },
  { path: 'documents', loadComponent: () => import('./monitor/pages/doc-library-page').then(m => m.DocLibraryPage), title: 'Contract Documents' + SSP,
    data: { ...M, heading: 'Contract documents', lead: 'Contract, drawings and land acquisition papers of the project. Click a document to read it.' } },
  { path: 'drawings', loadComponent: () => import('./monitor/pages/doc-library-page').then(m => m.DocLibraryPage), title: 'Construction Drawings' + SSP,
    data: { ...M, section: 'drawings', heading: 'Construction drawings', lead: 'General arrangement drawings, alignment and utility maps.' } },
  { path: 'bill_status', loadComponent: () => import('./monitor/pages/doc-library-page').then(m => m.DocLibraryPage), title: 'Bill Status' + SSP,
    data: { ...M, section: 'bills', heading: 'Bill status', lead: 'Running bills submitted by the EPC contractor and their status.' } },
  { path: 'as_built', loadComponent: () => import('./monitor/pages/doc-library-page').then(m => m.DocLibraryPage), title: 'As-built Drawings' + SSP,
    data: { ...M, section: 'asbuilt', heading: 'As-built drawings', lead: 'Drawings of the work as actually built, published as each part is completed.' } },
  { path: 'about', loadComponent: () => import('./monitor/pages/info-page').then(m => m.InfoPage), title: 'About the Project' + SSP, data: { ...M, content: 'about', twin: '/twin3d/twin/index.html?p=baiyyappanahalli-elevated-rotary#skip' } },
  { path: 'milestones', loadComponent: () => import('./monitor/pages/milestones-page').then(m => m.MilestonesPage), title: 'Milestones as per Contract' + SSP, data: M },
  { path: 'payment-schedule', loadComponent: () => import('./monitor/pages/payment-page').then(m => m.PaymentPage), title: 'Payment Schedule' + SSP, data: M },
  { path: 'stakeholder', loadComponent: () => import('./monitor/pages/doc-library-page').then(m => m.DocLibraryPage), title: 'Stakeholder Documents' + SSP, data: { ...M, stakeholder: true } },
  { path: 'epc_scope', loadComponent: () => import('./monitor/pages/doc-library-page').then(m => m.DocLibraryPage), title: 'EPC Scope' + SSP,
    data: { ...M, section: 'epcscope', heading: 'EPC scope', lead: 'The bid document, technical specification and scope of the work given to the EPC contractor.' } },
  { path: 'gallery', component: GalleryPage, title: 'Photo Gallery' + SSP, data: { bodyClass: 'gallery' } },
  { path: 'comments', component: CommentsPage, title: 'Comments' + SSP, data: { bodyClass: 'comments' } },
  // Existing department / contact editor backed by the SQL Server API.
  { path: 'contacts_manage', component: Contactpage, title: 'Manage Contacts' + SSP, data: { bodyClass: 'contacts' }, canActivate: [loggedInGuard] },
  { path: '**', redirectTo: '' },
];

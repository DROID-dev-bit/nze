import { Component, DestroyRef, afterNextRender, effect, inject, signal } from '@angular/core';
import { ActivatedRouteSnapshot, NavigationEnd, NavigationError, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Auth, HOSTED, MonitorApi } from './monitor/api';
import { filter } from 'rxjs';
import { openHistory, openPdf, toast } from './site/legacy';
import { ItemEditorDrawer } from './monitor/item-editor';

declare const bootstrap: any;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** Same format as the live site's clock: "06 Dec 2026, 09:03:58 PM". */
function clockText(d = new Date()): string {
  const h = d.getHours(), ap = h >= 12 ? 'PM' : 'AM';
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(h % 12 || 12)}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${ap}`;
}

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ItemEditorDrawer],
  templateUrl: './app.html',
})
export class App {
  protected readonly auth = inject(Auth);
  /** the hosted web copy has no login */
  protected readonly hosted = HOSTED;
  /** The 11 phases, by code (the same codes the API uses). */
  protected readonly phases = [
    { code: '1', name: 'Pre-construction', icon: 'bi-clipboard-check' }, { code: '2', name: 'Designs', icon: 'bi-rulers' },
    { code: '3', name: 'Approvals (P&P / GAD)', icon: 'bi-patch-check' }, { code: '4', name: 'Land acquisition', icon: 'bi-map' },
    { code: '5', name: 'Utility shifting', icon: 'bi-lightning-charge' }, { code: '6', name: 'Tree cutting', icon: 'bi-tree' },
    { code: '7', name: 'Dismantling', icon: 'bi-hammer' }, { code: '8', name: 'Construction progress (Physical progress)', icon: 'bi-bricks' },
    { code: '10', name: 'Financial progress', icon: 'bi-currency-rupee' },
    { code: '11', name: 'DLP & maintenance', icon: 'bi-tools' },
  ].map((p, i) => ({ ...p, no: String(i + 1) }));   // phase 9 (physical progress) hidden; shown numbered 1-10 as on the home table
  /** the agencies the work depends on, shown in the top bar */
  protected readonly stakeholders = [
    { s: 'bwssb', name: 'BWSSB', role: 'Utility Shifting', img: 'assets/img/image5.png' },
    { s: 'bescom', name: 'BESCOM', role: 'Utility Shifting', img: 'assets/img/image6.jpg' },
    { s: 'kride', name: 'K-RIDE', role: 'NOC', img: 'assets/img/image7.png' },
    { s: 'swr', name: 'SWR', role: 'GAD Approvals', img: 'assets/img/image8.jpg' },
    { s: 'defence', name: 'DEFENCE', role: 'Land', img: 'assets/img/image9.png' },
  ];
  /** false only on the login page, which has no sidebar. */
  protected readonly shell = signal(true);
  protected readonly clock = signal(clockText());
  protected readonly updated = signal<string | null>(null);
  /** phase code -> its page id, so the Phases menu opens each phase page directly */
  protected readonly phaseIds = signal<Record<string, number>>({});

  constructor() {
    const router = inject(Router);
    const destroyRef = inject(DestroyRef);

    const timer = setInterval(() => this.clock.set(clockText()), 1000);
    localStorage.removeItem('pmc.size'); localStorage.removeItem('pmc.contrast');
    const api = inject(MonitorApi);
    // live refresh: the server is asked every 30 s (and when the tab comes back) whether anything changed; when it did,
    // api.version moves and every open page reloads its figures, without a page reload
    destroyRef.onDestroy(api.startLive(30_000));
    effect(() => { const at = api.lastUpdated(); this.updated.set(at ? clockText(new Date(at)) : null); });
    effect(() => { api.version(); api.summary().then(r => this.phaseIds.set(Object.fromEntries(r.phases.map(p => [p.code, p.id]))), () => {}); });
    // after a change made in this tab, read the new stamp at once (so it is not reported again as an outside change)
    effect(() => { if (api.version()) setTimeout(() => api.checkForChanges(true), 300); });
    destroyRef.onDestroy(() => clearInterval(timer));

    // A tab opened before a new version went online still asks for the old version's page files, which are gone:
    // the click would do nothing. Load the page fresh instead (once per address, so it can never loop).
    router.events.pipe(filter(e => e instanceof NavigationError)).subscribe(e => {
      const err = (e as NavigationError).error, msg = String(err?.message ?? err ?? '');
      if (!/dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(msg)) return;
      const url = (e as NavigationError).url, key = 'pmc.reloaded:' + url;
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1'); location.assign(url);
    });

    router.events.pipe(filter(e => e instanceof NavigationEnd)).subscribe(() => {
      let snap: ActivatedRouteSnapshot = router.routerState.snapshot.root;
      while (snap.firstChild) snap = snap.firstChild;
      document.body.className = snap.data['bodyClass'] ?? '';
      this.shell.set(snap.data['shell'] !== false);
      // a new page on the live site starts at the top with the mobile menus closed
      document.querySelector('.content')?.scrollTo(0, 0);
      document.querySelectorAll('#sidebar.show, #topnav.show').forEach(el => bootstrap.Collapse.getOrCreateInstance(el).hide());
    });

    document.addEventListener('click', onDocumentClick);
    afterNextRender(() => document.getElementById('pdfModal')?.addEventListener('hidden.bs.modal', clearPdf));
    destroyRef.onDestroy(() => document.removeEventListener('click', onDocumentClick));
  }

  protected skip(e: Event): void { e.preventDefault(); const m = document.getElementById('main'); m?.focus(); m?.scrollIntoView(); }
}

function clearPdf(): void {
  (document.getElementById('pdfFrame') as HTMLIFrameElement).src = 'about:blank';
}

/** Behaviour the live site attaches to every page (PDF viewer, "coming soon", history, photos, print, # links). */
function onDocumentClick(e: MouseEvent): void {
  const t = e.target as Element;
  const pdf = t.closest<HTMLElement>('[data-pdf]');
  if (pdf) { e.preventDefault(); openPdf(pdf.dataset['pdf']!, pdf.dataset['title'] ?? 'Document'); return; }
  if (t.closest('[data-soon]')) { e.preventDefault(); toast('This section will be available soon.'); return; }
  const hist = t.closest<HTMLElement>('.gh, .pub-hist');
  if (hist) { e.preventDefault(); openHistory(hist.dataset['act']!); return; }
  const lb = t.closest<HTMLAnchorElement>('a.lb');
  if (lb) {
    e.preventDefault();
    (document.getElementById('lbImg') as HTMLImageElement).src = lb.href;
    document.getElementById('lbCap')!.textContent = lb.dataset['cap'] ?? '';
    bootstrap.Modal.getOrCreateInstance('#lbModal').show();
    return;
  }
  if (t.closest('[data-print]')) { e.preventDefault(); window.print(); return; }
  // With <base href="/">, a plain "#section" link would leave the page; scroll within it instead.
  const hash = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (hash) {
    e.preventDefault();
    const id = hash.getAttribute('href')!.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  }
}

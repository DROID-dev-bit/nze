// Page behaviour ported from the live site's scripts (assets/js/app.js, home.js, major.js,
// contacts.js, org.js, stakeholder.js and the small inline scripts on each page).
// initPage() wires up one page's DOM and returns a function that undoes it.

type Cleanup = () => void;
type Data = Record<string, any>;

declare const bootstrap: any;

/** Small notice in the bottom corner (the shell owns the #toast element). */
export function toast(message: string, isError = false): void {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = message;
  t.className = 'toast-lite show' + (isError ? ' err' : '');
  clearTimeout((toast as any).timer);
  (toast as any).timer = setTimeout(() => (t.className = 'toast-lite'), 3500);
}

/** Opens a document in the shared PDF viewer modal. */
export function openPdf(file: string, title: string): void {
  const frame = document.getElementById('pdfFrame') as HTMLIFrameElement;
  document.getElementById('pdfTitle')!.textContent = title;
  frame.src = file + '#toolbar=0&navpanes=0'; // view only: no download or print bar
  bootstrap.Modal.getOrCreateInstance('#pdfModal').show();
}

let historyCache: Promise<Record<string, string>> | null = null;
/** Shows an activity's entry history (snapshot taken from the live site). */
export async function openHistory(activityId: string): Promise<void> {
  const body = document.getElementById('histBody')!;
  body.textContent = 'Loading…';
  bootstrap.Modal.getOrCreateInstance('#histModal').show();
  historyCache ??= fetch('assets/data/history.json').then(r => r.json());
  const all = await historyCache;
  body.innerHTML = all[activityId] ?? '<p class="text-muted mb-0">No entries yet.</p>';
}

function download(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob(['﻿' + content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const csvCell = (v: string) => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
const htmlCell = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const cellText = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
const visible = (el: Element) => (el as HTMLElement).style.display !== 'none';

function exportRows(name: string, format: string, rows: string[][]): void {
  if (format === 'csv') download(name + '.csv', rows.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  else download(name + '.xls', '<table border="1">' + rows.map((r, i) =>
    '<tr>' + r.map(c => (i ? '<td>' : '<th>') + htmlCell(c) + (i ? '</td>' : '</th>')).join('') + '</tr>').join('') + '</table>',
    'application/vnd.ms-excel;charset=utf-8');
}

/** Rows of a grouped contacts table (tbody.og with an organisation header row), visible rows only. */
function contactRows(root: HTMLElement): string[][] {
  const head = root.querySelector('tr.hd');
  const rows = [['Organisation', 'Division', ...(head ? [...head.children].map(cellText) : [])]];
  root.querySelectorAll('tbody.og').forEach(g => {
    if (!visible(g)) return;
    const org = cellText(g.querySelector('tr.oh b') ?? g), dv = cellText(g.querySelector('tr.oh .dv') ?? document.createElement('i'));
    g.querySelectorAll('tr.pr').forEach(r => { if (visible(r)) rows.push([org, dv, ...[...r.children].map(cellText)]); });
  });
  return rows;
}

export function initPage(root: HTMLElement, data: Data): Cleanup {
  const off: Cleanup[] = [];
  const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel as any) as T | null;
  const $$ = <T extends Element = HTMLElement>(sel: string) => Array.from(root.querySelectorAll<T>(sel as any)) as T[];
  const on = (el: EventTarget | null, ev: string, fn: (e: any) => void) => {
    if (!el) return; el.addEventListener(ev, fn); off.push(() => el.removeEventListener(ev, fn));
  };

  // ---- app.js: reveal animation on the home status block
  const io = new IntersectionObserver(es => es.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { threshold: .3 });
  $$('#status').forEach(el => io.observe(el));
  off.push(() => io.disconnect());

  // ---- autofocus only works on a full page load; pages here are swapped in by the router
  $<HTMLInputElement>('[autofocus]')?.focus();

  // ---- login: show / hide password
  const pw = $('.pw-toggle');
  on(pw, 'click', () => {
    const i = $<HTMLInputElement>('#p')!, show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    pw!.firstElementChild!.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
  });

  // ---- forms: the live site posts these to PHP; here there is no backend for them yet
  $$<HTMLFormElement>('form[data-form]').forEach(f => on(f, 'submit', (e: Event) => {
    e.preventDefault();
    const kind = f.dataset['form']!;
    if (kind === 'login') toast('Login is not connected yet: it needs the user accounts in the backend.', true);
    else if (kind === 'comments') toast('Comments are not connected yet: they need the backend to be saved.', true);
    else toast('This report shows the data as on 05-12-2026. Other dates need the backend.', true);
  }));

  // ---- status filter chips (app.js .chips, major.js .gchips)
  const chipFilter = (chips: HTMLElement, rows: () => HTMLElement[]) => on(chips, 'click', (e: Event) => {
    const b = (e.target as Element).closest('button'); if (!b) return;
    chips.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    rows().forEach(tr => {
      const s = tr.dataset['status'];
      tr.style.display = (b.dataset['f'] === 'ALL' || s === b.dataset['f'] || s === 'GROUP') ? '' : 'none';
    });
  });
  $$('.chips').forEach(c => chipFilter(c, () => $$('#' + c.dataset['for'] + ' tbody tr')));
  $$('.gchips').forEach(c => chipFilter(c, () => $$('#gtable tbody tr')));

  // ---- sub-menu highlight while scrolling
  const links = $$<HTMLAnchorElement>('.subnav a');
  if (links.length) {
    const so = new IntersectionObserver(es => es.forEach(en => {
      if (en.isIntersecting) links.forEach(l => l.classList.toggle('on', l.getAttribute('href') === '#' + en.target.id));
    }), { rootMargin: '-30% 0px -60% 0px' });
    links.forEach(l => { const t = $(l.getAttribute('href')!); if (t) so.observe(t); });
    off.push(() => so.disconnect());
  }

  // ---- contacts.js (public contacts) and stakeholder.js (authority / PMC / EPC): live search + filters
  const cq = $<HTMLInputElement>('#cq');
  if (cq) {
    const cc = $<HTMLSelectElement>('#cc'), co = $<HTMLSelectElement>('#co'), cn = $('#cn');
    const apply = () => {
      const t = cq.value.trim().toLowerCase(); let n = 0;
      $$('tbody.og').forEach(g => {
        const okG = (!cc || !cc.value || g.dataset['cat'] === cc.value) && (!co || !co.value || g.dataset['org'] === co.value);
        let any = false;
        g.querySelectorAll<HTMLElement>('tr.pr').forEach(r => {
          const ok = okG && (!t || (r.dataset['s'] ?? '').includes(t));
          r.style.display = ok ? '' : 'none'; if (ok) { any = true; n++; }
        });
        g.style.display = any ? '' : 'none';
      });
      if (cn) cn.textContent = String(n);
    };
    [cq, cc, co].forEach(el => { on(el, 'input', apply); on(el, 'change', apply); });
    on($('#cx'), 'click', () => { cq.value = ''; if (cc) cc.value = ''; if (co) co.value = ''; apply(); });
  }
  $$('[data-export]').forEach(a => on(a, 'click', (e: Event) => {
    e.preventDefault();
    // e.g. pmc_contacts_project_management_consultant_2026-12-08.csv
    const page = (document.title.split('|')[0].trim() || 'contacts').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    exportRows(`pmc_${page === 'contacts' ? 'contacts' : 'contacts_' + page}_${day}`, a.dataset['export']!, contactRows(root));
  }));

  // ---- org.js: tree zoom, expand / collapse, directory search
  const box = $('.otree'), tree = box?.querySelector<HTMLElement>('.tree');
  if (box && tree) {
    let z = 1;
    const set = (v: number) => { z = Math.max(.3, Math.min(1.5, v)); (tree.style as any).zoom = z; };
    const fit = () => { (tree.style as any).zoom = 1; set(Math.max(.55, Math.min(1, (box.clientWidth - 36) / tree.scrollWidth))); };
    on($('#zIn'), 'click', () => set(z + .1)); on($('#zOut'), 'click', () => set(z - .1));
    on($('#zFit'), 'click', fit); on($('#zOne'), 'click', () => set(1));
    if (box.offsetParent !== null) fit();
    on(window, 'resize', () => { if (box.offsetParent !== null && z <= 1) fit(); });
  }
  const setAll = (o: boolean) => $$<HTMLDetailsElement>('.olist details').forEach(d => d.open = o);
  on($('#exAll'), 'click', () => setAll(true)); on($('#coAll'), 'click', () => setAll(false));
  const dq = $<HTMLInputElement>('#dq');
  if (dq && $('#dir')) on(dq, 'input', () => {
    const v = dq.value.toLowerCase();
    $$('#dir tbody tr').forEach(tr => tr.style.display = (tr.textContent ?? '').toLowerCase().includes(v) ? '' : 'none');
  });

  // ---- document registers (documents, bill status, as built, stakeholder documents): search + date order
  const dtable = $('#dtable');
  if (dq && dtable) on(dq, 'input', () => {
    const t = dq.value.trim().toLowerCase();
    $$('#dtable tbody tr[data-s]').forEach(r => r.style.display = !t || (r.dataset['s'] ?? '').includes(t) ? '' : 'none');
  });
  $$('[data-sort]').forEach(a => on(a, 'click', (e: Event) => {
    e.preventDefault();
    const body = dtable?.querySelector('tbody'); if (!body) return;
    [...body.children].reverse().forEach(r => body.appendChild(r));
    body.querySelectorAll('td.sl').forEach((td, i) => td.textContent = String(i + 1));
    const icon = a.querySelector('i');
    if (icon) icon.className = icon.className.includes('arrow-down') ? 'bi bi-arrow-up' : 'bi bi-arrow-down';
  }));

  // ---- reports: CSV of the report table on screen
  $$('[data-csv]').forEach(a => on(a, 'click', (e: Event) => {
    e.preventDefault();
    const table = $('main table'); if (!table) return;
    const rows = [...table.querySelectorAll('tr')].map(tr => [...tr.children].map(cellText));
    const h = cellText($('h2') ?? document.createElement('i'));
    download((h || 'report').replace(/[^\w-]+/g, '_') + '.csv', rows.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  }));

  return () => off.forEach(f => f());
}

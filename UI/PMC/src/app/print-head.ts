import { today } from './monitor/ui';

/** the project, as the print header names it */
const PROJECT = 'Elevated Rotary Flyover at IOC Junction & Additional 2-Lane ROB at Baiyyappanahalli';
/** pages too wide for a portrait sheet: their content prints on A4 landscape */
const WIDE = 'm-abstract-page, m-node-page, m-gantt-page, m-board-page, m-reports-page, m-action-plan, m-month-board, .print-landscape';
/** printed portrait whatever they contain (the daily register's month blocks) */
const NARROW = 'body.rg-printing';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * The header every printed page starts with (src/styles/print.css shows it on paper only): the project's name, the page's
 * title (its first heading, else the tab title) and "as on <date>" (the day of the figures: on the hosted copy, the day
 * they were captured). It lives outside the Angular app, at the top of <body>, and follows navigation by itself, so a
 * print started any way (the browser's menu, Ctrl+P, a Print button, a PDF export) has it.
 * It also chooses the sheet: wide pages (WIDE) print on A4 landscape (html.print-wide and an @page rule of its own).
 */
export function installPrintHead(): void {
  const el = document.createElement('div');
  el.className = 'print-head';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<div class="ph-l"><b class="ph-p"></b><span class="ph-t"></span></div><div class="ph-r"><span>SSP Project Monitoring System</span><span class="ph-d"></span></div>';
  document.body.prepend(el);
  const p = el.querySelector('.ph-p')!, t = el.querySelector('.ph-t')!, d = el.querySelector('.ph-d')!;
  p.textContent = PROJECT;

  const size = document.createElement('style');
  size.id = 'print-size';
  document.head.appendChild(size);

  const update = () => {
    const wide = !!document.querySelector(WIDE) && !document.querySelector(NARROW);
    if (document.documentElement.classList.contains('print-wide') !== wide) {
      document.documentElement.classList.toggle('print-wide', wide);
      size.textContent = wide ? '@page { size: A4 landscape; margin: 9mm 9mm 12mm; }' : '';
    }
    const h = document.querySelector<HTMLElement>('.content h1, main h1, .mon-page h1, .page h1');
    const tab = document.title.split(' | ')[0].trim();
    const head = (h?.innerText || '').replace(/\s+/g, ' ').trim();
    const title = head && head.length < 120 ? head : tab;
    if (t.textContent !== title) t.textContent = title;
    const [y, m, dd] = today().split('-');
    const asOn = `as on ${+dd} ${MONTHS[+m - 1]} ${y}`;
    if (d.textContent !== asOn) d.textContent = asOn;
  };
  update();
  // follows the route (tab title) and late-drawn headings; cheap: two text reads
  new MutationObserver(update).observe(document.querySelector('title') ?? document.head, { childList: true, subtree: true, characterData: true });
  setInterval(() => { if (document.visibilityState === 'visible') update(); }, 1500);
  window.addEventListener('beforeprint', update);
  matchMedia('print').addEventListener?.('change', e => { if (e.matches) update(); });
}

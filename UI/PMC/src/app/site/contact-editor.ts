// Contact lists (contacts, authority, PMC and EPC pages): the tables are the original site's HTML. What an admin changed is
// kept as the site content "contacts-<page>" (the page's full list: every organisation with its people), read the normal
// way through the API, so the hosted copy captures it too. Until an admin saves a change, nothing is stored and the page
// shows its HTML exactly as before; once something is stored, only the rows that differ from the HTML are redrawn.
import { AfterViewInit, Directive, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Auth, MonitorApi, errorText } from '../monitor/api';
import { LegacyPage } from './legacy-page';
import { toast } from './legacy';

export interface ContactRow { name: string; designation: string; phone: string; email: string }
interface Group { title: string; rows: ContactRow[] }
interface Saved { v: 1; groups: Group[] }

const txt = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const dash = (s: string) => (s === '—' || s === '-' ? '' : s);
const same = (a: ContactRow, b: ContactRow) => a.name === b.name && a.designation === b.designation && a.phone === b.phone && a.email === b.email;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** a person as the table shows them */
function readRow(tr: Element): ContactRow {
  const td = tr.querySelectorAll(':scope > td');
  const mails = [...(td[3]?.querySelectorAll('a[href^="mailto:"]') ?? [])].map(a => txt(a));
  return { name: dash(txt(td[0])), designation: dash(txt(td[1])), phone: dash(txt(td[2])), email: mails.length ? mails.join(', ') : dash(txt(td[3])) };
}
const groupTitle = (g: Element) => txt(g.querySelector('tr.oh b'));

/** the page's list as its HTML has it */
function readPage(root: HTMLElement): Group[] {
  return [...root.querySelectorAll('tbody.og')].map(g => ({ title: groupTitle(g), rows: [...g.querySelectorAll('tr.pr')].map(readRow) }));
}

const mailsOf = (email: string) => email.split(/[,;]\s*/).map(s => s.trim()).filter(Boolean);
/** a table row in the original markup: the same cells and links, and the search text the filters read */
function newRow(r: ContactRow, prefix: string): HTMLTableRowElement {
  const none = '<span class="text-muted">—</span>', tel = r.phone.split('/')[0].replace(/[^\d+]/g, ''), mails = mailsOf(r.email);
  const tr = document.createElement('tr');
  tr.className = 'pr';
  tr.innerHTML = `<td>${r.name ? esc(r.name) : none}</td><td>${esc(r.designation)}</td>`
    + `<td class="text-nowrap">${r.phone ? (tel ? `<a href="tel:${esc(tel)}">${esc(r.phone)}</a>` : esc(r.phone)) : none}</td>`
    + `<td>${mails.map(m => `<a class="d-block" href="mailto:${esc(m)}">${esc(m)}</a>`).join('')}</td>`;
  tr.dataset['s'] = `${prefix} ${r.name} ${r.designation} ${r.phone} ${mails.join(', ')}`.toLowerCase();
  return tr;
}

/**
 * Base of the four contact pages: shows the saved list (if any) and gives admins compact add / edit / delete controls
 * (never on the hosted copy, never in print). A deletion needs a reason; the server keeps every change in the audit log.
 */
@Directive()
export abstract class ContactListPage extends LegacyPage implements AfterViewInit {
  /** the page's content key, e.g. "contacts-pmc" */
  protected abstract readonly contentKey: string;
  private readonly api = inject(MonitorApi);
  private readonly auth = inject(Auth);
  private root!: HTMLElement;
  private alive = true;

  override ngAfterViewInit(): void {
    super.ngAfterViewInit();
    this.root = this.host.nativeElement;
    this.api.content<Saved>(this.contentKey).then(c => { if (this.alive) this.start(c?.data ?? null); },
      e => { if (this.alive) this.start(null, e); });
  }
  override ngOnDestroy(): void { this.alive = false; super.ngOnDestroy(); }

  private start(saved: Saved | null, err?: unknown): void {
    if (err && !(err instanceof HttpErrorResponse && (err.status === 404 || err.status === 0 || err.status === 200))) console.warn('contacts', err);
    if (saved?.groups?.length) this.apply(saved.groups);
    if (this.auth.canAdmin()) this.controls();
  }

  /** shows a stored list: rows equal to the HTML stay as they are; changed, added and removed rows are redrawn */
  private apply(groups: Group[]): void {
    const used = new Set<Group>();
    this.root.querySelectorAll('tbody.og').forEach((g, i) => {
      // the stored organisation at the same place, else the first one of the same name (two may share a name)
      const t = groupTitle(g), want = groups[i]?.title === t && !used.has(groups[i]) ? groups[i] : groups.find(x => x.title === t && !used.has(x));
      if (!want) return;
      used.add(want);
      const have = [...g.querySelectorAll<HTMLTableRowElement>('tr.pr')].map(tr => ({ tr, r: readRow(tr), used: false }));
      if (have.length === want.rows.length && have.every((h, i) => same(h.r, want.rows[i]))) return;   // unchanged
      const prefix = txt(g.querySelector('tr.oh'));
      const rows = want.rows.map(r => { const h = have.find(x => !x.used && same(x.r, r)); if (h) { h.used = true; return h.tr; } return newRow(r, prefix); });
      have.filter(h => !h.used).forEach(h => h.tr.remove());
      rows.forEach(tr => g.appendChild(tr));
    });
    this.recount();
  }

  /** "Showing n of n contacts" after the list changed */
  private recount(): void {
    const cn = this.root.querySelector('#cn'), n = [...this.root.querySelectorAll<HTMLElement>('tbody.og tr.pr')];
    if (!cn) return;
    cn.textContent = String(n.filter(r => r.style.display !== 'none').length);
    const tail = cn.nextSibling;
    if (tail && tail.nodeType === Node.TEXT_NODE) tail.textContent = ` of ${n.length} contacts`;
  }

  // ---------------------------------------------------------------- admin controls

  private controls(): void {
    const style = document.createElement('style');
    style.textContent = `.ce-b{border:0;background:none;color:var(--ink-3,#6b7a90);border-radius:6px;width:26px;height:24px;line-height:1;padding:0;float:right;opacity:.55}
      .ce-b:hover,.ce-b:focus{opacity:1;color:var(--navy,#1f3b5c);background:rgba(0,0,0,.05)}
      .ce-add{float:right;font-size:.74rem;padding:1px 9px;margin-left:8px}
      tr.ce-ed td{background:#f6f9fe;vertical-align:top} tr.ce-ed input{font-size:.8rem}
      .ce-a{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center} .ce-a .btn{padding:1px 9px;font-size:.76rem}
      .ce-why{flex-basis:100%;display:flex;gap:6px;align-items:center} .ce-why input{flex:1}
      @media print{.ce-b,.ce-add,tr.ce-ed .ce-a{display:none!important}}`;
    style.dataset['ce'] = '';
    this.root.appendChild(style);
    this.root.querySelectorAll('tbody.og').forEach(g => {
      const head = g.querySelector('tr.oh td');
      if (head && !head.querySelector('.ce-add')) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn btn-sm btn-outline-primary ce-add noprint no-print';
        b.innerHTML = '<i class="bi bi-plus-lg"></i> Add contact';
        b.setAttribute('aria-label', 'Add a contact to ' + groupTitle(g));
        b.addEventListener('click', () => this.edit(g, null));
        head.insertBefore(b, head.firstChild);
      }
      g.querySelectorAll<HTMLTableRowElement>('tr.pr').forEach(tr => this.pencil(g, tr));
    });
  }
  private pencil(g: Element, tr: HTMLTableRowElement): void {
    const last = tr.querySelector(':scope > td:last-child');
    if (!last || last.querySelector('.ce-b')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ce-b noprint no-print'; b.title = 'Edit or delete';
    b.setAttribute('aria-label', 'Edit ' + (readRow(tr).name || readRow(tr).designation));
    b.innerHTML = '<i class="bi bi-pencil"></i>';
    b.addEventListener('click', () => this.edit(g, tr));
    last.insertBefore(b, last.firstChild);
  }

  /** opens the inline editor on a row (null: a new row at the end of the organisation) */
  private edit(g: Element, tr: HTMLTableRowElement | null): void {
    this.root.querySelector('tr.ce-ed')?.dispatchEvent(new Event('ce-cancel'));
    const r = tr ? readRow(tr) : { name: '', designation: '', phone: '', email: '' };
    const ed = document.createElement('tr');
    ed.className = 'ce-ed noprint no-print';
    const inp = (k: keyof ContactRow, label: string, type = 'text') =>
      `<input class="form-control form-control-sm" data-k="${k}" type="${type}" aria-label="${label}" placeholder="${label}" value="${esc(r[k])}">`;
    ed.innerHTML = `<td>${inp('name', 'Name')}</td><td>${inp('designation', 'Designation')}</td><td>${inp('phone', 'Phone')}</td>`
      + `<td>${inp('email', 'Email (several: separate with commas)')}<div class="ce-a">`
      + `<button type="button" class="btn btn-sm btn-primary" data-act="save">Save</button>`
      + `<button type="button" class="btn btn-sm btn-outline-secondary" data-act="cancel">Cancel</button>`
      + (tr ? `<button type="button" class="btn btn-sm btn-outline-danger ms-auto" data-act="del"><i class="bi bi-trash"></i> Delete…</button>` : '')
      + `<span class="ce-msg small text-danger"></span></div></td>`;
    if (tr) { tr.style.display = 'none'; tr.after(ed); } else g.appendChild(ed);
    const close = () => { ed.remove(); if (tr) tr.style.display = ''; };
    ed.addEventListener('ce-cancel', close);
    const msg = ed.querySelector('.ce-msg')!;
    const val = (): ContactRow => {
      const v = (k: string) => (ed.querySelector<HTMLInputElement>(`input[data-k="${k}"]`)?.value ?? '').replace(/\s+/g, ' ').trim();
      return { name: v('name'), designation: v('designation'), phone: v('phone'), email: v('email') };
    };
    ed.querySelector<HTMLInputElement>('input')?.focus();
    ed.addEventListener('click', async e => {
      const act = (e.target as Element).closest('button')?.getAttribute('data-act');
      if (act === 'cancel') close();
      else if (act === 'del') {
        const a = ed.querySelector('.ce-a')!;
        if (a.querySelector('.ce-why')) return;
        const w = document.createElement('div'); w.className = 'ce-why';
        w.innerHTML = `<input class="form-control form-control-sm" aria-label="Reason for deleting" placeholder="Reason for deleting (required)" maxlength="300"><button type="button" class="btn btn-sm btn-danger" data-act="del-ok">Delete contact</button>`;
        a.appendChild(w); w.querySelector('input')!.focus();
      } else if (act === 'save' || act === 'del-ok') {
        const del = act === 'del-ok', why = (ed.querySelector<HTMLInputElement>('.ce-why input')?.value ?? '').trim();
        const v = val();
        if (del && !why) { msg.textContent = 'Give the reason for deleting.'; return; }
        if (!del && !v.name && !v.designation) { msg.textContent = 'Give a name or a designation.'; return; }
        if (!del && !mailsOf(v.email).every(m => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m))) { msg.textContent = 'Check the email address.'; return; }
        // the whole list as it would be, the change made in it
        const groups = readPage(this.root).map(x => ({ ...x }));
        const gi = [...this.root.querySelectorAll('tbody.og')].indexOf(g);
        const rows = [...g.querySelectorAll<HTMLTableRowElement>('tr.pr')];
        const list = rows.map(readRow);
        const i = tr ? rows.indexOf(tr) : -1;
        if (del) list.splice(i, 1); else if (tr) list[i] = v; else list.push(v);
        groups[gi] = { title: groupTitle(g), rows: list };
        ed.querySelectorAll('button').forEach(b => b.disabled = true); msg.textContent = '';
        try {
          await this.api.saveContent(this.contentKey, { v: 1, groups } satisfies Saved, del ? why : undefined);
          close();
          this.apply(groups);
          this.root.querySelectorAll('tbody.og').forEach(x => x.querySelectorAll<HTMLTableRowElement>('tr.pr').forEach(t => this.pencil(x, t)));
          toast(del ? 'Contact deleted.' : 'Contact saved.');
        } catch (x) { msg.textContent = errorText(x); ed.querySelectorAll('button').forEach(b => b.disabled = false); }
      }
    });
  }
}

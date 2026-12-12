import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { HOSTED, MonitorApi } from './api';

export interface Loaded<T> { data: T; updatedBy: string | null; updatedAt: string | null }

/**
 * Text pages (About, Milestones, Payment schedule). What an engineer saved through the site wins;
 * until then the page shows the content published with the website (public/assets/content/{key}.json).
 */
@Injectable({ providedIn: 'root' })
export class ContentStore {
  private readonly api = inject(MonitorApi);
  private readonly http = inject(HttpClient);

  async load<T>(key: string): Promise<Loaded<T>> {
    try {
      const c = await this.api.content<T>(key);
      if (!c) return { data: await this.published<T>(key), updatedBy: null, updatedAt: null };
      return { data: c.data, updatedBy: c.updatedBy, updatedAt: c.updatedAt };
    } catch (e) {
      // nothing saved (404), offline (0), or on the hosted copy an answer that was not captured: the published content
      if (!(e instanceof HttpErrorResponse) || (e.status !== 404 && e.status !== 0 && !HOSTED)) throw e;
      return { data: await this.published<T>(key), updatedBy: null, updatedAt: null };
    }
  }

  published<T>(key: string): Promise<T> { return firstValueFrom(this.http.get<T>(`assets/content/${key}.json`)); }

  /** `reason`: given when the change removes something (kept in the audit log) */
  save(key: string, data: unknown, reason?: string) { return this.api.saveContent(key, data, reason); }
}

/** deep copy for edit buffers */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** the global viewer opens any element carrying data-pdf; this opens one from code */
export function openPdfViewer(url: string, title: string): void {
  const a = document.createElement('a'); a.dataset['pdf'] = url; a.dataset['title'] = title;
  document.body.appendChild(a); a.click(); a.remove();
}

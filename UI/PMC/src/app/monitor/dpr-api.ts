import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { HOSTED, MonitorApi } from './api';
import { loadOverrides } from './overrides';

// ---------------------------------------------------------------- the DPR workbooks (PMC admin; see PMCSSP DprController)

export interface DprSheetInfo { name: string; rows: number; cols: number }
export interface DprWorkbook { key: string; title: string; fileName: string; updatedAt: string | null; updatedBy: string | null; sheets: DprSheetInfo[] }
export interface DprMerge { r: number; c: number; rs: number; cs: number }
export interface DprStyle {
  b?: boolean; i?: boolean; bg?: string | null; fg?: string | null; al?: 'left' | 'center' | 'right' | null; va?: 'top' | 'middle' | 'bottom' | null;
  wrap?: boolean; fs?: number | null; bd?: unknown;
}
export type DprCellType = 'n' | 's' | 'b' | 'd' | 'e' | 'z';
export interface DprCell { r: number; c: number; v: string | null; raw: unknown; f: string | null; s: number | null; t: DprCellType }
export interface SheetDto {
  name: string; rows: number; cols: number; colWidths: number[]; rowHeights: number[]; frozenRows: number; frozenCols: number;
  merges: DprMerge[]; styles: DprStyle[]; cells: DprCell[]; version: string | number; warnings: string[];
  /** 0-based rows / columns hidden in the Excel file: sent at their normal size, only marked in the headers */
  hiddenRows?: number[]; hiddenCols?: number[];
  /** the workbook's default font size in pt (a style's fs is sent only when it differs) */
  fontSize?: number;
}
export type SyncStatus = 'updated' | 'unchanged' | 'unmatched' | 'error';
export interface SyncRow {
  key: string; sheet: string; label: string; value: number | string | null; unit: string | null; itemCode: string | null; itemName: string | null;
  itemId?: number | null; before: number | string | null; after: number | string | null; status: SyncStatus; message: string | null;
}
export interface SyncReport { at: string; by: string | null; dprDate: string | null; updated: number; unchanged: number; unmatched: number; errors: number; rows: SyncRow[] }
export interface DprSaveResult { sheet: SheetDto; changedSheets: string[]; sync: SyncReport | null }
export interface DprEdit { r: number; c: number; value: string }
export interface DprHistory { at: string; user: string; key: string; sheet: string | null; cell: string | null; before: string | null; after: string | null; kind: 'edit' | 'upload' | 'rows' | 'sync' }

/** The DPR workbook endpoints (/api/dpr/...); the login token is added by authInterceptor. */
@Injectable({ providedIn: 'root' })
export class DprApi {
  private readonly http = inject(HttpClient);
  private readonly api = inject(MonitorApi);
  private readonly base = this.api.base + '/dpr';

  workbooks() { return firstValueFrom(this.http.get<DprWorkbook[]>(`${this.base}/workbooks`)); }
  sheet(key: string, name: string) {
    return firstValueFrom(this.http.get<SheetDto>(`${this.base}/${enc(key)}/sheet`, { params: new HttpParams().set('name', name) }));
  }
  saveCells(key: string, sheet: string, version: SheetDto['version'], edits: DprEdit[]) {
    return firstValueFrom(this.http.put<DprSaveResult>(`${this.base}/${enc(key)}/cells`, { sheet, version, edits }));
  }
  rows(key: string, sheet: string, version: SheetDto['version'], at: number, count: number, del: boolean) {
    return firstValueFrom(this.http.post<DprSaveResult>(`${this.base}/${enc(key)}/rows`, { sheet, version, at, count, delete: del }));
  }
  download(key: string) { return firstValueFrom(this.http.get(`${this.base}/${enc(key)}/download`, { responseType: 'blob', observe: 'response' })); }
  upload(key: string, file: File) {
    const f = new FormData(); f.append('file', file);
    return firstValueFrom(this.http.post<{ workbook: DprWorkbook; sync: SyncReport | null }>(`${this.base}/${enc(key)}/upload`, f));
  }
  history(key?: string, take = 100) {
    let p = new HttpParams().set('take', take); if (key) p = p.set('key', key);
    return firstValueFrom(this.http.get<DprHistory[]>(`${this.base}/history`, { params: p }));
  }
  runSync() { return firstValueFrom(this.http.post<SyncReport>(`${this.base}/sync`, {})); }
  lastSync() { return firstValueFrom(this.http.get<SyncReport | null>(`${this.base}/sync`)); }

  /**
   * After a save / upload / sync: the headline figures (ui-overrides) are read again and MonitorApi.version moves, so every
   * page (progress overview, phase pages, board, brief, day, register, monthly, the shell's phase menu) reloads its figures.
   */
  async refreshSite(): Promise<void> {
    try { await loadOverrides(this.api.base, HOSTED); } catch { /* keep the figures in force */ }
    this.api.changed();
  }
}

const enc = encodeURIComponent;

/** the server's message of a failed call (409 { message }, 400 problem details, plain text) */
export function dprError(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 0) return 'The server is not reachable. Check that the API is running.';
    if (e.status === 401) return 'Please log in again.';
    if (e.status === 403) return 'Only the PMC administrator can change the DPR workbooks.';
    if (e.status === 404) return 'Not found on the server (is the DPR service running?).';
    const b = e.error;
    if (typeof b === 'string' && b) return b;
    if (b?.message) return b.message;
    if (b?.detail) return b.detail;
    if (b?.title) return b.title;
    return `Request failed (${e.status}).`;
  }
  return String(e);
}

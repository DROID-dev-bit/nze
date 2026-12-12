import { Component, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Auth, Drawing, MonitorApi, errorText } from '../api';
import { fmt } from '../ui';

/**
 * Workspace: the daily site drawing. The site team uploads the day's DXF (and its PDF sheet); the website reads it by
 * itself, rebuilds the utility 3D, the construction 3D and the sheet, and proposes a draft for any rise in finished piles.
 */
@Component({
  selector: 'm-drawings-panel',
  imports: [FormsModule, RouterLink],
  template: `
    <div class="mgrid c2">
      @if (auth.canEnter()) {
        <section class="mcard">
          <h2><i class="bi bi-cloud-arrow-up"></i> Upload the day's drawing</h2>
          <p class="small text-muted mb-3">The DXF is read automatically: pile status, the drawing's status table, the utilities and the BWSSB line.
            The utility 3D, the construction 3D and the sheet on the website follow it within a minute. A rise in finished piles becomes a draft for a PMC engineer to verify.</p>
          <form class="mform" (ngSubmit)="upload()">
            <label>Drawing (DXF) <span class="req">*</span>
              <input type="file" class="form-control form-control-sm" accept=".dxf" (change)="pick($event, 'dxf')" required></label>
            <label>Sheet (PDF) <small class="text-muted">optional, shown view-only</small>
              <input type="file" class="form-control form-control-sm" accept=".pdf,application/pdf" (change)="pick($event, 'pdf')"></label>
            <label>Date of the drawing
              <input type="date" class="form-control form-control-sm" [(ngModel)]="date" name="date" [max]="todayIso"></label>
            <small class="text-muted d-block mb-2">Taken from the file name (e.g. "Utility Details 04-12-2026.dxf") when left empty. A second upload for the same date replaces the first.</small>
            <button class="btn btn-sm btn-primary" [disabled]="busy() || !dxf"><i class="bi bi-upload"></i> {{ busy() ? 'Uploading…' : 'Upload and read' }}</button>
            @if (msg()) { <div class="alert alert-info py-2 small mt-2 mb-0">{{ msg() }}</div> }
          </form>
        </section>
      }
      <section class="mcard">
        <h2><i class="bi bi-file-earmark-ruled"></i> Latest drawing</h2>
        @if (latest(); as d) {
          <div class="dw-head"><b>{{ fmt.date(d.date) }}</b><span class="rag" [class]="'r-' + (d.state === 'Ready' ? 'Complete' : d.state === 'Failed' ? 'Red' : 'Amber')">{{ stateText(d) }}</span></div>
          @if (d.summary; as s) {
            <div class="dw-kpis">
              <div><b>{{ s.statusTable.totalCompleted ?? s.piles.finished }}</b><small>piles finished<br>(drawing's table{{ s.statusTable.totalCompleted === s.piles.finished ? ', matches the colours' : '' }})</small></div>
              <div><b class="bad">{{ s.piles.blocked }}</b><small>piles cannot be done<br>{{ s.blockedNearPipe.within1m ?? 0 }} within 1 m of the BWSSB line</small></div>
              <div><b>{{ s.utilities.inRow }}</b><small>utilities inside the<br>construction barricades, of {{ s.utilities.total }}</small></div>
              <div><b>{{ s.statusTable.workFront ?? '—' }}</b><small>work front<br>towards SMVT</small></div>
            </div>
            @if (d.change; as c) {
              <p class="small mb-1"><b>Since {{ fmt.date(c.previous) }}:</b> {{ signed(c.pilesFinished) }} piles finished, {{ signed(c.pilesBlocked) }} blocked, {{ signed(c.utilitiesInRow) }} utilities inside the barricades.</p>
              @if (c.piersWithNewPiles.length) { <p class="small mb-1">New piles at {{ c.piersWithNewPiles.join(', ') }}.</p> }
              @if (c.piersUnblocked.length) { <p class="small mb-1 text-success">Cleared: {{ c.piersUnblocked.join(', ') }}.</p> }
            } @else { <p class="small text-muted mb-1">The first drawing on the website: changes show from the next one.</p> }
            @if (s.piles.darkGreen) { <p class="small text-muted mb-1">{{ s.piles.darkGreen }} pile circles are filled dark green, the drawing's colour for trees: they are not pile progress and count as not started.</p> }
            @if (d.draftEntryId) { <p class="small mb-0"><i class="bi bi-hourglass-split"></i> A draft for "Piles completed" waits for verification · <a routerLink="/manage" [queryParams]="{ tab: 'verify' }">Verify</a></p> }
          }
          <div class="d-flex gap-2 mt-2 flex-wrap">
            <a class="btn btn-sm btn-outline-primary" routerLink="/phase/5" [queryParams]="{ tab: '3d' }"><i class="bi bi-box"></i> Utility 3D</a>
            <a class="btn btn-sm btn-outline-primary" routerLink="/phase/8" [queryParams]="{ tab: '3d' }"><i class="bi bi-buildings"></i> Construction 3D</a>
            @if (d.summary?.hasSheet) { <a class="btn btn-sm btn-outline-primary" routerLink="/phase/5" [queryParams]="{ tab: 'plan' }"><i class="bi bi-map"></i> The sheet</a> }
          </div>
        } @else { <p class="text-muted small mb-0">No drawing has been read yet.</p> }
      </section>
    </div>

    <section class="mcard flush">
      <h2 class="px-3 pt-3"><i class="bi bi-clock-history"></i> Every drawing</h2>
      <div class="tscroll">
        <table class="mt">
          <thead><tr><th>Date</th><th>State</th><th class="num">Piles finished</th><th class="num">Cannot be done</th><th class="num">Inside barricades</th><th>Files</th><th>Uploaded</th><th></th></tr></thead>
          <tbody>
            @for (d of list(); track d.id) {
              <tr>
                <td class="nowrap"><b>{{ fmt.date(d.date) }}</b></td>
                <td><span class="rag" [class]="'r-' + (d.state === 'Ready' ? 'Complete' : d.state === 'Failed' ? 'Red' : 'Amber')">{{ stateText(d) }}</span></td>
                <td class="num">{{ d.summary?.statusTable?.totalCompleted ?? d.summary?.piles?.finished ?? '—' }}@if (d.change && d.change.pilesFinished) { <small class="ms-1" [class.text-success]="d.change.pilesFinished > 0">{{ signed(d.change.pilesFinished) }}</small> }</td>
                <td class="num">{{ d.summary?.piles?.blocked ?? '—' }}@if (d.change && d.change.pilesBlocked) { <small class="ms-1">{{ signed(d.change.pilesBlocked) }}</small> }</td>
                <td class="num">{{ d.summary?.utilities?.inRow ?? '—' }}</td>
                <td class="small">{{ d.dxfName }}@if (d.pdfName) { <br><span class="text-muted">{{ d.pdfName }}</span> }</td>
                <td class="small nowrap">{{ d.uploadedBy }}<br><span class="text-muted">{{ fmt.dateTime(d.uploadedAt) }}</span></td>
                <td class="nowrap">
                  @if (d.log) { <button class="ico" (click)="showLog.set(showLog() === d.id ? null : d.id)" title="What the reader did"><i class="bi bi-terminal"></i></button> }
                  @if (auth.isAdmin()) {
                    <button class="ico" (click)="reprocess(d)" title="Read again"><i class="bi bi-arrow-repeat"></i></button>
                    <button class="ico" (click)="remove(d)" title="Remove"><i class="bi bi-trash"></i></button>
                  }
                </td>
              </tr>
              @if (showLog() === d.id) { <tr><td colspan="8"><pre class="dw-log">{{ d.log }}</pre></td></tr> }
            } @empty { <tr><td colspan="8" class="text-muted small">No drawings yet.</td></tr> }
          </tbody>
        </table>
      </div>
    </section>
  `,
})
export class DrawingsPanel implements OnDestroy {
  protected readonly fmt = fmt;
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  protected readonly list = signal<Drawing[]>([]);
  protected readonly latest = computed(() => this.list().find(d => d.state === 'Ready') ?? this.list()[0] ?? null);
  protected readonly busy = signal(false);
  protected readonly msg = signal<string | null>(null);
  protected readonly showLog = signal<number | null>(null);
  protected readonly todayIso = new Date().toISOString().slice(0, 10);
  protected dxf: File | null = null;
  protected pdf: File | null = null;
  protected date = '';
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() { effect(() => { this.api.version(); this.load(); }); }
  ngOnDestroy(): void { if (this.timer) clearTimeout(this.timer); }

  private async load(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    try { this.list.set(await this.api.drawings()); } catch (e) { this.msg.set(errorText(e)); }
    // while a drawing is being read, look again every few seconds
    if (this.list().some(d => d.state === 'Queued' || d.state === 'Processing')) this.timer = setTimeout(() => this.load(), 4000);
    else if (this.list().length && this.wasBusy) { this.wasBusy = false; this.api.changed(); }
  }
  private wasBusy = false;

  protected stateText(d: Drawing): string { return d.state === 'Ready' ? 'Read' : d.state === 'Failed' ? 'Could not be read' : d.state === 'Processing' ? 'Reading…' : 'Waiting'; }
  protected signed(n: number): string { return (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n); }
  protected pick(ev: Event, k: 'dxf' | 'pdf'): void { const f = (ev.target as HTMLInputElement).files?.[0] ?? null; if (k === 'dxf') this.dxf = f; else this.pdf = f; }

  protected async upload(): Promise<void> {
    if (!this.dxf) return;
    this.busy.set(true); this.msg.set(null);
    try {
      const d = await this.api.uploadDrawing(this.dxf, this.pdf, this.date || undefined);
      this.msg.set(`Uploaded the drawing of ${fmt.date(d.date)}. It is being read; this takes under a minute.`);
      this.wasBusy = true; await this.load();
    } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }
  protected async reprocess(d: Drawing): Promise<void> {
    try { await this.api.reprocessDrawing(d.id); this.wasBusy = true; await this.load(); } catch (e) { alert(errorText(e)); }
  }
  protected async remove(d: Drawing): Promise<void> {
    if (!confirm(`Remove the drawing of ${fmt.date(d.date)} from the website? The 3D views go back to the previous drawing.`)) return;
    try { await this.api.deleteDrawing(d.id); this.api.changed(); } catch (e) { alert(errorText(e)); }
  }
}

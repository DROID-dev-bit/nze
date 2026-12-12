import { Component, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MonitorApi, NodeRow } from './api';
import { PBar, RagBadge, fmt, scheduleText } from './ui';

/**
 * The structure, stage by stage in the order it is built (piles → pile caps → piers → … → wearing coat),
 * as metro and flyover projects report a viaduct: count done against total for each stage.
 */
@Component({
  selector: 'm-stage-ladder',
  imports: [RouterLink, PBar, RagBadge],
  template: `
    @if (rows().length) {
      <div class="tscroll" style="max-height:none">
        <table class="mt reg">
          <thead><tr>
            <th class="num">#</th><th>Stage</th><th class="num">Done</th><th class="num">Total</th><th>Unit</th>
            <th style="width:24%">Progress</th><th class="num">Complete</th><th>Status</th>
          </tr></thead>
          <tbody>
            @for (r of rows(); track r.id; let i = $index) {
              <tr class="click" (click)="open(r.id)">
                <td class="num code">{{ i + 1 }}</td>
                <td class="nm"><a [routerLink]="['/phase', r.id]" (click)="$event.stopPropagation()">{{ r.name }}</a></td>
                <td class="num fw-semibold">{{ fmt.num(r.done) }}</td>
                <td class="num">{{ fmt.num(r.total) }}</td>
                <td>{{ fmt.unit(r.unit) }}</td>
                <td><m-pbar [ev]="r.ev" [pv]="r.pv" [rag]="r.rag" [showText]="false" /></td>
                <td class="num">{{ fmt.pct1(r.ev) }}</td>
                <td><m-rag [rag]="r.rag" [label]="schedule(r)" /></td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @else if (loaded()) {
      <p class="empty">No structure stages are set up.</p>
    }`,
})
export class StageLadder {
  protected readonly fmt = fmt;
  private readonly api = inject(MonitorApi);
  private readonly router = inject(Router);
  protected readonly schedule = scheduleText;
  protected open(id: number): void { this.router.navigate(['/phase', id]); }
  protected readonly rows = signal<NodeRow[]>([]);
  protected readonly loaded = signal(false);

  constructor() {
    effect(() => {
      this.api.version();
      this.api.stages().then(r => { this.rows.set(r); this.loaded.set(true); }, () => this.loaded.set(true));
    });
  }
}

import { Component, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { MonitorApi } from '../api';

/** Old links (group.php?g=LAND, /financial, /physical) and /group?g=4.2 open the matching phase or sub-item page. */
const GROUPS: Record<string, string> = { PRECON: '1', DESIGN: '2', LAND: '4', UTILITY: '5', TREE: '6', CONSTRUCTION: '8' };

@Component({ selector: 'm-code-redirect', template: `<div class="loading">Opening…</div>` })
export class CodeRedirect {
  private readonly api = inject(MonitorApi);

  constructor() {
    const route = inject(ActivatedRoute).snapshot, router = inject(Router);
    const g = (route.queryParamMap.get('g') ?? '').toUpperCase();
    const code = route.data['code'] ?? GROUPS[g] ?? (/^\d+(\.\d+)*$/.test(g) ? g : '1');
    this.find(code).then(
      id => router.navigate(id ? ['/phase', id] : ['/'], { replaceUrl: true }),
      () => router.navigate(['/'], { replaceUrl: true }));
  }

  /**
   * The page id of a code. The API answers directly; the hosted copy only holds a few of those answers,
   * so the phase list (summary) and then the schedule tree (gantt) are searched before giving up.
   */
  private async find(code: string): Promise<number | null> {
    try { return (await this.api.byCode(code)).id; } catch { /* not captured on the hosted copy */ }
    try {
      const p = (await this.api.summary()).phases.find(x => x.code === code);
      if (p) return p.id;
    } catch { /* fall through */ }
    try {
      const r = (await this.api.gantt(10)).find(x => x.code === code);
      if (r) return r.id;
    } catch { /* fall through */ }
    return null;
  }
}

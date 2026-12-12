import { Component, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { MonitorApi } from '../api';

/** Old links (group.php?g=LAND, /financial, /physical) and /group?g=4.2 open the matching phase or sub-item page. */
const GROUPS: Record<string, string> = { PRECON: '1', DESIGN: '2', LAND: '4', UTILITY: '5', TREE: '6', CONSTRUCTION: '8' };

@Component({ selector: 'm-code-redirect', template: `<div class="loading">Opening…</div>` })
export class CodeRedirect {
  constructor() {
    const route = inject(ActivatedRoute).snapshot, router = inject(Router), api = inject(MonitorApi);
    const g = (route.queryParamMap.get('g') ?? '').toUpperCase();
    const code = route.data['code'] ?? GROUPS[g] ?? (/^\d+(\.\d+)*$/.test(g) ? g : '1');
    api.byCode(code).then(r => router.navigate(['/phase', r.id], { replaceUrl: true }), () => router.navigate(['/'], { replaceUrl: true }));
  }
}

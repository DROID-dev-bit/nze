import { Component, ElementRef, OnDestroy, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { Auth } from './api';

export interface PlanImage { title: string; src: string; thumb: string; card?: string; note?: string }

/**
 * View-only display of drawings and the 3D model. Nothing here can be saved from the page: no download link, no
 * right-click, no drag, save / print / devtools shortcuts swallowed, printing blanked, the view blurred whenever the
 * window loses focus (screen-snipping tools take focus), and a watermark naming the viewer and the time.
 * A browser cannot stop a phone camera or every capture tool; the watermark makes any copy traceable.
 */
@Component({
  selector: 'm-secure-view',
  template: `
    <div class="sv" #box [class.frame]="kind() === 'frame'" [class.full]="full()" [class.veiled]="veiled()" [style.height]="full() ? null : height()"
         (contextmenu)="$event.preventDefault()" (dragstart)="$event.preventDefault()">
      @if (kind() === 'image' && img(); as im) {
        <div class="sv-stage" #stage (wheel)="wheel($event)" (pointerdown)="down($event)" (pointermove)="move($event)" (pointerup)="up($event)" (pointercancel)="up($event)"
             (dblclick)="zoomAt(2, $event)" [class.grab]="scale() > fitScale()">
          <div class="sv-img" [style.width.px]="nat().w" [style.height.px]="nat().h"
               [style.background-image]="'url(' + (hi() ? im.src : im.thumb) + ')'"
               [style.transform]="'translate(' + tx() + 'px,' + ty() + 'px) scale(' + scale() + ')'"></div>
        </div>
        <div class="sv-tools no-print">
          <button type="button" (click)="zoomBy(1.4)" title="Zoom in" aria-label="Zoom in"><i class="bi bi-zoom-in"></i></button>
          <button type="button" (click)="zoomBy(1 / 1.4)" title="Zoom out" aria-label="Zoom out"><i class="bi bi-zoom-out"></i></button>
          <button type="button" (click)="fit()" title="Fit to view" aria-label="Fit to view"><i class="bi bi-arrows-angle-contract"></i></button>
          <span class="z">{{ zoomPct() }}%</span>
        </div>
      }
      @if (kind() === 'frame' && frameUrl(); as u) {
        <iframe [src]="u" [title]="title()" allow="fullscreen" referrerpolicy="same-origin" loading="lazy"></iframe>
      }
      <button type="button" class="sv-full no-print" (click)="toggleFull()" [title]="full() ? 'Exit full screen' : 'Full screen'" [attr.aria-label]="full() ? 'Exit full screen' : 'Full screen'">
        <i class="bi" [class]="full() ? 'bi-fullscreen-exit' : 'bi-arrows-fullscreen'"></i></button>
      @if (kind() === 'image') { <div class="sv-wm" aria-hidden="true" [style.background-image]="wm()"></div> }
      <div class="sv-badge" aria-hidden="true"><i class="bi bi-shield-lock"></i> View only</div>
      @if (veiled()) { <div class="sv-veil" (click)="unveil()"><div><i class="bi bi-eye-slash"></i><b>View only</b><small>Click to continue viewing</small></div></div> }
    </div>
    <p class="sv-print">Drawings and the 3D model are shown on the website only and are not printed.</p>
  `,
})
export class SecureView implements OnDestroy {
  readonly kind = input<'image' | 'frame'>('image');
  readonly img = input<PlanImage | null>(null);
  readonly src = input<string>('');
  readonly title = input<string>('');
  readonly height = input<string>('min(72vh, 720px)');

  private readonly auth = inject(Auth);
  private readonly san = inject(DomSanitizer);
  private readonly box = viewChild<ElementRef<HTMLElement>>('box');
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');

  protected readonly full = signal(false);
  protected readonly veiled = signal(false);
  protected readonly hi = signal(false);
  protected readonly nat = signal({ w: 1200, h: 1040 });
  protected readonly scale = signal(1);
  protected readonly fitScale = signal(1);
  protected readonly tx = signal(0);
  protected readonly ty = signal(0);
  protected readonly zoomPct = computed(() => Math.round((this.scale() / this.fitScale()) * 100));
  protected readonly frameUrl = computed<SafeResourceUrl | null>(() => this.src() ? this.san.bypassSecurityTrustResourceUrl(this.src()) : null);

  protected readonly wm = computed(() => {
    const u = this.auth.user();
    const when = new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const text = ['B-SMILE · IOC Rotary Flyover · View only', u?.displayName || u?.userName, when].filter(Boolean).join(' · ')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="220"><text x="16" y="124" transform="rotate(-24 220 110)" font-family="Inter,Segoe UI,Arial" font-size="14" font-weight="600" fill="#16232e">${text}</text></svg>`;
    return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
  });

  private drag: { id: number; x: number; y: number; tx: number; ty: number } | null = null;
  private readonly off: (() => void)[] = [];
  private ro?: ResizeObserver;

  constructor() {
    // the drawing: show the light copy at once, swap to the full-resolution one when it has arrived
    effect(() => {
      const im = this.img(); this.hi.set(false); if (!im) return;
      const t = new Image(); t.onload = () => { this.nat.set({ w: t.naturalWidth, h: t.naturalHeight }); setTimeout(() => this.fit()); }; t.src = im.thumb;
      const h = new Image(); h.onload = () => { if (this.img() === im) { const k = h.naturalWidth / this.nat().w; this.nat.set({ w: h.naturalWidth, h: h.naturalHeight }); this.scale.update(s => s / k); this.fitScale.update(s => s / k); this.hi.set(true); } }; h.src = im.src;
    });
    effect(() => { const el = this.box()?.nativeElement; if (el && !this.ro) { this.ro = new ResizeObserver(() => this.fit()); this.ro.observe(el); } });

    const on = <K extends keyof WindowEventMap>(t: EventTarget, ev: K | string, fn: (e: any) => void, cap = true) => { t.addEventListener(ev, fn, cap); this.off.push(() => t.removeEventListener(ev, fn, cap)); };
    const check = () => setTimeout(() => this.veiled.set(!document.hasFocus() || document.visibilityState !== 'visible'), 80);
    on(window, 'blur', check); on(window, 'focus', check); on(document, 'visibilitychange', check);
    on(window, 'keydown', (e: KeyboardEvent) => this.keys(e)); on(window, 'keyup', (e: KeyboardEvent) => this.keys(e));
    on(window, 'beforeprint', () => this.veiled.set(true));
    on(document, 'fullscreenchange', () => { if (!document.fullscreenElement) this.full.set(false); setTimeout(() => this.fit()); });
    document.body.classList.add('sv-on');
  }

  ngOnDestroy(): void { this.off.forEach(f => f()); this.ro?.disconnect(); document.body.classList.remove('sv-on'); }

  private keys(e: KeyboardEvent): void {
    const k = (e.key || '').toLowerCase(), mod = e.ctrlKey || e.metaKey;
    if (k === 'printscreen' || e.code === 'PrintScreen') {
      this.veiled.set(true); try { navigator.clipboard?.writeText(''); } catch { /* not allowed: ignore */ }
    }
    if ((mod && /^(s|p|u)$/.test(k)) || k === 'f12' || (mod && e.shiftKey && /^(i|j|c|s)$/.test(k)) || (e.metaKey && e.shiftKey && /^[345]$/.test(k))) {
      e.preventDefault(); e.stopPropagation(); if (e.shiftKey) this.veiled.set(true);
    }
  }
  protected unveil(): void { this.veiled.set(false); }

  // ---------------------------------------------------------------- pan and zoom
  protected fit(): void {
    const st = this.stage()?.nativeElement; if (!st) return;
    const W = st.clientWidth, H = st.clientHeight, n = this.nat(); if (!W || !H) return;
    const s = Math.min(W / n.w, H / n.h);
    this.fitScale.set(s); this.scale.set(s); this.tx.set((W - n.w * s) / 2); this.ty.set((H - n.h * s) / 2);
  }
  protected zoomBy(k: number): void { const st = this.stage()?.nativeElement; if (st) this.zoomTo(this.scale() * k, st.clientWidth / 2, st.clientHeight / 2); }
  protected zoomAt(k: number, e: MouseEvent): void { const r = this.stage()!.nativeElement.getBoundingClientRect(); this.zoomTo(this.scale() * k, e.clientX - r.left, e.clientY - r.top); }
  protected wheel(e: WheelEvent): void { e.preventDefault(); this.zoomAt(e.deltaY < 0 ? 1.18 : 1 / 1.18, e); }
  private zoomTo(s: number, cx: number, cy: number): void {
    s = Math.max(this.fitScale(), Math.min(s, this.fitScale() * 12));
    const k = s / this.scale();
    this.tx.set(cx - (cx - this.tx()) * k); this.ty.set(cy - (cy - this.ty()) * k); this.scale.set(s);
    if (s <= this.fitScale() + 1e-9) this.fit();
  }
  protected down(e: PointerEvent): void { (e.target as HTMLElement).setPointerCapture?.(e.pointerId); this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, tx: this.tx(), ty: this.ty() }; }
  protected move(e: PointerEvent): void { const d = this.drag; if (!d || d.id !== e.pointerId) return; this.tx.set(d.tx + e.clientX - d.x); this.ty.set(d.ty + e.clientY - d.y); }
  protected up(_e: PointerEvent): void { this.drag = null; }

  protected async toggleFull(): Promise<void> {
    const el = this.box()?.nativeElement; if (!el) return;
    if (document.fullscreenElement) { await document.exitFullscreen(); this.full.set(false); }
    else { try { await el.requestFullscreen(); this.full.set(true); } catch { this.full.set(!this.full()); } }
    setTimeout(() => this.fit(), 60);
  }
}

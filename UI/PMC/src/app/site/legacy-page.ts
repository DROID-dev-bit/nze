import { AfterViewInit, Directive, ElementRef, OnDestroy, inject } from '@angular/core';
import { initPage } from './legacy';

/** Base for every converted page: runs the page behaviour once its HTML is on screen. */
@Directive()
export abstract class LegacyPage implements AfterViewInit, OnDestroy {
  /** Chart data taken from the live page's inline scripts (window.HOME_PIE, window.GROUP, …). */
  protected readonly data: Record<string, unknown> = {};
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private dispose: () => void = () => {};

  ngAfterViewInit(): void {
    this.dispose = initPage(this.host.nativeElement, this.data);
  }

  ngOnDestroy(): void {
    this.dispose();
  }
}

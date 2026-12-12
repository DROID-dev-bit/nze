import { AfterViewInit, Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Auth, errorText } from '../api';

/** Sign-in for PMC, EPC and B-SMILE users (same look as the old login page). */
@Component({
  selector: 'm-login-page',
  imports: [FormsModule, RouterLink],
  template: `
    <main class="login-wrap">
      <div class="container">
        <div class="row justify-content-center">
          <div class="col-md-8 col-lg-5">
            <div class="login-card">
              @if (auth.user(); as u) {
                <h1>Signed in</h1>
                <p>You are signed in as <b>{{ u.displayName }}</b> ({{ u.role }}, {{ u.organisation }}).</p>
                <div class="d-flex gap-2"><a class="btn btn-brand" routerLink="/manage">Go to workspace</a><button class="btn btn-outline-secondary" (click)="auth.logout()">Sign out</button></div>
              } @else {
                <h1>Data Entry Login</h1>
                <p class="text-muted">Only authorised users can enter progress data. Progress is visible to everyone on the home page.</p>
                <form (ngSubmit)="submit()" novalidate>
                  <div class="form-floating mb-3">
                    <input #user class="form-control" id="u" name="username" placeholder="Username" required [(ngModel)]="userName" autocomplete="username">
                    <label for="u">Username</label>
                  </div>
                  <div class="form-floating mb-3 position-relative">
                    <input class="form-control" id="p" name="password" [type]="show() ? 'text' : 'password'" placeholder="Password" required [(ngModel)]="password" autocomplete="current-password">
                    <label for="p">Password</label>
                    <button type="button" class="pw-toggle" [attr.aria-label]="show() ? 'Hide password' : 'Show password'" (click)="show.set(!show())"><i class="bi" [class]="show() ? 'bi-eye-slash' : 'bi-eye'"></i></button>
                  </div>
                  @if (error()) { <div class="alert alert-danger py-2 small">{{ error() }}</div> }
                  <button class="btn btn-brand w-100 btn-lg" [disabled]="busy()">{{ busy() ? 'Signing in…' : 'Sign in' }}</button>
                </form>
                <p class="small text-muted mt-3 mb-0">Roles: <b>Admin</b> (PMC) edits phases and sub-items, verifies and manages users · <b>Engineer</b> (PMC / EPC) records daily progress and site diaries ·
                  <b>Viewer</b> (B-SMILE officials) sees everything including internal remarks.</p>
              }
              <p class="mt-3 mb-0"><a routerLink="/">← Back to the progress overview</a></p>
            </div>
          </div>
        </div>
      </div>
    </main>`,
})
export class LoginPage implements AfterViewInit {
  protected readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly userInput = viewChild<ElementRef<HTMLInputElement>>('user');
  protected userName = '';
  protected password = '';
  protected readonly show = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  ngAfterViewInit(): void { this.userInput()?.nativeElement.focus(); }

  protected async submit(): Promise<void> {
    if (!this.userName || !this.password) { this.error.set('Enter user name and password.'); return; }
    this.busy.set(true); this.error.set(null);
    try {
      await this.auth.login(this.userName.trim(), this.password);
      this.router.navigateByUrl(this.route.snapshot.queryParamMap.get('next') ?? '/manage');
    } catch (e) {
      this.error.set(errorText(e) === 'Please log in again.' ? 'Wrong user name or password.' : errorText(e));
    } finally { this.busy.set(false); }
  }
}

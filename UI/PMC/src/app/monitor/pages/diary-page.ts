import { Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { Auth, Crew, Diary, Machine, Material, MonitorApi, errorText } from '../api';
import { dayNum, fmt, isoOf, today } from '../ui';
import { ViewTabs } from './view-tabs';

const TRADES = ['Engineer', 'Supervisor', 'Safety officer', 'Surveyor', 'Mason', 'Carpenter', 'Bar bender', 'Welder', 'Fitter', 'Electrician', 'Machine operator', 'Driver', 'Skilled helper', 'Unskilled labour'];
const MACHINES = ['Piling rig', 'Crane', 'Hydra crane', 'Excavator', 'Backhoe loader (JCB)', 'Transit mixer', 'Concrete pump', 'Batching plant', 'Tipper', 'Vibratory roller', 'Motor grader', 'Paver', 'DG set', 'Water tanker', 'Welding machine'];
const MATERIALS: [string, string][] = [['Cement', 'bags'], ['Reinforcement steel', 't'], ['Ready-mix concrete', 'cum'], ['Coarse aggregate', 'cum'], ['M-sand', 'cum'], ['Structural steel', 't'], ['Bitumen', 't'], ['Liner pipes', 'Acres'], ['Bearings', 'Acres']];

type Form = Omit<Diary, 'id' | 'state' | 'enteredBy' | 'enteredAt' | 'verifiedBy' | 'verifiedAt' | 'rejectReason' | 'totalManpower' | 'totalMachines' | 'attachments' | 'organisation'>;

/**
 * Daily site diary (DPR) entry: one form for everything that happened on site in a day.
 * "Copy previous day" fills labour and machines from the last diary so a routine day takes a minute.
 */
/** a DPR read for another date, handed to the diary page of that date */
let PENDING_DPR: { diary: Diary; found: string[]; skipped: string[]; file: string } | null = null;

@Component({
  selector: 'm-diary-page',
  imports: [RouterLink, FormsModule, ViewTabs],
  templateUrl: './diary-page.html',
  host: { class: 'mon-page' },
})
export class DiaryPage {
  protected readonly fmt = fmt;
  protected readonly TRADES = TRADES;
  protected readonly MACHINES = MACHINES;
  protected readonly MATERIALS = MATERIALS;
  protected readonly todayIso = today();
  protected readonly auth = inject(Auth);
  private readonly api = inject(MonitorApi);
  private readonly router = inject(Router);

  protected readonly date = toSignal(inject(ActivatedRoute).paramMap.pipe(map(p => p.get('date') ?? today())), { initialValue: today() });
  protected readonly existing = signal<Diary | null>(null);
  protected readonly msg = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected f: Form = this.blank(today());
  protected photos: File[] = [];
  /** a DPR read for another date waits here until that date's page has loaded (it is a new page, so the hand-over is module-wide) */
  private get pending() { return PENDING_DPR; }
  private set pending(v: typeof PENDING_DPR) { PENDING_DPR = v; }
  protected readonly dpr = signal<{ found: string[]; skipped: string[]; file: string } | null>(null);
  protected caption = '';
  protected geo = true;
  protected readonly locked = computed(() => this.existing()?.state === 'Verified');

  constructor() {
    effect(() => { const d = this.date(); this.api.version(); this.load(d); });
  }

  private blank(date: string): Form {
    return {
      date, weather: 'Sunny', rainMm: 0, tempMaxC: null, workingHours: 8, hoursLost: 0, lostReason: '', shift: 'Day',
      manpower: [{ trade: 'Engineer', count: 0 }, { trade: 'Supervisor', count: 0 }, { trade: 'Skilled helper', count: 0 }, { trade: 'Unskilled labour', count: 0 }],
      machinery: [{ type: 'Piling rig', count: 0, hours: 8, idleHours: 0 }], materials: [],
      workSummary: '', hindrances: '', safetyIncidents: 0, nearMisses: 0, toolboxTalk: true, safetyNotes: '', qualityTests: '',
      visitors: '', instructions: '', planTomorrow: '',
    };
  }

  private mine(list: Diary[]): Diary | null { return list.find(d => d.organisation === (this.auth.user()?.organisation || 'EPC')) ?? null; }

  private async load(date: string): Promise<void> {
    this.msg.set(null);
    try {
      const d = this.mine(await this.api.diaries({ from: date, to: date }));
      this.existing.set(d);
      this.f = d ? this.toForm(d) : this.blank(date);
      if (this.pending && this.pending.diary.date === date) { this.dpr.set({ found: this.pending.found, skipped: this.pending.skipped, file: this.pending.file }); this.applyDpr(this.pending.diary); this.pending = null; }
    } catch (e) { this.msg.set(errorText(e)); }
  }

  private toForm(d: Diary): Form {
    const { id, state, enteredBy, enteredAt, verifiedBy, verifiedAt, rejectReason, totalManpower, totalMachines, attachments, organisation, ...rest } = d;
    return { ...rest, manpower: d.manpower.map(x => ({ ...x })), machinery: d.machinery.map(x => ({ ...x })), materials: d.materials.map(x => ({ ...x })) };
  }

  /** Fill labour, machines and the plan from the most recent earlier diary. */
  protected async copyPrevious(): Promise<void> {
    const end = dayNum(this.date()) - 1;
    const list = (await this.api.diaries({ from: isoOf(end - 14), to: isoOf(end) })).filter(d => d.organisation === (this.auth.user()?.organisation || 'EPC'));
    const prev = list.sort((a, b) => b.date.localeCompare(a.date))[0];
    if (!prev) { this.msg.set('No diary in the previous 14 days to copy from.'); return; }
    this.f.manpower = prev.manpower.map(x => ({ ...x }));
    this.f.machinery = prev.machinery.map(x => ({ ...x }));
    this.f.shift = prev.shift; this.f.workingHours = prev.workingHours;
    this.f.workSummary = prev.planTomorrow ? 'Planned: ' + prev.planTomorrow : this.f.workSummary;
    this.msg.set(`Copied labour and machines from ${fmt.date(prev.date)}. Adjust the numbers for today.`);
  }

  protected get crew(): number { return this.f.manpower.reduce((a, m) => a + (+m.count || 0), 0); }
  protected get machines(): number { return this.f.machinery.reduce((a, m) => a + (+m.count || 0), 0); }
  protected addCrew(): void { this.f.manpower.push({ trade: '', count: 0 } as Crew); }
  protected addMachine(): void { this.f.machinery.push({ type: '', count: 1, hours: 8, idleHours: 0 } as Machine); }
  protected addMaterial(): void { this.f.materials.push({ material: '', qty: 0, unit: '', supplier: '' } as Material); }
  protected fillUnit(m: Material): void { const hit = MATERIALS.find(x => x[0] === m.material); if (hit && !m.unit) m.unit = hit[1]; }
  protected drop<T>(list: T[], i: number): void { list.splice(i, 1); }
  protected pick(ev: Event): void { this.photos = Array.from((ev.target as HTMLInputElement).files ?? []); }

  /** Read the DPR workbook and fill the form; the engineer checks it and saves it as usual. */
  protected async importDpr(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement, file = input.files?.[0]; input.value = '';
    if (!file) return;
    this.busy.set(true); this.msg.set(null); this.dpr.set(null);
    try {
      const r = await this.api.importDpr(file);
      this.dpr.set({ found: r.found, skipped: r.skipped, file: file.name });
      const date = r.diary.date && r.diary.date !== '0001-01-01' ? r.diary.date : this.date();
      if (date > this.todayIso) { this.msg.set(`The DPR is dated ${fmt.date(date)}, which is in the future.`); return; }
      r.diary.date = date;
      if (date !== this.date()) { this.pending = { ...r, file: file.name }; this.go(date); } else this.applyDpr(r.diary);
    } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }
  private applyDpr(d: Diary): void {
    if (this.locked()) { this.msg.set(`The diary of ${fmt.date(d.date)} is already verified; the DPR was not applied.`); return; }
    const f = this.f, put = <K extends keyof Form>(k: K, v: Form[K] | null | undefined) => { if (v != null && v !== '') f[k] = v; };
    put('weather', d.weather); put('rainMm', d.rainMm); put('tempMaxC', d.tempMaxC); put('workingHours', d.workingHours); put('hoursLost', d.hoursLost);
    put('lostReason', d.lostReason); put('shift', d.shift); put('workSummary', d.workSummary); put('hindrances', d.hindrances); put('safetyNotes', d.safetyNotes);
    put('qualityTests', d.qualityTests); put('visitors', d.visitors); put('instructions', d.instructions); put('planTomorrow', d.planTomorrow);
    if (d.safetyIncidents) f.safetyIncidents = d.safetyIncidents; if (d.nearMisses) f.nearMisses = d.nearMisses; if (d.safetyNotes) f.toolboxTalk = d.toolboxTalk;
    if (d.manpower.length) f.manpower = d.manpower.map(x => ({ ...x }));
    if (d.machinery.length) f.machinery = d.machinery.map(x => ({ ...x }));
    if (d.materials.length) f.materials = d.materials.map(x => ({ ...x }));
    this.f = { ...f };
  }

  protected async save(): Promise<void> {
    this.busy.set(true); this.msg.set(null);
    try {
      const r = await this.api.saveDiary({ ...this.f, date: this.date() });
      if (this.photos.length) {
        let lat: number | undefined, lng: number | undefined;
        if (this.geo && navigator.geolocation) {
          try { const p = await new Promise<GeolocationPosition>((ok, ko) => navigator.geolocation.getCurrentPosition(ok, ko, { timeout: 8000 })); lat = p.coords.latitude; lng = p.coords.longitude; } catch { /* no location */ }
        }
        for (const file of this.photos) await this.api.uploadDiary(r.id, file, this.caption || file.name, lat, lng);
        this.photos = []; this.caption = '';
      }
      this.dpr.set(null);
      this.msg.set('Diary saved as a draft. A PMC verifier will check it; it then appears on the public Day page.');
      this.api.changed();
    } catch (e) { this.msg.set(errorText(e)); } finally { this.busy.set(false); }
  }

  protected go(date: string): void { if (date) this.router.navigate(['/diary', date]); }
}

// Cumulative progress S-curve (planned vs actual) with milestones, playhead and
// a crosshair tooltip. Plain SVG; width follows the container.
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};
const day = (iso) => Date.parse(iso + 'T00:00:00Z') / 864e5;
const fmt = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

export class SCurve {
  constructor(host, timeline, { onSeek } = {}) {
    this.host = host;
    this.tl = timeline;
    this.onSeek = onSeek;
    this.frames = [];
    this.index = 0;
    this.svg = el('svg', { class: 'scurve', role: 'img', 'aria-label': 'Cumulative progress, planned versus actual' }, host);
    this.tip = document.createElement('div');
    this.tip.className = 'scurve-tip';
    host.appendChild(this.tip);
    new ResizeObserver(() => this.render()).observe(host);
    this.svg.addEventListener('pointermove', (e) => this.hover(e));
    this.svg.addEventListener('pointerleave', () => { this.tip.style.display = 'none'; this.cross?.setAttribute('opacity', 0); });
    this.svg.addEventListener('click', (e) => {
      const i = this.nearest(e);
      if (i != null) this.onSeek?.(i);
    });
  }
  setFrames(frames, index) { this.frames = frames; this.index = index; this.render(); }
  setIndex(i) { this.index = i; this.placeHead(); }

  geom() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const m = { l: 34, r: 12, t: 10, b: 20 };
    const d0 = day(this.tl.project_start), d1 = day(this.tl.project_finish);
    return {
      w, h, m,
      x: (iso) => m.l + ((day(iso) - d0) / (d1 - d0)) * (w - m.l - m.r),
      y: (v) => m.t + (1 - v / 100) * (h - m.t - m.b),
    };
  }

  render() {
    const svg = this.svg;
    svg.replaceChildren();
    if (!this.frames.length || !this.host.clientWidth) return;
    const g = this.geom();
    this.g = g;
    svg.setAttribute('viewBox', `0 0 ${g.w} ${g.h}`);
    // grid + y axis
    for (const v of [0, 25, 50, 75, 100]) {
      el('line', { x1: g.m.l, x2: g.w - g.m.r, y1: g.y(v), y2: g.y(v), class: 'grid' }, svg);
      el('text', { x: g.m.l - 6, y: g.y(v) + 3, class: 'axis', 'text-anchor': 'end' }, svg).textContent = v + '%';
    }
    // x axis: quarter starts
    const start = new Date(this.tl.project_start + 'T00:00:00Z');
    const end = new Date(this.tl.project_finish + 'T00:00:00Z');
    for (let d = new Date(Date.UTC(start.getUTCFullYear(), Math.ceil(start.getUTCMonth() / 3) * 3, 1)); d <= end; d.setUTCMonth(d.getUTCMonth() + 3)) {
      const iso = d.toISOString().slice(0, 10);
      const x = g.x(iso);
      el('line', { x1: x, x2: x, y1: g.h - g.m.b, y2: g.h - g.m.b + 4, class: 'tick' }, svg);
      el('text', { x, y: g.h - 4, class: 'axis', 'text-anchor': 'middle' }, svg).textContent =
        d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
    }
    // milestones
    for (const ms of this.tl.milestones) {
      const x = g.x(ms.date);
      el('line', { x1: x, x2: x, y1: g.m.t, y2: g.h - g.m.b, class: 'milestone' }, svg);
    }
    const path = (key) => this.frames.map((f, i) => `${i ? 'L' : 'M'}${g.x(f.date).toFixed(1)},${g.y(f[key].overall).toFixed(1)}`).join('');
    el('path', { d: path('planned'), class: 'line planned' }, svg);
    el('path', { d: path('summary'), class: 'line actual' }, svg);
    // direct labels at the right end
    const last = this.frames[this.frames.length - 1];
    this.cross = el('line', { class: 'cross', opacity: 0, y1: g.m.t, y2: g.h - g.m.b }, svg);
    this.head = el('g', { class: 'head' }, svg);
    el('line', { y1: g.m.t, y2: g.h - g.m.b, class: 'head-line' }, this.head);
    this.headDot = el('circle', { r: 4.5, class: 'head-dot' }, svg);
    this.placeHead();
    void last;
  }

  placeHead() {
    if (!this.g || !this.frames[this.index]) return;
    const f = this.frames[this.index];
    const x = this.g.x(f.date);
    this.head.setAttribute('transform', `translate(${x},0)`);
    this.headDot.setAttribute('cx', x);
    this.headDot.setAttribute('cy', this.g.y(f.summary.overall));
  }

  nearest(e) {
    if (!this.g) return null;
    const r = this.svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * this.g.w;
    let best = null, bd = Infinity;
    this.frames.forEach((f, i) => {
      const d = Math.abs(this.g.x(f.date) - px);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  hover(e) {
    const i = this.nearest(e);
    if (i == null) return;
    const f = this.frames[i];
    const x = this.g.x(f.date);
    this.cross.setAttribute('x1', x);
    this.cross.setAttribute('x2', x);
    this.cross.setAttribute('opacity', 1);
    const ms = this.tl.milestones.filter((m) => {
      const prev = this.frames[i - 1]?.date ?? '0000';
      return m.date > prev && m.date <= f.date;
    });
    const diff = f.summary.overall - f.planned.overall;
    this.tip.innerHTML = `<div class="tip-date">${fmt(f.date)}</div>
      <div class="tip-row"><span class="sw actual"></span>Actual<b>${f.summary.overall.toFixed(1)}%</b></div>
      <div class="tip-row"><span class="sw planned"></span>Planned<b>${f.planned.overall.toFixed(1)}%</b></div>
      <div class="tip-row muted">Variance<b>${diff >= 0 ? '+' : ''}${diff.toFixed(1)} pts</b></div>
      ${ms.map((m) => `<div class="tip-ms">${m.label}</div>`).join('')}`;
    const r = this.svg.getBoundingClientRect();
    const left = (x / this.g.w) * r.width;
    this.tip.style.display = 'block';
    this.tip.style.left = Math.min(r.width - 170, Math.max(0, left + 12)) + 'px';
  }
}
export { fmt as fmtDate };

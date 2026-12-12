// Progress feeds. Every feed emits ProgressState objects
// (schema/progress_state.schema.json); the renderer only ever sees those.
export const SCHEMA = 'corridor.progress-state/v1';

export function statusOf(p) {
  return p >= 100 ? 'completed' : p > 0 ? 'in_progress' : 'not_started';
}

/** Demo Mode: plays the simulated timeline produced by pipeline/timeline.py. */
export class SimulationFeed extends EventTarget {
  constructor(timeline, projectId) {
    super();
    this.tl = timeline;
    this.projectId = projectId;
    this.ids = timeline.component_ids;
    this.interval = '15d';
    this.index = 0;
  }
  get frames() { return this.tl.intervals[this.interval].frames; }
  setInterval(key) {
    const asOf = this.frames[this.index]?.date;
    this.interval = key;
    // keep the playhead on the nearest date in the new cadence
    let best = 0;
    this.frames.forEach((f, i) => { if (asOf && f.date <= asOf) best = i; });
    this.seek(best);
  }
  seek(i) {
    this.index = Math.max(0, Math.min(this.frames.length - 1, i));
    this.dispatchEvent(new CustomEvent('state', { detail: this.stateAt(this.index) }));
  }
  stateAt(i) {
    const f = this.frames[i];
    const active = new Set(f.active);
    const components = {};
    this.ids.forEach((id, k) => {
      const p = f.progress[k];
      const s = this.tl.schedule[id];
      components[id] = {
        progress: p,
        status: statusOf(p),
        active: active.has(k),
        completed_on: p >= 100 ? s.actual_finish : null,
      };
    });
    return {
      schema: SCHEMA, project_id: this.projectId, source: 'simulation',
      as_of: f.date, interval: this.interval, frame_index: i,
      summary: f.summary, planned_summary: f.planned, components,
    };
  }
}

/** Live mode: WebSocket stream of ProgressState from the camera-CV pipeline. */
export class LiveFeed extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.state = null;
    this.ws = null;
    this.status = 'idle';
  }
  connect() {
    this._set('connecting');
    try {
      this.ws = new WebSocket(this.url);
    } catch (e) {
      this._set('unavailable');
      return;
    }
    this.ws.onopen = () => { this._set('waiting'); this.ws.send(JSON.stringify({ type: 'subscribe' })); };
    this.ws.onclose = () => this._set(this.status === 'closed' ? 'closed' : 'unavailable');
    this.ws.onerror = () => this._set('unavailable');
    this.ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'hello') { this._set(msg.live ? 'live' : 'waiting'); return; }
      if (msg.schema !== SCHEMA) return;
      if (msg.delta && this.state) {
        this.state = { ...this.state, ...msg, components: { ...this.state.components, ...msg.components } };
      } else {
        this.state = msg;
      }
      for (const c of Object.values(this.state.components)) c.status ??= statusOf(c.progress);
      this._set('live');
      this.dispatchEvent(new CustomEvent('state', { detail: this.state }));
    };
  }
  close() {
    this.status = 'closed';
    this.ws?.close();
  }
  _set(s) {
    this.status = s;
    this.dispatchEvent(new CustomEvent('status', { detail: s }));
  }
}

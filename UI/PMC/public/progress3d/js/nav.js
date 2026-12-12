// nav.js: camera navigation for the progress dashboard: Orbit (GIS-style), Walk, Drone, Aerial tour, Flyover ride.
// Ported from project1/twin (modes toolbar, updateWalk/updateFly/updateTour). Self-contained: needs only 'three'.
//
//   const nav = createNavigator({ THREE, camera, controls, renderer, scene, host, toolbar, help, routes, groundHeight,
//                                 pickables, fitAll, animateCam });
//   nav.setMode('orbit'|'walk'|'fly'|'tour'|'ride'); nav.mode; nav.update(dt) -> true while nav drives the camera
//   nav.addEventListener('mode', e => e.detail);  nav.addEventListener('input', ...)  (user moved the camera: cancel tweens)
//   nav.settings; nav.dispose();
//
// main.js must call nav.update(dt) every frame and skip controls.update() while it returns true
// (OrbitControls.update would override the camera). In Orbit mode nav.update() moves camera + controls.target
// (keyboard, inertia, smooth zoom) and returns false, so main.js still runs controls.update() afterwards.
//
// Orbit mouse map (mouse/pen; touch stays with OrbitControls):
//   left-drag   rotate around the point under the cursor     right-drag / Shift|Ctrl+left  grab-pan on the ground
//   wheel       smooth zoom towards the cursor                middle-drag                   dolly (OrbitControls)
//   double-click fly to the clicked point                     click                         select (main.js picking)

import * as THREE_NS from 'three';

const MODES = ['orbit', 'walk', 'fly', 'tour', 'ride'];
const LABEL = { orbit: 'Orbit', walk: 'Walk', fly: 'Drone', tour: 'Aerial tour', ride: 'Flyover ride' };
const ICON = {
  orbit: '<circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="10" ry="4"/>',
  walk: '<circle cx="13" cy="4" r="2"/><path d="M9 21l2-6 3 3v3M7 12l3-4 4 1 3 3M11 15l1-5"/>',
  fly: '<circle cx="5" cy="5" r="2.5"/><circle cx="19" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  tour: '<path d="M3 17c4-8 8 2 12-6 2-4 4-5 6-5"/><circle cx="21" cy="6" r="1.5"/>',
  ride: '<path d="M2 14h20M5 14v6M19 14v6M12 14v6M2 10c6-4 14-4 20 0"/>',
};
const GEAR = '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>';
const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;

const EYE = 1.7;           // walk eye height above ground (m)
const RIDE_EYE = 1.5;      // ride eye height above deck (m)
const RIDE_SPEED = 40 / 3.6;   // 40 km/h in m/s
const RIDE_MAX = 100 / 3.6;
const TOUR_SPEED = 26;     // m/s along the corridor
const TOUR_ALT = 85;       // m above the deck
const NEAR_FP = 0.2;       // camera near plane in first-person modes
const MAX_POLAR = THREE_NS.MathUtils.degToRad(88);
const MIN_POLAR = 0.02;

const SETTINGS_KEY = 'wp.nav.settings.v1';
const DEFAULTS = { look: 1, zoom: 1, speed: 1, invertY: false };

function loadSettings() {
  const s = { ...DEFAULTS };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    for (const k of Object.keys(DEFAULTS)) if (typeof raw[k] === typeof DEFAULTS[k]) s[k] = raw[k];
  } catch (e) { /* storage unavailable: defaults */ }
  return s;
}
function saveSettings(s) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ } }

export function createNavigator(opts) {
  const THREE = opts.THREE || THREE_NS;
  const { camera, controls, renderer, toolbar = null, help = null } = opts;
  const dom = renderer.domElement;
  const wheelHost = dom.parentElement || dom;
  const routesFn = typeof opts.routes === 'function' ? opts.routes : () => [];
  const ground = typeof opts.groundHeight === 'function' ? opts.groundHeight : () => 0;
  const pickFn = typeof opts.pickables === 'function' ? opts.pickables : () => [];
  const fitAll = typeof opts.fitAll === 'function' ? opts.fitAll : null;
  const animateCam = typeof opts.animateCam === 'function' ? opts.animateCam : null;
  const nav = new EventTarget();
  const settings = loadSettings();

  let mode = 'orbit';
  const keys = Object.create(null);
  const look = { yaw: 0, pitch: 0 };
  const walk = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), bob: 0, speed: 5.5 };
  const fly = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), speed: 40 };
  const ride = { idx: 0, s: 0, speed: RIDE_SPEED, yawOff: 0, pitchOff: 0, look: null };
  const tour = { idx: 0, s: 0, camPos: null, look: null };
  const origNear = camera.near;
  let drag = null;          // first-person drag-to-look
  let orb = null;           // orbit mouse drag { op: 'rotate'|'pan', ... }
  const inertia = { yaw: 0, pitch: 0, pan: new THREE.Vector3(), pivot: new THREE.Vector3() };
  const zoom = { acc: 0, p: new THREE.Vector3() };
  const kv = { x: 0, z: 0, yaw: 0, tilt: 0, zoom: 0 };   // smoothed keyboard velocities (orbit)
  let curves = [];          // [{ id, name, curve, len }]
  let curvesKey = '';
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpC = new THREE.Vector3();
  const tmpQ = new THREE.Quaternion(), tmpQ2 = new THREE.Quaternion(), pivotTmp = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  // OrbitControls keeps middle-drag dolly + touch; left/right mouse and the wheel are handled here
  controls.mouseButtons = { LEFT: -1, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: -1 };
  controls.zoomToCursor = true;
  controls.maxPolarAngle = Math.min(controls.maxPolarAngle, MAX_POLAR);
  const emitInput = () => nav.dispatchEvent(new Event('input'));

  // ---------------------------------------------------------------- routes
  function refreshRoutes() {
    let list = [];
    try { list = (routesFn() || []).filter((r) => r && r.points && r.points.length >= 2); } catch (e) { console.warn('[nav] routes() failed', e); }
    const key = list.map((r) => `${r.id}:${r.points.length}:${r.points[0].x.toFixed(1)},${r.points[r.points.length - 1].z.toFixed(1)}`).join('|');
    if (key !== curvesKey) {
      curvesKey = key;
      curves = list.map((r) => {
        const pts = dedupe(r.points.map((p) => new THREE.Vector3(p.x, p.y, p.z)));
        const curve = pts.length >= 2 ? new THREE.CatmullRomCurve3(pts, false, 'centripetal') : null;
        if (curve) curve.arcLengthDivisions = Math.max(200, Math.min(4000, pts.length * 8));
        return curve ? { id: r.id, name: r.name || String(r.id), curve, len: curve.getLength() } : null;
      }).filter((c) => c && c.len > 1);
      if (ride.idx >= curves.length) ride.idx = 0;
      if (tour.idx >= curves.length) tour.idx = 0;
      buildRouteSelect();
    }
    syncToolbar();
    return curves;
  }
  function dedupe(pts) {
    const o = [];
    for (const p of pts) if (!o.length || o[o.length - 1].distanceToSquared(p) > 0.01) o.push(p);
    return o;
  }
  // nearest arc-length position (metres) on a route to a world point (xz only)
  function nearestS(c, p) {
    const n = Math.max(100, Math.min(1500, Math.round(c.len / 5)));
    let best = Infinity, bs = 0;
    for (let i = 0; i <= n; i++) {
      c.curve.getPointAt(i / n, tmpC);
      const d = (tmpC.x - p.x) ** 2 + (tmpC.z - p.z) ** 2;
      if (d < best) { best = d; bs = (i / n) * c.len; }
    }
    return { s: bs, d2: best };
  }
  function nearestRoute(p) {
    let bi = 0, bs = 0, bd = Infinity;
    curves.forEach((c, i) => { const r = nearestS(c, p); if (r.d2 < bd) { bd = r.d2; bi = i; bs = r.s; } });
    return { idx: bi, s: bs };
  }
  const pointAt = (c, s, out) => c.curve.getPointAt(THREE.MathUtils.clamp(s / c.len, 0, 1), out);

  // ---------------------------------------------------------------- camera helpers
  function lookDir(yaw, pitch, out) {
    return out.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  }
  function readLookFromCamera() {
    camera.getWorldDirection(tmpA);
    look.yaw = Math.atan2(-tmpA.x, -tmpA.z);
    look.pitch = Math.asin(THREE.MathUtils.clamp(tmpA.y, -1, 1));
  }
  function setNear(v) {
    if (Math.abs(camera.near - v) > 1e-3) { camera.near = v; camera.updateProjectionMatrix(); }
  }
  // target for OrbitControls in front of the camera: where the view ray meets the ground, else 150 m ahead
  function orbitTargetFromCamera() {
    camera.getWorldDirection(tmpA);
    const p = camera.position;
    const g = ground(p.x, p.z);
    let t = 150;
    if (tmpA.y < -0.05) t = THREE.MathUtils.clamp((p.y - g) / -tmpA.y, 5, 1500);
    const tgt = p.clone().addScaledVector(tmpA, t);
    if (tmpA.y >= -0.05) tgt.y = Math.min(p.y, ground(tgt.x, tgt.z) + 2);
    return tgt;
  }
  function setRayFromEvent(e) {
    const r = dom.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    camera.updateMatrixWorld();
    ray.setFromCamera(ndc, camera);
    return ray.ray;
  }
  // ray ∩ horizontal plane y = h (t > 0, not grazing), into out
  function rayPlane(r, h, out) {
    const dy = r.direction.y;
    if (Math.abs(dy) < 1e-4) return null;
    const t = (h - r.origin.y) / dy;
    if (t <= 0 || t > (controls.maxDistance || 8000) * 2) return null;
    return out.copy(r.origin).addScaledVector(r.direction, t);
  }
  // 3D point under the cursor: model geometry first, then the ground plane
  function hitPoint(e, out) {
    const r = setRayFromEvent(e);
    let list = [];
    try { list = (pickFn() || []).filter((m) => m && m.visible); } catch (err) { list = []; }
    if (list.length) {
      const h = ray.intersectObjects(list, false)[0];
      if (h) return { point: out.copy(h.point), geom: true };
    }
    const g = rayPlane(r, ground(controls.target.x, controls.target.z), out);
    return g ? { point: g, geom: false } : null;
  }
  const camDist = () => camera.position.distanceTo(controls.target);

  // keep the orbit target on/above the ground: slide it along the view ray (view unchanged)
  function fixTarget() {
    const t = controls.target;
    const g = ground(t.x, t.z);
    if (t.y >= g) return;
    tmpA.copy(t).sub(camera.position);
    if (tmpA.y < -1e-4) {
      const k = (camera.position.y - g) / -tmpA.y;
      t.copy(camera.position).addScaledVector(tmpA, Math.max(0.02, Math.min(1, k)));
    }
    if (t.y < g) t.y = g;
  }
  // rotate camera + target about a world pivot: yaw about world up, dPhi about the horizontal right axis
  function orbitAbout(pivot, yaw, dPhi) {
    const off = tmpA.copy(camera.position).sub(controls.target);
    const r = off.length();
    if (r < 1e-6) return;
    const phi = Math.acos(THREE.MathUtils.clamp(off.y / r, -1, 1));
    const maxP = Math.min(controls.maxPolarAngle, MAX_POLAR);
    dPhi = THREE.MathUtils.clamp(phi + dPhi, Math.max(controls.minPolarAngle, MIN_POLAR), maxP) - phi;
    const hor = tmpB.set(off.x, 0, off.z);
    if (hor.lengthSq() < 1e-10) camera.getWorldDirection(hor).setY(0).negate();
    hor.normalize();
    const axis = tmpC.crossVectors(UP, hor).normalize();
    tmpQ.setFromAxisAngle(axis, dPhi);
    tmpQ2.setFromAxisAngle(UP, yaw).multiply(tmpQ);
    // never let the eye dip under the ground: drop the tilt part if it would
    const np = tmpB.copy(camera.position).sub(pivot).applyQuaternion(tmpQ2).add(pivot);
    if (dPhi > 0 && np.y < ground(np.x, np.z) + 1) tmpQ2.setFromAxisAngle(UP, yaw);
    camera.position.sub(pivot).applyQuaternion(tmpQ2).add(pivot);
    controls.target.sub(pivot).applyQuaternion(tmpQ2).add(pivot);
    fixTarget();
    const g = ground(camera.position.x, camera.position.z) + 0.5;
    if (camera.position.y < g) camera.position.y = g;
    camera.lookAt(controls.target);
  }
  // scale camera + target about a world point (zoom towards it, the point stays fixed on screen)
  function zoomAbout(p, s) {
    const d = camDist();
    const dp = camera.position.distanceTo(p);
    const lo = Math.max((controls.minDistance || 1) / d, 1.2 / Math.max(dp, 1e-3));
    const hi = (controls.maxDistance || 1e5) / d;
    const sc = THREE.MathUtils.clamp(s, Math.min(lo, 1), Math.max(hi, 1));
    camera.position.sub(p).multiplyScalar(sc).add(p);
    controls.target.sub(p).multiplyScalar(sc).add(p);
    fixTarget();
    return sc === s;
  }
  function translate(v) {
    camera.position.add(v);
    controls.target.add(v);
  }

  // ---------------------------------------------------------------- modes
  function setMode(m) {
    if (!MODES.includes(m)) m = 'orbit';
    if ((m === 'tour' || m === 'ride') && !refreshRoutes().length) {
      console.warn('[nav] no routes available for', m);
      m = 'orbit';
    }
    const prev = mode;
    if (m === prev && m !== 'ride' && m !== 'tour') { syncToolbar(); return; }
    if (prev === 'orbit') { camera.lookAt(controls.target); camera.updateMatrixWorld(); }   // camera may not have rendered yet (deep link)
    mode = m;
    drag = null; orb = null;
    stopOrbitMotion();
    walk.vel.set(0, 0, 0); fly.vel.set(0, 0, 0);
    if (document.pointerLockElement === dom && m !== 'walk' && m !== 'fly') document.exitPointerLock?.();
    controls.enabled = m === 'orbit';

    if (m === 'orbit') {
      setNear(origNear);
      if (prev !== 'orbit') {
        controls.target.copy(orbitTargetFromCamera());
        camera.up.set(0, 1, 0);
        controls.update();
      }
    } else {
      setNear(NEAR_FP);
    }

    if (m === 'walk') {
      // from orbit: drop in at the point being looked at; from flight modes: below the camera
      const src = prev === 'orbit' ? controls.target : camera.position;
      walk.pos.set(src.x, 0, src.z);
      readLookFromCamera();
      look.pitch = -0.08;
      if (prev === 'orbit') {
        // step back a little so the target is in front of you
        lookDir(look.yaw, 0, tmpA);
        walk.pos.addScaledVector(tmpA, -12);
      }
      // if that lands away from the corridor (e.g. from the overview), start beside the nearest flyover instead
      refreshRoutes();
      if (curves.length) {
        const r = nearestRoute(walk.pos);
        const c = curves[r.idx];
        const p = pointAt(c, r.s, new THREE.Vector3());
        if (Math.hypot(p.x - walk.pos.x, p.z - walk.pos.z) > 60) {
          const s = THREE.MathUtils.clamp(r.s, 1, c.len - 1);
          pointAt(c, s, p);
          const tan = c.curve.getTangentAt(s / c.len).setY(0).normalize();
          walk.pos.set(p.x - tan.z * 14, 0, p.z + tan.x * 14); // 14 m to the side of the deck, at ground
          look.yaw = Math.atan2(-tan.x, -tan.z);
          look.pitch = 0.12;
        }
      }
      walk.pos.y = ground(walk.pos.x, walk.pos.z) + EYE;
    }
    if (m === 'fly') {
      fly.pos.copy(camera.position);
      readLookFromCamera();
    }
    if (m === 'ride') {
      const ref = prev === 'orbit' ? controls.target : camera.position;
      if (prev !== 'ride') { const r = nearestRoute(ref); ride.idx = r.idx; ride.s = r.s; }
      else ride.s = 0;
      ride.speed = RIDE_SPEED; ride.yawOff = 0; ride.pitchOff = 0; ride.look = null;
    }
    if (m === 'tour') {
      const r = nearestRoute(prev === 'orbit' ? controls.target : camera.position);
      tour.idx = r.idx; tour.s = r.s; tour.camPos = null; tour.look = null;
    }
    syncToolbar();
    renderHelp();
    if (m !== prev) nav.dispatchEvent(new CustomEvent('mode', { detail: m }));
  }
  function stopOrbitMotion() {
    inertia.yaw = inertia.pitch = 0; inertia.pan.set(0, 0, 0);
    zoom.acc = 0;
    kv.x = kv.z = kv.yaw = kv.tilt = kv.zoom = 0;
  }

  // ---------------------------------------------------------------- per-frame
  function update(dt) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    if (mode === 'orbit') { updateOrbit(dt); return false; }
    if (mode === 'walk') updateWalk(dt);
    else if (mode === 'fly') updateFly(dt);
    else if (mode === 'tour') updateTour(dt);
    else if (mode === 'ride') updateRide(dt);
    return true;
  }
  const down = (...codes) => codes.some((c) => keys[c]);
  const shift = () => down('ShiftLeft', 'ShiftRight');
  const ease = (cur, want, rate, dt) => cur + (want - cur) * (1 - Math.exp(-rate * dt));

  function updateOrbit(dt) {
    if (!controls.enabled) return;
    let moved = false;
    const d = camDist();
    // --- keyboard: pan (WASD / arrows), rotate (Q/E), tilt (R/F, PgUp/PgDn), zoom (+/-)
    const fast = shift() ? 3 : 1;
    const ix = (down('KeyD', 'ArrowRight') ? 1 : 0) - (down('KeyA', 'ArrowLeft') ? 1 : 0);
    const iz = (down('KeyW', 'ArrowUp') ? 1 : 0) - (down('KeyS', 'ArrowDown') ? 1 : 0);
    const iy = (down('KeyQ') ? 1 : 0) - (down('KeyE') ? 1 : 0);   // Q turns the view left
    const it = (down('KeyR', 'PageUp') ? 1 : 0) - (down('KeyF', 'PageDown') ? 1 : 0);
    const iZ = (down('Equal', 'NumpadAdd') ? 1 : 0) - (down('Minus', 'NumpadSubtract') ? 1 : 0);
    const panSp = Math.max(8, d * 0.9) * fast * settings.speed;          // m/s, scales with distance
    kv.x = ease(kv.x, ix * panSp, 9, dt); kv.z = ease(kv.z, iz * panSp, 9, dt);
    kv.yaw = ease(kv.yaw, iy * 1.1 * fast * settings.look, 9, dt);
    kv.tilt = ease(kv.tilt, it * 0.8 * fast * settings.look, 9, dt);
    kv.zoom = ease(kv.zoom, iZ * 1.4 * fast * settings.zoom, 9, dt);
    if (Math.abs(kv.x) + Math.abs(kv.z) > 1e-3) {
      camera.getWorldDirection(tmpA).setY(0);
      if (tmpA.lengthSq() < 1e-8) tmpA.set(0, 0, -1).applyQuaternion(camera.quaternion).setY(0);
      tmpA.normalize();
      const fwd = tmpA, right = tmpB.set(-fwd.z, 0, fwd.x);
      translate(tmpC.copy(fwd).multiplyScalar(kv.z * dt).addScaledVector(right, kv.x * dt));
      moved = true;
    } else kv.x = kv.z = 0;
    if (Math.abs(kv.yaw) + Math.abs(kv.tilt) > 1e-4) {
      orbitAbout(pivotTmp.copy(controls.target), kv.yaw * dt, -kv.tilt * dt);   // R tilts towards top-down
      moved = true;
    } else kv.yaw = kv.tilt = 0;
    if (Math.abs(kv.zoom) > 1e-4) { zoomAbout(pivotTmp.copy(controls.target), Math.exp(-kv.zoom * dt)); moved = true; }
    else kv.zoom = 0;

    // --- mouse inertia after release
    if (!orb) {
      const k = Math.exp(-dt * 6.5);
      if (Math.abs(inertia.yaw) + Math.abs(inertia.pitch) > 1e-3) {
        orbitAbout(inertia.pivot, inertia.yaw * dt, inertia.pitch * dt);
        inertia.yaw *= k; inertia.pitch *= k; moved = true;
      } else inertia.yaw = inertia.pitch = 0;
      if (inertia.pan.lengthSq() > (d * 0.002) ** 2) {
        translate(tmpA.copy(inertia.pan).multiplyScalar(dt));
        inertia.pan.multiplyScalar(k); moved = true;
      } else inertia.pan.set(0, 0, 0);
    }
    // --- smooth wheel zoom towards the cursor point
    if (Math.abs(zoom.acc) > 1e-4) {
      const step = zoom.acc * (1 - Math.exp(-dt * 14));
      zoom.acc -= step;
      if (!zoomAbout(zoom.p, Math.exp(-step))) zoom.acc = 0;
      moved = true;
    } else zoom.acc = 0;
    if (moved) {
      const g = ground(camera.position.x, camera.position.z) + 0.5;   // eye never under the ground
      if (camera.position.y < g) camera.position.y = g;
      emitInput();
    }
    // near plane follows the zoom level so close-ups of piers/bearings don't clip
    setNear(THREE.MathUtils.clamp(camDist() * 0.015, 0.25, origNear));
  }

  function updateWalk(dt) {
    let ix = 0, iz = 0;
    if (down('KeyW', 'ArrowUp')) iz += 1;
    if (down('KeyS', 'ArrowDown')) iz -= 1;
    if (down('KeyA', 'ArrowLeft')) ix -= 1;
    if (down('KeyD', 'ArrowRight')) ix += 1;
    const want = tmpC.set(0, 0, 0);
    if (ix || iz) {
      const sp = walk.speed * (shift() ? 2.5 : 1) * settings.speed;
      const s = Math.sin(look.yaw), c = Math.cos(look.yaw);
      want.set(-s * iz + c * ix, 0, -c * iz - s * ix).normalize().multiplyScalar(sp);
    }
    // accelerate quickly, glide to a stop a little slower (no instant start/stop)
    walk.vel.lerp(want, 1 - Math.exp(-dt * (want.lengthSq() ? 7 : 5)));
    if (walk.vel.lengthSq() < 1e-4) walk.vel.set(0, 0, 0);
    walk.pos.x += walk.vel.x * dt; walk.pos.z += walk.vel.z * dt;
    const spd = Math.hypot(walk.vel.x, walk.vel.z);
    if (spd > 0.3) walk.bob += dt * (spd > 8 ? 13 : 9); else walk.bob *= 0.9;
    const target = ground(walk.pos.x, walk.pos.z) + EYE;
    walk.pos.y += (target - walk.pos.y) * (1 - Math.exp(-dt * 18));
    if (walk.pos.y < target - 0.5) walk.pos.y = target - 0.5;
    camera.position.copy(walk.pos);
    camera.position.y += Math.abs(Math.sin(walk.bob)) * Math.min(1, spd / 4) * 0.045;
    camera.lookAt(tmpB.copy(camera.position).add(lookDir(look.yaw, look.pitch, tmpA)));
  }

  function updateFly(dt) {
    const d = lookDir(look.yaw, look.pitch, tmpA);
    const r = tmpB.set(Math.cos(look.yaw), 0, -Math.sin(look.yaw));
    const v = tmpC.set(0, 0, 0);
    if (down('KeyW', 'ArrowUp')) v.add(d);
    if (down('KeyS', 'ArrowDown')) v.sub(d);
    if (down('KeyD', 'ArrowRight')) v.add(r);
    if (down('KeyA', 'ArrowLeft')) v.sub(r);
    if (down('KeyR', 'KeyE', 'Space')) v.y += 1;
    if (down('KeyF', 'KeyQ', 'KeyC')) v.y -= 1;
    if (v.lengthSq()) v.normalize().multiplyScalar(fly.speed * (shift() ? 3 : 1) * settings.speed);
    fly.vel.lerp(v, 1 - Math.exp(-dt * (v.lengthSq() ? 3.5 : 2.6)));   // drone-like ease in/out
    if (fly.vel.lengthSq() < 1e-4) fly.vel.set(0, 0, 0);
    fly.pos.addScaledVector(fly.vel, dt);
    const g = ground(fly.pos.x, fly.pos.z) + 2;
    if (fly.pos.y < g) { fly.pos.y = g; if (fly.vel.y < 0) fly.vel.y = 0; }
    camera.position.copy(fly.pos);
    camera.lookAt(tmpB.copy(fly.pos).add(lookDir(look.yaw, look.pitch, tmpA)));
  }

  function updateTour(dt) {
    if (!curves.length) return;
    let c = curves[tour.idx];
    tour.s += TOUR_SPEED * dt;
    if (tour.s > c.len) {           // next route (loops); smoothing below turns the jump into a fly-over
      tour.idx = (tour.idx + 1) % curves.length; tour.s = 0; c = curves[tour.idx];
    }
    const p = pointAt(c, tour.s, new THREE.Vector3());
    const q = pointAt(c, Math.min(c.len, tour.s + 40), new THREE.Vector3());
    const dir = tmpA.copy(q).sub(p).setY(0);
    if (dir.lengthSq() < 1e-6) { const p0 = pointAt(c, Math.max(0, tour.s - 40), tmpC); dir.copy(p).sub(p0).setY(0); }
    dir.normalize();
    const side = tmpB.set(-dir.z, 0, dir.x);
    const deckY = p.y;
    const cp = p.clone().addScaledVector(side, 70).addScaledVector(dir, -90);
    cp.y = Math.max(deckY, ground(cp.x, cp.z)) + TOUR_ALT;
    const ct = pointAt(c, Math.min(c.len, tour.s + 120), new THREE.Vector3());
    if (!tour.camPos) { tour.camPos = cp.clone(); tour.look = ct.clone(); }
    const a = 1 - Math.exp(-dt * 1.6);
    tour.camPos.lerp(cp, a); tour.look.lerp(ct, a);
    camera.position.copy(tour.camPos);
    camera.lookAt(tour.look);
  }

  function updateRide(dt) {
    if (!curves.length) return;
    const c = curves[ride.idx];
    if (down('KeyW', 'ArrowUp')) ride.speed = Math.min(RIDE_MAX, ride.speed + 8 * dt);
    if (down('KeyS', 'ArrowDown')) ride.speed = Math.max(0, ride.speed - 10 * dt);
    ride.s += ride.speed * dt;
    if (ride.s > c.len) { ride.s = 0; ride.look = null; }  // loop
    const p = pointAt(c, ride.s, new THREE.Vector3());
    const ahead = Math.min(c.len, ride.s + 25);
    const q = pointAt(c, ahead, new THREE.Vector3());
    if (ahead - ride.s < 5) { const p0 = pointAt(c, Math.max(0, ride.s - 25), tmpC); q.copy(p).add(p.clone().sub(p0)); }
    camera.position.set(p.x, p.y + RIDE_EYE, p.z);
    const want = q.setY(q.y + RIDE_EYE - 0.3);
    if (!ride.look) ride.look = want.clone();
    ride.look.lerp(want, 1 - Math.exp(-dt * 5));
    // drag-to-look offset that eases back to straight ahead when released
    if (!drag || !drag.looking) { const k = Math.exp(-dt * 1.5); ride.yawOff *= k; ride.pitchOff *= k; }
    const base = tmpA.copy(ride.look).sub(camera.position).normalize();
    const yaw = Math.atan2(-base.x, -base.z) + ride.yawOff;
    const pitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(base.y, -1, 1)) + ride.pitchOff, -1.3, 1.3);
    camera.lookAt(tmpB.copy(camera.position).add(lookDir(yaw, pitch, tmpA)));
    if (hintEl && (performance.now() - lastHint) > 250) { lastHint = performance.now(); setHint(); }
  }
  let lastHint = 0;

  // ---------------------------------------------------------------- input
  const isField = (t) => t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName));
  const DRIVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyR', 'KeyF', 'KeyE', 'KeyQ', 'KeyC', 'ShiftLeft', 'ShiftRight']);
  const ORBIT_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyQ', 'KeyE', 'KeyR', 'KeyF',
    'PageUp', 'PageDown', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract', 'ShiftLeft', 'ShiftRight']);
  const lookSign = () => (settings.invertY ? -1 : 1);

  function onKeyDown(e) {
    if (isField(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code;
    const digit = /^(Digit|Numpad)([1-5])$/.exec(code);
    if (digit) { setMode(MODES[+digit[2] - 1]); e.preventDefault(); return; }
    if (code === 'Escape') {
      if (settingsEl && !settingsEl.hidden) { showSettings(false); return; }
      if (help && !help.hidden) { help.hidden = true; return; }
      if (document.pointerLockElement === dom) { document.exitPointerLock?.(); return; }
      if (mode !== 'orbit') { setMode('orbit'); e.preventDefault(); }
      return;
    }
    if (code === 'KeyH' || e.key === '?') { toggleHelp(); return; }
    if (code === 'Home' || code === 'Digit0' || code === 'Numpad0') {
      if (mode !== 'orbit') setMode('orbit');
      stopOrbitMotion();
      if (fitAll) fitAll(true);
      e.preventDefault(); return;
    }
    if (mode === 'tour') {
      if (/^(Shift|Control|Alt|Meta)/.test(code)) return;
      setMode('orbit'); e.preventDefault(); e.stopImmediatePropagation(); return;
    }
    if (mode === 'ride' && (code === 'BracketLeft' || code === 'BracketRight')) {
      switchRoute(code === 'BracketRight' ? 1 : -1); e.preventDefault(); return;
    }
    const set = mode === 'orbit' ? ORBIT_KEYS : DRIVE_KEYS;
    if (set.has(code)) {
      keys[code] = true;
      // keep camera keys from scrolling the page / reaching page-level shortcuts while navigating
      e.preventDefault(); e.stopImmediatePropagation();
    }
  }
  function onKeyUp(e) { keys[e.code] = false; }
  function clearKeys() { for (const k in keys) keys[k] = false; drag = null; orb = null; }

  // --- orbit mouse (left rotate about cursor point, right / modifier+left grab-pan)
  function orbitDown(e) {
    if (e.pointerType === 'touch' || !controls.enabled) return;
    let op = null;
    if (e.button === 0) op = (e.shiftKey || e.ctrlKey || e.metaKey) ? 'pan' : 'rotate';
    else if (e.button === 2) op = 'pan';
    if (!op) return;   // middle: OrbitControls dolly
    const h = hitPoint(e, new THREE.Vector3());
    orb = { op, id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, active: false, t: performance.now(), vx: 0, vy: 0, pan: new THREE.Vector3() };
    if (op === 'rotate') {
      orb.pivot = h ? h.point : controls.target.clone();
      // re-base the orbit target onto the view ray at the pivot's depth: view unchanged, pivot ≈ target
      if (h) {
        camera.getWorldDirection(tmpB);
        const depth = tmpC.copy(h.point).sub(camera.position).dot(tmpB);
        if (depth > (controls.minDistance || 1) && depth < (controls.maxDistance || 8000)) {
          controls.target.copy(camera.position).addScaledVector(tmpB, depth);
          fixTarget();
        }
      }
    }
    else {
      orb.planeY = h ? h.point.y : ground(controls.target.x, controls.target.z);
      orb.anchor = h ? h.point : rayPlane(ray.ray, orb.planeY, new THREE.Vector3());
    }
    inertia.yaw = inertia.pitch = 0; inertia.pan.set(0, 0, 0);
  }
  function orbitMove(e) {
    if (!orb || e.pointerId !== orb.id) return;
    if (!e.buttons) { orbitUp(e); return; }
    const dx = e.clientX - orb.x, dy = e.clientY - orb.y;
    orb.x = e.clientX; orb.y = e.clientY;
    orb.moved += Math.abs(dx) + Math.abs(dy);
    if (!orb.active && orb.moved < 4) return;   // small moves stay clicks (main.js selects on pointerup < 5 px)
    orb.active = true;
    const now = performance.now(), edt = Math.max(1, now - orb.t) / 1000; orb.t = now;
    emitInput();
    if (orb.op === 'rotate') {
      const h = dom.clientHeight || 800;
      const yaw = (-2 * Math.PI * dx / h) * 0.8 * settings.look;
      const dPhi = (-2 * Math.PI * dy / h) * 0.8 * settings.look * lookSign();
      orbitAbout(orb.pivot, yaw, dPhi);
      orb.vx = ease(orb.vx, yaw / edt, 30, edt); orb.vy = ease(orb.vy, dPhi / edt, 30, edt);
    } else if (orb.anchor) {
      const r = setRayFromEvent(e);
      const p = rayPlane(r, orb.planeY, tmpA);
      if (!p) return;
      const delta = tmpB.copy(orb.anchor).sub(p).setY(0);
      const lim = Math.max(50, camDist() * 1.5);   // guard against grazing angles near the horizon
      if (delta.length() > lim) delta.setLength(lim);
      translate(delta);
      orb.pan.lerp(tmpC.copy(delta).divideScalar(edt), 0.5);
    }
  }
  function orbitUp(e) {
    if (!orb || (e && e.pointerId !== orb.id)) return;
    const recent = performance.now() - orb.t < 80;
    if (orb.active && recent) {
      if (orb.op === 'rotate') { inertia.yaw = orb.vx * 0.4; inertia.pitch = orb.vy * 0.4; inertia.pivot.copy(orb.pivot); }
      else inertia.pan.copy(orb.pan).multiplyScalar(0.6);
    }
    orb = null;
  }
  function onDblClick(e) {
    if (mode === 'orbit') {
      const h = hitPoint(e, new THREE.Vector3());
      if (!h) return;
      stopOrbitMotion();
      const p = h.point;
      const dir = tmpA.copy(camera.position).sub(controls.target).normalize();
      const dist = THREE.MathUtils.clamp(camera.position.distanceTo(p) * 0.45, Math.max(controls.minDistance, h.geom ? 10 : 25), 1500);
      const pos = p.clone().addScaledVector(dir, dist);
      if (pos.y < p.y + 2) pos.y = p.y + 2;
      if (animateCam) animateCam(p.clone(), pos);
      else { controls.target.copy(p); camera.position.copy(pos); }
    } else if ((mode === 'walk' || mode === 'fly') && dom.requestPointerLock && document.pointerLockElement !== dom) {
      try { const r = dom.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (err) { /* not allowed */ }
    }
  }
  const onLockChange = () => { drag = null; setHint(); };

  function onPointerDown(e) {
    if (mode === 'orbit') { orbitDown(e); return; }
    if (mode === 'tour') return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, looking: false };
  }
  function applyLook(dx, dy) {
    const k = 0.0032 * settings.look;
    if (mode === 'walk' || mode === 'fly') {
      look.yaw -= dx * k;
      look.pitch = THREE.MathUtils.clamp(look.pitch - dy * k * lookSign(), -1.45, 1.45);
    } else if (mode === 'ride') {
      ride.yawOff -= dx * k;
      ride.pitchOff = THREE.MathUtils.clamp(ride.pitchOff - dy * k * lookSign(), -1, 1);
    }
  }
  function onPointerMove(e) {
    if (mode === 'orbit') { orbitMove(e); return; }
    if (document.pointerLockElement === dom && (mode === 'walk' || mode === 'fly')) {
      applyLook(e.movementX || 0, e.movementY || 0); return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    if (!e.buttons) { drag = null; return; }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved < 4) return;   // small moves stay clicks (main.js picks on pointerup < 5 px)
    drag.looking = true;
    applyLook(dx, dy);
  }
  function onPointerUp(e) {
    if (mode === 'orbit') { orbitUp(e); return; }
    if (drag && e.pointerId === drag.id) drag = null;
  }
  // wheel: captured on the canvas host before OrbitControls sees it
  function onWheel(e) {
    if (e.target !== dom) return;
    if (e.ctrlKey && mode !== 'orbit') return;   // leave pinch-zoom alone outside orbit
    e.preventDefault(); e.stopPropagation();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 33; else if (e.deltaMode === 2) dy *= 400;
    const notch = THREE.MathUtils.clamp(dy / 100, -3, 3);
    if (mode === 'orbit') {
      if (!controls.enabled) return;
      const h = hitPoint(e, tmpA);
      zoom.p.copy(h ? h.point : controls.target);
      // trackpad pinch (ctrl+wheel) sends small deltas: give it more gain
      const gain = (e.ctrlKey ? 0.9 : 0.22) * settings.zoom;
      zoom.acc = THREE.MathUtils.clamp(zoom.acc + -notch * gain, -2.5, 2.5);
      emitInput();
    } else if (mode === 'fly') {
      fly.speed = THREE.MathUtils.clamp(fly.speed * Math.pow(1.15, -notch), 2, 600); setHint();
    } else if (mode === 'walk') {
      walk.speed = THREE.MathUtils.clamp(walk.speed * Math.pow(1.12, -notch), 1, 25); setHint();
    } else if (mode === 'ride') {
      ride.speed = THREE.MathUtils.clamp(ride.speed - notch * (5 / 3.6), 0, RIDE_MAX); setHint();
    }
  }
  const onContext = (e) => e.preventDefault();
  function onResize() { syncToolbar(); }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', clearKeys);
  window.addEventListener('resize', onResize);
  dom.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  wheelHost.addEventListener('wheel', onWheel, { passive: false, capture: true });
  dom.addEventListener('dblclick', onDblClick);
  dom.addEventListener('contextmenu', onContext);
  document.addEventListener('pointerlockchange', onLockChange);

  // ---------------------------------------------------------------- toolbar
  let btns = {}, routeWrap = null, routeSel = null, hintEl = null, helpBtn = null, gearBtn = null, settingsEl = null;
  const tbCleanup = [];
  const on = (el, ev, fn, o) => { el.addEventListener(ev, fn, o); tbCleanup.push(() => el.removeEventListener(ev, fn, o)); };

  if (toolbar) {
    toolbar.classList.add('nav-modes');
    toolbar.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'nav-row';
    row.setAttribute('role', 'toolbar');
    row.setAttribute('aria-label', 'Navigation mode');
    MODES.forEach((m, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'nav-btn'; b.dataset.m = m;
      b.title = `${LABEL[m]} (${i + 1})`;
      b.innerHTML = `${svg(ICON[m])}<span>${LABEL[m]}</span>`;
      on(b, 'click', () => { setMode(m); b.blur(); });
      row.appendChild(b); btns[m] = b;
    });
    routeWrap = document.createElement('label');
    routeWrap.className = 'nav-route'; routeWrap.hidden = true;
    routeWrap.innerHTML = '<span>Route</span>';
    routeSel = document.createElement('select');
    routeSel.setAttribute('aria-label', 'Ride route');
    on(routeSel, 'change', () => { selectRoute(+routeSel.value); routeSel.blur(); });
    routeWrap.appendChild(routeSel);
    row.appendChild(routeWrap);
    gearBtn = document.createElement('button');
    gearBtn.type = 'button'; gearBtn.className = 'nav-btn nav-icon-btn nav-gear-btn'; gearBtn.title = 'Navigation settings';
    gearBtn.setAttribute('aria-label', 'Navigation settings'); gearBtn.setAttribute('aria-expanded', 'false');
    gearBtn.innerHTML = svg(GEAR);
    on(gearBtn, 'click', () => { showSettings(settingsEl.hidden); gearBtn.blur(); });
    row.appendChild(gearBtn);
    helpBtn = document.createElement('button');
    helpBtn.type = 'button'; helpBtn.className = 'nav-btn nav-icon-btn nav-help-btn'; helpBtn.title = 'Controls (H)';
    helpBtn.innerHTML = svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><circle cx="12" cy="17" r=".6" fill="currentColor"/>');
    helpBtn.setAttribute('aria-label', 'Show controls');
    on(helpBtn, 'click', () => { toggleHelp(); helpBtn.blur(); });
    if (help) row.appendChild(helpBtn);
    toolbar.appendChild(row);
    settingsEl = buildSettings();
    toolbar.appendChild(settingsEl);
    hintEl = document.createElement('div');
    hintEl.className = 'nav-hint'; hintEl.hidden = true;
    toolbar.appendChild(hintEl);
    on(document, 'pointerdown', (e) => {
      if (settingsEl && !settingsEl.hidden && !settingsEl.contains(e.target) && !gearBtn.contains(e.target)) showSettings(false);
    }, true);
    buildZoomButtons(toolbar.parentElement || document.body);
  }

  // ---------------------------------------------------------------- on-screen zoom (+ / - / fit) for tablets and touch screens
  function buildZoomButtons(host) {
    const st = document.createElement('style');
    st.textContent = `.nav-zoom{position:absolute;right:14px;bottom:16px;z-index:5;display:flex;flex-direction:column;gap:6px}
      .nav-zoom[hidden]{display:none}
      .nav-zoom button{width:44px;height:44px;border-radius:11px;border:1px solid #D9DDE3;background:rgba(255,255,255,.94);color:#1B1F24;
        font:600 23px/1 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;cursor:pointer;
        box-shadow:0 4px 14px rgba(27,31,36,.16);-webkit-tap-highlight-color:transparent;touch-action:manipulation}
      .nav-zoom button:active{background:#FFC400;border-color:#FFC400}
      .nav-zoom svg{width:19px;height:19px}`;
    document.head.appendChild(st);
    const zc = document.createElement('div');
    zc.className = 'nav-zoom'; zc.setAttribute('role', 'group'); zc.setAttribute('aria-label', 'Zoom');
    zc.innerHTML = `<button type="button" data-z="in" title="Zoom in (+)" aria-label="Zoom in">+</button>
      <button type="button" data-z="out" title="Zoom out (−)" aria-label="Zoom out">−</button>
      ${fitAll ? `<button type="button" data-z="fit" title="Whole corridor (Home)" aria-label="Whole corridor">${svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}</button>` : ''}`;
    host.appendChild(zc);
    let raf = 0, rep = null;
    const zoomBy = (s) => {           // eased over ~200 ms, about the orbit pivot
      if (mode !== 'orbit') return;
      cancelAnimationFrame(raf);
      const n = 12, k = Math.pow(s, 1 / n);
      let i = 0;
      const step = () => { zoomAbout(controls.target, k); controls.update?.(); if (++i < n) raf = requestAnimationFrame(step); };
      step();
      nav.dispatchEvent(new Event('input'));
    };
    const stop = () => { clearInterval(rep); rep = null; };
    on(zc, 'pointerdown', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      e.preventDefault(); e.stopPropagation();
      if (b.dataset.z === 'fit') { fitAll(true); return; }
      const s = b.dataset.z === 'in' ? 0.7 : 1 / 0.7;
      zoomBy(s); stop(); rep = setInterval(() => zoomBy(b.dataset.z === 'in' ? 0.85 : 1 / 0.85), 220);   // hold to keep zooming
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) on(zc, ev, stop);
    on(zc, 'wheel', (e) => e.stopPropagation(), { passive: true });
    const sync = setInterval(() => { zc.hidden = mode !== 'orbit'; }, 300);
    tbCleanup.push(() => { clearInterval(sync); stop(); zc.remove(); st.remove(); });
  }

  // ---------------------------------------------------------------- settings popover
  function buildSettings() {
    const el = document.createElement('div');
    el.className = 'nav-settings'; el.hidden = true;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Navigation settings');
    const slider = (key, label, min, max, step) => `
      <label class="nav-set-row"><span>${label}</span>
        <input type="range" data-k="${key}" min="${min}" max="${max}" step="${step}">
        <output data-o="${key}"></output></label>`;
    el.innerHTML = `
      <div class="nav-set-h">Navigation</div>
      ${slider('look', 'Mouse sensitivity', 0.25, 3, 0.05)}
      ${slider('zoom', 'Zoom speed', 0.25, 3, 0.05)}
      ${slider('speed', 'Movement speed', 0.25, 4, 0.05)}
      <label class="nav-set-row nav-set-check"><span>Invert mouse Y</span><input type="checkbox" data-k="invertY"></label>
      <div class="nav-set-foot"><button type="button" class="nav-set-reset">Reset</button></div>`;
    const sync = () => {
      el.querySelectorAll('input[type=range]').forEach((i) => { i.value = settings[i.dataset.k]; });
      el.querySelectorAll('output').forEach((o) => { o.textContent = `${(+settings[o.dataset.o]).toFixed(2)}×`; });
      el.querySelector('input[data-k=invertY]').checked = settings.invertY;
    };
    el.querySelectorAll('input[type=range]').forEach((i) => on(i, 'input', () => { settings[i.dataset.k] = +i.value; sync(); saveSettings(settings); }));
    const cb = el.querySelector('input[data-k=invertY]');
    on(cb, 'change', () => { settings.invertY = cb.checked; saveSettings(settings); });
    on(el.querySelector('.nav-set-reset'), 'click', () => { Object.assign(settings, DEFAULTS); sync(); saveSettings(settings); });
    sync();
    return el;
  }
  function showSettings(show) {
    if (!settingsEl) return;
    settingsEl.hidden = !show;
    gearBtn?.classList.toggle('on', !!show);
    gearBtn?.setAttribute('aria-expanded', String(!!show));
  }

  function buildRouteSelect() {
    if (!routeSel) return;
    routeSel.innerHTML = '';
    curves.forEach((c, i) => {
      const o = document.createElement('option');
      o.value = String(i); o.textContent = c.name;
      routeSel.appendChild(o);
    });
    routeSel.value = String(ride.idx);
  }
  function selectRoute(i) {
    if (!curves.length) return;
    ride.idx = ((i % curves.length) + curves.length) % curves.length;
    ride.s = nearestS(curves[ride.idx], camera.position).s;
    // start from the beginning if we're far off the new route
    if (nearestS(curves[ride.idx], camera.position).d2 > 400 ** 2) ride.s = 0;
    ride.look = null; ride.yawOff = 0; ride.pitchOff = 0;
    syncToolbar();
  }
  function switchRoute(step) { refreshRoutes(); selectRoute(ride.idx + step); }

  function setHint() {
    if (!hintEl) return;
    const locked = document.pointerLockElement === dom;
    let t = '';
    if (mode === 'orbit') t = 'Drag rotate · Right-drag pan · Scroll zoom · Double-click focus · WASD pan · H all controls';
    else if (mode === 'walk') t = locked ? `Mouse look on · WASD move · Shift run · Esc release mouse`
      : `WASD move · Shift run · Drag look · Double-click lock mouse · Scroll pace (${walk.speed.toFixed(1)} m/s) · Esc exit`;
    else if (mode === 'fly') t = `${locked ? 'Mouse look on · ' : 'Drag look · '}WASD fly · E/Q up/down · Scroll speed (${Math.round(fly.speed)} m/s) · ${locked ? 'Esc release mouse' : 'Double-click lock mouse · Esc exit'}`;
    else if (mode === 'tour') t = 'Aerial tour · press any key or Esc to stop';
    else if (mode === 'ride') {
      const c = curves[ride.idx];
      const pct = c ? Math.round((ride.s / c.len) * 100) : 0;
      t = `${Math.round(ride.speed * 3.6)} km/h · ${pct}% · W/S or scroll speed · [ ] route · Drag look · Esc exit`;
    }
    hintEl.textContent = t;
    hintEl.hidden = !t;
  }
  function syncToolbar() {
    if (!toolbar) return;
    const hasRoutes = curves.length > 0;
    for (const m of MODES) {
      const b = btns[m];
      b.classList.toggle('on', m === mode);
      b.setAttribute('aria-pressed', String(m === mode));
    }
    if (routeWrap) {
      routeWrap.hidden = !(mode === 'ride' && hasRoutes && curves.length > 1);
      if (routeSel && routeSel.value !== String(ride.idx)) routeSel.value = String(ride.idx);
    }
    setHint();
  }

  // ---------------------------------------------------------------- help overlay
  const helpCleanup = [];
  function renderHelp() {
    if (!help) return;
    const wasHidden = help.hidden;
    helpCleanup.splice(0).forEach((f) => f());
    help.classList.add('nav-help');
    const k = (...s) => s.map((x) => `<kbd>${x}</kbd>`).join('');
    const WASD = k('W', 'A', 'S', 'D');
    const rows = {
      orbit: [
        ['Left-drag', 'Rotate around the point under the cursor'],
        [`Right-drag · ${k('Shift')} drag`, 'Pan (grab the ground)'],
        ['Scroll', 'Zoom towards the cursor · middle-drag dolly'],
        ['Double-click', 'Fly to that point · click selects an element'],
        [`${WASD} / arrows`, 'Pan relative to the view'],
        [`${k('Q')} ${k('E')}`, 'Turn left / right'],
        [`${k('R')} ${k('F')} · ${k('PgUp')} ${k('PgDn')}`, 'Tilt'],
        [`${k('+')} ${k('−')}`, 'Zoom in / out'],
        [`${k('Home')} / ${k('0')}`, 'Overview of the whole corridor'],
        [k('Shift'), 'Hold for faster keyboard moves'],
      ],
      walk: [
        [`${WASD} / arrows`, 'Walk (eye height 1.7 m) · ' + k('Shift') + ' run'],
        ['Drag', 'Look around · double-click locks the mouse (' + k('Esc') + ' releases)'],
        ['Scroll', 'Walking pace'],
      ],
      fly: [
        [`${WASD} / arrows`, 'Fly in the look direction · ' + k('Shift') + ' boost'],
        [`${k('E')} ${k('R')} ${k('Space')} / ${k('Q')} ${k('F')} ${k('C')}`, 'Climb / descend'],
        ['Drag', 'Look around · double-click locks the mouse (' + k('Esc') + ' releases)'],
        ['Scroll', 'Flight speed'],
      ],
      tour: [
        ['Automatic', 'Flies along every flyover in turn, then loops'],
        [`Any key / ${k('Esc')}`, 'Stop and return to Orbit'],
      ],
      ride: [
        [`${k('W')} ${k('S')} / scroll`, 'Faster / slower (starts at 40 km/h)'],
        [`${k('[')} ${k(']')}`, 'Previous / next route (or the route menu)'],
        ['Drag', 'Look around (eases back to straight ahead)'],
      ],
    };
    const section = (m, i) => `
      <section class="nav-help-row${m === mode ? ' on' : ''}">
        <h4>${svg(ICON[m])}<span>${LABEL[m]}</span>${k(i + 1)}</h4>
        <dl>${rows[m].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>
      </section>`;
    help.innerHTML = `
      <div class="nav-help-card" role="dialog" aria-label="Navigation controls">
        <div class="nav-help-head"><h3>Controls</h3><button type="button" class="nav-help-close">Close</button></div>
        ${MODES.map(section).join('')}
        <section class="nav-help-row">
          <h4><span>Timeline &amp; general</span></h4>
          <dl>
            <dt>${k('Space')}</dt><dd>Play / pause the progress timeline</dd>
            <dt>${k(',')} ${k('.')}</dt><dd>Step the timeline back / forward</dd>
            <dt>${k('1')}–${k('5')} · ${k('Esc')}</dt><dd>Switch mode · back to Orbit</dd>
            <dt>${k('H')} / ${k('?')}</dt><dd>Toggle this panel · gear button: sensitivity, invert Y, speed</dd>
          </dl>
        </section>
      </div>`;
    const close = help.querySelector('.nav-help-close');
    const fClose = () => { help.hidden = true; };
    close.addEventListener('click', fClose); helpCleanup.push(() => close.removeEventListener('click', fClose));
    const fBg = (e) => { if (e.target === help) help.hidden = true; };
    help.addEventListener('click', fBg); helpCleanup.push(() => help.removeEventListener('click', fBg));
    help.hidden = wasHidden;
  }
  function toggleHelp(force) {
    if (!help) return;
    help.hidden = typeof force === 'boolean' ? !force : !help.hidden;
  }

  // ---------------------------------------------------------------- init / dispose
  refreshRoutes();
  renderHelp();
  syncToolbar();

  function dispose() {
    if (mode !== 'orbit') setMode('orbit');
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', clearKeys);
    window.removeEventListener('resize', onResize);
    dom.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    wheelHost.removeEventListener('wheel', onWheel, { capture: true });
    dom.removeEventListener('dblclick', onDblClick);
    dom.removeEventListener('contextmenu', onContext);
    document.removeEventListener('pointerlockchange', onLockChange);
    tbCleanup.splice(0).forEach((f) => f());
    helpCleanup.splice(0).forEach((f) => f());
    if (toolbar) { toolbar.innerHTML = ''; toolbar.classList.remove('nav-modes'); }
    if (help) { help.innerHTML = ''; help.classList.remove('nav-help'); help.hidden = true; }
    controls.enabled = true;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    setNear(origNear);
  }


  Object.defineProperty(nav, 'mode', { get: () => mode, enumerable: true });
  Object.assign(nav, {
    setMode, update, dispose, settings,
    refreshRoutes: () => { refreshRoutes(); return curves.map((c) => ({ id: c.id, name: c.name, length: c.len })); },
    setRoute: (idOrIndex) => { refreshRoutes(); const i = typeof idOrIndex === 'number' ? idOrIndex : curves.findIndex((c) => c.id === idOrIndex); if (i >= 0) selectRoute(i); },
    toggleHelp,
  });
  return nav;
}

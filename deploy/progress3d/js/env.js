// Agent SCENE — environment around the corridor, faithful to the survey drawings' landmarks.
//   sky dome with soft clouds · land-use ground map · instanced trees (round / broad / conifer / palm / autumn)
//   · landmark props (temple + gopuram, church, petrol bunk, OHT water tank, police chowki, bus shelter, platform)
//   · yellow callout tags with leader line + ring marker (decluttered by distance / priority / screen overlap)
//   · railway (ballast, sleepers, rails) with suburban trains looping along the surveyed tracks under the rotary
//   · survey street furniture (double-arm lamp posts, electric poles, transformers, km stones, signal board)
//   · blue overhead direction-sign gantries from the drawing's Destination texts.
// Data: data/landmarks.json (pipeline/landmarks.py). Plan x/y → world V(x, y, z) = (x, z, −y).
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rnd = (x, y, k = 0) => { const h = Math.sin(x * 12.9898 + y * 78.233 + k * 37.719) * 43758.5453; return h - Math.floor(h); };

export async function createEnvironment({ THREE, scene, renderer, camera, controls, ground, sun, roadAt, model, panel }) {
  const data = await fetch('data/landmarks.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const V = (x, y, z = 0) => new THREE.Vector3(x, z, -y);
  const root = new THREE.Group(); root.name = 'environment';
  scene.add(root);
  const groups = {};
  const grp = (k) => { if (!groups[k]) { groups[k] = new THREE.Group(); groups[k].name = 'env:' + k; root.add(groups[k]); } return groups[k]; };
  const updaters = [];
  const disposeList = [];

  // ---------------------------------------------------------------- sky dome (gradient + fbm clouds + sun glow)
  const skyUniforms = {
    uTop: { value: new THREE.Color('#5E97D6') }, uHorizon: { value: new THREE.Color('#E3EBF2') },
    uSun: { value: new THREE.Vector3(0.5, 0.8, 0.3) }, uTime: { value: 0 }, uCloud: { value: 0.85 }, uCloudCol: { value: new THREE.Color('#FFFFFF') },
  };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
    uniforms: skyUniforms, side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    vertexShader: `varying vec3 vDir;
      void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: `uniform vec3 uTop, uHorizon, uSun, uCloudCol; uniform float uTime, uCloud; varying vec3 vDir;
      float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ v += a * vn(p); p = p * 2.03 + 17.1; a *= 0.5; } return v; }
      void main(){
        vec3 d = normalize(vDir); float h = d.y;
        vec3 col = mix(uHorizon, uTop, pow(smoothstep(-0.02, 0.45, h), 0.65));
        if (h > 0.0) {
          vec2 uv = d.xz / (h + 0.12) * 1.6 + vec2(uTime * 0.006, uTime * 0.002);
          float c = fbm(uv * 1.1);
          float m = smoothstep(0.46, 0.72, c) * smoothstep(0.0, 0.18, h) * uCloud;
          float shade = 0.82 + 0.18 * smoothstep(0.5, 0.9, fbm(uv * 1.1 + 0.35));
          col = mix(col, uCloudCol * shade, m * 0.85);
        }
        float s = max(dot(d, normalize(uSun)), 0.0);
        col += vec3(1.0, 0.95, 0.85) * (pow(s, 600.0) * 2.0 + pow(s, 12.0) * 0.10);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  sky.frustumCulled = false;
  sky.renderOrder = -1e6;
  sky.scale.setScalar(15000);
  sky.name = 'env:sky';
  scene.add(sky);
  const SKY_TOP_DAY = new THREE.Color('#5E97D6'), _hz = new THREE.Color();
  updaters.push((dt) => {
    sky.position.copy(camera.position);
    skyUniforms.uTime.value += dt;
    const fogC = scene.fog?.color ?? scene.background;
    if (fogC?.isColor) {
      _hz.copy(fogC);
      skyUniforms.uHorizon.value.copy(_hz);
      const lum = (_hz.r + _hz.g + _hz.b) / 3;
      skyUniforms.uTop.value.copy(SKY_TOP_DAY).multiplyScalar(Math.min(1.1, lum / 0.78)).lerp(_hz, 0.15);
      skyUniforms.uCloudCol.value.setRGB(1, 1, 1).lerp(_hz, 0.25).multiplyScalar(Math.min(1, 0.4 + lum));
    }
    if (sun) skyUniforms.uSun.value.copy(sun.position).sub(sun.target.position).normalize();
  });

  if (!data) {
    console.warn('landmarks.json unavailable — environment shows sky only');
    return { update: (dt) => updaters.forEach((f) => f(dt)), setVisible() {}, groups };
  }

  // ---------------------------------------------------------------- land-use ground map on the existing ground plane
  if (ground && data.ground) {
    const g = data.ground;
    new THREE.TextureLoader().load(g.file, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy?.() ?? 1;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      const P = ground.geometry.parameters ?? { width: 60000, height: 60000 };
      const rx = P.width / g.width, ry = P.height / g.height;
      tex.repeat.set(rx, ry);
      tex.offset.set(-((g.x0 + P.width / 2) / P.width) * rx, -(((g.y_north - g.height) + P.height / 2) / P.height) * ry);
      ground.material.map = tex;
      ground.material.color.set('#FFFFFF');
      ground.material.needsUpdate = true;
    });
  }

  // shared helpers ---------------------------------------------------------------------------------------------
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _e = new THREE.Euler();
  const UP = new THREE.Vector3(0, 1, 0);
  // vertex-coloured part for merged static props
  function part(geo, color, m) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (m) g.applyMatrix4(m);
    g.deleteAttribute('uv');
    if (!g.attributes.normal) g.computeVertexNormals();
    const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }
  const M = (x, y, z, ry = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q.setFromEuler(_e.set(0, ry, 0)), new THREE.Vector3(sx, sy, sz));
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0);
  const cyl = (r0, r1, h, seg = 8) => new THREE.CylinderGeometry(r0, r1, h, seg).translate(0, h / 2, 0);
  const vcMat = (o = {}) => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, flatShading: true, ...o });
  function mergedMesh(parts, mat, name, shadow = true) {
    if (!parts.length) return null;
    const mesh = new THREE.Mesh(mergeGeometries(parts), mat);
    mesh.castShadow = shadow; mesh.receiveShadow = true; mesh.name = name;
    parts.forEach((p) => p.dispose());
    return mesh;
  }
  const groundY = (x, y) => { const r = roadAt?.(x, -y); return r == null ? 0 : r; };

  // ---------------------------------------------------------------- trees (instanced)
  const trees = data.points?.tree ?? [];
  if (trees.length) {
    const G = grp('trees');
    const jitter = (geo, amt, seed) => {
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const k = 1 + (rnd(Math.round(x * 50), Math.round(z * 50), seed + Math.round(y * 50)) - 0.5) * amt;
        p.setXYZ(i, x * k, y * k, z * k);
      }
      // soft, leafy shading: radial normals (blend with a little facet noise)
      const n = new Float32Array(p.count * 3), v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).normalize(); n.set([v.x, v.y, v.z], i * 3); }
      geo.setAttribute('normal', new THREE.BufferAttribute(n, 3));
      return geo;
    };
    const blob = (r, seed) => jitter(new THREE.IcosahedronGeometry(r, 2), 0.22, seed);
    const roundGeo = blob(1, 1).scale(1, 0.85, 1); // unit crown
    const broadGeo = mergeGeometries([blob(0.75, 2).translate(-0.45, 0, 0.1), blob(0.7, 3).translate(0.5, 0.08, -0.2),
      blob(0.65, 4).translate(0.05, 0.38, 0.4), blob(0.6, 5).translate(0.0, 0.1, -0.55)].map((g) => (g.index ? g.toNonIndexed() : g))).scale(1, 0.8, 1);
    const coneGeo = new THREE.ConeGeometry(0.75, 2.6, 7).translate(0, 1.3, 0);
    const frond = new THREE.BoxGeometry(2.6, 0.05, 0.55).translate(1.3, 0, 0);
    { const p = frond.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i); p.setY(i, p.getY(i) - 0.12 * x * x); } frond.computeVertexNormals(); }
    const palmGeo = mergeGeometries(Array.from({ length: 8 }, (_, i) => frond.clone().rotateZ(0.25).rotateY((i / 8) * Math.PI * 2 + (i % 2) * 0.2).toNonIndexed()));
    const trunkGeo = new THREE.CylinderGeometry(0.11, 0.17, 1, 6).translate(0, 0.5, 0);
    const leaf = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 });
    const kinds = {
      round: { geo: roundGeo, mat: leaf('#FFFFFF'), list: [] },
      broad: { geo: broadGeo, mat: leaf('#FFFFFF'), list: [] },
      cone: { geo: coneGeo, mat: leaf('#FFFFFF'), list: [] },
      palm: { geo: palmGeo, mat: leaf('#FFFFFF'), list: [] },
    };
    const GREENS = ['#5C8A3A', '#6E9C45', '#4D7C34', '#7DAA4E', '#86A64B', '#41702F', '#93B45A', '#5F8F48'].map((c) => new THREE.Color(c));
    const AUTUMN = ['#D7892E', '#E2A93C', '#C8642B', '#D9B84A'].map((c) => new THREE.Color(c));
    const CONIFER = ['#3F6B3A', '#4A7A40', '#365F34'].map((c) => new THREE.Color(c));
    const PALM = ['#6C9A3E', '#7FA846', '#5E8C37'].map((c) => new THREE.Color(c));
    const trunks = [];
    for (const [x, y, sc, sp] of trees) {
      const s = sc * 1.0, h = rnd(x, y, 3), yaw = rnd(x, y, 4) * Math.PI * 2, gy = groundY(x, y);
      if (sp === 'palm') {
        const th = 7 + 3 * h;
        trunks.push([x, y, gy, th, s * 1.3, yaw]);
        kinds.palm.list.push([x, y, gy + th * s, s * (1.1 + 0.3 * h), s * 1.0, yaw, PALM[Math.floor(h * PALM.length)]]);
      } else if (sp === 'cone') {
        const th = 1.6 * s;
        trunks.push([x, y, gy, th, s, yaw]);
        kinds.cone.list.push([x, y, gy + th, s * (2.4 + h), s * (3.4 + 1.5 * h), yaw, CONIFER[Math.floor(h * CONIFER.length)]]);
      } else {
        const big = sp === 'broad' ? 1.25 : 1;
        const th = (2.6 + 1.4 * h) * s;
        const r = (2.6 + 1.6 * rnd(x, y, 5)) * s * big;
        trunks.push([x, y, gy, th + r * 0.3, s * big, yaw]);
        const col = sp === 'autumn' ? AUTUMN[Math.floor(h * AUTUMN.length)] : GREENS[Math.floor(rnd(x, y, 6) * GREENS.length)];
        (sp === 'broad' ? kinds.broad : kinds.round).list.push([x, y, gy + th + r * 0.6, r, r * (0.9 + 0.25 * h), yaw, col]);
      }
    }
    const inst = (geo, mat, n, name) => {
      const im = new THREE.InstancedMesh(geo, mat, n);
      im.castShadow = true; im.receiveShadow = true; im.name = name;
      return im;
    };
    for (const [k, d] of Object.entries(kinds)) {
      if (!d.list.length) continue;
      const im = inst(d.geo, d.mat, d.list.length, 'tree:' + k);
      const c = new THREE.Color();
      d.list.forEach(([x, y, z, r, ry, yaw, col], i) => {
        _m.compose(_p.set(x, z, -y), _q.setFromAxisAngle(UP, yaw), _s.set(r, ry, r));
        im.setMatrixAt(i, _m);
        im.setColorAt(i, c.copy(col).offsetHSL(0, 0, (rnd(x, y, 9) - 0.5) * 0.06));
      });
      im.computeBoundingSphere();
      G.add(im);
    }
    const tim = inst(trunkGeo, new THREE.MeshStandardMaterial({ color: '#6B5844', roughness: 1, flatShading: true }), trunks.length, 'tree:trunks');
    trunks.forEach(([x, y, gy, th, s, yaw], i) => { tim.setMatrixAt(i, _m.compose(_p.set(x, gy, -y), _q.setFromAxisAngle(UP, yaw), _s.set(s * 1.6, th, s * 1.6))); });
    tim.computeBoundingSphere();
    G.add(tim);
  }

  // ---------------------------------------------------------------- street furniture (survey points)
  {
    const G = grp('furniture');
    const P = data.points ?? {};
    // double-arm streetlight (unit instance), arms along local X
    const steel = '#9AA0A6', head = '#F4F4F2';
    const lampParts = [part(cyl(0.09, 0.16, 10, 8), steel)];
    for (const sx of [-1, 1]) {
      const arm = new THREE.CylinderGeometry(0.05, 0.05, 2.6, 5).rotateZ(Math.PI / 2 - sx * 0.22).translate(sx * 1.25, 10.2, 0);
      lampParts.push(part(arm, steel), part(box(0.9, 0.16, 0.34), head, M(sx * 2.55, 10.42, 0)));
    }
    const lampGeo = mergeGeometries(lampParts);
    const poleParts = [part(cyl(0.11, 0.17, 9, 6), '#B9B4AA'), part(box(1.8, 0.1, 0.1), '#8A8780', M(0, 8.3, 0)),
      ...[-0.75, 0, 0.75].map((x) => part(cyl(0.04, 0.04, 0.25, 5), '#DDDDDD', M(x, 8.4, 0)))];
    const poleGeo = mergeGeometries(poleParts);
    const instPts = (pts, geo, name) => {
      if (!pts?.length) return;
      const im = new THREE.InstancedMesh(geo, vcMat({ roughness: 0.6, metalness: 0.2 }), pts.length);
      pts.forEach(([x, y, rot], i) => im.setMatrixAt(i, _m.compose(_p.set(x, groundY(x, y), -y), _q.setFromAxisAngle(UP, THREE.MathUtils.degToRad(rot ?? 0)), _s.set(1, 1, 1))));
      im.castShadow = true; im.receiveShadow = true; im.name = name; im.computeBoundingSphere();
      G.add(im);
    };
    instPts(P.lamp, lampGeo, 'furniture:lamps');
    instPts(P.pole, poleGeo, 'furniture:poles');
    const parts = [];
    for (const [x, y, rot] of P.transformer ?? []) {
      const r = THREE.MathUtils.degToRad(rot ?? 0), m = M(x, 0, -y, r);
      parts.push(part(cyl(0.12, 0.15, 8, 6), '#B9B4AA', m.clone().multiply(M(-1.2, 0, 0))), part(cyl(0.12, 0.15, 8, 6), '#B9B4AA', m.clone().multiply(M(1.2, 0, 0))),
        part(box(2.8, 0.15, 0.6), '#7C7A74', m.clone().multiply(M(0, 3.6, 0))), part(box(1.4, 1.6, 0.9), '#6E7B73', m.clone().multiply(M(0, 3.75, 0))),
        part(box(3.0, 0.08, 0.08), '#7C7A74', m.clone().multiply(M(0, 7.4, 0))));
    }
    for (const [x, y, rot] of P.km_stone ?? []) {
      const m = M(x, 0, -y, THREE.MathUtils.degToRad(rot ?? 0));
      parts.push(part(box(0.45, 0.55, 0.22), '#F2F0EA', m), part(new THREE.CylinderGeometry(0.225, 0.225, 0.22, 10, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2).rotateY(Math.PI / 2).translate(0, 0.55, 0), '#E5B323', m));
    }
    for (const [x, y, rot] of P.ebox ?? []) parts.push(part(box(0.9, 1.3, 0.5), '#8E9A8C', M(x, 0, -y, THREE.MathUtils.degToRad(rot ?? 0))));
    for (const [x, y, rot] of P.signal ?? []) {
      const m = M(x, 0, -y, THREE.MathUtils.degToRad(rot ?? 0));
      parts.push(part(cyl(0.08, 0.1, 4.2, 6), '#3A3D40', m), part(box(0.5, 1.4, 0.4), '#2B2E31', m.clone().multiply(M(0, 3.0, 0))),
        ...['#E0352B', '#F2B01E', '#2FA84F'].map((c, i) => part(new THREE.SphereGeometry(0.13, 8, 6), c, m.clone().multiply(M(0, 4.15 - i * 0.42, 0.2)))));
    }
    const mesh = mergedMesh(parts, vcMat(), 'furniture:misc');
    if (mesh) G.add(mesh);
  }

  // ---------------------------------------------------------------- landmark props (merged, vertex-coloured)
  const LMG = grp('landmarks');
  const anchorTop = new Map(); // landmark id → top height (for callout anchors)
  {
    const parts = [];
    const oriented = (lm) => { // footprint → centre, yaw, length, width (PCA)
      const f = lm.footprint;
      if (!f || f.length < 3) return { x: lm.x, y: lm.y, yaw: THREE.MathUtils.degToRad(lm.rot ?? 0), L: 0, W: 0 };
      let cx = 0, cy = 0; for (const [x, y] of f) { cx += x; cy += y; } cx /= f.length; cy /= f.length;
      let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of f) { sxx += (x - cx) ** 2; syy += (y - cy) ** 2; sxy += (x - cx) * (y - cy); }
      const a = 0.5 * Math.atan2(2 * sxy, sxx - syy), ca = Math.cos(a), sa = Math.sin(a);
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const [x, y] of f) { const u = (x - cx) * ca + (y - cy) * sa, v = -(x - cx) * sa + (y - cy) * ca; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
      const mu = (u0 + u1) / 2, mv = (v0 + v1) / 2;
      return { x: cx + mu * ca - mv * sa, y: cy + mu * sa + mv * ca, yaw: a, L: u1 - u0, W: v1 - v0 };
    };
    const footprintSlab = (lm, color, h = 0.35) => {
      if (!lm.footprint || lm.footprint.length < 3) return;
      try {
        const sh = new THREE.Shape(lm.footprint.map(([x, y]) => new THREE.Vector2(x, y)));
        const g = new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false }).rotateX(-Math.PI / 2);
        parts.push(part(g, color));
      } catch { /* degenerate */ }
    };
    const gopuram = (m, w, h, color = '#E7C98B') => { // stepped tower with kalasha
      const tiers = 5;
      for (let i = 0; i < tiers; i++) {
        const k = 1 - i * 0.16, th = h / tiers;
        parts.push(part(box(w * k, th * 0.92, w * k * 0.7), i % 2 ? color : '#F0DDB0', m.clone().multiply(M(0, i * th, 0))));
      }
      parts.push(part(new THREE.CylinderGeometry(w * 0.08, w * 0.2, h * 0.12, 8).translate(0, h * 1.06, 0), '#C9A13B', m));
      parts.push(part(new THREE.SphereGeometry(w * 0.09, 8, 6).translate(0, h * 1.14, 0), '#D9B23E', m));
    };
    const BRAND = { IOCL: ['#F37021', '#1C3F94'], BPCL: ['#FFD200', '#0B5FA5'] };
    for (const lm of data.landmarks ?? []) {
      const o = oriented(lm), r = -o.yaw; // plan yaw (ccw from +x) → three yaw about +Y
      const L = THREE.MathUtils.clamp(o.L || 10, 4, 40), W = THREE.MathUtils.clamp(o.W || 8, 3, 30);
      const m = M(o.x, 0, -o.y, r);
      const at = (dx, dy, dz) => m.clone().multiply(M(dx, dy, dz));
      let top = 6;
      switch (lm.type) {
        case 'temple': {
          footprintSlab(lm, '#D8CBB2', 0.45);
          const s = Math.min(L, W, 14);
          parts.push(part(box(s * 0.9, 0.6, s * 0.9), '#CDBB98', at(0, 0, 0)));
          parts.push(part(box(s * 0.6, 3.2, s * 0.6), '#F3E6C8', at(0, 0.6, s * 0.12)));
          parts.push(part(box(s * 0.65, 0.3, s * 0.65), '#C14B2B', at(0, 3.8, s * 0.12)));
          const gh = THREE.MathUtils.clamp(s * 0.9, 6, 12);
          gopuram(at(0, 0.6, -s * 0.22), s * 0.55, gh);
          top = gh * 1.2 + 0.6;
          break;
        }
        case 'church': {
          footprintSlab(lm, '#DCD6CC', 0.3);
          const l = Math.min(L, 22), w = Math.min(W, 12);
          parts.push(part(box(l, 5.5, w), '#F4F1EA', m));
          const roof = new THREE.CylinderGeometry(w * 0.62, w * 0.62, l, 3, 1).rotateZ(Math.PI / 2).rotateX(Math.PI / 6).scale(1, 0.55, 1).translate(0, 5.5 + w * 0.31 * 0.55, 0);
          parts.push(part(roof, '#9C4A3A', m));
          parts.push(part(box(3.2, 11, 3.2), '#F4F1EA', at(l / 2 - 1.6, 0, 0)));
          parts.push(part(new THREE.ConeGeometry(2.3, 5, 4).rotateY(Math.PI / 4).translate(0, 13.5, 0), '#8E4436', at(l / 2 - 1.6, 0, 0)));
          parts.push(part(box(0.25, 2.2, 0.25), '#E8E2D6', at(l / 2 - 1.6, 16, 0)), part(box(1.2, 0.25, 0.25), '#E8E2D6', at(l / 2 - 1.6, 17.4, 0)));
          top = 18;
          break;
        }
        case 'petrol': {
          const [c1, c2] = BRAND[lm.block] ?? BRAND.IOCL;
          footprintSlab(lm, '#C9C4BA', 0.18);
          const l = Math.min(Math.max(L * 0.7, 14), 22), w = Math.min(Math.max(W * 0.6, 9), 14);
          for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(part(cyl(0.25, 0.25, 5.6, 8), '#E9E9E9', at(sx * l * 0.32, 0, sz * w * 0.3)));
          parts.push(part(box(l, 0.9, w), '#F7F7F5', at(0, 5.6, 0)));
          parts.push(part(box(l + 0.1, 0.35, w + 0.1), c1, at(0, 5.95, 0)), part(box(l + 0.12, 0.25, w + 0.12), c2, at(0, 5.6, 0)));
          for (const sx of [-1, 0, 1]) parts.push(part(box(1.2, 1.9, 0.7), c2, at(sx * l * 0.28, 0.18, 0)), part(box(1.0, 0.35, 0.72), c1, at(sx * l * 0.28, 1.6, 0)));
          parts.push(part(box(6, 3.4, 4), '#F2EFE8', at(-l / 2 - 2, 0, w * 0.2)));
          parts.push(part(cyl(0.18, 0.18, 7.5, 6), '#BDBDBD', at(l / 2 + 2, 0, -w / 2)), part(box(1.8, 2.6, 0.4), c1, at(l / 2 + 2, 7.5, -w / 2)));
          top = 9;
          break;
        }
        case 'water_tank': {
          const R = 4.5, H = 17;
          for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; parts.push(part(cyl(0.35, 0.35, H, 6), '#C8C2B6', at(Math.cos(a) * R * 0.75, 0, Math.sin(a) * R * 0.75))); }
          for (const hh of [H * 0.35, H * 0.7]) parts.push(part(new THREE.TorusGeometry(R * 0.75, 0.18, 4, 6).rotateX(Math.PI / 2).translate(0, hh, 0), '#C8C2B6', m));
          parts.push(part(cyl(R, R * 0.8, 1.2, 16), '#D7D1C5', at(0, H, 0)), part(cyl(R, R, 4.2, 16), '#E9E4DA', at(0, H + 1.2, 0)));
          parts.push(part(new THREE.ConeGeometry(R * 1.02, 1.4, 16).translate(0, H + 6.1, 0), '#BFB8AB', m));
          top = H + 7;
          break;
        }
        case 'police': {
          footprintSlab(lm, '#CFC9BE', 0.2);
          parts.push(part(box(3.2, 2.8, 3.2), '#F2F2EE', m), part(box(3.2, 0.5, 3.24), '#1F4E9C', at(0, 2.3, 0)), part(box(3.9, 0.25, 3.9), '#D23B2F', at(0, 2.8, 0)));
          top = 4;
          break;
        }
        case 'bus_shelter': {
          const l = Math.min(Math.max(L, 6), 12);
          for (const sx of [-1, 1]) parts.push(part(cyl(0.08, 0.08, 2.8, 6), '#7D8388', at(sx * l * 0.45, 0, 0.6)), part(cyl(0.08, 0.08, 2.8, 6), '#7D8388', at(sx * l * 0.45, 0, -0.6)));
          parts.push(part(box(l, 0.15, 2.2), '#2F6FB3', at(0, 2.8, 0)), part(box(l, 0.45, 0.5), '#9AA3AA', at(0, 0, 0.3)));
          top = 3.5;
          break;
        }
        case 'toilet': parts.push(part(box(Math.min(L, 8), 3, Math.min(W, 5)), '#E9E2D2', m), part(box(Math.min(L, 8) + 0.5, 0.2, Math.min(W, 5) + 0.5), '#3E8E5A', at(0, 3, 0))); top = 4; break;
        case 'park': footprintSlab(lm, '#86B35E', 0.08); top = 3; break;
        case 'platform': {
          footprintSlab(lm, '#C7C1B5', 0.95);
          if (o.L > 30) { // canopy over the middle third of the platform
            const cl = Math.min(o.L * 0.5, 160), cw = Math.min(o.W * 0.7, 6);
            for (let u = -cl / 2; u <= cl / 2; u += 12) parts.push(part(cyl(0.15, 0.15, 4.2, 6), '#8E9399', at(u, 0.95, 0)));
            parts.push(part(box(cl, 0.25, cw), '#B8BEC4', at(0, 5.1, 0)));
          }
          top = 6;
          break;
        }
        default: break;
      }
      anchorTop.set(lm.id, top);
      lm._wx = o.x; lm._wy = o.y;
    }
    const mesh = mergedMesh(parts, vcMat(), 'landmarks:props');
    if (mesh) LMG.add(mesh);
  }

  // ---------------------------------------------------------------- railway: ballast, sleepers, rails + trains
  const tracks = (data.railway?.tracks ?? []).map((t) => {
    const pts = t.pts.map(([x, y]) => V(x, y, 0));
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    return { ...t, pts, cum, L: cum[cum.length - 1] };
  }).filter((t) => t.L > 40);
  const sample = (t, s, out = new THREE.Vector3(), tan = null) => {
    s = THREE.MathUtils.clamp(s, 0, t.L);
    let lo = 0, hi = t.cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t.cum[mid] <= s) lo = mid; else hi = mid; }
    const a = t.pts[lo], b = t.pts[hi], d = (t.cum[hi] - t.cum[lo]) || 1;
    out.lerpVectors(a, b, (s - t.cum[lo]) / d);
    if (tan) tan.subVectors(b, a).normalize();
    return out;
  };
  if (tracks.length) {
    const G = grp('railway');
    const GAUGE = data.railway.gauge ?? 1.676, TOP = 0.42;
    const ballast = [], rails = [];
    for (const t of tracks) {
      // ribbon strips (ballast trapezoid top + rails) along the polyline
      const n = t.pts.length;
      const side = (i) => { const a = t.pts[Math.max(0, i - 1)], b = t.pts[Math.min(n - 1, i + 1)]; return new THREE.Vector3(-(b.z - a.z), 0, b.x - a.x).normalize(); };
      const strip = (off0, off1, y0, y1, arr) => {
        for (let i = 0; i < n - 1; i++) {
          const s0 = side(i), s1 = side(i + 1), p0 = t.pts[i], p1 = t.pts[i + 1];
          const A = p0.clone().addScaledVector(s0, off0).setY(y0), B = p0.clone().addScaledVector(s0, off1).setY(y1);
          const C = p1.clone().addScaledVector(s1, off0).setY(y0), D = p1.clone().addScaledVector(s1, off1).setY(y1);
          arr.push(A.x, A.y, A.z, C.x, C.y, C.z, B.x, B.y, B.z, B.x, B.y, B.z, C.x, C.y, C.z, D.x, D.y, D.z);
        }
      };
      strip(-2.6, -1.6, 0.02, 0.3, ballast); strip(-1.6, 1.6, 0.3, 0.3, ballast); strip(1.6, 2.6, 0.3, 0.02, ballast);
      for (const sgn of [-1, 1]) {
        const c = sgn * GAUGE / 2;
        strip(c - 0.04, c + 0.04, TOP, TOP, rails); strip(c - 0.05, c - 0.05, TOP - 0.15, TOP, rails); strip(c + 0.05, c + 0.05, TOP, TOP - 0.15, rails);
      }
    }
    const mk = (arr, mat, name, shadow) => {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); g.computeVertexNormals();
      const me = new THREE.Mesh(g, mat); me.name = name; me.receiveShadow = true; me.castShadow = shadow; G.add(me); return me;
    };
    mk(ballast, new THREE.MeshStandardMaterial({ color: '#8F877C', roughness: 1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), 'railway:ballast', false);
    mk(rails, new THREE.MeshStandardMaterial({ color: '#8C9096', roughness: 0.35, metalness: 0.75, side: THREE.DoubleSide }), 'railway:rails', false);
    // sleepers (instanced, every 1.2 m)
    const sl = [];
    for (const t of tracks) for (let s = 0.6; s < t.L; s += 1.2) { const p = new THREE.Vector3(), tg = new THREE.Vector3(); sample(t, s, p, tg); sl.push([p, Math.atan2(-tg.z, tg.x)]); }
    const sim = new THREE.InstancedMesh(new THREE.BoxGeometry(0.26, 0.14, 2.7).translate(0, 0.35, 0), new THREE.MeshStandardMaterial({ color: '#A7A196', roughness: 0.95 }), sl.length);
    sl.forEach(([p, a], i) => sim.setMatrixAt(i, _m.compose(p, _q.setFromAxisAngle(UP, a), _s.set(1, 1, 1))));
    sim.name = 'railway:sleepers'; sim.receiveShadow = true; sim.computeBoundingSphere();
    G.add(sim);
  }
  // trains: pick long tracks passing close to the junction (rotary), 1–2 suburban rakes looping along them
  const trainsG = grp('trains');
  const trains = [];
  if (tracks.length) {
    let jc = null;
    const slab = model?.components?.find((c) => c.geom?.kind === 'slab');
    if (slab) { const p = slab.geom.poly; jc = p.reduce((a, q) => [a[0] + q[0] / p.length, a[1] + q[1] / p.length], [0, 0]); }
    const dJ = (t) => { if (!jc) return 0; const J = V(jc[0], jc[1]); let d = Infinity; for (const p of t.pts) d = Math.min(d, p.distanceTo(J)); return d; };
    const cands = tracks.filter((t) => t.L > 300).sort((a, b) => (dJ(a) < 120 ? 0 : 1) - (dJ(b) < 120 ? 0 : 1) || b.L - a.L);
    const picks = [];
    for (const t of cands) { if (picks.length >= 2) break; if (picks.some((p) => Math.abs(dJ(p) - dJ(t)) < 2.5 && Math.abs(p.L - t.L) < 30)) continue; picks.push(t); }
    const coachTex = (body, stripe, stripe2) => {
      const c = document.createElement('canvas'); c.width = 512; c.height = 64;
      const x = c.getContext('2d');
      x.fillStyle = body; x.fillRect(0, 0, 512, 64);
      x.fillStyle = stripe; x.fillRect(0, 40, 512, 12);
      x.fillStyle = stripe2; x.fillRect(0, 52, 512, 5);
      x.fillStyle = '#28323C';
      for (let i = 0; i < 9; i++) x.fillRect(40 + i * 50, 14, 30, 18);
      x.fillStyle = '#4A535C'; x.fillRect(8, 10, 22, 34); x.fillRect(482, 10, 22, 34);
      x.fillStyle = 'rgba(0,0,0,.25)'; x.fillRect(0, 0, 512, 3);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
    };
    const endTex = (body, stripe) => {
      const c = document.createElement('canvas'); c.width = 64; c.height = 64; const x = c.getContext('2d');
      x.fillStyle = body; x.fillRect(0, 0, 64, 64); x.fillStyle = '#28323C'; x.fillRect(10, 10, 44, 20); x.fillStyle = stripe; x.fillRect(0, 40, 64, 12);
      x.fillStyle = '#FFF6C8'; x.fillRect(8, 46, 8, 5); x.fillRect(48, 46, 8, 5);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    };
    const STYLES = [['#F1EEE6', '#2F5FA8', '#7B2C2C'], ['#F3EEE2', '#C8642B', '#7A5A2A']];
    const NC = 9, CL = 21.3, GAP = 0.9;
    const coachGeo = new THREE.BoxGeometry(CL, 3.5, 3.1).translate(0, 0.65 + 1.75, 0);
    picks.forEach((t, k) => {
      const [b, s1, s2] = STYLES[k % STYLES.length];
      const side = new THREE.MeshStandardMaterial({ map: coachTex(b, s1, s2), roughness: 0.55, metalness: 0.1 });
      const end = new THREE.MeshStandardMaterial({ map: endTex(b, s1), roughness: 0.55 });
      const roof = new THREE.MeshStandardMaterial({ color: '#A9ADB1', roughness: 0.7 });
      const under = new THREE.MeshStandardMaterial({ color: '#3B3F44', roughness: 0.9 });
      const im = new THREE.InstancedMesh(coachGeo, [end, end, roof, under, side, side], NC);
      im.castShadow = true; im.receiveShadow = true; im.name = 'train:' + k; im.frustumCulled = false;
      trainsG.add(im);
      const total = NC * (CL + GAP);
      trains.push({ t, im, dir: k % 2 ? -1 : 1, speed: 13 + 3 * k, s: k ? t.L * 0.25 : t.L * 0.45, total });
    });
    const fP = new THREE.Vector3(), rP = new THREE.Vector3(), cP = new THREE.Vector3(), hid = new THREE.Matrix4().makeScale(0, 0, 0);
    updaters.push((dt) => {
      for (const tr of trains) {
        const span = tr.t.L + tr.total + 200;
        tr.s = (tr.s + tr.speed * dt) % span;
        for (let i = 0; i < NC; i++) {
          // head runs from -100 → L+total+100; coach i trails the head
          const sHead = tr.s - 100 - i * (CL + GAP);
          let sf = sHead, sr = sHead - CL;
          if (tr.dir < 0) { sf = tr.t.L - sHead; sr = sf + CL; }
          if (Math.min(sf, sr) < 0 || Math.max(sf, sr) > tr.t.L) { tr.im.setMatrixAt(i, hid); continue; }
          sample(tr.t, sf, fP); sample(tr.t, sr, rP);
          cP.addVectors(fP, rP).multiplyScalar(0.5);
          const yaw = Math.atan2(-(fP.z - rP.z), fP.x - rP.x);
          tr.im.setMatrixAt(i, _m.compose(cP, _q.setFromAxisAngle(UP, yaw), _s.set(1, 1, 1)));
        }
        tr.im.instanceMatrix.needsUpdate = true;
      }
    });
  }

  // ---------------------------------------------------------------- overhead direction-sign gantries
  {
    const G = grp('signs');
    const parts = [], speedSigns = [];
    for (const sg of data.signs ?? []) {
      const hd = sg.road_heading; // plan heading of the road (radians, ccw from +x)
      const tx = Math.cos(hd), ty = Math.sin(hd), nx = -ty, ny = tx;
      // arm reaches over the carriageway: pick the normal side that is road (3D ground sampler)
      let side = 1;
      if (roadAt) {
        const on = (k) => [4, 7, 10].filter((d) => roadAt(sg.x + nx * d * k, -(sg.y + ny * d * k)) != null).length;
        side = on(1) >= on(-1) ? 1 : -1;
        if (!on(1) && !on(-1)) { // text sits off-road: step the post onto the nearest kerb
          side = Math.sign((sg.text_x - sg.x) * nx + (sg.text_y - sg.y) * ny) || 1; side = -side;
        }
      }
      const arm = 9.5, H = 7.2;
      const px = sg.x, py = sg.y;
      const yawArm = Math.atan2(ny * side, nx * side); // plan angle of arm direction
      const m = M(px, 0, -py, yawArm);
      parts.push(part(cyl(0.28, 0.34, H + 1.2, 10), '#8D949B', m));
      parts.push(part(box(arm, 0.35, 0.35), '#8D949B', m.clone().multiply(M(arm / 2, H + 0.4, 0))));
      parts.push(part(box(arm * 0.8, 0.22, 0.22), '#8D949B', m.clone().multiply(M(arm * 0.45, H - 0.6, 0))));
      // board: faces along the road heading, hung below the arm near its tip
      const lines = sg.lines.concat(sg.km ? [sg.km] : []);
      const c = document.createElement('canvas'); c.width = 512; c.height = 256;
      const x = c.getContext('2d');
      x.fillStyle = '#1F4FA0'; x.fillRect(0, 0, 512, 256);
      x.strokeStyle = '#FFFFFF'; x.lineWidth = 8; x.strokeRect(10, 10, 492, 236);
      x.fillStyle = '#FFFFFF'; x.textAlign = 'center'; x.textBaseline = 'middle';
      const nL = lines.length, fs = Math.min(54, 200 / nL);
      x.font = `700 ${fs}px "Helvetica Neue", Arial, sans-serif`;
      lines.forEach((ln, i) => x.fillText(ln, 256, 128 + (i - (nL - 1) / 2) * fs * 1.12, 470));
      // arrow
      x.beginPath(); x.moveTo(470, 40); x.lineTo(490, 70); x.lineTo(450, 70); x.closePath(); x.fill(); x.fillRect(464, 70, 12, 30);
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
      const bw = 6.4, bh = 3.2;
      const tip = V(px + nx * side * arm * 0.62, py + ny * side * arm * 0.62, H - bh / 2 + 0.2);
      const yawBoard = Math.atan2(-ty, tx) - Math.PI / 2; // board normal along the road
      for (const flip of [0, Math.PI]) {
        const b = new THREE.Mesh(new THREE.PlaneGeometry(bw, bh), mat);
        b.position.copy(tip); b.rotation.y = yawBoard + flip; b.position.add(new THREE.Vector3(Math.cos(yawBoard + flip + Math.PI / 2) * 0, 0, 0));
        b.translateZ(0.06); b.castShadow = true; b.name = 'sign:board';
        G.add(b);
      }
      parts.push(part(box(bw + 0.2, bh + 0.2, 0.1), '#5B6168', new THREE.Matrix4().compose(tip.clone().setY(tip.y - bh / 2 - 0.1), _q.setFromAxisAngle(UP, yawBoard), new THREE.Vector3(1, 1, 1))));
      // speed-limit "40" roundel on a short post 25 m before the gantry
      const sx = px - tx * 25 * (side), sy = py - ty * 25 * (side);
      parts.push(part(cyl(0.06, 0.06, 2.6, 6), '#9AA0A6', M(sx, 0, -sy)));
      speedSigns.push([sx, sy, yawBoard]);
    }
    const mesh = mergedMesh(parts, vcMat({ roughness: 0.5, metalness: 0.3 }), 'signs:gantries');
    if (mesh) G.add(mesh);
    if (speedSigns.length) {
      const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
      x.fillStyle = '#FFFFFF'; x.beginPath(); x.arc(64, 64, 62, 0, Math.PI * 2); x.fill();
      x.strokeStyle = '#D52B1E'; x.lineWidth = 14; x.beginPath(); x.arc(64, 64, 54, 0, Math.PI * 2); x.stroke();
      x.fillStyle = '#111'; x.font = '700 56px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('40', 64, 68);
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
      const im = new THREE.InstancedMesh(new THREE.CircleGeometry(0.45, 20), new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.5 }), speedSigns.length);
      speedSigns.forEach(([x2, y2, yb], i) => im.setMatrixAt(i, _m.compose(_p.set(x2, 2.85, -y2), _q.setFromAxisAngle(UP, yb), _s.set(1, 1, 1))));
      im.name = 'signs:speed40'; im.computeBoundingSphere();
      G.add(im);
    }
  }

  // ---------------------------------------------------------------- callout tags (CSS2D): yellow tag + leader + ring marker
  const tagsG = grp('tags');
  const tags = [];
  {
    const css = document.createElement('style');
    css.textContent = `
      .lm-tag{position:relative;width:0;height:0;pointer-events:none;font-family:"Helvetica Neue",Arial,sans-serif}
      .lm-tag .ring{position:absolute;left:-11px;top:-11px;width:22px;height:22px;border-radius:50%;border:1.5px dashed rgba(40,40,40,.65)}
      .lm-tag .dot{position:absolute;left:-5px;top:-5px;width:10px;height:10px;border-radius:50%;background:#FFD21F;box-shadow:0 0 0 2px rgba(255,210,31,.35),0 0 8px rgba(255,200,0,.9)}
      .lm-tag svg{position:absolute;left:0;top:-64px;overflow:visible}
      .lm-tag .box{position:absolute;left:46px;top:-92px;white-space:nowrap;background:#FFD21F;color:#1B1B1B;font-weight:800;
        letter-spacing:.14em;font-size:12px;line-height:1;padding:8px 14px 9px;box-shadow:0 2px 6px rgba(0,0,0,.18)}
      .lm-tag .box small{display:block;font-weight:600;letter-spacing:.06em;font-size:9.5px;margin-top:4px;opacity:.7}
      .lm-tag.p1 .box{font-size:13px;padding:9px 16px 10px}
      .lm-tag.fade{opacity:0;transition:opacity .25s}
      .lm-tag{transition:opacity .25s}`;
    document.head.appendChild(css);
    const SUB = { station: 'Railway station', pump_house: 'BWSSB utility', flyover: 'Existing flyover', drain: 'Major storm water drain',
      junction: 'Rotary junction', temple: 'Temple', church: 'Church', petrol: 'Fuel station', police: 'Police', hospital: 'Hospital',
      mosque: 'Masjid', depot: 'Railway depot', park: 'Park', mall: 'Mall', theatre: 'Theatre', metro: 'Metro', water_tank: 'Over head tank',
      bus_shelter: 'Bus shelter', landmark: 'Landmark', school: 'School', defence: 'Defence land' };
    for (const c of data.callouts ?? []) {
      const lm = (data.landmarks ?? []).find((l) => Math.hypot(l.x - c.x, l.y - c.y) < 2);
      const top = lm ? (anchorTop.get(lm.id) ?? 6) : (c.type === 'flyover' ? 7 : c.type === 'station' ? 10 : 5);
      const el = document.createElement('div');
      el.className = `lm-tag p${c.priority}`;
      el.innerHTML = `<div class="ring"></div><div class="dot"></div>
        <svg width="60" height="64"><polyline points="0,64 40,20 48,20" fill="none" stroke="#FFD21F" stroke-width="2"/></svg>
        <div class="box">${esc(c.name)}<small>${esc(SUB[c.type] ?? '')}</small></div>`;
      el.title = c.source ?? '';
      const o = new CSS2DObject(el);
      o.position.copy(V(c.x, c.y, top + 0.5));
      o.center.set(0, 0);
      o.userData = { pri: c.priority, name: c.name };
      tagsG.add(o);
      tags.push(o);
    }
    let k = 0;
    const range = { 1: 3200, 2: 1100, 3: 420 };
    const tmp = new THREE.Vector3();
    updaters.push(() => {
      if (!tagsG.visible || (k++ % 8)) return;
      const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
      const cand = [];
      for (const o of tags) {
        const d = o.position.distanceTo(camera.position);
        tmp.copy(o.position).project(camera);
        const onScreen = tmp.z < 1 && Math.abs(tmp.x) < 1.05 && Math.abs(tmp.y) < 1.05;
        if (!onScreen || d > range[o.userData.pri]) { o.visible = false; continue; }
        cand.push({ o, d, sx: (tmp.x * 0.5 + 0.5) * w, sy: (-tmp.y * 0.5 + 0.5) * h, score: o.userData.pri * 1000 + d });
      }
      cand.sort((a, b) => a.score - b.score);
      const placed = [];
      for (const c of cand) {
        const bx = c.sx + 46, by = c.sy - 96, bw = 36 + c.o.userData.name.length * 11.5, bh = 52;
        const hit = placed.some((p) => bx < p[0] + p[2] + 8 && bx + bw + 8 > p[0] && by < p[1] + p[3] + 6 && by + bh + 6 > p[1]);
        const ok = !hit && placed.length < 9;
        c.o.visible = ok;
        if (ok) placed.push([bx, by, bw, bh]);
      }
    });
  }
  // CSS2D objects inside a hidden parent are still drawn by CSS2DRenderer unless their element is hidden
  // (CSS2DRenderer only checks the object's own .visible, so a hidden group also hides each tag; the LOD pass above
  // re-decides every tag's visibility once the group is shown again)
  const syncTagDom = () => {
    for (const o of tags) { if (!tagsG.visible) o.visible = false; o.element.style.display = tagsG.visible && o.visible ? '' : 'none'; }
  };
  updaters.push(syncTagDom);

  // ---------------------------------------------------------------- Show-panel toggles (injected, survive panel re-render)
  const TOGGLES = [
    ['env-lm', 'Landmarks', ['landmarks'], 'Temples, church, petrol bunks, water tanks, police chowki… from the survey (Plan atgrade)'],
    ['env-tags', 'Landmark tags', ['tags'], 'Yellow callout tags naming the landmarks (off by default)'],
    ['env-trees', 'Trees', ['trees'], 'Survey Jungle Trees + street, median and open-land trees kept clear of carriageways'],
    ['env-rail', 'Railway & trains', ['railway', 'trains'], 'Surveyed tracks (Railway Track rail pairs + KRIDE centrelines) with suburban trains'],
    ['env-furn', 'Street furniture', ['furniture', 'signs'], 'Survey lamp posts, electric poles, transformers, km stones + overhead direction signs (Destination texts)'],
  ];
  const OFF_BY_DEFAULT = new Set(['env-tags']);   // big yellow landmark callouts start hidden
  const state = Object.fromEntries(TOGGLES.map(([id]) => [id, !OFF_BY_DEFAULT.has(id)]));
  for (const [id, , keys] of TOGGLES) if (!state[id]) keys.forEach((k) => { if (groups[k]) groups[k].visible = false; });
  syncTagDom();
  const inject = () => {
    const host = panel ?? document.getElementById('show-panel');
    if (!host || host.querySelector('#env-lm')) return;
    const wrap = document.createElement('div');
    wrap.className = 'env-toggles';
    wrap.innerHTML = TOGGLES.map(([id, label, , title]) => `<label class="tog" title="${esc(title)}"><input type="checkbox" id="${id}" ${state[id] ? 'checked' : ''}/> ${esc(label)}</label>`).join('');
    const tod = host.querySelector('.tod');
    host.insertBefore(wrap, tod ?? null);
    for (const [id, , keys] of TOGGLES) {
      wrap.querySelector('#' + id).addEventListener('change', (e) => { state[id] = e.target.checked; keys.forEach((k) => { if (groups[k]) groups[k].visible = state[id]; }); syncTagDom(); });
    }
  };
  inject();
  const ph = panel ?? document.getElementById('show-panel');
  if (ph) new MutationObserver(() => inject()).observe(ph, { childList: true });

  // deep link: #lm=<landmark name fragment> → close-up of that landmark (e.g. #lm=pump)
  {
    const q = new URLSearchParams(location.hash.slice(1)).get('lm');
    const c = q && ((data.callouts ?? []).find((c) => c.name.toLowerCase().includes(q.toLowerCase()))
      ?? (data.signs ?? []).map((sg) => ({ name: sg.lines.join(' ') + ' ' + sg.km, x: sg.x, y: sg.y })).find((c) => c.name.toLowerCase().includes(q.toLowerCase())));
    if (c && controls) {
      let n = 0;
      updaters.push(() => {
        if (n++ !== 30) return; // after the page's own initial camera fit
        const T = V(c.x, c.y, 4);
        controls.target.copy(T);
        camera.position.copy(T).add(new THREE.Vector3(-70, 45, 70));
        controls.update?.();
      });
    }
  }

  // stats (perf budget)
  let calls = 0;
  root.traverse((o) => { if (o.isMesh) calls += Array.isArray(o.material) ? o.material.length : 1; });
  const stats = { drawCalls: calls + 1, trees: trees.length, landmarks: data.landmarks?.length ?? 0, callouts: tags.length, tracks: tracks.length, trains: trains.length, signs: data.signs?.length ?? 0 };
  console.info('[env]', JSON.stringify(stats));

  return {
    groups, stats,
    update(dt) { for (const f of updaters) f(dt); },
    setVisible(key, on) { if (groups[key]) groups[key].visible = on; syncTagDom(); },
    dispose() { scene.remove(root, sky); disposeList.forEach((d) => d.dispose?.()); },
  };
}

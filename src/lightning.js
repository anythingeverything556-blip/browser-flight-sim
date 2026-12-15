import * as THREE from 'three';
import { DEPTH_GLSL } from './depth.js';

// 3D lightning. Port of storm.rs Lightning (channel / branches / ground_flash / cloud_flash / stroke / segments)
// and precip.wgsl vs_bolt/fs_bolt (MIT, (c) 2026 Rolandjg). A flash is a tortuous channel (midpoint displacement) with forked branches;
// a stepped leader feels its way down, then one to five return strokes light the whole channel, flickering. Cloud flashes pulse along
// stretches of the cloud. Channels are drawn as additive line quads in the overlay pass, hidden by terrain/buildings via scene depth.
const MAX_SEGS = 3072, MAX_FLASHES = 8;
export const MAX_FLASH_LIGHTS = 4;
const PROFILE = [1.6, 1.45, 1.35, 1.25, 0.9, 0.42, 0.18, 0.1];

// Distance to the illuminated channel, not its original spawn point. Based on
// FableFlight common.wgsl seg_dist (MIT, Copyright 2026 Rolandjg).
export function flashSegmentDistance(p, a, b) {
  const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z;
  const qx = p.x - a.x, qy = p.y - a.y, qz = p.z - a.z;
  const k = Math.max(0, Math.min(1, (qx * x + qy * y + qz * z) / Math.max(x * x + y * y + z * z, 1e-3)));
  return Math.hypot(qx - x * k, qy - y * k, qz - z * k);
}

// Brightness of one stroke d seconds after it struck: the stroke itself, then the glow of the current still flowing.
// The frame it strikes in shows it at full strength.
export const strokeLight = (d, dt) => d < 0 ? 0 : Math.exp(-Math.max(d - dt, 0) / 0.035) + 0.22 * Math.exp(-Math.max(d - dt, 0) / 0.16);

export function makeRng(seed = 0x9e3779b9) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// A single stable, shadowless PBR light for the strongest visible channel.
// Its direction comes from the nearest point on that channel, not the camera.
export function lightAirframeFromFlash(light, point, channelsA, channelsB, count) {
  let best = 0;
  for (let i = 0; i < count; i++) {
    const a = channelsA[i], b = channelsB[i];
    const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z;
    const f = Math.max(0, Math.min(1, ((point.x-a.x)*x + (point.y-a.y)*y + (point.z-a.z)*z) / Math.max(x*x + y*y + z*z, 1e-3)));
    const dx = a.x + x*f - point.x, dy = a.y + y*f - point.y, dz = a.z + z*f - point.z;
    const d2 = dx*dx + dy*dy + dz*dz;
    const strength = Math.max(0, a.w) * (b.w ? 1 : 0.62) / (1 + d2 / 16e6);
    if (strength <= best) continue;
    best = strength;
    if (d2 < 1) light.position.set(0, 1, 0); else light.position.set(dx, dy, dz).normalize();
  }
  light.intensity = Math.min(2.5, best * 1.5);
}

export class Lightning {
  constructor(rng = makeRng(Math.random() * 4294967296)) {
    this.u = rng; this.flashes = []; this.pending = []; this.level = 0; this.segCount = 0;
    this.lastDist = Infinity; this.level_ = 0;
    // Bounded camera-relative lights; their vectors are reused every frame.
    this.lightA = Array.from({ length: MAX_FLASH_LIGHTS }, () => new THREE.Vector4());
    this.lightB = Array.from({ length: MAX_FLASH_LIGHTS }, () => new THREE.Vector4());
    this.lightCount = 0;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.bufA = new Float32Array(MAX_SEGS * 4); this.bufB = new Float32Array(MAX_SEGS * 4);
    g.setAttribute('iA', new THREE.InstancedBufferAttribute(this.bufA, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('iB', new THREE.InstancedBufferAttribute(this.bufB, 4).setUsage(THREE.DynamicDrawUsage));
    g.instanceCount = 0; this.geo = g;
    this.uniforms = {
      uRes: { value: new THREE.Vector2(1, 1) }, uDepthK: { value: new THREE.Vector2(1, 0) }, tDepth: { value: null }, uSoft: { value: 0 },
      uExt: { value: 4e-5 }, uBase: { value: 1500 }, uK: { value: 4.0 },
    };
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 10; this.mesh.visible = false;
  }
  attach(parent, soft) {
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
    parent.add(this.mesh); this.uniforms.uSoft.value = soft ? 1 : 0; this.mesh.material.depthTest = !soft;
  }
  range(a, b) { return a + (b - a) * this.u(); }
  unit() {
    for (;;) {
      const v = V(this.u() * 2 - 1, this.u() * 2 - 1, this.u() * 2 - 1), l = v.lengthSq();
      if (l > 1e-4 && l <= 1) return v.divideScalar(Math.sqrt(l));
    }
  }
  // A tortuous channel from a to b by midpoint displacement; coarse levels kink most, fine ones little.
  channel(a, b, levels, rough, w, level, t0, t1, fade, out) {
    let pts = [a.clone(), b.clone()];
    const axis = b.clone().sub(a).normalize();
    for (let l = 0; l < levels; l++) {
      const next = [], k = rough * PROFILE[Math.min(l, 7)];
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1], len = p.distanceTo(q);
        const off = this.unit(); off.addScaledVector(axis, -off.dot(axis) * 0.7);
        const m = this.range(0.3, 0.7);
        next.push(p, p.clone().lerp(q, m).addScaledVector(off, len * k));
      }
      next.push(pts[pts.length - 1]); pts = next;
    }
    const n = pts.length - 1;
    for (let i = 0; i < n; i++) {
      const f = fade ? 1 - 0.85 * Math.pow((i + 0.5) / n, 0.8) : 1;
      out.push({ a: pts[i], b: pts[i + 1], w, level, t: t0 + (t1 - t0) * (i / n), f });
    }
    return pts;
  }
  // Side branches forking down and out, shorter lower down; some fork again.
  branches(pts, ground, count, level, t0, t1, out) {
    const n = pts.length; if (n < 4) return;
    for (let c = 0; c < count; c++) {
      const k = Math.floor((Math.pow(this.u(), 1.3) * 0.8 + 0.02) * (n - 2)), p = pts[k];
      const dir = pts[Math.min(k + 1, n - 1)].clone().sub(p).normalize();
      const h = Math.max(p.y - ground, 50), len = h * this.range(0.25, 0.6) / (1 + level);
      const side = this.unit(); side.y = 0; side.normalize();
      const d = dir.multiplyScalar(0.6).addScaledVector(side, 0.8); d.y -= 0.35;
      if (level === 1 && this.u() < 0.3) d.y += 0.3;
      d.normalize();
      const tb = t0 + (t1 - t0) * (k / n);
      const bp = this.channel(p, p.clone().addScaledVector(d, len), level === 1 ? 5 : 4, 0.2, level === 1 ? 0.45 : 0.25, level, tb, Math.min(t1, tb + 0.5 * (t1 - tb)), true, out);
      if (level === 1 && this.u() < 0.35) this.branches(bp, ground, 1, 2, tb, t1, out);
    }
  }
  groundFlash(top, foot, power, positive) {
    const segs = [], h = top.distanceTo(foot), ground = foot.y;
    const pts = this.channel(top, foot, 7, 0.17, 1.0, 0, 0, 1, false, segs);
    this.branches(pts, ground, 2 + Math.floor(this.u() * 3.5), 1, 0, 1, segs);
    const side = this.unit(); side.y = 0; side.normalize();
    this.channel(top, top.clone().addScaledVector(side, h * (positive ? 1.3 : 0.35)).add(V(0, h * 0.08, 0)), positive ? 6 : 5, 0.22, 0.7, 1, 0, 0, true, segs);
    if (positive) return { kind: 'ground', age: 0, leader: this.range(0.05, 0.09), end: 1.2, strokes: [[0, 1], [0.14, 0.4], [0.38, 0.25]], spans: [[top, foot], [top, foot], [top, foot]], power, vis: 1, segs };
    const strokes = [[0, 1]], n = 1 + Math.floor(Math.pow(this.u(), 0.8) * 4);
    let t = 0; for (let i = 1; i < n; i++) { t += this.range(0.035, 0.12); strokes.push([t, this.range(0.35, 0.85)]); }
    return { kind: 'ground', age: 0, leader: this.range(0.05, 0.1), end: t + 0.5, strokes, spans: strokes.map(() => [top, foot]), power, vis: 1, segs };
  }
  // In the cloud: a few pulses each lighting another stretch of it, and a faint channel that shows only where the cloud is thin.
  cloudFlash(c, spread, power) {
    const n = 3 + Math.floor(this.u() * 6), strokes = [], spans = [];
    const flat = (v) => { v.y *= 0.25; return v.normalize(); };
    let t = 0;
    for (let k = 0; k < n; k++) {
      strokes.push([t, this.range(0.25, 1)]);
      const o = flat(this.unit()).multiplyScalar(spread * this.range(0, 0.6)), d = flat(this.unit()).multiplyScalar(spread * this.range(0.3, 0.9));
      spans.push([c.clone().add(o).sub(d), c.clone().add(o).add(d)]); t += this.range(0.04, 0.16);
    }
    const segs = [], pts = this.channel(spans[0][0], spans[0][1], 6, 0.2, 0.7, 0, 0, 0, false, segs);
    for (let i = 2 + Math.floor(this.u() * 4); i > 0; i--) {
      const p = pts[Math.floor(this.u() * (pts.length - 1))];
      this.channel(p, p.clone().add(flat(this.unit()).multiplyScalar(spread * this.range(0.2, 0.6))), 4, 0.22, 0.4, 1, 0, 0, true, segs);
    }
    return { kind: 'cloud', age: 0, leader: 0, end: t + 0.3, strokes, spans, power, vis: 1, segs };
  }
  // Ask for a strike dist metres away; it is placed on the next update, when the camera and cloud base are known.
  queue(dist, opts = {}) { this.pending.push({ dist, ...opts }); }
  // ctx: { cameraWorld (absolute rig position), base (cloud base, m), ground(x, z) -> m, visibility (m), inCloud 0..1 }
  spawn(q, cam, ctx) {
    if (this.flashes.length >= MAX_FLASHES) return;
    const fwd = q.yawOff !== undefined ? cam.yaw + q.yawOff : this.u() < 0.8 ? cam.yaw + this.range(-1.25, 1.25) : this.range(0, 6.2832);
    const dx = Math.sin(fwd), dz = -Math.cos(fwd), base = Number.isFinite(ctx.base) ? ctx.base : cam.pos.y + 1500;
    const inCloud = (ctx.inCloud || 0) > 0.35, dist = Math.max(60, q.dist);
    const x = cam.pos.x + dx * dist, z = cam.pos.z + dz * dist, power = this.range(0.6, 1.3);
    let f;
    if (!inCloud && this.u() < 0.7) {
      const g = ctx.ground ? ctx.ground(x, z) : cam.pos.y - (ctx.agl ?? 300);
      const hStart = this.range(700, 2200), lean = hStart * 0.15, side = this.u() < 0.5 ? -1 : 1;
      const top = V(x - dx * lean + dz * side * this.range(0, 0.3) * dist, Math.max(base, g + 600) + hStart, z - dz * lean - dx * side * this.range(0, 0.3) * dist);
      f = this.groundFlash(top, V(x, g, z), power * (this.u() < 0.1 ? 1.6 : 1), false);
    } else {
      f = this.cloudFlash(V(x, Math.max(base, cam.pos.y) + this.range(300, 2200), z), Math.min(4500, Math.max(900, dist * 0.8)), power * 0.8);
      f.vis = inCloud ? 1.6 : 1;
    }
    f.age = -f.leader; f.dist = dist; this.flashes.push(f);
  }
  // Rebasing must move shared segment endpoints and light spans exactly once.
  shiftOrigin(x, z) {
    const seen = new Set();
    for (const f of this.flashes) {
      for (const s of f.segs) { seen.add(s.a); seen.add(s.b); }
      for (const span of f.spans || []) { seen.add(span[0]); seen.add(span[1]); }
    }
    for (const p of seen) { p.x -= x; p.z -= z; }
  }
  // camera: THREE.Camera; ctx as spawn
  update(dt, camera, ctx = {}) {
    dt = Math.max(0, Math.min(dt, 0.25));
    const cam = this._cam || (this._cam = { pos: new THREE.Vector3(), yaw: 0 }), fw = this._fw || (this._fw = new THREE.Vector3());
    // Earthwing renders with the camera at (0,0,0); the rig tracks its real
    // georeferenced position separately. Standalone callers may use a normal camera.
    if (ctx.cameraWorld) cam.pos.copy(ctx.cameraWorld); else camera.getWorldPosition(cam.pos);
    camera.getWorldDirection(fw); cam.yaw = Math.atan2(fw.x, -fw.z);
    if (dt > 0) {
      for (const f of this.flashes) f.age += dt;
      this.flashes = this.flashes.filter((f) => f.age < f.end);
    }
    while (this.pending.length) this.spawn(this.pending.shift(), cam, ctx);
    let level = 0, n = 0, count = 0;
    for (const a of this.lightA) a.w = 0;
    const A = this.bufA, B = this.bufB, base = ctx.base ?? 1500;
    for (const f of this.flashes) {
      let main = 0, side = 0;
      f.strokes.forEach(([ts, amp], k) => {
        const s = amp * strokeLight(f.age - ts, dt); main += s; side += s * (k === 0 ? 1 : 0.08);
        const span = f.spans?.[k];
        if (!span || s < 0.002) return;
        const strength = s * f.power;
        const distance = flashSegmentDistance(cam.pos, span[0], span[1]);
        level = Math.max(level, 0.5 * Math.min(1.3, strength * (f.kind === 'ground' ? 1 : 0.7)) / (1 + (distance / 9000) ** 2));
        // Preserve the strongest contributions if multiple flashes overlap.
        let slot = count < MAX_FLASH_LIGHTS ? count++ : 0;
        if (count === MAX_FLASH_LIGHTS && this.lightA[slot].w) {
          for (let j = 1; j < MAX_FLASH_LIGHTS; j++) if (this.lightA[j].w < this.lightA[slot].w) slot = j;
          if (strength <= this.lightA[slot].w) return;
        }
        const a = span[0], b = span[1];
        this.lightA[slot].set(a.x - cam.pos.x, a.y - cam.pos.y, a.z - cam.pos.z, strength);
        this.lightB[slot].set(b.x - cam.pos.x, b.y - cam.pos.y, b.z - cam.pos.z, f.kind === 'ground' ? 1 : 0);
      });
      const lead = f.age < 0 && f.leader > 0 ? (f.age + f.leader) / f.leader : null;
      const kind = f.kind === 'ground' ? 1 : 0.3 * f.vis, pw = Math.min(f.power, 1.5);
      for (const s of f.segs) {
        let br;
        if (lead !== null) {
          if (s.t > lead) continue;
          // the stepped leader: a faint feeler that advances in jerks
          const step = 0.7 + 0.3 * Math.sin(s.t * 90 + f.leader * 300);
          br = 0.12 * (0.3 + 0.7 * Math.min(1, Math.max(0, (s.t - lead + 0.15) / 0.15))) * step;
        } else br = s.level === 0 ? main : side * (s.level === 1 ? 0.55 : 0.35);
        br *= pw * kind * s.f;
        if (br < 0.002 || n >= MAX_SEGS) continue;
        const sa = s.a, sb = s.b;
        A[n * 4] = sa.x - cam.pos.x; A[n * 4 + 1] = sa.y - cam.pos.y; A[n * 4 + 2] = sa.z - cam.pos.z; A[n * 4 + 3] = s.w;
        B[n * 4] = sb.x - cam.pos.x; B[n * 4 + 1] = sb.y - cam.pos.y; B[n * 4 + 2] = sb.z - cam.pos.z; B[n * 4 + 3] = br;
        n++;
      }
    }
    this.level = level; this.lightCount = count; this.segCount = n;
    this.uniforms.uBase.value = base - cam.pos.y;
    if (Number.isFinite(ctx.visibility)) this.uniforms.uExt.value = 1.0 / Math.max(500, ctx.visibility);
    this.geo.instanceCount = n; this.mesh.visible = n > 0;
    if (n > 0) { this.geo.attributes.iA.needsUpdate = true; this.geo.attributes.iB.needsUpdate = true; }
  }
}

const VERT = `
#include <common>
attribute vec4 iA; attribute vec4 iB;
uniform vec2 uRes; uniform float uBase;
varying vec2 vQ; varying vec4 vP; varying float vDist; varying float vW;
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec3 a = iA.xyz, b = iB.xyz;
  vec3 mid = 0.5 * (a + b);
  float dist = length(mid);
  float pxRad = uRes.y * 0.5 * projectionMatrix[1][1];
  float core = max(iA.w / (dist * pxRad), 2.2) * 0.5;
  float hw = core + 5.0 + 22.0 * clamp(iB.w, 0.0, 1.0);
  mat3 R = mat3(viewMatrix);
  vec3 va = R * a, vb = R * b;
  float wn = 0.5;
  if (-va.z < wn && -vb.z < wn) return;
  if (-va.z < wn) va = mix(va, vb, (wn + va.z) / (va.z - vb.z));
  if (-vb.z < wn) vb = mix(vb, va, (wn + vb.z) / (vb.z - va.z));
  vec4 ca = projectionMatrix * vec4(va, 1.0), cb = projectionMatrix * vec4(vb, 1.0);
  vec2 half_ = uRes * 0.5;
  vec2 sa = ca.xy / ca.w * half_, sb = cb.xy / cb.w * half_;
  vec2 dv = sb - sa; float len = length(dv);
  vec2 dir = len > 1e-3 ? dv / len : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);
  vec2 c = vec2(position.x * 2.0, position.y);
  vec4 clip = mix(ca, cb, c.y);
  clip.xy += (perp * (c.x * hw) + dir * ((c.y * 2.0 - 1.0) * hw)) / half_ * clip.w;
  gl_Position = clip;
  vQ = vec2(c.x * hw, c.y * len + (c.y * 2.0 - 1.0) * hw);
  // the part of the channel up in the cloud shows dimmed through it
  float inCloud = smoothstep(uBase, uBase + 700.0, mid.y);
  vP = vec4(core, hw, iB.w * mix(1.0, 0.3, inCloud), len);
  vDist = dist; vW = -mix(va.z, vb.z, 0.5);
}`;
const FRAG = `
#include <common>
uniform vec2 uRes; uniform float uSoft, uExt, uK; uniform highp sampler2D tDepth;
${DEPTH_GLSL}
varying vec2 vQ; varying vec4 vP; varying float vDist; varying float vW;
void main() {
  if (vQ.y > vP.w) discard;
  // distance from the segment, round at its start and cut square at its end, so the glow doesn't bead at every kink
  float x = vQ.y < 0.0 ? length(vQ) : abs(vQ.x);
  float core = clamp(vP.x + 0.6 - x, 0.0, 1.0);
  float fall = 1.0 - smoothstep(0.4, 1.0, x / vP.y);
  float halo = (exp(-x / 2.5) * 0.12 + exp(-x / 8.0) * 0.03) * fall;
  float seen = exp(-vDist * uExt);
  if (uSoft > 0.5) {
    float sceneW = depthW(texture2D(tDepth, gl_FragCoord.xy / uRes).r);
    seen *= smoothstep(-(vW * 0.02 + 40.0), 0.0, sceneW - vW);
  }
  float b = vP.z * seen;
  vec3 col = (vec3(0.92, 0.94, 1.0) * core + vec3(0.62, 0.66, 1.0) * halo) * b * uK;
  if (max(col.r, max(col.g, col.b)) < 0.002) discard;
  gl_FragColor = vec4(col, 1.0);
}`;

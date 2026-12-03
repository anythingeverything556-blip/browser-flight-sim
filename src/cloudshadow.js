import * as THREE from 'three';
import { CLOUD_BODY_GLSL, visualWeather } from './weather-visuals.js';
import { MIN_CLOUD_COVER, CLOUD_FADE_GLSL, ANCHOR_WRAP } from './cloudlayer.js';
import { EVO_SECONDS, setTexOffsets } from './vclouds.js';

// Shadows of the volumetric clouds on the ground, as a small map instead of per-pixel work in the terrain shader: a 160x160 texture
// covering 20 km around the aircraft is re-rendered about three times a second (the clouds drift slowly), each texel tracing the sun ray
// up through the cloud layer with the same density field the cloud renderer uses. The terrain then needs one 2D lookup per pixel.
const SIZE = 20000, N = 192, FADE = 0.48, REFRESH = 0.52;
const FRAG = `
precision highp float; precision highp sampler3D;
uniform sampler3D tShape; uniform vec3 uSun; uniform vec2 uOff, uRelC; uniform vec4 uT0, uT1; // uT*: cloudTexOffsets() of uOff (cloudlayer.js)
uniform float uSize, uCover, uBase, uTop, uGround, uEvo;
varying vec2 vUv;
${CLOUD_BODY_GLSL}
${CLOUD_FADE_GLSL}
float h21(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float vn2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
vec2 weatherMap(vec2 xz) {
  vec2 p = xz / 24000.0;
  float macro = 0.30 * vn2(xz / 105000.0 + 19.0) + 0.30 * vn2(p);
  float meso  = 0.24 * vn2(p * 2.6 + vec2(7.1, 2.3)) + 0.16 * vn2(p * 5.8 + vec2(3.3, 9.7));
  float ctype = clamp(0.55 * vn2(xz / 16000.0 + vec2(13.7, 5.1)) + 0.45 * vn2(xz / 6800.0 + vec2(2.9, 17.4)), 0.0, 1.0);
  return vec2(macro + meso, ctype);
}
float worleyFbm(vec4 c) { return dot(c.gba, vec3(0.625, 0.25, 0.125)); }
float perlinWorley(vec4 c) { float w = worleyFbm(c); float lo = (1.0 - w) * 0.62; return clamp((c.r - lo) / max(0.38, 1.0 - lo), 0.0, 1.0); }
float dens(vec2 xz, float h, vec2 gx, vec2 gy) {
  float hn = (h - uBase) / (uTop - uBase); if (hn <= 0.0 || hn >= 1.0) return 0.0;
  vec2 wx = weatherMap(xz + uOff);
  float closed = smoothstep(0.82, 1.0, uCover);
  float clearLo = mix(0.37, 0.32, smoothstep(0.84, 1.0, uCover));
  float clearWeight = mix(smoothstep(clearLo, clearLo + 0.10, wx.x), 1.0, closed);
  if (clearWeight <= 0.001) return 0.0;
  float maxH = mix(mix(0.62, 1.0, smoothstep(0.15, 0.80, wx.y)), 0.96, closed);
  float hGrad = smoothstep(0.0, 0.095, hn) * (1.0 - smoothstep(maxH * 0.68, maxH, hn));
  if (hGrad <= 0.001) return 0.0;
  float wvc = smoothstep(0.28, 0.78, wx.x); wvc = wvc * wvc * (3.0 - 2.0 * wvc);
  float cov = mix(clamp(uCover * (0.30 + 1.55 * wvc), 0.0, 1.0), 1.0, closed);
  vec3 wp = vec3(xz.x + wx.x * 4600.0, h, xz.y + wx.x * 3400.0);
  vec3 wr = vec3(0.8 * wp.x - 0.6 * wp.z, wp.y, 0.6 * wp.x + 0.8 * wp.z);
  float s = perlinWorley(textureLod(tShape, wp * vec3(1.0 / 3600.0, 1.0 / 2800.0, 1.0 / 3600.0) + vec3(uT0.x, -uEvo * 0.55, uT0.y), 0.0)) * 0.68
          + perlinWorley(textureLod(tShape, wr * vec3(1.0 / 8400.0, 1.0 / 4800.0, 1.0 / 8400.0) + vec3(0.37 + uT0.z, 0.37 - uEvo * 0.35, 0.37 + uT0.w), 0.0)) * 0.32;
  float baseShape = mix(s, 0.38 + 0.62 * s, closed) * hGrad;
  float thresh = mix(1.0 - cov, 0.0, closed);
  float d = clamp((baseShape - thresh * 0.52) / max(0.18, 1.0 - thresh * 0.52), 0.0, 1.0);
  return smoothstep(0.0, 0.72, d) * clearWeight;
}
void main() {
  vec2 g = (vUv - 0.5) * uSize + uRelC;
  vec2 gx = dFdx(g), gy = dFdy(g);
  float stepOff = (uSize / ${N}.0) * 0.28;
  float dm = 0.0;
  for (int i = 0; i < 4; i++) {
    float h = mix(uBase, uTop, 0.12 + 0.25 * float(i));
    if (h <= uGround) continue;
    float t = min((h - uGround) / max(uSun.y, 0.16), 14000.0);
    vec2 base = g + uSun.xz * t;
    float d0 = dens(base + vec2(-stepOff, -stepOff), h, gx, gy);
    float d1 = dens(base + vec2( stepOff, -stepOff), h, gx, gy);
    float d2 = dens(base + vec2(-stepOff,  stepOff), h, gx, gy);
    float d3 = dens(base + vec2( stepOff,  stepOff), h, gx, gy);
    dm = max(dm, 0.25 * (d0 + d1 + d2 + d3));
  }
  float sh = 1.0 - 0.82 * cloudFade(uCover) * smoothstep(0.04, 0.42, dm) * smoothstep(0.04, 0.2, uSun.y);
  gl_FragColor = vec4(sh, sh, sh, 1.0);
}`;

export class CloudShadow {
  constructor() {
    this.rt = new THREE.WebGLRenderTarget(N, N, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
    this.mat = new THREE.ShaderMaterial({
      uniforms: { tShape: { value: null }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uOff: { value: new THREE.Vector2() }, uT0: { value: new THREE.Vector4() }, uT1: { value: new THREE.Vector4() }, uRelC: { value: new THREE.Vector2() }, uSize: { value: SIZE }, uEvo: { value: 0 }, uCover: { value: 0 }, uBase: { value: 3000 }, uTop: { value: 5000 }, uGround: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: FRAG, depthTest: false, depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat); this.quad.frustumCulled = false;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.center = new THREE.Vector2(1e12, 1e12); this.at = -1e9; this.windAt = new THREE.Vector2(); this.driftAt = new THREE.Vector2(); this.sun = new THREE.Vector3();
    this.map = new THREE.Vector4(0, 0, 1 / SIZE, 0); // camera offset from the map centre (xz), 1/size, on
    // The map is re-rendered a few times a second. Switching to the new one in a single frame made the ground shading step at that rate (it reads
    // as flicker on a fast monitor), so the previous map stays and the two are cross-faded over FADE seconds.
    this.rtOld = this.rt.clone(); this.map2 = new THREE.Vector4(0, 0, 1 / SIZE, 0); this.mix = 1;
    this.old = { center: new THREE.Vector2(), wind: new THREE.Vector2(), at: 0, drift: new THREE.Vector2(), valid: false }; this.fadeAt = -1e9; this.g = null;
    this.strength = 0; this.last = null; this.hasMap = false;
  }

  setAnchor(a, evo0 = 0) {
    if (this.anchor?.x === a.x && this.anchor.y === a.y && this.evo0 === evo0) return;
    const prev = this.anchor, prevEvo = this.evo0;
    this.anchor = { x: a.x, y: a.y }; this.evo0 = evo0;
    // Routine world rebase keeps the same cloud field: shift map centres instead
    // of zeroing strength and making all cloud shadows vanish and reappear.
    if (prev && prevEvo === evo0 && this.hasMap) {
      let dx = a.x - prev.x, dz = a.y - prev.y;
      if (dx > ANCHOR_WRAP * 0.5) dx -= ANCHOR_WRAP; else if (dx < -ANCHOR_WRAP * 0.5) dx += ANCHOR_WRAP;
      if (dz > ANCHOR_WRAP * 0.5) dz -= ANCHOR_WRAP; else if (dz < -ANCHOR_WRAP * 0.5) dz += ANCHOR_WRAP;
      if (Math.hypot(dx, dz) < SIZE * 0.75) {
        this.center.x -= dx; this.center.y -= dz;
        if (this.old.valid) { this.old.center.x -= dx; this.old.center.y -= dz; }
        return;
      }
    }
    this.map.w = this.map2.w = 0; this.old.valid = false; this.strength = 0; this.last = null; this.hasMap = false; this.g = null;
  }
  // cam: absolute world xz of the camera; wind: m/s drift of the cloud field; now: seconds
  update(renderer, { shape, cover, base, top, wind, drift, now, cam, groundY, sunDir, weather: optionsWeather }, weather = optionsWeather) {
    cover = visualWeather(weather, cover, 0, this._weather || (this._weather = {})).cover;
    const active = !!shape && cover > MIN_CLOUD_COVER && sunDir.y >= 0.04;
    const elapsed = Math.min(0.1, Math.max(0, now - (this.last ?? now)));
    const step = elapsed / FADE;
    this.last = now;
    this.strength = active ? Math.min(1, this.strength + step) : Math.max(0, this.strength - step);
    if (!active && !this.strength) { this.map.w = this.map2.w = 0; this.old.valid = false; this.hasMap = false; this.g = null; return; }
    const texel = SIZE / N, cx = Math.round(cam.x / texel) * texel, cz = Math.round(cam.z / texel) * texel;
    const first = !this.hasMap || Math.hypot(cx - this.center.x, cz - this.center.y) >= SIZE * 0.85;
    // A coarse-to-fine DEM update must not displace the entire projected shadow
    // in one frame. Smooth in elapsed time before snapshotting either map.
    if (first || this.g === null) this.g = groundY;
    else this.g += THREE.MathUtils.clamp(groundY - this.g, -35, 35) * -Math.expm1(-elapsed / 4.5);
    // Never recycle the old target while its fade is still visible. In
    // particular a fast clock or recenter cannot force a swap every frame.
    const fadeDone = !this.old.valid || now - this.fadeAt >= FADE;
    if (active && (first || (fadeDone && now - this.at >= REFRESH))) {
      if (!first) { // keep the map that is showing now as the one to fade out of
        [this.rt, this.rtOld] = [this.rtOld, this.rt];
        this.old.center.copy(this.center); this.old.wind.copy(this.windAt); this.old.drift.copy(this.driftAt); this.old.at = this.at; this.old.valid = true; this.fadeAt = now;
      } else this.old.valid = false;
      // a smoothed ground height: the shadow's offset depends on it, and a step in it would shift the whole pattern
      groundY = this.g;
      if (first) this.strength = Math.min(this.strength, step);
      const u = this.mat.uniforms; u.tShape.value = shape; u.uSun.value.copy(sunDir); u.uCover.value = cover; u.uEvo.value = now / EVO_SECONDS + (this.evo0 || 0); u.uBase.value = base; u.uTop.value = top; u.uGround.value = groundY;
      // the clouds are drawn at (position relative to the camera) + (camera - wind * time): the same arithmetic here
      const A = this.anchor || { x: 0, y: 0 };
      u.uOff.value.set(cam.x - (drift?.x ?? wind.x * now) + A.x, cam.z - (drift?.y ?? wind.y * now) + A.y); setTexOffsets(u, u.uOff.value.x, u.uOff.value.y); u.uRelC.value.set(cx - cam.x, cz - cam.z);
      const prev = renderer.getRenderTarget(), ac = renderer.autoClear; renderer.autoClear = true; renderer.setRenderTarget(this.rt); renderer.render(this.quad, this.cam); renderer.setRenderTarget(prev); renderer.autoClear = ac;
      this.hasMap = true; this.center.set(cx, cz); this.at = now; this.windAt.copy(wind); if (drift) this.driftAt.copy(drift); this.sun.copy(sunDir);
    }
    // between renders the map is read where the drifting clouds have got to
    const dt = now - this.at;
    this.map.set(cam.x - this.center.x - (drift ? drift.x - this.driftAt.x : this.windAt.x * dt),
      cam.z - this.center.y - (drift ? drift.y - this.driftAt.y : this.windAt.y * dt), 1 / SIZE, Math.max(Number.EPSILON, this.strength * this.strength * (3 - 2 * this.strength)));
    const k = Math.min(1, Math.max(0, (now - this.fadeAt) / FADE)); this.mix = k * k * (3 - 2 * k);
    if (this.old.valid && k < 1) {
      const d2 = now - this.old.at;
      this.map2.set(cam.x - this.old.center.x - (drift ? drift.x - this.old.drift.x : this.old.wind.x * d2),
        cam.z - this.old.center.y - (drift ? drift.y - this.old.drift.y : this.old.wind.y * d2), 1 / SIZE, 1);
    }
    else { this.map2.w = 0; this.mix = 1; }
  }
}

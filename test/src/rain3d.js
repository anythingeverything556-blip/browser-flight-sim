import * as THREE from 'three';
import { DEPTH_GLSL } from './depth.js';
import { visualWeather, rainExposure } from './weather-visuals.js';

// Rain as real 3D streaks. Port of precip.wgsl vs_rain/fs_rain + storm.rs RainField (MIT, (c) 2026 Rolandjg).
// Drops live in four nested camera-centred boxes (8, 20, 50, 200 m; each fills a sphere half its size, so the nearer the denser),
// fall at terminal velocity relative to the moving camera, and are drawn as quads blurred along their motion over a 9 ms shutter.
// Near drops are wide and defocused, far ones thin and faint. The streak geometry is built on the GPU from one seed per drop.
export const RAIN_WRAP = 200; // every box size divides this
const BOXES = [8, 20, 50, 200], SHARE = [0.0625, 0.1875, 0.375, 0.375]; // RAIN_N0..: 8192, 24576, 49152, 49152 of 131072
const FALL = 7.5; // typical drop terminal speed, m/s

const VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 iSeed;
uniform vec3 uOff, uVel; uniform vec2 uRes;
uniform float uNearCut, uInten, uFar, uShutter, uAperture, uGain, uBlurExp, uCap, uBoxes[4];
varying float vA; varying float vW; varying vec2 vQ; varying vec3 vP;
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  int tier = int(iSeed.w);
  float thin = fract(iSeed.w);
  // The heavier the rain, the more drops (and the bigger): the count grows faster than the intensity.
  if (thin > sqrt(uInten)) return;
  float B = uBoxes[tier];
  float vary = fract(iSeed.x * 91.7 + iSeed.z * 13.1);
  vec3 P = (fract(iSeed.xyz + uOff / B) - 0.5) * B;
  float dist = length(P);
  float fade = smoothstep(uNearCut, uNearCut * 1.6 + 1.0, dist) * (1.0 - smoothstep(0.3 * B, 0.5 * B, dist)) * (0.15 + 0.85 * fract(iSeed.y * 37.3 + iSeed.x * 5.7)) * exp(-dist / (uFar * 2.0));
  if (fade <= 0.0) return;
  float pxRad = uRes.y * 0.5 * projectionMatrix[1][1];
  float D = mix(0.0007, 0.004, vary * vary) * (0.6 + 0.6 * uInten);
  // a drop's width on screen: the drop itself, out of focus close up, and never sharper than a pixel or so
  float core = D * pxRad / dist, coc = uAperture * pxRad / dist;
  float w = sqrt(core * core + coc * coc + 1.69);
  float hw = w * 0.75 + 0.5;
  vec3 v = uVel;
  float ls = length(v) * uShutter;
  mat3 R = mat3(viewMatrix);
  vec3 va = R * (P - v * (uShutter * 0.5)), vb = R * (P + v * (uShutter * 0.5));
  float wn = 0.25;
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
  #include <logdepthbuf_vertex>
  // how much of the background it hides: mostly clear water, hardly anything once blurred along a long streak
  float blur = pow(0.03 / (ls + 0.03), uBlurExp);
  vA = clamp(1.6 * sqrt(min(core / w * 1.6, 1.0)) * blur, 0.0, uCap) * fade * mix(0.45, 1.0, uInten) * uGain;
  vQ = vec2(c.x * hw / (w * 0.5), c.y * len + (c.y * 2.0 - 1.0) * hw);
  vP = vec3(len, max(w * 0.5, 1.0), 0.0);
  vW = -0.5 * (va.z + vb.z);
}`;
const FRAG = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uTint; uniform float uSoft; uniform vec2 uRes; uniform highp sampler2D tDepth;
${DEPTH_GLSL}
varying float vA; varying float vW; varying vec2 vQ; varying vec3 vP;
void main() {
  #include <logdepthbuf_fragment>
  float across = exp(-1.4 * vQ.x * vQ.x);
  float along = clamp(min(vQ.y, vP.x - vQ.y) / vP.y + 0.5, 0.0, 1.0);
  float a = min(1.0, vA * across * along);
  if (a < 0.003) discard;
  if (uSoft > 0.5) {
    float sceneW = depthW(texture2D(tDepth, gl_FragCoord.xy / uRes).r);
    a *= clamp((sceneW - vW) / 0.4, 0.0, 1.0);
    if (a < 0.003) discard;
  }
  gl_FragColor = vec4(uTint * a, a);
}`;

// The rain too far off or too fine to draw drop by drop: a grey veil over everything, the more the further, that takes the contrast out
// of the view. Needs scene depth, so it only runs in the post overlay.
const VEIL_VERT = `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const VEIL_FRAG = `
precision highp float;
uniform vec3 uTint; uniform float uInten, uVeil, uDv; uniform vec2 uRes; uniform highp sampler2D tDepth;
${DEPTH_GLSL}
varying vec2 vUv;
void main() {
  float z = texture2D(tDepth, vUv).r;
  float d = depthSky(z) ? 1e6 : depthW(z);
  float a = uVeil * pow(uInten, 0.8) * (1.0 - exp(-d / uDv));
  gl_FragColor = vec4(uTint * a, a);
}`;

export class RainField {
  constructor(count = 131072) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const seed = new Float32Array(count * 4);
    let random = 20240607;
    const rnd = () => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random / 4294967296; };
    for (let i = 0; i < count; i++) {
      seed[i * 4] = rnd(); seed[i * 4 + 1] = rnd(); seed[i * 4 + 2] = rnd();
      const r = rnd(); let t = 0, acc = SHARE[0];
      while (t < 3 && r > acc) acc += SHARE[++t];
      seed[i * 4 + 3] = t + Math.min(0.999, rnd());
    }
    g.setAttribute('iSeed', new THREE.InstancedBufferAttribute(seed, 4));
    this.count = count; this.budget = 1; g.instanceCount = count;
    this.box = RAIN_WRAP; this.off = new THREE.Vector3(); this.rel = new THREE.Vector3(0, -FALL, 0);
    this.uniforms = {
      uOff: { value: this.off }, uVel: { value: new THREE.Vector3(0, -FALL, 0) }, uRes: { value: new THREE.Vector2(1, 1) },
      uNearCut: { value: 1.2 }, uInten: { value: 0 }, uFar: { value: 45 }, uShutter: { value: 0.009 }, uAperture: { value: 0.014 }, uGain: { value: 2.5 }, uBlurExp: { value: 0.3 }, uCap: { value: 0.8 },
      uBoxes: { value: BOXES.slice() }, uTint: { value: new THREE.Color(0.8, 0.86, 0.94) },
      uSoft: { value: 0 }, uDepthK: { value: new THREE.Vector2(1, 0) }, tDepth: { value: null },
    };
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 9; this.mesh.visible = false;
    const vg = new THREE.BufferGeometry(); vg.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.veilU = { uTint: this.uniforms.uTint, uInten: this.uniforms.uInten, uVeil: { value: 0.35 }, uDv: { value: 3000 }, uRes: this.uniforms.uRes, uDepthK: this.uniforms.uDepthK, tDepth: this.uniforms.tDepth };
    this.veil = new THREE.Mesh(vg, new THREE.ShaderMaterial({ uniforms: this.veilU, vertexShader: VEIL_VERT, fragmentShader: VEIL_FRAG, transparent: true, depthWrite: false, depthTest: false,
      toneMapped: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor }));
    this.veil.frustumCulled = false; this.veil.renderOrder = 8; this.veil.visible = false;
  }
  // soft: drawn by the post pass after the clouds, depth-tested against the scene inside the shader
  attach(parent, soft) {
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
    if (this.veil.parent) this.veil.parent.remove(this.veil);
    parent.add(this.mesh); this.uniforms.uSoft.value = soft ? 1 : 0;
    if (soft) parent.add(this.veil);
  }
  // share of the drop instances drawn (graphics preset); the tiers are shuffled so every box thins evenly
  setBudget(f) { this.budget = Math.min(1, Math.max(0.05, f)); this.mesh.geometry.instanceCount = Math.max(1, Math.floor(this.count * this.budget)); }
  // camVel / wind: m/s world vectors { x, y, z }; intensity 0..1; daylight 0..1
  update(dt, camVel, wind, intensity, cockpit, daylight, weather) {
    const wx = visualWeather(weather, 0, intensity, this._weather || (this._weather = {}));
    const target = wx.precip * rainExposure(weather);
    // Fade population as well as alpha. A roof or weather change must not blink all streaks at once.
    const delta = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.25)) : 0;
    // UI weather continues to settle while paused, but the drop positions do not move.
    const transition = Number.isFinite(weather?.transitionDt) ? Math.max(0, Math.min(weather.transitionDt, 0.25)) : delta;
    this._intensity = this._intensity === undefined ? target : this._intensity + (target - this._intensity) * (1 - Math.exp(-transition / 0.22));
    intensity = this._intensity;
    const on = intensity > 0.001;
    this.uniforms.uInten.value = intensity;
    this.mesh.visible = on; this.veil.visible = on && this.uniforms.uSoft.value > 0.5;
    if (!on) return;
    const u = this.uniforms, v = u.uVel.value, rel = this.rel;
    // The rain's velocity relative to the camera, smoothed a little (the chase camera's spring jitters frame to frame).
    const k = delta > 0 ? Math.min(1, delta * 20) : 0;
    rel.x += (wind.x - camVel.x - rel.x) * k; rel.y += (wind.y - FALL - camVel.y - rel.y) * k; rel.z += (wind.z - camVel.z - rel.z) * k;
    if (!this._primed) { this._primed = true; rel.set(wind.x - camVel.x, wind.y - FALL - camVel.y, wind.z - camVel.z); }
    v.copy(rel);
    this.off.addScaledVector(v, delta);
    const b = this.box;
    this.off.set(((this.off.x % b) + b) % b, ((this.off.y % b) + b) % b, ((this.off.z % b) + b) % b);
    u.uInten.value = Math.min(1, intensity);
    this.veilU.uDv.value = 3000 - 2300 * Math.min(1, intensity);
    u.uNearCut.value = cockpit ? 2.2 : 1.2;
    u.uFar.value = Math.max(12, Math.min(45, wx.visibility * 0.025));
    // Ambient light the drops send back; a glint towards the sun; a little of a lightning flash.
    const l = 0.055 + 0.945 * Math.min(1, Math.max(0, Number.isFinite(daylight) ? daylight : 0));
    const fl = Math.min(1, Math.max(0, weather?.flash || 0)) * 0.08;
    u.uTint.value.setRGB((0.62 * l + fl) * 1.0, (0.69 * l + fl) * 1.0, (0.77 * l + fl * 1.05) * 1.0);
  }
}

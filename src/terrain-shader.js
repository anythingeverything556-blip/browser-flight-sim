import * as THREE from 'three';
import { R_EARTH } from './geo.js';
import { ATMOS_UNIFORMS, ATM_FRAG } from './atmos.js';
import { SHADOW_UNIFORMS, sd } from './shadows.js';
import { OCC_UNIFORMS, OCC_DECL, OCC_TEST } from './occlusion.js';
import { waterNormalTexture } from './water/normal-texture.js';

const TERRAIN_UNIFORMS = {
    uSun: { value: new THREE.Vector3(0, 1, 0) },
    uRelief: { value: 0.75 },
    uTime: { value: 0 },
    uWaterOff: { value: new THREE.Vector2() },
    // longitude/latitude (radians), local metre -> lon/lat scale. Unlike the
    // 16 km wave phase this is stable across Geo origin changes and tile LOD.
    uOceanGeo: { value: new THREE.Vector4(0, 0, 1 / R_EARTH, -1 / R_EARTH) },
    uSea: { value: 1 },
    uDetail: { value: 1 },
    uSurface: { value: 1 }, // low-altitude procedural material; zero on Low
    uLand: { value: new THREE.Vector4(0, 0, 0, 0) }, // aircraft landing light: position relative to the camera (xyz) and strength (w)
    uLandDir: { value: new THREE.Vector3(1, 0, 0) },
    // F27-only twin landing beams and steerable taxi beam. Vector4 defaults W to
    // 1, which would light every other aircraft from the camera's origin.
    uF27Beam: {value: Array.from({length:3}, () => new THREE.Vector4(0,0,0,0))},
    uF27Aim: {value: Array.from({length:3}, () => new THREE.Vector4(1,0,0,0.94))},
    uF27Contact: {value: new THREE.Vector4(0,0,0,0)},
    uF27Runway: {value: new THREE.Vector4(0,0,0,0)}, // camera-relative xz, half-length and half-width (m)
    uF27PatchArea: {value: new THREE.Vector4(0,0,0,0)}, // start/end feather widths for collision-aligned terrain inset
    uF27RunwayStyle: {value: new THREE.Vector4(1,0,0,0)}, // runway axis, blend, paved
    uF27Forward: {value: new THREE.Vector2(1,0)},
    uF27Tires: {value: Array.from({length:3}, () => new THREE.Vector4(0,0,0,0))},
    uBlastA: { value: new THREE.Vector4(0, 0, 0, 0) }, // jet blast: exhaust point relative to the camera (xyz) and strength (w)
    uBlastB: { value: new THREE.Vector4(1, 0, 100, 1e4) }, // unit direction aft in xz, blast length (m), camera height above ground (m)
    uCsTex: { value: null }, uCsMap: { value: new THREE.Vector4(0, 0, 1 / 20000, 0) }, // cloud shadow map (cloudshadow.js)
    uCsTex2: { value: null }, uCsMap2: { value: new THREE.Vector4(0, 0, 1 / 20000, 0) }, uCsMix: { value: 1 }, // the previous map, cross-faded out
    uWet: { value: 0 }, // ground wetness 0..1: darker surface, wet sheen, puddles
    uRip: { value: 0 }, // rain falling on the ground now 0..1: ripples in the puddles
    // water reflections (ssrTrace): previous frame's colour + distance, its view-projection and the camera's move since
    uSsrTex: { value: null }, uSsrOn: { value: 0 }, uSsrSteps: { value: 16 },
    uSsrVP: { value: new THREE.Matrix4() }, uSsrDelta: { value: new THREE.Vector3() },
  },
  // Fixed seeded, non-harmonic wave spectrum: each band has several crossing
  // directions and an independent phase, rather than thirteen aligned sine stripes.
  // Long gravity waves have small slopes: giving a 500 m swell capillary-wave
  // steepness made giant mirrored ribbons visible from cruising altitude.
  Qs = Array.from({ length: 28 }, (_, i) => {
    const band = Math.floor(i / 4), a = i * 2.3999632297 + 0.32;
    const k = 31 * 2 ** (band * 0.83) * (0.81 + 0.055 * (i % 4));
    return [Math.round(Math.cos(a) * k), Math.round(Math.sin(a) * k), 0.004 + band * 0.0025];
  }),
  Xp = 16384,
  Ob = (s) => `vec2(${s[0]}.0, ${s[1]}.0)`,
  Bb = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv; varying vec3 vN; varying vec3 vRel;
void main() {
  vUv = uv; vN = normal;
  vec4 wpos = modelMatrix * vec4(position, 1.0);
  wpos.y -= dot(wpos.xz, wpos.xz) * ${(0.5 / R_EARTH).toExponential(8)};
  vRel = wpos.xyz;
  gl_Position = projectionMatrix * (viewMatrix * wpos);
  #include <logdepthbuf_vertex>
}`,
  kb = `
#include <common>
#include <logdepthbuf_pars_fragment>
${ATM_FRAG}
${sd}
${OCC_DECL}
uniform sampler2D uMap, uMapPrev, uMask, uWaterNormal; uniform float uPhotoMix;
uniform vec4 uOceanGeo;
uniform vec3 uTint, uSun; uniform vec4 uTile; uniform float uWater, uRelief, uTime, uSea, uDetail, uSurface, uWet, uRip; uniform vec2 uWaterOff; uniform vec4 uLand; uniform vec3 uLandDir; uniform vec4 uBlastA, uBlastB, uCsMap, uCsMap2; uniform sampler2D uCsTex, uCsTex2; uniform float uCsMix; uniform float uFade, uFadeDir;
varying vec2 vUv; varying vec3 vN; varying vec3 vRel;
uniform vec4 uF27Beam[3], uF27Aim[3], uF27Contact, uF27Tires[3]; uniform vec2 uF27Forward; uniform vec4 uF27Runway, uF27RunwayStyle, uF27PatchArea;
// Screen-space reflections on water from the previous frame (post.js ssrRT: rgb + view distance).
// No second scene render; rays that leave the screen or find nothing keep the sky reflection.
uniform sampler2D uSsrTex; uniform float uSsrOn, uSsrSteps; uniform mat4 uSsrVP; uniform vec3 uSsrDelta;
vec2 ssrUv(vec4 c) { return c.xy / c.w * 0.5 + 0.5; }
// Distances are fetched unfiltered: bilinear filtering averaged the aircraft or a shoreline with the water behind it
// into a depth that exists nowhere, and every such texel was a false hit (dark specks and blotches on the water).
float ssrDist(vec2 uv) { vec2 sz = vec2(textureSize(uSsrTex, 0)); return texelFetch(uSsrTex, ivec2(clamp(uv * sz, vec2(0.0), sz - 1.0)), 0).a; }
// Is the ray point X (view depth cw, previous camera at the origin) behind a stored surface (view depth ws) that can
// reflect? Not sky or the own aircraft (stored as 6e4), and not the reflecting surface itself: that surface point lies
// on the same camera ray at ws / cw of X, and at the water's own height (baseY) it is the water. Grazing rays
// "hit" the water a texel further on (half-res depth steps), mirrored last frame's water and fed back frame to frame.
bool ssrBehind(vec3 X, float cw, float ws, float baseY) {
  return cw > ws && ws < 5.9e4 && X.y * (ws / cw) - baseY > 0.6 + ws * 0.002;
}
// jit: screen-space offset of the final lookup (wave distortion of a ray traced along the smoothed normal)
vec4 ssrTrace(vec3 P, vec3 R, float dist, vec2 jit) {
  // rays that come back toward the camera have nothing on screen to hit; fade them out instead of grabbing whatever is there
  float facing = smoothstep(-0.35, 0.1, dot(R, P / max(dist, 1e-3)));
  if (facing <= 0.0) return vec4(0.0);
  vec3 O = P + uSsrDelta; // into the previous frame's camera-relative space
  float t = max(2.0, dist * 0.012), lastT = 0.0;
  bool front = true; // the march starts on a visible surface
  for (int i = 0; i < 24; i++) {
    if (float(i) >= uSsrSteps) break;
    vec3 X = O + R * t;
    vec4 c = uSsrVP * vec4(X, 1.0);
    if (c.w <= 0.5) break;
    vec2 uv = ssrUv(c);
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) break;
    bool behind = ssrBehind(X, c.w, ssrDist(uv), O.y);
    // Only a crossing from in front of the picture to behind it is a candidate. The old test accepted any sample
    // behind the picture within a step-sized slab, so a long step that passed behind a near object (shore, trees,
    // the jet) "hit" it and pasted it into the water far from where it could reflect.
    if (behind && front) {
      float a = lastT, b = t;
      for (int k = 0; k < 5; k++) {
        float m = 0.5 * (a + b); vec3 Xm = O + R * m; vec4 cm = uSsrVP * vec4(Xm, 1.0);
        if (ssrBehind(Xm, cm.w, ssrDist(ssrUv(cm)), O.y)) b = m; else a = m;
      }
      vec4 ca = uSsrVP * vec4(O + R * a, 1.0), cb = uSsrVP * vec4(O + R * b, 1.0);
      vec2 huv = ssrUv(cb);
      float thick = cb.w - ssrDist(huv), slab = max(1.5, abs(cb.w - ca.w) * 2.0 + cb.w * 0.006);
      // a real surface is met within the refined interval; a ray that slipped behind an occluder is metres to kilometres past it
      if (thick < slab) {
        huv = clamp(huv + jit, vec2(0.0), vec2(1.0));
        vec2 e = smoothstep(vec2(0.0), vec2(0.07), huv) * smoothstep(vec2(0.0), vec2(0.07), 1.0 - huv);
        float conf = 1.0 - smoothstep(0.5, 1.0, thick / slab);
        vec3 col = pow(max(textureLod(uSsrTex, huv, 0.0).rgb, vec3(0.0)), vec3(2.2)); // stored sRGB-encoded
        return vec4(col, e.x * e.y * conf * facing);
      }
    }
    front = !behind;
    lastT = t; t *= 1.55;
  }
  return vec4(0.0);
}

float h21(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float vnoise(vec2 p, float per) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  vec2 a = mod(i, per), b = mod(i + 1.0, per);
  return mix(mix(h21(a), h21(vec2(b.x, a.y)), f.x), mix(h21(vec2(a.x, b.y)), h21(b), f.x), f.y);
}
const vec2 WV[${Qs.length}] = vec2[${Qs.length}](${Qs.map(Ob).join(', ')});
const float WS[${Qs.length}] = float[${Qs.length}](${Qs.map((s) => s[2].toFixed(3)).join(', ')});

// CC0 Water 001 by 3dtextures.me, bundled locally; see water/LICENSE.md.
// World metres, never tile UVs: floating-origin shifts and terrain LOD do not
// restart the waves. Integer lattice / power-of-two texture scales match Xp.
vec3 seaNormal(vec2 P, vec2 dx, vec2 dy, float fp, float dist, out float lost) {
  vec2 slope = vec2(0.0); lost = 0.0;
  float sea = clamp(uSea, 0.0, 2.0) * (1.0 + 0.45 * uAtmWeather.y);
  // Resolved slopes are a close-view effect. At flight altitudes integrate the
  // slope distribution instead of magnifying a handful of coherent sine waves.
  // Both transitions are continuous, based on surface footprint and slant range.
  float resolved = (1.0 - smoothstep(0.8, 12.0, fp)) * (1.0 - smoothstep(200.0, 1800.0, dist));
  if (resolved <= 0.0 && (fp >= 6.0 || dist >= 1400.0)) {
    // Exact same integrated variance as the loop, with no trig/normal-map reads.
    lost = ${(Qs.reduce((sum, wave) => sum + Number(wave[2].toFixed(3)) ** 2 * 0.5, 0) + 0.0085).toFixed(8)} * sea * sea;
    return vec3(0.0, 1.0, 0.0);
  }
  for (int i = 0; i < ${Qs.length}; i++) {
    vec2 k = WV[i] * ${((2 * Math.PI) / Xp).toExponential(6)};
    float kl = length(k), lam = 6.2831853 / kl;
    float w = (1.0 - smoothstep(0.08, 0.38, fp / lam)) * resolved, amp = WS[i] * sea;
    lost += (1.0 - w * w) * amp * amp * 0.5;
    if (w > 0.0) {
      float phase = float(i) * 2.39996323;
      slope += w * amp * cos(dot(k, P) - sqrt(9.81 * kl) * uTime + phase) * (k / kl);
    }
  }
  // Two crossing advected normal bands break up the analytic swell. Explicit
  // gradients retain hardware mip/anisotropic filtering even at wrap boundaries.
  vec2 drift = vec2(0.37, 0.19) * uTime;
  vec2 q0 = (P + drift) / 64.0;
  vec2 q1 = vec2(-P.y, P.x) / 16.0 + vec2(-0.011, 0.017) * uTime + 0.37;
  float closeDetail = 1.0 - smoothstep(300.0, 1400.0, dist);
  float w0 = (1.0 - smoothstep(0.8, 6.0, fp)) * closeDetail;
  float w1 = (1.0 - smoothstep(0.16, 1.8, fp)) * closeDetail;
  // Do not fetch two 1k normal maps when their contribution is exactly zero.
  if (w0 > 0.0) {
    vec2 n0 = textureGrad(uWaterNormal, q0, dx / 64.0, dy / 64.0).xy * 2.0 - 1.0;
    slope += n0 * (0.18 * w0 * sea);
  }
  if (w1 > 0.0) {
    vec2 n1 = textureGrad(uWaterNormal, q1, vec2(-dx.y, dx.x) / 16.0, vec2(-dy.y, dy.x) / 16.0).xy * 2.0 - 1.0;
    slope += vec2(n1.y, -n1.x) * (0.105 * w1 * sea);
  }
  // Unresolved normal variance becomes highlight width instead of shimmering.
  lost += (0.006 * (1.0 - w0 * w0) + 0.0025 * (1.0 - w1 * w1)) * sea * sea;
  return normalize(vec3(-slope.x, 1.0, -slope.y));
}

// Broad wind/current cells vary roughness, not geometry. A spherical geographic
// projection has no terrain-tile seam, floating-origin phase reset or dateline
// seam. Domain warping/crossing scales hide the value-noise lattice; footprint
// filtering removes the smaller cells at the horizon rather than aliasing them.
float oceanWind(vec2 rel, float fp) {
  if (fp >= 1600.0) return 0.0;
  vec2 ll = uOceanGeo.xy + rel * uOceanGeo.zw;
  vec3 globe = vec3(cos(ll.y) * cos(ll.x), sin(ll.y), cos(ll.y) * sin(ll.x));
  vec2 q = vec2(globe.x + 0.41 * globe.z, globe.y - 0.26 * globe.z) * ${(R_EARTH / 1100).toFixed(5)};
  vec2 warp = vec2(vnoise(q * 0.27, 65536.0), vnoise(q * 0.27 + 37.1, 65536.0));
  float broad = vnoise(q + warp * 2.7, 65536.0) - 0.5;
  vec2 fineQ = mat2(0.8, -0.6, 0.6, 0.8) * q * 4.3 + warp * 1.8;
  float detail = fp < 180.0 ? (vnoise(fineQ, 65536.0) - 0.5) * (1.0 - smoothstep(25.0, 180.0, fp)) : 0.0;
  return (broad * 0.72 + detail * 0.28) * (1.0 - smoothstep(400.0, 1600.0, fp));
}

// FableFlight composite.wgsl smith_lambda/sea_glint (MIT, Copyright 2026
// Rolandjg). Earthwing supplies an isotropic slope covariance from its own
// waves; FableFlight's FFT-derived anisotropic covariance isn't available here.
float ffSmithLambda(float z, float s2) {
  float zc = clamp(z, 0.001, 0.9999);
  float a = zc / sqrt((1.0 - zc*zc) * 2.0 * max(s2, 1e-7));
  if (a >= 1.6) return 0.0;
  return (1.0 - 1.259*a + 0.396*a*a) / (3.535*a + 2.181*a*a);
}
vec3 waterGlint(vec3 N, vec3 eye, vec3 L, vec3 energy, float variance) {
  vec3 H = normalize(L + eye + vec3(1e-7));
  float zh = dot(H,N);
  if (zh <= 0.01 || L.y <= -0.012) return vec3(0.0);
  float s2 = max(variance, 1e-7);
  float q = max(0.0, 1.0-zh*zh) / (zh*zh*s2);
  float p = exp(-0.5*q) / (2.0*3.14159265*s2);
  float zl = max(dot(L,N), 0.01), zv = max(dot(eye,N), 0.01);
  float fr = 0.02 + 0.98*pow(1.0-max(dot(eye,H),0.0),5.0);
  float g = 1.0 + ffSmithLambda(zl,s2) + ffSmithLambda(zv,s2);
  return energy * (fr*p / (4.0*zv*zh*zh*zh*zh*g)) * smoothstep(-0.012,0.018,L.y);
}

// shadows of the volumetric clouds, read from a small map that cloudshadow.js keeps up to date (one lookup per pixel)
float cloudShade(vec3 rel) {
  if (uCsMap.w <= 0.0) return 1.0;
  vec2 q = (rel.xz + uCsMap.xy) * uCsMap.z + 0.5;
  float e = min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y));
  float a = e > 0.0 ? mix(1.0, textureLod(uCsTex, q, 0.0).r, smoothstep(0.0, 0.16, e)) : 1.0;
  if (uCsMap2.w > 0.5 && uCsMix < 0.999) {
    vec2 q2 = (rel.xz + uCsMap2.xy) * uCsMap2.z + 0.5;
    float e2 = min(min(q2.x, 1.0 - q2.x), min(q2.y, 1.0 - q2.y));
    float b = e2 > 0.0 ? mix(1.0, textureLod(uCsTex2, q2, 0.0).r, smoothstep(0.0, 0.16, e2)) : 1.0;
    a = mix(b, a, uCsMix);
  }
  return mix(1.0, a, uCsMap.w);
}
float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// expanding rings from random impact points: x,y = surface slope they add
vec2 rippleLayer(vec2 P, float scale, float t, float seed) {
  vec2 g = P * scale, id = floor(g), f = fract(g) - 0.5;
  float a = wHash(id + seed), b = wHash(id * 1.7 + seed + 4.1), c = wHash(id * 0.6 + seed + 9.3);
  float ph = fract(t * (0.7 + 0.6 * c) + a);
  vec2 d = f - (vec2(a, b) - 0.5) * 0.5;
  float dl = length(d) + 1e-4, rad = ph * 0.5, x = dl - rad;
  float amp = exp(-x * x * 150.0) * (1.0 - ph) * (1.0 - ph) * step(c, 0.7);
  return d / dl * sin(x * 60.0) * amp;
}

const vec3 PHOTO_LUMA = vec3(0.2126, 0.7152, 0.0722);
// a colour cast that changes hue but never brightness
vec3 hueShift(vec3 t) { return t / dot(t, PHOTO_LUMA); }

// Surface relief is illustrative, not a second photograph. Use world-space
// scales and lower the effect as real source texels get smaller. Broad clumps
// show on low approaches; fine aggregate only resolves near the ground.
vec3 surfaceDetail(vec3 base, vec2 p, float slopeUp, float dist, float fp, float texelM, float strength) {
  float fade = strength * (1.0 - smoothstep(170.0, 1150.0, dist));
  if (fade < 0.002 || fp > 9.0) return vec3(1.0);
  float sum = dot(base, vec3(1.0)) + 0.001;
  float l = dot(base, PHOTO_LUMA);
  float green = smoothstep(0.018, 0.15, (2.0 * base.g - base.r - base.b) / sum);
  float chroma = (max(base.r, max(base.g, base.b)) - min(base.r, min(base.g, base.b))) / sum;
  float bare = max(smoothstep(0.045, 0.17, chroma), 1.0 - smoothstep(0.72, 0.97, slopeUp));
  // Don't dirty snow, roofs, runway paint or black shadows.
  float usable = smoothstep(0.008, 0.045, l) * (1.0 - smoothstep(0.43, 0.84, l));
  float natural = max(green, bare);
  float coarse = mix(0.45, 1.0, smoothstep(0.18, 1.8, texelM));
  float large = (1.0 - smoothstep(2.0, 9.0, fp)) * natural;
  float medium = (1.0 - smoothstep(0.42, 2.8, fp)) * natural;
  float fine = 1.0 - smoothstep(0.10, 0.42, fp);
  // Two orientations, still periodic on the world lattice rather than tied
  // to a tile's own size or the current camera origin.
  vec2 q = vec2(p.x + p.y, p.y - p.x);
  float patchNoise = large > 0.002 ? (vnoise(q * 0.0625 + 71.7, 256.0) - 0.5) * large : 0.0;
  float clump = medium > 0.002 ? (vnoise(p * 0.25 + 19.3, 1024.0) - 0.5) * medium : 0.0;
  float grain = fine > 0.002 ? (vnoise(q * 2.0 + 13.7, 8192.0) - 0.5) * fine : 0.0;
  float bump = patchNoise * (0.24 + 0.20 * green) + clump * (0.28 + 0.08 * bare) + grain * mix(0.07, 0.21, natural);
  vec3 colorShift = green * patchNoise * vec3(0.12, 0.04, -0.13);
  return vec3(1.0) + clamp(vec3(bump) + colorShift, -0.25, 0.25) * usable * fade * coarse;
}

// Let mipmaps and anisotropic filtering own the distant terrain. Restore a
// little luma detail only where source texels are individually resolvable.
vec3 photoDetail(vec3 base, vec2 tileSize, float distanceM, float land) {
  vec2 dx = dFdx(vUv), dy = dFdy(vUv);
  float tpp = max(length(dx * tileSize), length(dy * tileSize));
  float gain = land * (1.0 - smoothstep(1800.0, 6500.0, distanceM))
    * smoothstep(0.45, 0.9, tpp) * (1.0 - smoothstep(1.55, 3.0, tpp));
  if (gain < 0.002) return base;
  vec2 px = 1.0 / tileSize;
  // Don't sharpen against a clamped edge: adjacent tiles don't have identical
  // neighborhoods. Fade over the last couple of texels to avoid grid lines.
  vec2 edge = min(vUv, 1.0 - vUv) * tileSize;
  gain *= smoothstep(1.0, 3.0, min(edge.x, edge.y));
  float l = dot(base, PHOTO_LUMA);
  float a = dot(textureGrad(uMap, vUv + vec2(px.x, 0.0), dx, dy).rgb, PHOTO_LUMA);
  float b = dot(textureGrad(uMap, vUv - vec2(px.x, 0.0), dx, dy).rgb, PHOTO_LUMA);
  float c = dot(textureGrad(uMap, vUv + vec2(0.0, px.y), dx, dy).rgb, PHOTO_LUMA);
  float d = dot(textureGrad(uMap, vUv - vec2(0.0, px.y), dx, dy).rgb, PHOTO_LUMA);
  float delta = l - (a + b + c + d) * 0.25;
  float limit = 0.003 + 0.095 * l;
  float wanted = l + gain * clamp(delta * 0.68, -limit, limit);
  // No overshoot at bright runway markings, roof edges or deep shadows.
  float corrected = clamp(wanted, min(l, min(min(a, b), min(c, d))), max(l, max(max(a, b), max(c, d))));
  return base * (1.0 + (corrected - l) / max(l, 0.001));
}

vec3 legacyTerrainGrade(vec3 col) {
  float lum = dot(col, PHOTO_LUMA);
  col = mix(vec3(lum), col, 1.14);
  vec3 g = pow(max(col, 0.0), vec3(1.0 / 2.2));
  return pow(mix(g, g * g * (3.0 - 2.0 * g), 0.22), vec3(2.2));
}

vec3 aerialPhotoGrade(vec3 col) {
  // A luminance curve, not separate RGB curves: snow, tarmac and vegetation
  // keep their hue. Keep the mids open and taper the color lift on strong hues.
  float l = dot(col, PHOTO_LUMA);
  float y = sqrt(max(0.0, l));
  float mid = clamp(y, 0.0, 1.0);
  float graded = y + 0.60 * mid * (1.0 - mid) * (mid - 0.34);
  float chroma = (max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b)) / max(l, 0.02);
  float boost = 1.0 + 0.12 * (1.0 - smoothstep(0.24, 1.15, chroma));
  return max(vec3(0.0), (vec3(l) + (col - vec3(l)) * boost) * (1.0 + (graded * graded - l) / max(l, 0.001)));
}

vec3 photoHighlightShoulder(vec3 lit) {
  float peak = max(max(lit.r, lit.g), lit.b);
  const float knee = 0.76;
  if (peak <= knee) return lit;
  float rolled = 1.0 - (1.0 - knee) * exp(-(peak - knee) / (1.0 - knee));
  return lit * (rolled / peak);
}

void main() {
  ${OCC_TEST}
  #include <logdepthbuf_fragment>
  // level-of-detail crossfade: the incoming tile keeps the pixels where the noise is below the fade, the outgoing one the rest (uFade 0 = all outgoing, 1 = all incoming), so the
  // two never both draw the same pixel and the picture dissolves instead of snapping
  if (uFade < 0.999) { float nz = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); if (uFadeDir > 0.5 ? nz >= uFade : nz < uFade) discard; }
  // The F27's local strip and surrounding tile use complementary coverage. The
  // strip is at collision elevation even when coarse terrain misses the runway.
  if (uF27RunwayStyle.z > 0.001) {
    vec2 axis = uF27RunwayStyle.xy, rel = vRel.xz - uF27Runway.xy;
    vec2 rt = abs(vec2(dot(rel,axis), dot(rel,vec2(-axis.y,axis.x))));
    vec2 taper = smoothstep(uF27PatchArea.xy,uF27PatchArea.zw,rt);
    float cover = uF27RunwayStyle.z * (1.0-max(taper.x,taper.y));
    float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));
    #ifdef F27_RUNWAY_PATCH
      if (n >= cover) discard;
    #else
      if (n < cover) discard;
    #endif
  }
  vec2 waterDx = dFdx(vRel.xz), waterDy = dFdy(vRel.xz);
  float dist = length(vRel), fp = max(length(waterDx), length(waterDy));
  float wm = uWater > 1.5 ? 1.0 : uWater > 0.5 ? smoothstep(0.3, 0.7, texture2D(uMask, vUv).r) : 0.0;
  vec3 V = vRel / max(dist, 1e-3), N = normalize(vN);
  float nyFlat = N.y;
  vec3 base = texture2D(uMap, vUv).rgb;
  if (uPhotoMix < 1.0) base = mix(texture2D(uMapPrev, vUv).rgb, base, uPhotoMix);
  vec2 tileSize = vec2(textureSize(uMap, 0));
  // The shaded fallback binds a white 1×1 tile; only grade real photography.
  float photo = tileSize.x > 1.0 ? 1.0 - wm : 0.0;
  vec3 col = photoDetail(base, tileSize, dist, photo * smoothstep(0.5, 1.0, uPhotoMix)) * uTint;
  vec2 P = vec2(uTile.x + vUv.x * uTile.z, uTile.y + vUv.y * uTile.z);
  // close-up ground detail, chosen from the photo's colour: grass clumps, soil/rock, fine asphalt grain. Brightness and hue
  // only (no displacement). Each octave fades out once it is smaller than about a pixel, so it never shimmers.
  // jet blast: strength of the exhaust at this ground point (a cone behind the nozzles that widens and fades with distance)
  float bz = 0.0; vec2 bdir = uBlastB.xy;
  if (uBlastA.w > 0.001) {
    vec2 bd = vRel.xz - uBlastA.xz; float al = dot(bd, bdir), ac = abs(bd.x * bdir.y - bd.y * bdir.x), bw = 3.0 + 0.22 * max(al, 0.0);
    bz = uBlastA.w * smoothstep(-3.0, 6.0, al) * (1.0 - smoothstep(0.3 * uBlastB.z, uBlastB.z, al)) * exp(-(ac * ac) / (bw * bw));
  }
  float bumpH = 0.0;
  // The photograph already contains its own surface detail and lighting. Synthetic
  // stains and broad noise on top obscure it and can read as moving dark patches.
  // Keep procedural material only for the plain fallback, not imagery.
  float gd = (1.0 - smoothstep(60.0, 1800.0, dist)) * uDetail * (1.0 - photo);
  if (gd > 0.0 && uTile.z < 5000.0 && wm < 0.999) {
    float sum = base.r + base.g + base.b + 1e-3;
    float veg = smoothstep(0.02, 0.12, (2.0 * base.g - base.r - base.b) / sum);
    float grey = (1.0 - veg) * (1.0 - smoothstep(0.03, 0.11, max(abs(base.r - base.g), abs(base.g - base.b)) * 3.0 / sum));
    float soil = (1.0 - veg) * (1.0 - grey);
    float w0 = 1.0 - smoothstep(0.35, 1.0, fp * 8.0), w1 = 1.0 - smoothstep(0.35, 1.0, fp * 2.0), w2 = 1.0 - smoothstep(0.35, 1.0, fp * 0.5), w3 = 1.0 - smoothstep(0.35, 1.0, fp * 0.125);
    float n0 = w0 > 0.0 ? vnoise(P * 8.0, 32768.0) - 0.5 : 0.0;
    float n1 = w1 > 0.0 ? vnoise(P * 2.0, 8192.0) - 0.5 : 0.0;
    float n2 = w2 > 0.0 ? (vnoise(P * 0.5, 2048.0) - 0.5) * w2 : 0.0;
    float n3 = w3 > 0.0 ? (vnoise(P * 0.125, 512.0) - 0.5) * w3 : 0.0;
    vec2 q2 = vec2(P.x + P.y, P.y - P.x);
    float grass = (n0 * 0.5 * w0 + n1 * 0.45 * w1 + n2 * 0.35 + n3 * 0.25) * (1.0 - 0.6 * bz);
    float rock = (0.25 - abs(n1)) * 0.6 * w1 + n0 * 0.3 * w0 + n2 * 0.35 + n3 * 0.3;
    float asph = n0 * 0.16 * w0 + n1 * 0.08 * w1 + n3 * 0.1;
    col *= 1.0 + (veg * grass * 0.9 + soil * rock * 0.5 + grey * asph) * gd;
    col = mix(vec3(dot(col, PHOTO_LUMA)), col, 1.0 + 0.14 * veg * gd * uSurface * (1.0 - wm)); // grass reads richer than the hazy photo
    // Ported ground shading (MIT, (c) 2026 Rolandjg): the photo stays the albedo. Fields lean lush or dry, richer in
    // colour, bare soil breaks through thin grass, sunlit blades run warm and shine at grazing angles. ALU only, no texture reads.
    float sq = gd * uSurface * (1.0 - wm), natural = max(veg, soil * 0.8 * smoothstep(0.10, 0.20, max(abs(base.r - base.g), abs(base.g - base.b)) * 3.0 / sum));
    if (natural > 0.05 && sq > 0.002) {
      float f1 = vnoise(vec2(P.x + P.y, P.y - P.x) * 0.0182 + 3.7, 512.0) - 0.5;
      vec3 tone = mix(hueShift(vec3(1.08, 1.0, 0.80)), hueShift(vec3(0.84, 1.08, 0.84)), smoothstep(-0.18, 0.18, f1));
      col *= mix(vec3(1.0), tone, natural * 0.55 * sq * (1.0 - smoothstep(14.0, 90.0, fp))) * (1.0 + n3 * 0.5 * natural * sq);
    }
    float thin = smoothstep(0.10, 0.22, n2 + 0.6 * n3 + 0.3 * n1) * veg * (1.0 - bz) * (1.0 - smoothstep(0.0, 1.0, fp * 0.35));
    float lm = dot(col, PHOTO_LUMA);
    col = mix(col, vec3(0.36, 0.28, 0.20) * clamp(lm / 0.26, 0.45, 1.6) * 0.9, thin * 0.4 * sq);
    float graze = 1.0 - abs(dot(V, N));
    col *= 1.0 + 0.06 * graze * graze * veg * sq;
    bumpH = (n1 * w1 * 0.05 + n2 * 0.12 + n3 * 0.2) * (veg * 0.8 + soil * 0.6) * sq;
    // Paved ground (procedural): concrete bays with their own tone and sealed joints, tyre and
    // oil staining, patched tarmac. Not on paint or roofs (bright), and the joints fade out once they are sub-pixel.
    float lp = dot(base, PHOTO_LUMA), pave = grey * sq * smoothstep(0.03, 0.10, lp) * (1.0 - smoothstep(0.50, 0.72, lp));
    if (pave > 0.01) {
      float conc = smoothstep(0.14, 0.26, lp);
      vec2 bay = P / 7.5, bid = floor(bay), bf = fract(bay);
      float bayT = (wHash(bid + 5.1) - 0.5) * (1.0 - smoothstep(12.0, 60.0, fp));
      vec2 je = min(bf, 1.0 - bf) * 7.5;
      float jw = max(0.05, fp * 1.2), joint = (1.0 - smoothstep(0.0, jw, min(je.x, je.y))) * (1.0 - smoothstep(0.08, 0.7, fp));
      float stain = (vnoise(q2 * 0.09 + 41.0, 2048.0) - 0.5) * (1.0 - smoothstep(30.0, 200.0, fp)) + n2 * 0.6;
      float tarp = smoothstep(0.1, 0.16, vnoise(P * 0.4 + 9.0, 2048.0) - 0.4) * (1.0 - conc) * (1.0 - smoothstep(0.5, 3.0, fp));
      float pv = (bayT * 0.09 * conc - joint * 0.28 * conc + stain * 0.22 - tarp * 0.10) * pave;
      col *= 1.0 + pv;
      bumpH += (-joint * 0.02 * conc) * pave;
    }
    // individual blades of grass: leaning with the wind, laid flat and streaked aft in the jet blast. Drawn only close to the camera,
    // and only below about 500 ft above the ground, so they cost nothing in the cruise.
    // blades are several pixels wide where they are drawn and fade out as they shrink towards a pixel: sub-pixel blades only shimmer
    float gAgl = 1.0 - smoothstep(110.0, 152.0, uBlastB.w), bl = veg * gAgl * (1.0 - smoothstep(12.0, 38.0, dist)) * (1.0 - smoothstep(0.014, 0.04, fp));
    if (bl > 0.01) {
      float bt = 0.0, bs = 0.0;
      for (int ly = 0; ly < 2; ly++) {
        float sc = 1.4 + 0.6 * float(ly); vec2 qq = P * sc + float(ly) * 17.0, ci = floor(qq), cf = fract(qq) - 0.5;
        float h1 = wHash(ci + float(ly)), h2 = wHash(ci + 7.7), h3 = wHash(ci + 3.1);
        vec2 d0 = vec2(cos(h2 * 6.2832), sin(h2 * 6.2832));
        vec2 db = normalize(mix(d0, bdir, clamp(0.12 + bz * 1.5, 0.0, 1.0)));
        float len = mix(0.26, 0.42, h3) * (1.0 + 0.9 * bz);
        vec2 r = cf - (vec2(h1, h3) - 0.5) * 0.3 + db * 0.0; float tt = clamp(dot(r, db), 0.0, len);
        float aa = max(0.015, fp * sc * 0.8), dd = length(r - db * tt), bld = 1.0 - smoothstep(0.06 - aa, 0.06 + aa, dd);
        bt = max(bt, bld * (0.55 + 0.9 * tt / len)); bs = max(bs, bld);
      }
      col = mix(col, col * clamp(bt, 0.5, 1.5), bs * bl * 0.7);
    }
    col = mix(col, col * hueShift(vec3(1.08, 1.02, 0.82)), clamp(veg * (n2 + n3) * 1.2, -0.5, 0.5) * gd); // dry / lush grass patches
  }
  if (uSurface > 0.0) {
    // Relief from the ground detail's own height: screen-space bump, so no extra texture reads (Mikkelsen)
    vec3 bx = dFdx(vRel), by = dFdy(vRel), r1 = cross(by, N), r2 = cross(N, bx);
    float bdet = dot(bx, r1);
    if (abs(bdet) > 1e-9) N = normalize(abs(bdet) * N - sign(bdet) * (dFdx(bumpH) * r1 + dFdy(bumpH) * r2));
  }
  if (uSurface > 0.0 && wm < 0.999) {
    // Feed actual metres/texel, not nominal provider zoom; on the generic
    // fallback assume coarse photography but still keep uploaded water clear.
    float texelM = uTile.z * uTile.w / tileSize.x;
    col *= surfaceDetail(base * uTint, P, N.y, dist, fp, texelM, uSurface * (1.0 - wm) * (1.0 - photo));
  }
  // Keep the photo grade: raw Esri imagery reads washed-out under the AgX curve without it.
  if (photo >= 0.999) col = aerialPhotoGrade(col);
  else if (photo <= 0.001) col = legacyTerrainGrade(col);
  else col = mix(legacyTerrainGrade(col), aerialPhotoGrade(col), photo);

  // wet ground: darker and a little richer in colour; puddles collect on flat, paved ground
  float pud = 0.0, grey2 = 0.0;
  if (uWet > 0.01) {
    float s2 = base.r + base.g + base.b + 1e-3;
    grey2 = 1.0 - smoothstep(0.03, 0.11, max(abs(base.r - base.g), abs(base.g - base.b)) * 3.0 / s2);
    // soaked ground: grass and soil go darker and deeper in colour, paving goes dark slate
    float lw = dot(col, PHOTO_LUMA);
    col = mix(vec3(lw), col, 1.0 + 0.35 * (1.0 - grey2) * uWet) * mix(1.0, mix(0.58, 0.5, grey2), uWet);
    if (uWet > 0.25 && nyFlat > 0.97 && dist < 5000.0) {
      // puddles with ragged edges (domain-warped noise) and a wet dark rim; only on flat ground
      vec2 wp = P + 9.0 * vec2(vnoise(P * 0.11, 4096.0), vnoise(P * 0.11 + 7.0, 4096.0));
      float pn = vnoise(wp * 0.05, 2048.0) * 0.5 + vnoise(wp * 0.21, 8192.0) * 0.32 + vnoise(wp * 1.1, 32768.0) * 0.18;
      float flatM = smoothstep(0.97, 0.997, nyFlat) * (0.3 + 0.7 * grey2) * (1.0 - smoothstep(1500.0, 5000.0, dist));
      float pm = smoothstep(0.55 - 0.22 * uWet, 0.60 - 0.16 * uWet, pn) * flatM;
      float rimm = smoothstep(0.47 - 0.22 * uWet, 0.57 - 0.16 * uWet, pn) * (1.0 - pm) * flatM;
      col *= 1.0 - 0.3 * rimm * uWet;
      pud = pm * smoothstep(0.25, 0.8, uWet);
    }
  }
  // dust kicked up by the exhaust
  col = mix(col, col * 0.7 + vec3(0.13, 0.11, 0.08), bz * 0.45 * (1.0 - smoothstep(60.0, 140.0, dist) * 0.0));
  // relight: the photo carries its own sun, so only scale by how today's light differs from it, and keep relief gentle
  vec3 amb = 3.14159 * uAtmAmb, sunC = uAtmSunCol;
  vec3 eUp = sunC * max(uAtmSun.y, 0.0) + amb, eN = sunC * max(dot(N, uAtmSun), 0.0) + amb * (0.65 + 0.35 * N.y);
  vec3 tod = clamp(pow(eUp / uAtmRef, vec3(0.6)), 0.0, 1.3);
  float rel = clamp(dot(eN, vec3(0.33)) / max(dot(eUp, vec3(0.33)), 1e-4), 0.55, 1.4);
  // Low-angle light reveals the terrain's shape. Don't double up the baked
  // photo shadows at noon, or lift this contrast into heavy overcast/night.
  float grazingSun = (1.0 - smoothstep(0.24, 0.57, uSun.y)) * (1.0 - uAtmWeather.x);
  rel = mix(1.0, rel, uRelief * (0.70 + photo * 0.39 * grazingSun) * smoothstep(0.0, 0.15, uSun.y));
  vec3 light = max(tod, atmNightSurface(N)) * rel;
  vec3 land = col * light;
  // cast shadows from buildings, trees and the aircraft: shadowed ground keeps only its share of sky light
  float shd = min(worldShadow(vRel, N), cloudShade(vRel));
  if (shd < 1.0) {
    float af = clamp(dot(amb * (0.65 + 0.35 * N.y), vec3(1.0)) / max(dot(eN, vec3(1.0)), 1e-4), 0.22, 1.0);
    land *= mix(af, 1.0, shd);
  }
  // Lightning illuminates the surface near its channel, not the whole world.
  land += col * flashIllumination(vRel);
  // Preserve bright photo detail before wet specular reflections and aerial haze.
  if (photo > 0.0) land = mix(land, photoHighlightShoulder(land), photo);
  // Distant & mid-range urban night glow derived from built-up aerial-photo signatures,
  // so cities light up seamlessly to the horizon instead of popping in at the 3D building radius.
  float nightAmt = clamp(uNightAdapt.x, 0.0, 1.0);
  if (photo > 0.05 && nightAmt > 0.02) {
    float luma = dot(base, vec3(0.299, 0.587, 0.114));
    float mx = max(base.r, max(base.g, base.b)), mn = min(base.r, min(base.g, base.b));
    float sat = (mx - mn) / max(mx, 0.05);
    float greenExcess = base.g - max(base.r, base.b);
    float urbanTone = smoothstep(0.16, 0.34, luma) * (1.0 - smoothstep(0.64, 0.84, luma))
      * (1.0 - smoothstep(0.015, 0.08, greenExcess))
      * (1.0 - smoothstep(0.32, 0.58, sat))
      * smoothstep(0.84, 0.96, N.y);
    if (urbanTone > 0.01) {
      vec2 cityCell = floor(P / 32.0), cityF = fract(P / 32.0) - 0.5;
      float ch = h21(cityCell + 17.3);
      float spot = smoothstep(0.34, 0.06, length(cityF)) * step(0.46, ch);
      vec2 macroCell = floor(P / 128.0);
      float cluster = smoothstep(0.28, 0.78, h21(macroCell + 4.7) * 0.65 + h21(floor(P / 256.0) + 11.1) * 0.35);
      float distWeight = smoothstep(180.0, 1400.0, dist) * (1.0 - smoothstep(42000.0, 115000.0, dist));
      float nearFill = smoothstep(90.0, 900.0, dist) * 0.38;
      vec3 lampCol = mix(vec3(1.0, 0.64, 0.28), vec3(0.88, 0.92, 1.0), step(0.76, h21(cityCell + 53.1)));
      float intensity = nightAmt * photo * urbanTone * cluster * (0.24 * distWeight + spot * (0.65 * distWeight + nearFill));
      land += lampCol * intensity * 0.55;
    }
  }

  if (uWet > 0.01) {
    vec3 Vi0 = -V, Nw = N;
    if (pud > 0.0 && uRip > 0.01) {
      float rf = 1.0 - smoothstep(0.004, 0.02, fp);
      vec2 rp = (rippleLayer(P, 2.3, uTime, 1.0) + rippleLayer(P, 3.9, uTime * 1.3, 7.0) * 0.7) * rf * uRip * 0.5;
      Nw = normalize(vec3(rp.x, 1.0, rp.y));
    }
    float cvw = clamp(dot(Nw, Vi0), 0.0, 1.0), Fw = 0.02 + 0.98 * pow(1.0 - cvw, 5.0);
    vec3 Rw = reflect(V, Nw); Rw.y = abs(Rw.y);
    // a film of water mirrors the sky at grazing angles; a standing puddle mirrors it everywhere
    float film = uWet * (0.25 + 0.75 * grey2) * (1.0 - pud);
    vec3 skyW = atmTone(atmSky(Rw)) * Fw;
    // wet runways and puddles mirror lights, buildings and aircraft, not only the sky
    if (uSsrOn > 0.5 && dist < 4000.0 && film * 0.55 + pud > 0.04) {
      vec4 ssrW = ssrTrace(vRel, Rw, dist, vec2(0.0));
      skyW = mix(skyW, ssrW.rgb * Fw, ssrW.a * (1.0 - smoothstep(2500.0, 4000.0, dist)));
    }
    vec3 Hw = normalize(uAtmSun + Vi0);
    float rough = mix(0.07, 0.0025, pud) + 0.0008;
    float NHw = max(dot(Nw, Hw), 1e-3), t2w = (1.0 - NHw * NHw) / (NHw * NHw);
    float Dw = exp(-t2w / rough) / (3.14159 * rough * NHw * NHw * NHw * NHw);
    float FHw = 0.02 + 0.98 * pow(1.0 - max(dot(Hw, Vi0), 0.0), 5.0);
    vec3 glintW = uAtmSunCol * (FHw * Dw / (4.0 * max(cvw, 0.08))) * step(0.0, dot(Nw, uAtmSun)) * shd;
    land = mix(land, land * 0.5 * (1.0 - Fw), pud) + (skyW + glintW * 0.5) * (film * 0.55 + pud);
    // drops striking dry-looking wet ground close to the camera: short bright crowns
    if (uRip > 0.01 && dist < 120.0) {
      vec2 gs = P * 6.0, ids = floor(gs), fs = fract(gs) - 0.5;
      float ha = wHash(ids + 3.3), hb = wHash(ids + 8.8), hc = wHash(ids * 1.3 + 1.1);
      float php = fract(uTime * 1.6 + ha), ds = length(fs - (vec2(ha, hb) - 0.5) * 0.5);
      float crown = smoothstep(0.0, 0.12, php) * (1.0 - smoothstep(0.12, 0.4, php)) * exp(-pow((ds - php * 0.35) * 22.0, 2.0)) * step(hc, 0.35 * uRip);
      land += vec3(0.5, 0.55, 0.6) * crown * (1.0 - smoothstep(0.004, 0.02, fp)) * (1.0 - pud) * 0.6;
    }
  }
  // Soft local contact shading is independent of the world-shadow quality preset. It follows the physical landing points.
  if (uF27Contact.w > 0.001) {
    vec2 r = vRel.xz - uF27Contact.xz;
    vec2 along = vec2(dot(r,uF27Forward),dot(r,vec2(-uF27Forward.y,uF27Forward.x))) / vec2(10.5,3.2);
    float ao = 0.23 * exp(-2.0 * dot(along,along)) * (1.0-smoothstep(0.3,2.2,abs(vRel.y-uF27Contact.y)));
    for (int i=0;i<3;i++) {
      vec4 t = uF27Tires[i]; vec2 tt=(vRel.xz-t.xz)*1.55;
      ao += 0.29 * exp(-dot(tt,tt)*2.0) * (1.0-smoothstep(0.2,1.1,abs(vRel.y-t.y)));
    }
    land *= 1.0-min(0.51,ao*uF27Contact.w);
  }
  // the aircraft's landing light: a lit cone on the ground ahead, falling off with distance
  if (uLand.w > 0.001) {
    vec3 Lv = vRel - uLand.xyz; float dl = length(Lv); vec3 ld = Lv / max(dl, 1e-3);
    float cone = smoothstep(0.9, 0.985, dot(ld, uLandDir));
    float att = min(6.0 / (1.0 + dl * dl * 0.00012), 2.2);
    land += col * vec3(1.0, 0.93, 0.78) * uLand.w * cone * att * (0.3 + 0.7 * max(dot(N, -ld), 0.0));
  }
  for (int i = 0; i < 3; i++) {
    vec4 lamp = uF27Beam[i];
    if (lamp.w > 0.001) {
      vec3 lv = vRel - lamp.xyz; float d = length(lv); vec3 ld = lv / max(d, 0.001);
      vec4 aim = uF27Aim[i];
      float cone = smoothstep(aim.w, mix(aim.w, 1.0, 0.65), dot(ld, aim.xyz));
      float att = 1.0 / (1.0 + d*d*0.00028);
      // A modest reflected floor keeps the beam visible on asphalt while retaining runway detail.
      land += (col + vec3(0.027)) * vec3(1.0,0.92,0.78) * (lamp.w * cone * att * (0.5 + 0.5 * max(dot(N,-ld),0.0)));
    }
  }
  vec3 outc = land;
  if (wm > 0.0) {
    float lost;
    vec3 Wn = seaNormal(mod(vRel.xz + uWaterOff, ${Xp}.0), waterDx, waterDy, fp, dist, lost);
    vec3 Vi = -V;
    float cv = clamp(dot(Wn, Vi), 0.0, 1.0);
    vec3 Rf = reflect(V, Wn); Rf.y = max(Rf.y, 0.03); Rf = normalize(Rf);
    // Larger footprint -> broader integrated glints, never a hard frequency cut.
    // Aerial pixels integrate the short wind-wave tail as well as our explicit
    // bands. A ~0.027 mean-square slope at normal sea state is in the range of
    // a moderate-wind Cox-Munk ocean, avoiding an over-concentrated white mirror.
    float wind = oceanWind(vRel.xz, fp);
    float windTail = 0.012 * smoothstep(1.0, 6.0, fp) * clamp(uSea, 0.0, 2.0);
    float s2 = max(0.0001, (0.0055 + lost + windTail + uAtmWeather.y * 0.012) * (1.0 + wind * 1.55));
    // FableFlight's unresolved-wave Fresnel and five-direction sky integration.
    // Eco uses the single sky lookup to avoid adding four samples per water pixel.
    float sv = sqrt(s2);
    float F = 0.02 + 0.98 * pow(1.0-cv, 5.0*exp(-2.69*sv)) / (1.0+22.7*pow(sv,1.5));
    vec3 sky = atmSky(Rf);
    if (uSsrOn > 0.5) {
      vec3 tx = normalize(cross(vec3(0.0,0.0,1.0), Wn) + vec3(1e-6,0.0,0.0)), ty = cross(Wn,tx);
      float d = sqrt(3.0*s2);
      vec3 r1 = reflect(V, normalize(Wn-tx*d)), r2 = reflect(V, normalize(Wn+tx*d));
      vec3 r3 = reflect(V, normalize(Wn-ty*d)), r4 = reflect(V, normalize(Wn+ty*d));
      r1.y=max(r1.y,0.03); r2.y=max(r2.y,0.03); r3.y=max(r3.y,0.03); r4.y=max(r4.y,0.03);
      sky = sky/3.0 + (atmSky(normalize(r1))+atmSky(normalize(r2))+atmSky(normalize(r3))+atmSky(normalize(r4)))/6.0;
    }
    vec3 skyR = sky * F, refl = skyR;
    refl += waterGlint(Wn, Vi, uAtmSun, uAtmSunCol, s2) * shd;
    // The mask provides coverage, NOT depth. Retain bright turquoise/sediment
    // imagery as a colour cue without inventing a bathymetric shoreline band.
    float il = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float shallowCue = smoothstep(0.055, 0.28, il);
    vec3 deep = vec3(0.003, 0.017, 0.027);
    vec3 body = mix(deep, col * vec3(0.58, 0.78, 0.79), shallowCue * 0.78) * light * (1.0 + wind * 0.18);
    // Moon uses the same wave-resolved BRDF as the sun, not a painted-on blob.
    if (uMoon.w > 0.002 && uMoon.y > 0.0) {
      vec3 moonEnergy = vec3(0.010, 0.013, 0.020) * uMoon.w * (1.0 - 0.88 * uAtmWeather.x);
      refl += waterGlint(Wn, Vi, uMoon.xyz, moonEnergy, s2 + 0.002);
    }
    // All radiance (including body scatter) is mapped together. Fresnel retains
    // dark water looking down and the sky's silver/amber reflection at grazing.
    vec3 wc = atmTone(refl + (1.0 - F) * body / max(uAtm.z, 1.0) * 2.2);
    if (uSsrOn > 0.5 && dist < 30000.0) {
      // the shore, mountains, buildings and other aircraft mirrored in the water instead of plain sky.
      // Traced along a calmed normal so neighbouring pixels agree on what they hit (tracing every ripple's own
      // normal flipped pixels between hit and miss: shattered, hard-edged fragments); the waves then distort
      // the lookup instead, which reads as a rippled mirror.
      vec3 Rs = reflect(V, normalize(vec3(Wn.x * 0.25, 1.0, Wn.z * 0.25))); Rs.y = max(abs(Rs.y), 0.01);
      vec2 jit = Wn.xz * (0.045 / (1.0 + dist * 0.0015));
      vec4 ssr = ssrTrace(vRel, Rs, dist, jit);
      if (ssr.a > 0.0) {
        vec3 wcScene = atmTone(refl - skyR + (1.0 - F) * body / max(uAtm.z, 1.0) * 2.2) + ssr.rgb * F;
        wc = mix(wc, wcScene, ssr.a * (1.0 - smoothstep(15000.0, 30000.0, dist)));
      }
    }
    outc = mix(land, wc, wm);
  }
  gl_FragColor = vec4(atmAerial(outc, vRel), 1.0);
  #include <colorspace_fragment>
}`;
let Ko = null;
function terrainMaterial() {
  return (
    Ko || ((Ko = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)), (Ko.needsUpdate = !0)),
    new THREE.ShaderMaterial({
      uniforms: {
        ...TERRAIN_UNIFORMS,
        ...ATMOS_UNIFORMS,
        ...SHADOW_UNIFORMS,
        ...OCC_UNIFORMS,
        uWaterNormal: { value: waterNormalTexture() },
        uMap: { value: Ko }, uMapPrev: { value: Ko }, uPhotoMix: { value: 1 },
        uMask: { value: Ko },
        uTint: { value: new THREE.Color(1, 1, 1) },
        uTile: { value: new THREE.Vector4() },
        uWater: { value: 0 },
        uFade: { value: 1 },
        uFadeDir: { value: 0 },
      },
      defines: { WORLD_SHADOWS: '' },
      vertexShader: Bb,
      fragmentShader: kb,
      toneMapped: !1,
    })
  );
}

const TILE_UNIFORMS = ['uMap', 'uMapPrev', 'uPhotoMix', 'uMask', 'uTint', 'uTile', 'uWater', 'uFade', 'uFadeDir'];
let shared = null;
function sharedTerrainMaterial() {
  if (shared) return shared;
  const m = (shared = terrainMaterial()), wrappers = [];
  for (const k of Object.keys(m.uniforms)) {
    if (TILE_UNIFORMS.includes(k)) continue;
    const src = m.uniforms[k], w = { get value() { return src.value; }, set value(v) { src.value = v; }, needsUpdate: true };
    m.uniforms[k] = w; wrappers.push(w);
  }
  m.userData.white = Ko; m.userData.gate = { pass: -1, target: null, fresh: false, wrappers };
  return m;
}
function gateTerrainUniforms(m, pass, target) {
  const g = m.userData.gate;
  if (g.pass !== pass || g.target !== target) { g.pass = pass; g.target = target; g.fresh = true; for (const w of g.wrappers) w.needsUpdate = true; return true; }
  if (g.fresh) { g.fresh = false; for (const w of g.wrappers) { const v = w.value; w.needsUpdate = v === null || v === undefined || v.isTexture === true; } }
  return false;
}

export { TERRAIN_UNIFORMS, terrainMaterial, sharedTerrainMaterial, gateTerrainUniforms };

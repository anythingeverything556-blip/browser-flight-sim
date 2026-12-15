// Physically-based volumetric cumulus & cirrus cloud engine (WebGL2).
// Features:
//  - Corrected Schneider Perlin-Worley cauliflower lobe sculpting from single-fetch RGBA 64^3 3D volume
//  - 2-channel meteorological weather field: convective coverage + per-cell cumulus tower height (humilis -> congestus)
//  - Crisp flat Lifting Condensation Level (LCL) bases, altitude wind shear, and upward convective boiling
//  - 6-step micro-detail light march so individual cauliflower florets cast crisp 3D crevice shadows
//  - 4-octave energy-conserving Hillaire multi-scattering (normalized 4*pi*HG dual-lobe phase) calibrated to Earthwing SKY_K=9 radiance
//  - Zero-grain spatiotemporal R2/IGN jitter + single-pass ping-pong Temporal Accumulation (TAA) with 3x3 variance clipping

import * as THREE from 'three';
import { cloudTop, cloudTexOffsets, CLOUD_FIELD_GLSL, CLOUD_FADE_GLSL, CLOUD_DEPTH_GLSL, CIRRUS_ALT, cloudForegroundDepth, MIN_CLOUD_COVER } from './cloudlayer.js';
import { visualWeather, cloudBodyDensity, CLOUD_BODY_GLSL, CLOUD_WEATHER_GLSL } from './weather-visuals.js';
import { DEPTH_GLSL, depthK, isReversed } from './depth.js';
import { ATM_FRAG, ATMOS_UNIFORMS } from './atmos.js';
import { makeCloudNoise } from './cloud-noise.js';
import { getCloudNoiseWasmModule } from './cloud-noise-wasm.js';

const EMPTY_TILE = 8;
// view distance (m) under which a pixel is the own aircraft/cockpit for the cloud layer: march flag and upsample nearObj
const NEAR_OBJ = '600.0';
const emptyCloudTiles = `
uniform sampler2D tLow;
varying vec2 vUv;
void main() {
  ivec2 sz = textureSize(tLow, 0);
  ivec2 o = ivec2(gl_FragCoord.xy) * ${EMPTY_TILE};
  // 1-texel halo on all sides so the upsample 3x3 tent filter never reads outside neutral tiles
  ivec2 lo = max(o - ivec2(1), ivec2(0));
  ivec2 hi = min(o + ivec2(${EMPTY_TILE}), sz - ivec2(1));
  float empty = 1.0;
  for (int y = lo.y; y <= hi.y; y++) {
    for (int x = lo.x; x <= hi.x; x++) {
      vec4 c = texelFetch(tLow, ivec2(x, y), 0);
      float a = c.a < -0.5 ? -c.a - 1.0 : c.a; // near-flagged march (see the march shader)
      if (a < 0.9995 || max(c.r, max(c.g, c.b)) > 0.0005) { empty = 0.0; break; }
    }
    if (empty < 0.5) break;
  }
  gl_FragColor = vec4(empty, 0.0, 0.0, 1.0);
}`;

const tex3 = (d, s) => {
  const t = new THREE.Data3DTexture(d, s, s, s);
  t.format = THREE.RedFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
};

// RGBA 64^3 cauliflower shape volume (cloud-noise.js): R = Perlin FBM, G/B/A = 3-octave inverted Worley FBM.
const tex4 = (d, s) => {
  const t = new THREE.Data3DTexture(d, s, s, s);
  t.format = 1023; // THREE.RGBAFormat
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
};

const setTexOffsets = (u, x, z) => {
  const o = cloudTexOffsets(x, z);
  u.uT0.value.set(...o[0]);
  u.uT1.value.set(...o[1]);
  if (u.uT2) u.uT2.value.set(...o[2]);
};

const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const MAX_DIST = 75000;
const EVO_PERIOD = 100; // exact common period for 0.6, 0.35, 1.15, 1.65, and 0.12 on RepeatWrapping textures

const MARCH_FS = `
uniform highp sampler2D tDepth;
uniform highp sampler3D tShape, tDetail;
uniform mat4 uProjInv, uCamRot;
uniform vec3 uCamFwd;
uniform vec2 uTan, uOff, uWindDir;
uniform vec4 uT0, uT1, uT2;
uniform float uCamAlt, uBase, uTop, uCover, uEvo;
uniform float uStepN, uFrame, uLightSteps, uMscat, uMaxDist;
uniform int uCarveN;
uniform vec4 uCarve[12];
varying vec2 vUv;
${DEPTH_GLSL}
${CLOUD_DEPTH_GLSL}
${ATM_FRAG}
${CLOUD_FADE_GLSL}
${CLOUD_BODY_GLSL}
${CLOUD_WEATHER_GLSL}

// Normalized Henyey-Greenstein phase (4*pi*HG): integrates to 1.0 over the sphere so sunlight is never darkened away from the sun.
float hgNorm(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(max(1e-4, 1.0 + g2 - 2.0 * g * c), 1.5);
}

// Isotropic high-frequency spatial hash + golden-ratio temporal sequence: zero directional stripes or moire waves.
float ignJitter(vec2 px, float frame) {
  vec3 p3 = fract(vec3(px.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  float base = fract((p3.x + p3.y) * p3.z);
  return fract(base + 0.61803398875 * mod(frame, 64.0));
}

${CLOUD_FIELD_GLSL}

// Corrected Schneider Nubis Perlin-Worley cauliflower lobe reconstruction:
// G/B/A pack inverted Worley (1.0 at spherical puff centers, 0.0 at crevices).
// Remapping R from [(1 - worley)*0.62, 1] carves crisp rounded cauliflower domes and deep sculptural clefts.
float worleyFbm(vec4 c) { return dot(c.gba, vec3(0.625, 0.25, 0.125)); }
float perlinWorley(vec4 c) {
  float w = worleyFbm(c);
  float lo = (1.0 - w) * 0.62;
  return clamp((c.r - lo) / max(0.38, 1.0 - lo), 0.0, 1.0);
}

float density(vec3 rel, float h, float fine, vec2 wx, float cov, float clearWeight, float closed, float shapeBlend) {
  float hn = (h - uBase) / (uTop - uBase);
  if (hn <= 0.0 || hn >= 1.0) return 0.0;

  float hGrad = cloudHeightProfile(hn, wx, closed);
  if (hGrad <= 0.001) return 0.0;

  // Wind shear tilts cumulus tops gently downwind; convective evolution slowly rolls puffs upward.
  vec2 shear = uWindDir * (hn * 440.0);
  vec2 shapeXZ = rel.xz + shear + cloudDomainShift(wx);
  vec3 wp = vec3(shapeXZ.x, h, shapeXZ.y);
  vec3 wr = vec3(0.8 * wp.x - 0.6 * wp.z, wp.y, 0.6 * wp.x + 0.8 * wp.z);

  // Two rotated, non-commensurate 3D cauliflower shape lookups (eliminates tiling at any altitude).
  float mip = (1.0 - fine) * 1.15;
  vec4 c0 = textureLod(tShape, wp * vec3(1.0 / 3200.0, 1.0 / 2400.0, 1.0 / 3200.0) + vec3(uT0.x, -uEvo * 0.6, uT0.y), mip);
  vec4 c1 = textureLod(tShape, wr * vec3(1.0 / 7800.0, 1.0 / 4400.0, 1.0 / 7800.0) + vec3(0.37 + uT0.z, 0.37 - uEvo * 0.35, 0.37 + uT0.w), mip);
  float s = perlinWorley(c0) * 0.66 + perlinWorley(c1) * 0.34;

  // Height-shaped base density with coverage remapping (tall cumulus towers, crisp azure gaps between cells).
  float baseShape = mix(s, 0.38 + 0.62 * s, closed) * hGrad;
  float thresh = mix(1.0 - cov, 0.0, closed);
  float d = clamp((baseShape - thresh * 0.50) / max(0.16, 1.0 - thresh * 0.50), 0.0, 1.0);
  if (d <= 0.001) return 0.0;

  // Medium-scale sculptural cauliflower turret carving (skip the 3D fetch completely when weight is zero).
  float medWeight = (1.0-smoothstep(140.0, 680.0, mix(200.0, 40.0, fine)));
  vec4 cm = vec4(0.5);
  if (medWeight > 0.001 || fine > 0.0) {
    cm = textureLod(tShape, wp * vec3(1.0 / 1550.0, 1.0 / 1350.0, 1.0 / 1550.0) + vec3(uT1.x, -uEvo * 1.15, uT1.y), mip * 0.5);
    if (medWeight > 0.001) {
      float medWorley = worleyFbm(cm);
      float medErode = (1.0 - medWorley) * mix(0.20, 0.44, smoothstep(0.06, 0.72, hn)) * (1.0 - 0.58 * d) * (1.0 - 0.55 * closed) * medWeight;
      d = clamp((d - medErode) / max(0.28, 1.0 - medErode), 0.0, 1.0);
    }
  }

  // Fine-scale frothy cauliflower floret erosion on close & mid-range crowns (strictly Nyquist-bandlimited -> ZERO grain!).
  if (fine > 0.0 && d > 0.001) {
    vec3 curl = (cm.gba - 0.5) * 140.0;
    float det = textureLod(tDetail, (wp + curl) / 760.0 + vec3(uT1.z, -uEvo * 1.65, uT1.w), 0.0).r;
    float fineErode = (1.0 - det) * mix(0.16, 0.34, smoothstep(0.10, 0.80, hn)) * (1.0 - 0.62 * d) * fine;
    d = clamp((d - fineErode) / max(0.32, 1.0 - fineErode), 0.0, 1.0);
  }

  // Crisp condensation boundary up close, gently softened at coarse far-horizon step sizes to prevent step-slicing
  float edgeWidth = mix(0.68, 0.30, fine);
  d = smoothstep(0.0, edgeWidth, d) * clearWeight;

  // Real cumulus carry higher liquid water content in their upper turbulent crowns than right at the LCL floor.
  float lwc = mix(0.62, 1.48, smoothstep(0.05, 0.68, hn));
  return d * lwc;
}

vec4 cumulus(vec3 dir, float sceneT, vec3 O) {
  vec2 si = atmRaySphere(O, dir, ATM_RP + uBase);
  vec2 so = atmRaySphere(O, dir, ATM_RP + uTop);
  vec2 sg = atmRaySphere(O, dir, ATM_RP);
  float t0, t1;
  if (uCamAlt < uBase) { t0 = si.y; t1 = sg.x > 0.0 ? -1.0 : so.y; }
  else if (uCamAlt < uTop) { t0 = 0.0; t1 = si.x > 0.0 ? si.x : so.y; }
  else { t0 = max(so.x, 0.0); t1 = so.x < 0.0 ? -1.0 : (si.x > 0.0 ? si.x : so.y); }
  t1 = min(t1, min(sceneT, t0 + uMaxDist));
  if (t1 <= t0) return vec4(0.0, 0.0, 0.0, 1.0);

  float L = t1 - t0;
  float j = ignJitter(gl_FragCoord.xy, uFrame);

  float day = smoothstep(-0.06, 0.04, uAtmSun.y);
  vec3 lightDir = normalize(mix(uMoon.xyz, uAtmSun, day));
  float cosT = dot(dir, lightDir);

  // Calibrated to Earthwing linear sky radiance (SKY_K = 9, uAtmSunCol ~ 1.0, uAtmAmb ~ 0.05):
  // sunlit cumulus crowns render blazing luminous white; shadowed crevices render cool slate-blue.
  vec3 sunC = uAtmSunCol * (0.50 * day) + vec3(0.008, 0.012, 0.022) * uMoon.w * (1.0 - day);

  float closed = smoothstep(0.82, 1.0, uCover);
  float shapeBlend = smoothstep(0.76, 1.0, uCover);

  // Continuously stratified quadratic-warped march: j in [0, 1) spans 100% of every stratum,
  // eliminating discrete spherical shells and horizontal/diagonal slice banding at all angles including horizon flight.
  float N = max(12.0, uStepN);
  float T = 1.0, tw = 0.0, ts = 0.0, lastOd = -1.0;
  vec3 S = vec3(0.0);

  for (int i = 0; i < STEPS; i++) {
    if (float(i) >= N) break;
    float u = (float(i) + j) / N;
    float t = t0 + L * (0.14 * u + 0.86 * u * u);
    if (t >= t1) break;
    float dt = min(t1 - t, L * (0.14 + 1.72 * u) / N);

    vec3 p = dir * t;
    float h = length(O + p) - ATM_RP;
    if (h <= uBase || h >= uTop) continue;

    vec2 wx = weatherMap(p.xz + uOff);
    vec2 wetness = cloudWetness(uCover, wx.x);
    float clearWeight = wetness.x, cov = wetness.y;
    if (clearWeight <= 0.001) continue;

    // Strictly Nyquist-bandlimited detail erosion: smoothly fades to 0 as step size grows -> zero grain or slice aliasing.
    float fine = (1.0-smoothstep(95.0, 380.0, dt));
    float d = density(p, h, fine, wx, cov, clearWeight, closed, shapeBlend);

    if (uCarveN > 0 && d > 0.0) {
      float k = 1.0;
      for (int c = 0; c < 12; c++) {
        if (c >= uCarveN) break;
        vec4 cv = uCarve[c];
        k = min(k, smoothstep(cv.w * 0.35, cv.w, length(p - cv.xyz)));
      }
      d *= k;
    }

    if (d <= 0.0015) continue;

    // Real 3D volumetric extinction & micro-detail self-shadow march toward the sun/moon.
    // Cumulus are optically dense where steps are short; long far-field steps keep the thin
    // value so an opaque surface never snaps to step planes (horizontal striping).
    float sigmaT = mix(mix(0.010, 0.034, fine), 0.058, max(closed, uWeather.x));
    float extStep = sigmaT * d;
    float od = 0.0;
    if (T > 0.03) {
      if (T < 0.30 && d > 0.28 && lastOd >= 0.0) {
        od = lastOd;
      } else {
        float ls = 22.0 * (0.78 + 0.44 * j);
        vec3 q = p;
        for (int k = 0; k < LSTEPS; k++) {
          if (float(k) >= uLightSteps) break;
          q += lightDir * ls;
          float qh = length(O + q) - ATM_RP;
          if (qh >= uTop) break;
          float lFine = k < 3 ? max(0.35, fine * 0.85) : 0.0;
          od += density(q, qh, lFine, wx, cov, clearWeight, closed, shapeBlend) * ls * sigmaT;
          ls *= 2.05;
        }
        lastOd = od;
      }
    }

    float hn = clamp((h - uBase) / (uTop - uBase), 0.0, 1.0);
    float skyAccess = smoothstep(0.02, 0.82, hn);

    // 4-octave energy-conserving Hillaire multi-scattering (normalized 4*pi*HG):
    //   octave 0: crisp blazing sunlit cauliflower turrets + glowing silver-lining rim
    //   octaves 1..3: realistic multiple scattering inside thick cumulus without washing out crevice shadows
    float atten = 1.0, contrib = 1.0, ecc = 1.0;
    vec3 directScatter = vec3(0.0);
    for (int o = 0; o < MSCAT; o++) {
      if (float(o) >= uMscat) break;
      float Tl = exp(-od * atten);
      float ph = mix(hgNorm(cosT, 0.72 * ecc), hgNorm(cosT, -0.24 * ecc), 0.26);
      ph = min(ph, 3.4);
      directScatter += sunC * contrib * Tl * ph;
      // Higher octaves still see a meaningful share of the optical depth, so the
      // shadowed sides and bases of dense cumulus stay grey instead of glowing white.
      atten *= 0.42;
      contrib *= 0.45;
      ecc *= 0.50;
    }

    // Crevice powder contrast on shadowed/backlit sides without darkening sunlit crowns
    float powder = 1.0 - 0.34 * exp(-od * 1.4) * smoothstep(0.30, -0.55, cosT);
    directScatter *= powder;

    // Physical sky ambient + internal cauliflower ambient occlusion + cool slate-blue shadowed undersides:
    float localAo = mix(0.24, 1.0, skyAccess) * mix(0.52, 1.0, exp(-1.2 * d));
    vec3 shadowTint = uAtmAmb * vec3(0.88, 1.08, 1.42) * 0.82; // sculptural cool sky-blue in shaded cumulus undersides & crevices
    vec3 crownTint  = uAtmAmb * vec3(1.16, 1.15, 1.14) * 1.72; // crisp neutral-white sky fill on tops
    vec3 amb = mix(shadowTint, crownTint, skyAccess) * localAo;
    // Desaturate deep overcast decks gently toward neutral meteorological grey
    float lumAmb = dot(amb, vec3(0.2126, 0.7152, 0.0722));
    amb = mix(amb, vec3(lumAmb) * 1.05, 0.22 + 0.52 * closed);
    // Subtle ground bounce under flat LCL bases
    vec3 bounce = uAtmSunCol * vec3(0.11, 0.13, 0.15) * (0.08 * day) * (1.0 - smoothstep(0.0, 0.35, hn));

    vec3 Lsc = directScatter + amb + bounce + uAtmNight * (0.04 + 0.15 * skyAccess);
    // Opaque cumulus would otherwise saturate the tone curve: keep sunlit crowns at
    // white while the self-shadowed folds and bases resolve as grey.
    Lsc *= 0.6;
    Lsc *= 1.0 - 0.32 * uWeather.z * (1.0 - skyAccess); // dramatic dark storm undersides
    // As in FableFlight, illuminate each density sample before integrating the
    // volume. A single light lookup at mean depth misses bolts within a cloud.
    if (uFlashCount > 0.0) Lsc += cloudLightning(p);

    // Analytical Beer-Lambert step integration (exact for constant extinction across dt — removes banding!)
    float trans = exp(-extStep * dt);
    float a = T * (1.0 - trans);
    S += Lsc * a;
    ts += a * t;
    tw += a;
    T *= trans;
    if (T < 0.015) break;
  }

  if (tw < 1e-4) return vec4(0.0, 0.0, 0.0, 1.0);
  float tm = ts / tw;
  float alpha = (1.0 - T) * mix(.97,1.0,max(closed,uWeather.x)) * cloudFade(uCover) * (1.0 - smoothstep(uMaxDist * 0.55, uMaxDist, tm - t0));
  vec3 rel = dir * tm;
  vec3 col = atmAerial(atmTone(S / tw), rel);
  return vec4(col * alpha, 1.0 - alpha);
}

// High-altitude wind-sheared ice-crystal cirrus filaments (~9.5 km)
vec4 cirrus(vec3 dir, float sceneT, vec3 O) {
  float R = ATM_RP + ${CIRRUS_ALT.toFixed(1)};
  vec2 hit = atmRaySphere(O, dir, R);
  float t = length(O) < R ? hit.y : hit.x;
  if (t <= 0.0 || t > 420000.0 || t > sceneT) return vec4(0.0, 0.0, 0.0, 1.0);
  vec2 xr = (dir * t).xz, xz = xr + uOff;
  vec2 field = weatherMap(xz * 1.21 + vec2(1770.0,-2820.0));
  vec2 bend = (field - .5) * .29;
  vec2 aUV = mat2(.8,.6,-.6,.8)*xr / vec2(21600.0,12800.0) + uT2.xy + bend;
  vec2 bUV = mat2(.6,-.8,.8,.6)*xr / vec2(11200.0,7900.0) + uT2.zw - bend;
  float st = perlinWorley(textureLod(tShape, vec3(aUV.x+uEvo*.12,.37,aUV.y),0.0))*.61
           + perlinWorley(textureLod(tShape, vec3(bUV.x+.2,.61,bUV.y+.3),0.0))*.39;
  float a = smoothstep(.45,.78,st) * smoothstep(.42,.69,field.x) * .16 * cloudFade(uCover)
          * (1.0-.55*uCover) * (1.0-smoothstep(180000.0,420000.0,t));
  if (a < 0.002) return vec4(0.0, 0.0, 0.0, 1.0);
  float day = smoothstep(-0.06, 0.04, uAtmSun.y);
  vec3 lightDir = normalize(mix(uMoon.xyz, uAtmSun, day));
  float cosT = dot(dir, lightDir);
  float ph = min(3.0, mix(hgNorm(cosT, 0.62), hgNorm(cosT, -0.22), 0.3));
  vec3 lightC = uAtmSunCol * (0.34 * day) + vec3(0.008, 0.012, 0.022) * uMoon.w * (1.0 - day);
  vec3 S = lightC * (ph * 0.72 + 0.22) + uAtmAmb * 1.6 + uAtmNight * 0.16;
  vec3 col = atmAerial(atmTone(S), dir * t);
  return vec4(col * a, 1.0 - a);
}

void main() {
  vec3 dir = normalize(mat3(uCamRot) * vec3((vUv * 2.0 - 1.0) * uTan, -1.0));
  float dz = texture2D(tDepth, vUv).r;
  float sceneT = cloudSky(dz) ? 1e12 : depthW(dz) / max(dot(dir, uCamFwd), 1e-4);
  vec3 O = vec3(0.0, ATM_RP + uCamAlt, 0.0);
  vec4 c = cumulus(dir, sceneT, O);
  vec4 ci = c.a > 0.002 ? cirrus(dir, sceneT, O) : vec4(0.0, 0.0, 0.0, 1.0);
  vec4 o = vec4(c.rgb + c.a * ci.rgb, c.a * ci.a);
  // A march cut short by the aircraft or cockpit (the upsample's nearObj range) is flagged by storing the
  // transmittance as -(T + 1): it holds only the few metres in front of the jet, not the sky behind it.
  gl_FragColor = !depthSky(dz) && sceneT < ${NEAR_OBJ} ? vec4(o.rgb, -o.a - 1.0) : o;
}`;

// Single-pass depth-aware 3x3 bilateral upsample + ping-pong Temporal Accumulation (TAA) with variance clipping.
// Eliminates raymarch jitter grain completely while keeping crisp silhouette edges and zero ghosting on fast turns.
const UPSAMPLE_TAA_FS = `
uniform sampler2D tLow, tHist, tEmptyTiles;
uniform highp sampler2D tDepth;
uniform vec2 uLowRes;
uniform bool uUseEmptyTiles;
${DEPTH_GLSL}
${CLOUD_DEPTH_GLSL}
uniform float uReproj, uTaaBlend, uCamAlt, uBase, uTop;
uniform mat4 uCamRot, uPrevRotInv, uTaaPrevRotInv;
uniform vec3 uCamFwd;
uniform vec2 uTan, uPrevTan, uTaaPrevTan;
varying vec2 vUv;

const float VC_RP = 6371000.0;
vec2 vcRaySphere(vec3 o, vec3 d, float r) {
  float b = dot(o, d);
  float c = dot(o, o) - r * r;
  float disc = b * b - c;
  if (disc < 0.0) return vec2(-1.0);
  float sq = sqrt(disc);
  return vec2(-b - sq, -b + sq);
}
vec2 reprojectUv(vec2 uv, mat4 prevRotInv, vec2 prevTan) {
  vec3 d = mat3(prevRotInv) * (mat3(uCamRot) * vec3((uv * 2.0 - 1.0) * uTan, -1.0));
  return d.z < -1e-4 ? (d.xy / -d.z) / prevTan * 0.5 + 0.5 : vec2(-1.0);
}

void main() {
  float dCenter = textureLod(tDepth, vUv, 0.0).r;
  bool centerSky = cloudSky(dCenter);
  vec3 viewDir = normalize(mat3(uCamRot) * vec3((vUv * 2.0 - 1.0) * uTan, -1.0));
  float sceneT = centerSky ? 1e12 : depthW(dCenter) / max(dot(viewDir, uCamFwd), 1e-4);
  float cloudStart = 1e12;
  if (!centerSky) {
    vec3 O = vec3(0.0, VC_RP + uCamAlt, 0.0);
    vec2 si = vcRaySphere(O, viewDir, VC_RP + uBase);
    vec2 so = vcRaySphere(O, viewDir, VC_RP + uTop);
    vec2 sg = vcRaySphere(O, viewDir, VC_RP);
    float t0, t1;
    if (uCamAlt < uBase) { t0 = si.y; t1 = sg.x > 0.0 ? -1.0 : so.y; }
    else if (uCamAlt < uTop) { t0 = 0.0; t1 = si.x > 0.0 ? si.x : so.y; }
    else { t0 = max(so.x, 0.0); t1 = so.x < 0.0 ? -1.0 : (si.x > 0.0 ? si.x : so.y); }
    if (t1 > t0) cloudStart = min(cloudStart, t0);
    float rc = VC_RP + ${CIRRUS_ALT.toFixed(1)};
    vec2 hc = vcRaySphere(O, viewDir, rc);
    float tc = length(O) < rc ? hc.y : hc.x;
    if (tc > 0.0 && tc <= 420000.0) cloudStart = min(cloudStart, tc);
    // Solid surface strictly in front of the cloud layer: never bleed distant clouds over it.
    if (sceneT <= cloudStart + 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  }

  // Foreground aircraft/cockpit geometry moves with the camera rather than rotating with the sky.
  bool nearObj = !centerSky && sceneT < ${NEAR_OBJ};
  vec2 baseUv = vUv;
  if (uReproj > 0.5 && !nearObj) {
    vec2 rp = reprojectUv(vUv, uPrevRotInv, uPrevTan);
    // At the newly revealed screen edge, extend the last good sky texel
    // for one frame rather than flash a hole. Large turns force a new march.
    if (centerSky) baseUv = clamp(rp, 0.5 / uLowRes, 1.0 - 0.5 / uLowRes);
    else if (all(greaterThanEqual(rp, vec2(0.0))) && all(lessThanEqual(rp, vec2(1.0)))) baseUv = rp;
  }
  vec2 st = baseUv * uLowRes - 0.5;
  vec2 i0 = floor(st + 0.5);

  if (uUseEmptyTiles && (uTaaBlend < 0.01 || nearObj)) {
    ivec2 tile = ivec2(clamp(i0, vec2(0.0), uLowRes - 1.0)) / ${EMPTY_TILE};
    if (texelFetch(tEmptyTiles, tile, 0).r > 0.5) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  }

  float zc = centerSky ? 22.0 : log2(1.0 + depthW(dCenter));
  vec4 acc = vec4(0.0), m1 = vec4(0.0), m2 = vec4(0.0);
  vec4 nMin = vec4(1e9), nMax = vec4(-1e9);
  float ws = 0.0, nCount = 0.0;

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 c = clamp(i0 + vec2(float(i), float(j)), vec2(0.0), uLowRes - 1.0);
      vec2 cuv = (c + 0.5) / uLowRes;
      // Read the depth at the same ray in this frame, not a translated 2D offset.
      vec2 duv = cuv;
      if (uReproj > 0.5 && !nearObj) {
        vec3 ray = transpose(mat3(uCamRot)) * (transpose(mat3(uPrevRotInv)) * vec3((cuv * 2.0 - 1.0) * uPrevTan, -1.0));
        if (ray.z >= -1e-4) continue;
        duv = (ray.xy / -ray.z) / uTan * 0.5 + 0.5;
        if (!centerSky && (any(lessThan(duv, vec2(0.0))) || any(greaterThan(duv, vec2(1.0))))) continue;
        duv = clamp(duv, vec2(0.0), vec2(1.0));
      }
      float td = textureLod(tDepth, duv, 0.0).r;
      bool tapSky = cloudSky(td);
      float dz = abs((tapSky ? 22.0 : log2(1.0 + depthW(td))) - zc);
      if (!centerSky && (tapSky || (nearObj && dz > 0.45))) continue;
      vec2 dd = abs(c - st);
      float wb = max(0.0, 1.38 - dd.x) * max(0.0, 1.38 - dd.y);
      // texel centre: exact texel, and the near flag below is never blended with a neighbour
      vec4 s = texelFetch(tLow, ivec2(c), 0);
      bool tapNear = s.a < -0.5;
      if (tapNear) s.a = -s.a - 1.0;
      // Sky and distant pixels never take a march that stopped at the jet (a hole where the jet was, which with the
      // half-rate march rotated off the jet every other frame: the flicker round the aircraft against clouds), and the
      // jet never takes the sky behind it.
      if (tapNear != nearObj) continue;
      float w = wb / (0.02 + dz) + 1e-5;
      acc += s * w;
      ws += w;
      if (dz < 0.35) {
        m1 += s;
        m2 += s * s;
        nMin = min(nMin, s);
        nMax = max(nMax, s);
        nCount += 1.0;
      }
    }
  }
  vec4 cur = ws > 1e-4 ? acc / ws : vec4(0.0, 0.0, 0.0, 1.0);

  if (nearObj) {
    // Cap foreground cloud opacity by physical path length in front of the aircraft (respecting the carved cockpit/airframe bubble).
    float maxAlpha = 1.0 - exp(-0.025 * max(0.0, sceneT - cloudStart - 18.0));
    float curAlpha = clamp(1.0 - cur.a, 0.0, 1.0);
    if (curAlpha > maxAlpha) {
      float scale = curAlpha > 1e-4 ? maxAlpha / curAlpha : 0.0;
      cur = vec4(cur.rgb * scale, 1.0 - maxAlpha);
    }
  }

  if (uTaaBlend > 0.001 && !nearObj && nCount >= 3.0) {
    vec2 hUv = reprojectUv(vUv, uTaaPrevRotInv, uTaaPrevTan);
    if (hUv.x > 0.002 && hUv.x < 0.998 && hUv.y > 0.002 && hUv.y < 0.998) {
      vec4 hist = textureLod(tHist, hUv, 0.0);
      vec4 mean = m1 / nCount;
      vec4 sigma = sqrt(max(vec4(0.0), m2 / nCount - mean * mean));
      // Salvi/Karis variance clipping: silky temporal convergence with zero ghosting on fast turns
      vec4 lo = max(nMin, mean - sigma * 1.45);
      vec4 hi = min(nMax, mean + sigma * 1.45);
      vec4 clamped = clamp(hist, lo, hi);
      // Reduce history weight slightly across steep depth discontinuities (cockpit/horizon edge)
      float edgeAtten = smoothstep(3.0, 8.5, nCount);
      cur = mix(cur, clamped, uTaaBlend * edgeAtten);
    }
  }

  gl_FragColor = cur;
}`;

const EVO_SECONDS = 300;
const marchSteps = (steps, camAlt, base, top) => {
  const d = Math.max(base - camAlt, camAlt - top, 0);
  const k = Math.min(1, Math.max(0, (d - 2000) / 13000));
  return Math.max(12, Math.round(steps * (1 - 0.5 * k * k * (3 - 2 * k))));
};

class VolumetricClouds {
  constructor(renderer) {
    this.anchor = new THREE.Vector2();
    this.evo0 = 0;
    this.renderer = renderer;
    this.w = 1;
    this.h = 1;
    this.scale = 0.5;
    this.steps = 0;
    this.lightSteps = 0;
    this.lowRT = new THREE.WebGLRenderTarget(1, 1, { type: 1016, depthBuffer: false });
    this.outRTs = [
      new THREE.WebGLRenderTarget(1, 1, { type: 1016, depthBuffer: false }),
      new THREE.WebGLRenderTarget(1, 1, { type: 1016, depthBuffer: false }),
    ];
    this._histIdx = 0;
    this.outRT = this.outRTs[0];
    this._taaValid = false;
    this._frame = 0;
    this._taaPrevRotInv = new THREE.Matrix4();
    this._taaPrevTan = new THREE.Vector2(1, 1);
    this._lastCamXZ = new THREE.Vector2(NaN, NaN);
    this._lastCover = NaN;
    this._lastBase = NaN;

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.march = null;
    this.tex = null;
    this.emptyRT = new THREE.WebGLRenderTarget(1, 1, {
      format: THREE.RedFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    this.emptyMat = new THREE.ShaderMaterial({
      uniforms: { tLow: { value: this.lowRT.texture } },
      vertexShader: VS,
      fragmentShader: emptyCloudTiles,
      depthTest: false,
      depthWrite: false,
    });
    this.up = new THREE.ShaderMaterial({
      uniforms: {
        tLow: { value: null },
        tHist: { value: null },
        tEmptyTiles: { value: this.emptyRT.texture },
        uUseEmptyTiles: { value: false },
        tDepth: { value: null },
        uLowRes: { value: new THREE.Vector2() },
        uDepthK: { value: new THREE.Vector2(1, 0) },
        uCloudMinDist: { value: 0 },
        uReproj: { value: 0 },
        uTaaBlend: { value: 0 },
        uCamAlt: { value: 0 },
        uBase: { value: 1800 },
        uTop: { value: 3400 },
        uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
        uCamRot: { value: new THREE.Matrix4() },
        uPrevRotInv: { value: new THREE.Matrix4() },
        uTaaPrevRotInv: { value: new THREE.Matrix4() },
        uTan: { value: new THREE.Vector2(1, 1) },
        uPrevTan: { value: new THREE.Vector2(1, 1) },
        uTaaPrevTan: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: VS,
      fragmentShader: UPSAMPLE_TAA_FS,
      depthTest: false,
      depthWrite: false,
    });
    this.noiseBusy = false;
    this.carve = Array.from({ length: 12 }, () => new THREE.Vector4());
    this.carveN = 0;
    this.nativeW = 0;
    this.nativeH = 0;
    this.halfRate = false;
    this.marches = 0;
    this._skip = false;
    this._last = null;
    this._prevRotInv = new THREE.Matrix4();
    this._prevTan = new THREE.Vector2(1, 1);
    this._lastW = 0;
    this._lastH = 0;
  }

  _sizeLow() {
    const k = this.nativeW ? Math.min(1, this.nativeW / this.w) : 1;
    this.lowRT.setSize(
      Math.max(1, Math.round(this.w * this.scale * k)),
      Math.max(1, Math.round(this.h * this.scale * k)),
    );
  }

  _noise(renderer = null) {
    if (this.tex || this.noiseBusy) return;
    this.noiseBusy = true;
    let finished = false, timer = null;
    const done = (d) => {
      if (finished) return;
      finished = true;
      if (timer) { clearTimeout(timer); timer = null; }
      const shape = tex4(d.shape, 64), detail = tex3(d.detail, 32);
      this.tex = { shape, detail };
      if (this.march) {
        this.march.uniforms.tShape.value = shape;
        this.march.uniforms.tDetail.value = detail;
      }
      // Pre-upload the 3D noise textures in two separate idle ticks when a renderer is available so turning clouds on has zero upload hitch.
      const r = renderer || this._preloadRenderer;
      if (r && typeof r.initTexture === 'function') {
        const step = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 600 }) : setTimeout(fn, 16));
        step(() => { try { r.initTexture(shape); } catch {} step(() => { try { r.initTexture(detail); } catch {} }); });
      }
      this.noiseBusy = false;
      this._taaValid = false;
    };
    try {
      const w = new Worker(new URL('./cloud-noise-worker.js', import.meta.url), { type: 'module' });
      const fallback = () => { try { w.terminate(); } catch {} done(makeCloudNoise()); };
      timer = setTimeout(fallback, 15000);
      w.onmessage = (e) => {
        const d = e.data;
        try { w.terminate(); } catch {}
        done(d && !d.error && d.shape && d.detail ? d : makeCloudNoise());
      };
      w.onerror = w.onmessageerror = fallback;
      w.postMessage({ base: import.meta.env?.BASE_URL || '/', wasmModule: getCloudNoiseWasmModule() });
    } catch {
      done(makeCloudNoise());
    }
  }

  preload(renderer) {
    this._preloadRenderer = renderer || null;
    if (!this.march) this.setQuality({});
    this._noise(renderer);
  }

  invalidateHistory() { this._taaValid = false; }
  setQuality({ scale = 0.5, steps = 48, lightSteps = 6, mscat = 4, maxDist = MAX_DIST } = {}) {
    this.scale = scale;
    this.steps = Math.max(12, Math.min(64, Math.round(steps || 48)));
    this.lightSteps = Math.max(3, Math.min(8, Math.round(lightSteps || 6)));
    this.mscat = Math.max(2, Math.min(4, Math.round(mscat || 4)));
    this.maxDist = Math.max(25000, Math.min(MAX_DIST, maxDist || MAX_DIST));
    if (!this.march) {
      this.march = new THREE.ShaderMaterial({
        defines: { STEPS: 64, LSTEPS: 8, MSCAT: 4 },
        uniforms: {
          ...ATMOS_UNIFORMS,
          tDepth: { value: null },
          tShape: { value: this.tex?.shape || (this._dummy4 ||= tex4(new Uint8Array([128, 128, 128, 128]), 1)) },
          tDetail: { value: this.tex?.detail || (this._dummy3 ||= tex3(new Uint8Array([128, 128, 128, 128]), 1)) },
          uProjInv: { value: new THREE.Matrix4() },
          uCamRot: { value: new THREE.Matrix4() },
          uCamFwd: { value: new THREE.Vector3() },
          uTan: { value: new THREE.Vector2() },
          uOff: { value: new THREE.Vector2() },
          uWindDir: { value: new THREE.Vector2(0.8, 0.6) },
          uT0: { value: new THREE.Vector4() },
          uT1: { value: new THREE.Vector4() },
          uT2: { value: new THREE.Vector4() },
          uDepthK: { value: new THREE.Vector2(1, 0) },
          uCloudMinDist: { value: 0 },
          uCamAlt: { value: 0 },
          uBase: { value: 2000 },
          uTop: { value: 3500 },
          uCover: { value: 0.3 },
          uEvo: { value: 0 },
          uStepN: { value: this.steps },
          uLightSteps: { value: this.lightSteps },
          uMscat: { value: this.mscat },
          uMaxDist: { value: this.maxDist },
          uFrame: { value: 0 },
          uWeather: { value: new THREE.Vector4(0, 50000, 0, 0) },
          uMoon: { value: new THREE.Vector4(0, -1, 0, 0) },
          uCarveN: { value: 0 },
          uCarve: { value: this.carve },
        },
        vertexShader: VS,
        fragmentShader: MARCH_FS,
        depthTest: false,
        depthWrite: false,
      });
    }
    this._sizeLow();
    this._taaValid = false;
    this._last = null;
    this._skip = false;
  }

  setScale(s) {
    this.scale = Math.max(0.25, Math.min(1, s));
    this._sizeLow();
    this._taaValid = false;
    this._last = null;
    this._skip = false;
  }

  setSize(w, h) {
    this.w = w;
    this.h = h;
    this._sizeLow();
    this.outRTs[0].setSize(w, h);
    this.outRTs[1].setSize(w, h);
    this._taaValid = false;
  }

  setCarve(pts) {
    this.carveN = Math.min(12, pts.length);
    for (let i = 0; i < this.carveN; i++) this.carve[i].copy(pts[i]);
  }

  setAnchor(a, evo0 = 0) {
    this.anchor.copy(a);
    this.evo0 = evo0;
    this._taaValid = false;
    this._last = null;
    this._skip = false;
  }

  // Shift anchor alongside a floating-origin rebase so camXZ + anchor stays exact and TAA history stays valid.
  shiftAnchor(dx, dz) {
    this.anchor.x += dx;
    this.anchor.y += dz;
    if (Number.isFinite(this._lastCamXZ.x)) {
      this._lastCamXZ.x -= dx;
      this._lastCamXZ.y -= dz;
    }
  }

  render(
    renderer,
    {
      camera,
      depthTexture,
      camAlt,
      camXZ,
      coverage,
      base,
      time,
      wind,
      drift,
      moonDir,
      moonBright = 0,
      weather,
      emptyTiles = false,
    },
    weatherOverride,
  ) {
    if (!this.march) this.setQuality({});
    if (!this.tex) {
      this._noise();
      return null;
    }

    const wx = visualWeather(weatherOverride ?? weather, coverage);
    const cov = wx.cover;
    const prevRT = renderer.getRenderTarget();
    const u = this.march.uniforms;
    const up = this.up.uniforms;
    const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const tanX = tanY * camera.aspect;
    const top = cloudTop(base, cov);
    // Keep uninterrupted sky radiance behind nearby solid geometry when it
    // cannot be intersecting cloud. Composite with exact scene depth later.
    const foregroundDepth = cloudForegroundDepth(camAlt, base, top, tanX, tanY);
    this.foregroundDepth = foregroundDepth;
    const lowW = this.lowRT.width;
    const lowH = this.lowRT.height;
    const flashVal = Number(ATMOS_UNIFORMS.uWxFlash?.value || 0);
    const wxSig = `${cov.toFixed(4)}:${wx.precip.toFixed(4)}:${wx.storm.toFixed(4)}:${Math.round(wx.visibility)}:${Math.round(base)}:${flashVal.toFixed(3)}`;

    up.uCamRot.value.extractRotation(camera.matrixWorld);
    // Half-rate is for gentle parallax, not abrupt camera changes or zooms.
    const last = this._prevRotInv.elements, cur = up.uCamRot.value.elements;
    const poseDot = Math.min(last[2] * cur[8] + last[6] * cur[9] + last[10] * cur[10],
      last[1] * cur[4] + last[5] * cur[5] + last[9] * cur[6]);
    const reuse =
      this.halfRate &&
      poseDot > 0.9986 && Math.abs(tanY - this._prevTan.y) < .03 && Math.abs(tanX - this._prevTan.x) < .03 &&
      this._skip &&
      !ATMOS_UNIFORMS.uFlashCount.value &&
      !this._flashWasActive &&
      this._last === wxSig &&
      this._lastW === lowW &&
      this._lastH === lowH &&
      Math.abs(foregroundDepth - this._lastForeground) < 10 &&
      !this.carveN;
    this._skip = this.halfRate ? !reuse : false;

    if (!reuse) {
      this._frame = (this._frame + 1) & 1023;
      u.tDepth.value = depthTexture;
      u.tShape.value = this.tex.shape;
      u.tDetail.value = this.tex.detail;
      u.uProjInv.value.copy(camera.projectionMatrixInverse);
      u.uCamRot.value.extractRotation(camera.matrixWorld);
      u.uCamFwd.value.set(0, 0, -1).applyMatrix4(u.uCamRot.value);
      u.uTan.value.set(tanX, tanY);
      const ox = camXZ.x + this.anchor.x - (drift ? drift.x : wind.x * time);
      const oz = camXZ.y + this.anchor.y - (drift ? drift.y : wind.y * time);
      u.uOff.value.set(ox, oz);
      const wLen = Math.hypot(wind.x, wind.y);
      if (wLen > 0.2) u.uWindDir.value.set(wind.x / wLen, wind.y / wLen);
      setTexOffsets(u, ox, oz);
      depthK(camera, isReversed(renderer), u.uDepthK.value);
      u.uCamAlt.value = camAlt;
      u.uBase.value = base;
      u.uTop.value = top;
      u.uCloudMinDist.value = this._lastForeground = foregroundDepth;
      u.uCover.value = cov;
      u.uStepN.value = marchSteps(this.steps, camAlt, base, u.uTop.value);
      u.uLightSteps.value = this.lightSteps || 6;
      u.uMscat.value = this.mscat || 4;
      u.uMaxDist.value = this.maxDist || MAX_DIST;
      u.uFrame.value = this._frame;
      u.uEvo.value = (((this.evo0 + time / EVO_SECONDS) % EVO_PERIOD) + EVO_PERIOD) % EVO_PERIOD;
      u.uWeather.value.set(wx.precip, wx.visibility, wx.storm, base);
      if (moonDir) u.uMoon.value.set(moonDir.x, moonDir.y, moonDir.z, moonBright);
      else u.uMoon.value.set(0, -1, 0, 0);
      u.uCarveN.value = this.carveN;
      this.quad.material = this.march;
      renderer.setRenderTarget(this.lowRT);
      renderer.render(this.quad, this.cam);
      this.marches++;
      this._last = wxSig;
      this._lastW = lowW;
      this._lastH = lowH;
      this._prevRotInv.copy(u.uCamRot.value).invert();
      this._prevTan.set(tanX, tanY);
    }

    const useEmpty = Boolean(emptyTiles && lowW >= EMPTY_TILE && lowH >= EMPTY_TILE);
    if (useEmpty) {
      const ew = Math.ceil(lowW / EMPTY_TILE);
      const eh = Math.ceil(lowH / EMPTY_TILE);
      if (this.emptyRT.width !== ew || this.emptyRT.height !== eh) this.emptyRT.setSize(ew, eh);
      this.quad.material = this.emptyMat;
      renderer.setRenderTarget(this.emptyRT);
      renderer.render(this.quad, this.cam);
    }

    // Invalidate TAA history on camera teleports or sudden weather jumps
    const movedFar = Number.isFinite(this._lastCamXZ.x) && Math.hypot(camXZ.x - this._lastCamXZ.x, camXZ.y - this._lastCamXZ.y) > 450;
    const wxJump = Number.isFinite(this._lastCover) && (Math.abs(cov - this._lastCover) > 0.04 || Math.abs(base - this._lastBase) > 120);
    if (movedFar || wxJump) this._taaValid = false;

    const prevRTIdx = this._histIdx;
    const nextRTIdx = 1 - prevRTIdx;
    const histRT = this.outRTs[prevRTIdx];
    const targetRT = this.outRTs[nextRTIdx];

    up.tLow.value = this.lowRT.texture;
    up.tHist.value = histRT.texture;
    up.uUseEmptyTiles.value = useEmpty;
    up.tDepth.value = depthTexture;
    up.uLowRes.value.set(lowW, lowH);
    depthK(camera, isReversed(renderer), up.uDepthK.value);
    up.uReproj.value = reuse ? 1 : 0;
    up.uCloudMinDist.value = foregroundDepth;
    // A flash is shorter than the temporal history: blending it would both
    // dim the stroke and leave a bright cloud ghost after it expires.
    const flashActive = ATMOS_UNIFORMS.uFlashCount.value > 0;
    up.uTaaBlend.value = this._taaValid && !flashActive && !this._flashWasActive ? (this.halfRate ? 0.80 : 0.86) : 0.0;
    this._flashWasActive = flashActive;
    up.uCamAlt.value = camAlt;
    up.uBase.value = base;
    up.uTop.value = top;
    up.uCamFwd.value.set(0, 0, -1).applyMatrix4(up.uCamRot.value);
    up.uPrevRotInv.value.copy(this._prevRotInv);
    up.uTaaPrevRotInv.value.copy(this._taaPrevRotInv);
    up.uTan.value.set(tanX, tanY);
    up.uPrevTan.value.copy(this._prevTan);
    up.uTaaPrevTan.value.copy(this._taaPrevTan);

    this.quad.material = this.up;
    renderer.setRenderTarget(targetRT);
    renderer.render(this.quad, this.cam);

    this._histIdx = nextRTIdx;
    this.outRT = targetRT;
    this._taaPrevRotInv.copy(up.uCamRot.value).invert();
    this._taaPrevTan.set(tanX, tanY);
    this._lastCamXZ.copy(camXZ);
    this._lastCover = cov;
    this._lastBase = base;
    this._taaValid = true;

    renderer.setRenderTarget(prevRT);
    return this.outRT.texture;
  }

  densityAt(y, cover, base, time = 0) {
    if (!this.tex || !this.march || cover <= MIN_CLOUD_COVER) return 0;
    const top = cloudTop(base, cover);
    const hn = (y - base) / (top - base);
    if (hn <= 0 || hn >= 1) return 0;

    const u = this.march.uniforms;
    const ox = u.uOff.value.x;
    const oz = u.uOff.value.y;
    const evo = (((this.evo0 + time / EVO_SECONDS) % EVO_PERIOD) + EVO_PERIOD) % EVO_PERIOD;
    const h21 = (x, z) => {
      let a = (x * 0.1031) % 1; if (a < 0) a += 1;
      let b = (z * 0.103) % 1; if (b < 0) b += 1;
      const k = a * (b + 33.33) + b * (a + 33.33);
      return (((a + k) + (b + k)) * (a + k)) % 1;
    };
    const vn = (x, z) => {
      const ix = Math.floor(x), iz = Math.floor(z);
      let fx = x - ix, fz = z - iz;
      fx *= fx * (3 - 2 * fx); fz *= fz * (3 - 2 * fz);
      const a = h21(ix, iz), b = h21(ix + 1, iz), c = h21(ix, iz + 1), d = h21(ix + 1, iz + 1);
      return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
    };
    const ss = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

    const px = ox / 24000, pz = oz / 24000;
    const wv = 0.30 * vn(ox / 105000 + 19, oz / 105000 + 19) + 0.30 * vn(px, pz)
             + 0.24 * vn(px * 2.6 + 7.1, pz * 2.6 + 2.3) + 0.16 * vn(px * 5.8 + 3.3, pz * 5.8 + 9.7);
    const ctype = Math.max(0, Math.min(1, 0.55 * vn(ox / 16000 + 13.7, oz / 16000 + 5.1) + 0.45 * vn(ox / 6800 + 2.9, oz / 6800 + 17.4)));
    const closed = ss(0.82, 1.0, cover);
    const clearLo = 0.37 - 0.05 * ss(0.84, 1.0, cover);
    const clearWeight = (1 - closed) * ss(clearLo, clearLo + 0.10, wv) + closed;
    if (clearWeight <= 0.001) return 0;

    const baseGrad = ss(0, 0.095, hn);
    const maxH = (1 - closed) * (0.62 + 0.38 * ss(0.15, 0.80, ctype)) + closed * 0.96;
    const hGrad = baseGrad * (1 - ss(maxH * 0.68, maxH, hn));
    if (hGrad <= 0.001) return 0;

    const D = this.tex.shape.image.data;
    const N = 64;
    const C = D.length >= 4 * N * N * N ? 4 : 1;
    const pw = (x, yy, z) => {
      const wrap = (v) => (((v % 1) + 1) % 1) * N;
      const fx = wrap(x), fy = wrap(yy), fz = wrap(z);
      const x0 = fx | 0, y0 = fy | 0, z0 = fz | 0;
      const x1 = (x0 + 1) & 63, y1 = (y0 + 1) & 63, z1 = (z0 + 1) & 63;
      const tx = fx - x0, ty = fy - y0, tz = fz - z0;
      const sampleCh = (ch) => {
        const at = (i, j, k) => D[(i + N * (j + N * k)) * C + ch] / 255;
        const a = at(x0, y0, z0) * (1 - tx) + at(x1, y0, z0) * tx;
        const b = at(x0, y1, z0) * (1 - tx) + at(x1, y1, z0) * tx;
        const c = at(x0, y0, z1) * (1 - tx) + at(x1, y0, z1) * tx;
        const d = at(x0, y1, z1) * (1 - tx) + at(x1, y1, z1) * tx;
        return (a * (1 - ty) + b * ty) * (1 - tz) + (c * (1 - ty) + d * ty) * tz;
      };
      const r = sampleCh(0);
      if (C < 4) return r;
      const w = 0.625 * sampleCh(1) + 0.25 * sampleCh(2) + 0.125 * sampleCh(3);
      const lo = (1 - w) * 0.62;
      return Math.max(0, Math.min(1, (r - lo) / Math.max(0.38, 1 - lo)));
    };

    const wx = ox + wv * 4600, wz = oz + wv * 3400;
    const rx = 0.8 * wx - 0.6 * wz, rz = 0.6 * wx + 0.8 * wz;
    const s = pw(wx / 3600, y / 2800 - evo * 0.55, wz / 3600) * 0.68
            + pw(rx / 8400 + 0.37, y / 4800 + 0.37 - evo * 0.35, rz / 8400 + 0.37) * 0.32;

    let wvc = ss(0.28, 0.78, wv);
    wvc = wvc * wvc * (3 - 2 * wvc);
    const cov = (1 - closed) * Math.min(1, Math.max(0, cover * (0.30 + 1.55 * wvc))) + closed;
    const shapeBlend = ss(0.76, 1.0, cover);
    const baseShape = ((1 - closed) * s + closed * (0.38 + 0.62 * s)) * hGrad;
    const thresh = (1 - closed) * (1 - cov);
    let d = Math.max(0, Math.min(1, (baseShape - thresh * 0.52) / Math.max(0.18, 1 - thresh * 0.52)));
    d = ss(0, 0.72, d) * clearWeight;
    const lwc = 0.58 + 0.80 * ss(0.05, 0.65, hn);
    return Math.min(1, Math.max(0, d * lwc * cloudBodyDensity(1, hn, cov) + d * lwc * 0.5));
  }

  dispose() {
    this.lowRT.dispose();
    this.outRTs[0].dispose();
    this.outRTs[1].dispose();
    this.emptyRT.dispose();
    this.emptyMat.dispose();
    this.up.dispose();
    this.quad.geometry.dispose();
    if (this.march) this.march.dispose();
    if (this.tex) {
      this.tex.shape.dispose();
      this.tex.detail.dispose();
    }
  }
}

export { VolumetricClouds, EVO_SECONDS, marchSteps, setTexOffsets };

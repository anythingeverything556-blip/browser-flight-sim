import * as THREE from 'three';
import { R_EARTH } from './geo.js';
import { FLASH_LIGHT_GLSL } from './weather-visuals.js';

// Single-scattering Rayleigh + Mie + ozone atmosphere (Bruneton/Hillaire coefficients) on a spherical Earth.
// The JS functions here are the CPU twin of the GLSL below: they give the sun colour, ambient light and fog colour
// for lighting, while the GPU ray-marches a small sky LUT (see sky.js) that the sky dome, terrain, water and clouds sample.
export const RP = R_EARTH, RT = R_EARTH + 1e5;
export const MIE_BOOST = 1.45; // modest continental aerosol load; visibility still controls weather extinction
export const SKY_K = 9; // scene radiance (sun irradiance = 1) -> display exposure
const BR = [5.802e-6, 13.558e-6, 33.1e-6], HR = 8000, BMS = 3.996e-6, BME = 4.44e-6, HM = 1200, BO = [0.65e-6, 1.881e-6, 0.085e-6], GM = 0.8;

const rsph = (oy, dx, dy, dz, r, ox = 0, oz = 0) => {
  const b = ox * dx + oy * dy + oz * dz, c = ox * ox + oy * oy + oz * oz - r * r, D = b * b - c;
  if (D < 0) return null;
  const s = Math.sqrt(D);
  return [-b - s, -b + s];
};
const edges = (n) => { const e = new Float64Array(n + 1); for (let i = 0; i <= n; i++) e[i] = (i / n) ** 2; return e; };
const E_SUN = edges(10), E_VIEW = edges(32);

// transmittance of sunlight from point p along unit vector s (zero when the planet is in the way)
export function sunTrans(px, py, pz, sx, sy, sz, mie, out) {
  const g = rsph(py, sx, sy, sz, RP, px, pz);
  if (g && g[0] > 0) { out[0] = out[1] = out[2] = 0; return out; }
  const t1 = rsph(py, sx, sy, sz, RT, px, pz)[1];
  let oR = 0, oM = 0, oO = 0;
  for (let i = 0; i < 10; i++) {
    const t = (E_SUN[i] + E_SUN[i + 1]) * 0.5 * t1, dt = (E_SUN[i + 1] - E_SUN[i]) * t1;
    const h = Math.hypot(px + sx * t, py + sy * t, pz + sz * t) - RP;
    oR += Math.exp(-h / HR) * dt; oM += Math.exp(-h / HM) * dt; oO += Math.max(0, 1 - Math.abs(h - 25000) / 15000) * dt;
  }
  for (let k = 0; k < 3; k++) out[k] = Math.exp(-(BR[k] * oR + BME * mie * oM + BO[k] * oO));
  return out;
}
export const sunColor = (alt, sunEl, mie, out = [0, 0, 0]) => sunTrans(0, RP + Math.max(alt, 2), 0, Math.cos(sunEl), Math.sin(sunEl), 0, mie, out);

// scene-referred sky radiance at altitude h for elevation el and azimuth phi measured from the sun
const tv = [0, 0, 0];
export function skyRadiance(h, el, phi, sunEl, mie, out = [0, 0, 0]) {
  const oy = RP + h, ce = Math.cos(el), dx = ce * Math.cos(phi), dy = Math.sin(el), dz = ce * Math.sin(phi);
  const sx = Math.cos(sunEl), sy = Math.sin(sunEl), cosT = dx * sx + dy * sy;
  const g = rsph(oy, dx, dy, dz, RP), rt = rsph(oy, dx, dy, dz, RT);
  const tmax = g && g[0] > 0 ? g[0] : rt ? rt[1] : 0;
  const pR = 3 / (16 * Math.PI) * (1 + cosT * cosT);
  const pM = 3 / (8 * Math.PI) * ((1 - GM * GM) / (2 + GM * GM)) * (1 + cosT * cosT) / Math.pow(1 + GM * GM - 2 * GM * cosT, 1.5);
  let oR = 0, oM = 0, oO = 0;
  out[0] = out[1] = out[2] = 0;
  for (let i = 0; i < 32; i++) {
    const t = (E_VIEW[i] + E_VIEW[i + 1]) * 0.5 * tmax, dt = (E_VIEW[i + 1] - E_VIEW[i]) * tmax;
    const px = dx * t, py = oy + dy * t, pz = dz * t, hh = Math.hypot(px, py, pz) - RP;
    const dR = Math.exp(-hh / HR) * dt, dM = Math.exp(-hh / HM) * dt, dO = Math.max(0, 1 - Math.abs(hh - 25000) / 15000) * dt;
    oR += dR; oM += dM; oO += dO;
    sunTrans(px, py, pz, sx, sy, 0, mie, tv);
    for (let k = 0; k < 3; k++) {
      const tr = Math.exp(-(BR[k] * oR + BME * mie * oM + BO[k] * oO));
      out[k] += tr * tv[k] * (BR[k] * dR * pR + BMS * mie * dM * pM);
    }
  }
  const tail = twilightRadiance(h, el, phi, sunEl);
  for (let k = 0; k < 3; k++) out[k] += tail[k];
  return out;
}

// A low-energy multiple-scattering tail fills the single-scatter model's abrupt
// civil-twilight cutoff. Directional warmth stays near the solar horizon; the
// zenith and anti-solar sky remain blue. CPU/GLSL twins keep fog/PMREM consistent.
export function twilightRadiance(alt, el, phi, sunEl) {
  const deg = sunEl * 180 / Math.PI;
  const smooth = (a, b, x) => { const q = Math.max(0, Math.min(1, (x - a) / (b - a))); return q * q * (3 - 2 * q); };
  const strength = smooth(-16, -3, deg) * (1 - smooth(-1, 4, deg)) * Math.exp(-Math.max(0, alt) / 40000);
  const h = Math.max(0, el - horizonAngle(alt));
  const toward = Math.max(0, Math.cos(phi)) ** 5;
  const away = Math.max(0, -Math.cos(phi)) ** 3;
  const solarBand = Math.exp(-h / 0.105) * toward;
  // The anti-solar Belt of Venus sits ABOVE Earth's blue shadow, not on the
  // horizon itself. It fades before deep twilight; no all-around pink ring.
  const belt = Math.exp(-(((h - 0.105) / 0.065) ** 2)) * away * smooth(-11, -5, deg);
  const zenith = 0.65 + 0.35 * smooth(0, 0.65, h);
  return [0, 1, 2].map(k => strength * (
    [0.0015, 0.0030, 0.0072][k] * zenith +
    [0.0140, 0.0045, 0.0008][k] * solarBand +
    [0.0025, 0.0007, 0.0018][k] * belt));
}

// cosine-weighted mean sky radiance over the upper hemisphere (what an up-facing surface receives, per steradian)
export function skyAmbient(h, sunEl, mie, out = [0, 0, 0]) {
  const els = [80, 55, 35, 20, 8], w = [0.147, 0.353, 0.287, 0.157, 0.056], tmp = [0, 0, 0];
  out[0] = out[1] = out[2] = 0;
  for (let i = 0; i < els.length; i++) for (const ph of [30, 90, 150]) {
    skyRadiance(h, els[i] * Math.PI / 180, ph * Math.PI / 180, sunEl, mie, tmp);
    for (let k = 0; k < 3; k++) out[k] += tmp[k] * w[i] / 3;
  }
  return out;
}

// Display transform: AgX (Troy Sobotka) with a "punchy" look (MIT, src/shaders/post.wgsl): highlights roll
// off toward white instead of skewing hue, shadows keep a long toe, plus a mid-grey-pivoted S-curve and a little more
// colour. Scale convention as before (scene radiance * scale, scale including three's 1/0.6): AgX(x) matches the old
// ACES(x / 0.6) at mid-grey, so overall brightness and exposure stay where they were.
// Matrices are column-major, as GLSL mat3() takes them.
const AGX_IN = [0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104];
const AGX_OUT = [1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116];
export const AGX_LO = -12.47393, AGX_HI = 4.026069, AGX_CONTRAST = 0.45, AGX_SAT = 1.2, AGX_SCALE = 0.6;
const AGX_POLY = [-0.00232, 0.1191, 0.4298, -6.868, 31.96, -40.14, 15.5]; // degree 0..6
const LUMA = [0.2126, 0.7152, 0.0722];
const mul3 = (m, v) => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const agxPoly = (x) => { let y = 0; for (let k = 6; k >= 0; k--) y = y * x + AGX_POLY[k]; return y; };
// scene-linear in, linear display out (0..1)
export function agxLook(c) {
  let v = mul3(AGX_IN, c.map((x) => Math.max(x, 1e-10)));
  v = v.map((x) => clamp01(agxPoly((Math.min(AGX_HI, Math.max(AGX_LO, Math.log2(x))) - AGX_LO) / (AGX_HI - AGX_LO))));
  v = v.map((x) => x + (x * x * (3 - 2 * x) - x) * AGX_CONTRAST);
  const l = LUMA[0] * v[0] + LUMA[1] * v[1] + LUMA[2] * v[2];
  return mul3(AGX_OUT, v.map((x) => l + (x - l) * AGX_SAT)).map((x) => clamp01(x) ** 2.2);
}
export function tone(c, scale) { const k = scale * AGX_SCALE; return agxLook([c[0] * k, c[1] * k, c[2] * k]); }
// Display (linear) back to scene-linear for agxLook. Exact where agxLook did not clip.
export function agxInverse(d) {
  let v = d.map((x) => clamp01(x) ** (1 / 2.2));
  v = mul3(AGX_OUT_INV, v).map(clamp01);
  const l = LUMA[0] * v[0] + LUMA[1] * v[1] + LUMA[2] * v[2];
  v = v.map((x) => clamp01(l + (x - l) / AGX_SAT));
  v = v.map((y) => newton(y, (x) => x + (x * x * (3 - 2 * x) - x) * AGX_CONTRAST, (x) => 1 + (6 * x - 6 * x * x - 1) * AGX_CONTRAST, 4));
  v = v.map((y) => { let a = 0, b = 1; for (let i = 0; i < 16; i++) { const m = 0.5 * (a + b); if (agxPoly(m) < y) a = m; else b = m; } return 0.5 * (a + b); }); // monotonic on [0, 1]: bisection
  return mul3(AGX_IN_INV, v.map((x) => 2 ** (x * (AGX_HI - AGX_LO) + AGX_LO)));
}
function newton(y, f, df, n) { let x = y; for (let i = 0; i < n; i++) x = clamp01(x - (f(x) - y) / Math.max(df(x), 0.05)); return x; }
function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
const AGX_IN_INV = inv3(AGX_IN), AGX_OUT_INV = inv3(AGX_OUT);
const glm = (m) => `mat3(${m.map((x) => x.toPrecision(15)).join(', ')})`;
const glp = (x) => x.toFixed(7);
// GLSL twin of agxLook; also installed as three's CustomToneMapping (installAgxToneMapping) so lit three.js
// materials and the custom terrain, sky and cloud shaders share one curve.
export const AGX_GLSL = `
#ifndef AGX_LOOK
#define AGX_LOOK
vec3 agxPoly(vec3 x) { vec3 x2 = x * x, x4 = x2 * x2; return ${glp(AGX_POLY[6])} * x4 * x2 + ${glp(AGX_POLY[5])} * x4 * x + ${glp(AGX_POLY[4])} * x4 + ${glp(AGX_POLY[3])} * x2 * x + ${glp(AGX_POLY[2])} * x2 + ${glp(AGX_POLY[1])} * x + ${glp(AGX_POLY[0])}; }
vec3 agxLook(vec3 c) {
  vec3 v = ${glm(AGX_IN)} * max(c, vec3(1e-10));
  v = clamp(agxPoly((clamp(log2(v), ${glp(AGX_LO)}, ${glp(AGX_HI)}) - ${glp(AGX_LO)}) * ${glp(1 / (AGX_HI - AGX_LO))}), 0.0, 1.0);
  v = mix(v, v * v * (3.0 - 2.0 * v), ${glp(AGX_CONTRAST)});
  float l = dot(v, vec3(${LUMA.join(', ')}));
  v = clamp(${glm(AGX_OUT)} * (l + (v - l) * ${glp(AGX_SAT)}), 0.0, 1.0);
  return pow(v, vec3(2.2));
}
#endif`;
// GLSL twin of agxInverse (reflection capture: terrain display colour back to scene radiance)
export const AGX_INV_GLSL = `
vec3 agxInverse(vec3 d) {
  vec3 v = clamp(${glm(AGX_OUT_INV)} * pow(clamp(d, 0.0, 1.0), vec3(${glp(1 / 2.2)})), 0.0, 1.0);
  float l = dot(v, vec3(${LUMA.join(', ')}));
  vec3 y = clamp(l + (v - l) * ${glp(1 / AGX_SAT)}, 0.0, 1.0);
  vec3 x = y;
  for (int i = 0; i < 4; i++) x = clamp(x - (x + (x * x * (3.0 - 2.0 * x) - x) * ${glp(AGX_CONTRAST)} - y) / max(1.0 + (6.0 * x - 6.0 * x * x - 1.0) * ${glp(AGX_CONTRAST)}, vec3(0.05)), 0.0, 1.0);
  y = x;
  vec3 a = vec3(0.0), b = vec3(1.0); // the curve is monotonic on [0, 1]: bisection
  for (int i = 0; i < 16; i++) { x = 0.5 * (a + b); bvec3 lo = lessThan(agxPoly(x), y); a = mix(a, x, vec3(lo)); b = mix(x, b, vec3(lo)); }
  x = 0.5 * (a + b);
  return ${glm(AGX_IN_INV)} * exp2(x * ${glp(AGX_HI - AGX_LO)} + ${glp(AGX_LO)});
}`;
// three's tone mapping for lit materials: same curve as atmTone (three multiplies by toneMappingExposure, and its ACES
// divided by 0.6 inside, which agxLook's mid-grey match already absorbs). Call before any material compiles.
export function installAgxToneMapping() {
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment, re = /vec3 CustomToneMapping\( vec3 color \) \{ return color; \}/;
  if (!re.test(chunk)) { if (!chunk.includes('agxLook')) throw new Error('three tonemapping chunk changed: CustomToneMapping hook not found'); return; }
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(re, `${AGX_GLSL}\nvec3 CustomToneMapping( vec3 color ) { return agxLook( color * toneMappingExposure ); }`);
}
// kept for callers that still name the old curve
export const aces = tone;

const n = (v) => v.toExponential(5);
// ---------- GLSL ----------
export const ATM_COMMON = `
#define ATM_PI 3.14159265359
const float ATM_RP = ${n(RP)}, ATM_RT = ${n(RT)};
const vec3 ATM_BR = vec3(${BR.map(n).join(',')}), ATM_BO = vec3(${BO.map(n).join(',')});
const float ATM_HR = ${HR}.0, ATM_HM = ${HM}.0, ATM_BMS = ${n(BMS)}, ATM_BME = ${n(BME)}, ATM_G = ${GM};
float atmPhaseR(float c) { return 3.0 / (16.0 * ATM_PI) * (1.0 + c * c); }
float atmPhaseM(float c) { return 3.0 / (8.0 * ATM_PI) * ((1.0 - ATM_G * ATM_G) / (2.0 + ATM_G * ATM_G)) * (1.0 + c * c) / pow(1.0 + ATM_G * ATM_G - 2.0 * ATM_G * c, 1.5); }
vec2 atmRaySphere(vec3 o, vec3 d, float r) {
  float b = dot(o, d), D = b * b - (dot(o, o) - r * r);
  if (D < 0.0) return vec2(-1.0);
  float s = sqrt(D); return vec2(-b - s, -b + s);
}
// LUT parametrisation: x = azimuth from the sun / pi, y = elevation with the (altitude dependent) horizon at 0.5, sqrt-compressed
const vec2 ATM_LUT = vec2(${'LUT_W'}.0, ${'LUT_H'}.0);
vec2 atmLutUV(vec3 d, float hd, vec3 sunD) {
  vec2 sh = normalize(sunD.xz + vec2(1e-6, 0.0)), dh = normalize(d.xz + vec2(1e-7, 0.0));
  float u = acos(clamp(dot(sh, dh), -1.0, 1.0)) / ATM_PI;
  float e = asin(clamp(d.y, -1.0, 1.0)), v;
  if (e > hd) v = 0.5 + 0.5 * sqrt((e - hd) / (1.57079633 - hd)); else v = 0.5 - 0.5 * sqrt((hd - e) / (1.57079633 + hd));
  return (vec2(u, v) * (ATM_LUT - 1.0) + 0.5) / ATM_LUT;
}`.replace(/LUT_W/g, '128').replace(/LUT_H/g, '96');

// full-screen pass that fills the sky LUT
export const LUT_FRAG = `
uniform vec4 uP; // altitude, sun elevation, Mie scale, horizon angle
varying vec2 vUv;
${ATM_COMMON}
vec3 sunTr(vec3 p, vec3 s, float mie) {
  vec2 g = atmRaySphere(p, s, ATM_RP);
  if (g.x > 0.0) return vec3(0.0);
  float t1 = atmRaySphere(p, s, ATM_RT).y, oR = 0.0, oM = 0.0, oO = 0.0;
  for (int i = 0; i < 10; i++) {
    float a = float(i) / 10.0, b = float(i + 1) / 10.0, t = 0.5 * (a * a + b * b) * t1, dt = (b * b - a * a) * t1;
    float h = length(p + s * t) - ATM_RP;
    oR += exp(-h / ATM_HR) * dt; oM += exp(-h / ATM_HM) * dt; oO += max(0.0, 1.0 - abs(h - 25000.0) / 15000.0) * dt;
  }
  return exp(-(ATM_BR * oR + vec3(ATM_BME * mie * oM) + ATM_BO * oO));
}
void main() {
  float alt = uP.x, mie = uP.z, hd = uP.w, se = uP.y;
  vec2 q = (vUv * ATM_LUT - 0.5) / (ATM_LUT - 1.0);
  q = clamp(q, 0.0, 1.0);
  float phi = q.x * ATM_PI, e;
  if (q.y > 0.5) { float t = (q.y - 0.5) * 2.0; e = hd + t * t * (1.57079633 - hd); } else { float t = (0.5 - q.y) * 2.0; e = hd - t * t * (1.57079633 + hd); }
  vec3 o = vec3(0.0, ATM_RP + alt, 0.0), d = vec3(cos(e) * cos(phi), sin(e), cos(e) * sin(phi)), s = vec3(cos(se), sin(se), 0.0);
  vec2 g = atmRaySphere(o, d, ATM_RP), tp = atmRaySphere(o, d, ATM_RT);
  float tmax = g.x > 0.0 ? g.x : max(tp.y, 0.0);
  float c = dot(d, s), pR = atmPhaseR(c), pM = atmPhaseM(c);
  vec3 od = vec3(0.0), sum = vec3(0.0);
  float oR = 0.0, oM = 0.0, oO = 0.0;
  for (int i = 0; i < 32; i++) {
    float a = float(i) / 32.0, b = float(i + 1) / 32.0, t = 0.5 * (a * a + b * b) * tmax, dt = (b * b - a * a) * tmax;
    vec3 p = o + d * t; float h = length(p) - ATM_RP;
    float dR = exp(-h / ATM_HR) * dt, dM = exp(-h / ATM_HM) * dt, dO = max(0.0, 1.0 - abs(h - 25000.0) / 15000.0) * dt;
    oR += dR; oM += dM; oO += dO;
    vec3 tr = exp(-(ATM_BR * oR + vec3(ATM_BME * mie * oM) + ATM_BO * oO));
    sum += tr * sunTr(p, s, mie) * (ATM_BR * dR * pR + vec3(ATM_BMS * mie * dM * pM));
  }
  gl_FragColor = vec4(sum, 1.0);
}`;

// uniforms shared by every shader that uses the atmosphere (updated by Environment each frame)
export const ATMOS_UNIFORMS = {
  uAtmLut: { value: null },
  uAtm: { value: new THREE.Vector4(0, 0, 1, MIE_BOOST) }, // camera altitude (m), horizon angle (rad), tone scale, Mie scale
  uAtmSun: { value: new THREE.Vector3(0, 1, 0) },        // unit vector to the sun (world)
  uAtmSunCol: { value: new THREE.Vector3(1, 1, 1) },     // sunlight colour after atmospheric transmittance (0..1)
  uAtmAmb: { value: new THREE.Vector3(0.03, 0.05, 0.1) }, // mean sky radiance seen by an up-facing surface (sun irradiance = 1)
  uAtmRef: { value: new THREE.Vector3(1, 1, 1) },        // lighting of the imagery's baked sun (a clear mid-morning) in the same terms
  uAtmNight: { value: new THREE.Vector3(0, 0, 0) },      // moon/airglow floor added to the sky radiance
  uAtmGroundHaze: { value: new THREE.Vector3(0, 620, 0) }, // extra optical depth/m, layer height, camera AGL
  uWxFlash: { value: 0 }, // transient lightning scatter, not camera exposure
  uFlashCount: { value: 0 },
  uFlashA: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
  uFlashB: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
  uAtmWeather: { value: new THREE.Vector4(0, 0, 1, 0) }, // effective cover, precipitation, visibility scale, storm
  uNightAdapt: { value: new THREE.Vector4(0, 0, 1, 1) }, // night, weather-attenuated moon / 0.26, sky access, atmosphere presence
  uMoonRadius: { value: 0.00452 },
  uSunDiscTrans: { value: new THREE.Vector3(1, 1, 1) }, // limb-aware transmittance; direct lighting still uses sun centre
  uMoonTrans: { value: new THREE.Vector3(1, 1, 1) },
  uMoon: { value: new THREE.Vector4(0, 1, 0, 0) },        // unit vector to the moon (xyz) and how brightly it lights the ground (w, 0..1)
};

// sky radiance towards d (scene-referred) and display mapping, plus aerial perspective for a point `rel`
// (camera-relative world offset, curvature drop already applied) whose colour `col` is already display-referred
export const ATM_FRAG = `
uniform sampler2D uAtmLut; uniform vec4 uAtm; uniform vec4 uAtmWeather; uniform vec4 uNightAdapt; uniform vec3 uAtmGroundHaze; uniform float uWxFlash, uMoonRadius; uniform vec3 uMoonTrans, uSunDiscTrans; uniform vec3 uAtmSun, uAtmSunCol, uAtmAmb, uAtmRef, uAtmNight; uniform vec4 uMoon;
${FLASH_LIGHT_GLSL}
${ATM_COMMON}
vec3 atmSky(vec3 d) {
  vec3 L = texture2D(uAtmLut, atmLutUV(d, uAtm.y, uAtmSun)).rgb;
  float se = asin(clamp(uAtmSun.y, -1.0, 1.0)) * 57.2957795;
  float strength = smoothstep(-16.0, -3.0, se) * (1.0 - smoothstep(-1.0, 4.0, se)) * exp(-uAtm.x / 40000.0);
  float h = max(0.0, asin(clamp(d.y, -1.0, 1.0)) - uAtm.y);
  // These dusk terms are exactly zero outside twilight; don't evaluate the
  // solar and antisolar lobes for every daytime terrain/sky pixel.
  if (strength > 0.0) {
    float azimuth = dot(normalize(d.xz + vec2(1e-7, 0.0)), normalize(uAtmSun.xz + vec2(1e-6, 0.0)));
    float solarBand = exp(-h / 0.105) * pow(max(0.0, azimuth), 5.0);
    float belt = exp(-pow((h - 0.105) / 0.065, 2.0)) * pow(max(0.0, -azimuth), 3.0) * smoothstep(-11.0, -5.0, se);
    float zenith = 0.65 + 0.35 * smoothstep(0.0, 0.65, h);
    L += (vec3(0.0015, 0.0030, 0.0072) * zenith + vec3(0.0140, 0.0045, 0.0008) * solarBand + vec3(0.0025, 0.0007, 0.0018) * belt) * strength;
  }
  float oc = uAtmWeather.x;
  float grey = dot(L, vec3(0.2126, 0.7152, 0.0722));
  L = mix(L, vec3(grey * 0.88), oc * 0.78) * (1.0 - 0.42 * oc) * (1.0 - 0.32 * uAtmWeather.w);
  // Airglow is a faint horizon gradient, not a uniform luminous blue dome.
  if (uNightAdapt.z > 0.0) L += uAtmNight * (0.72 + 0.40 * exp(-h / 0.24)) * uNightAdapt.z;
  // Effective lunar intensity already includes cloud extinction.
  if (uNightAdapt.y > 0.0) {
    float lunarLobe = pow(max(0.0, dot(d, uMoon.xyz)), 6.0);
    L += vec3(0.93, 0.96, 1.0) * uNightAdapt.y * (0.0035 + 0.0015 * lunarLobe) * exp(-uAtm.x / 12000.0);
  }
  return L;
}
// Photo terrain is display-referred and bypasses Three's direct lights. Give it
// the same mesopic lunar/weather response as the airframe instead of an always-
// blue constant. Daylight retains the original safety floor exactly.
vec3 atmNightSurface(vec3 N) {
  float slope = 0.35 + 0.65 * max(dot(N, uMoon.xyz), 0.0);
  vec3 darkAdapted = (vec3(0.055, 0.058, 0.062) * uNightAdapt.z + vec3(0.16, 0.165, 0.17) * uNightAdapt.y * slope) * uNightAdapt.w;
  return mix(vec3(0.035, 0.045, 0.075), darkAdapted, uNightAdapt.x);
}
${AGX_GLSL}
vec3 atmTone(vec3 c) { return agxLook(c * (uAtm.z * ${AGX_SCALE.toFixed(2)})); }
float atmSlab(float u) { u = clamp(u, -30.0, 30.0); return abs(u) < 1e-3 ? 1.0 : (1.0 - exp(-u)) / u; }
vec3 atmAerialClear(vec3 col, vec3 rel) {
  float d = max(length(rel), 1.0), h0 = uAtm.x, mie = uAtm.w;
  vec3 V = rel / d;
  float oy = ATM_RP + h0, b = oy * V.y;
  // Expanded sphere equations keep the low-altitude difference in float
  // precision. Feather the tangent transition in optical depth, not in color.
  float cg = h0 * (oy + ATM_RP), ct = (oy - ATM_RT) * (oy + ATM_RT);
  float groundWeight = 1.0 - smoothstep(uAtm.y - 0.004, uAtm.y + 0.001, asin(clamp(V.y, -1.0, 1.0)));
  float groundRange = cg / max(1.0, -b + sqrt(max(0.0, b * b - cg)));
  float skyRange = -b + sqrt(max(0.0, b * b - ct));
  float rho_r = exp(-h0 / ATM_HR), rho_m = exp(-h0 / ATM_HM);
  vec3 T = exp(-(ATM_BR * rho_r * d * atmSlab(rel.y / ATM_HR) + vec3(ATM_BME * mie * rho_m * d * atmSlab(rel.y / ATM_HM))));
  float sh = ATM_RT - oy;
  float depthR = mix(skyRange * atmSlab(sh / ATM_HR), groundRange * atmSlab(-h0 / ATM_HR), groundWeight);
  float depthM = mix(skyRange * atmSlab(sh / ATM_HM), groundRange * atmSlab(-h0 / ATM_HM), groundWeight);
  vec3 Tf = exp(-(ATM_BR * rho_r * depthR + vec3(ATM_BME * mie * rho_m * depthM)));
  vec3 ratio = clamp((1.0 - T) / max(1.0 - Tf, 0.002), 0.0, 1.0);
  return col * T + atmTone(atmSky(V) * ratio);
}
vec3 atmWeatherHaze(vec3 col, vec3 rel) {
  if (uAtmGroundHaze.x <= 0.0) return col;
  // Integrate the exponential from the lower end with only a positive
  // height difference. A very high view looking back at the ground must
  // not lose the fog to floating-point underflow.
  float d = length(rel), H = uAtmGroundHaze.y;
  float h0 = uAtmGroundHaze.z, h1 = h0 + rel.y;
  float low = max(0.0, min(h0, h1)), high = max(h0, h1);
  float below = h1 < 0.0 ? -h1 / max(0.001, -rel.y) : 0.0;
  float u = (high - low) / H;
  float layer = exp(-low / H) * (u < 0.001 ? 1.0 : (1.0 - exp(-u)) / u);
  float trans = exp(-min(16.0, uAtmGroundHaze.x * d * mix(layer, 1.0, below)));
  vec3 amb = uAtmAmb * 2.45 + uAtmNight * 1.35;
  vec3 haze = mix(amb, vec3(dot(amb, vec3(.2126, .7152, .0722))), .55);
  return mix(atmTone(haze + vec3(.10, .12, .17) * uWxFlash), col, trans);
}
vec3 atmAerial(vec3 col, vec3 rel) { return atmWeatherHaze(atmAerialClear(col, rel), rel); }`;

// vertex position of `mvPosition` back in camera-relative world axes
export const ATM_REL = 'transpose(mat3(viewMatrix)) * mvPosition.xyz';

// Adds aerial perspective to any three.js material (chains with applyCurvature / other onBeforeCompile hooks).
export function applyAtmosphere(material) {
  const prev = material.onBeforeCompile, prevKey = material.customProgramCacheKey;
  material.fog = false;
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev(shader, renderer);
    Object.assign(shader.uniforms, ATMOS_UNIFORMS);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAtmRel;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvAtmRel = ' + ATM_REL + ';');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAtmRel;\n' + ATM_FRAG)
      .replace('#include <colorspace_fragment>', 'gl_FragColor.rgb = atmAerial(gl_FragColor.rgb, vAtmRel);\n#include <colorspace_fragment>');
  };
  material.customProgramCacheKey = () => (prevKey ? prevKey.call(material) : '') + '|atm';
  return material;
}

export const ATM_LUT_SIZE = [128, 96];
export const horizonAngle = (alt) => -Math.acos(RP / (RP + Math.max(0, alt)));
// display colour (linear) of the horizon haze: what the old scene fog should look like
export function horizonDisplay(alt, sunEl, mie, scale, away = true) {
  const hd = horizonAngle(alt), c = skyRadiance(alt, hd + 0.01, away ? Math.PI * 0.75 : 0, sunEl, mie);
  return aces(c, scale);
}

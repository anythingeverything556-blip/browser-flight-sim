import { SUN_RADIUS, SOLAR_RADIANCE } from './celestial-math.js';
// Procedural lunar albedo: broad overlapping volcanic plains, irregular
// ejecta and multiscale crater relief. No external imagery or asset dependency.
export const CELESTIAL_COMMON = `
float lunarHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float lunarNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(lunarHash(i), lunarHash(i + vec3(1,0,0)), f.x),
                 mix(lunarHash(i + vec3(0,1,0)), lunarHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(lunarHash(i + vec3(0,0,1)), lunarHash(i + vec3(1,0,1)), f.x),
                 mix(lunarHash(i + vec3(0,1,1)), lunarHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float lunarPlain(vec2 p, vec2 center, vec2 size) { vec2 q = (p - center) / size; return exp(-dot(q,q) * 2.0); }
float lunarCraters(vec2 p) {
  vec2 cell = floor(p); float relief = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 id = cell + vec2(float(x), float(y));
    float seed = lunarHash(vec3(id, 3.0));
    vec2 center = id + vec2(0.25 + 0.50 * seed, 0.25 + 0.50 * lunarHash(vec3(id, 8.0)));
    float r = length(p - center) / mix(0.17, 0.43, seed);
    float rim = exp(-pow((r - 0.94) / 0.13, 2.0));
    float bowl = 1.0 - smoothstep(0.55, 0.91, r);
    relief += 0.055 * rim - 0.026 * bowl;
  }
  float footprint = max(length(fwidth(p)), 0.001);
  return relief * (1.0 - smoothstep(0.25, 0.8, footprint));
}
float lunarAlbedo(vec3 p) {
  float rough = lunarNoise(p * 9.0 + 7.0);
  vec2 q = p.xy + 0.055 * vec2(rough - 0.5, lunarNoise(p * 11.0) - 0.5);
  float maria = lunarPlain(q, vec2(-0.42,0.20), vec2(0.43,0.58))
              + lunarPlain(q, vec2(-0.08,0.49), vec2(0.35,0.30))
              + lunarPlain(q, vec2(0.31,0.24), vec2(0.32,0.38))
              + lunarPlain(q, vec2(0.48,-0.03), vec2(0.24,0.30))
              + lunarPlain(q, vec2(-0.23,-0.14), vec2(0.25,0.22));
  float highland = 0.90 + 0.10 * rough + lunarCraters(q * 9.0) + lunarCraters(q * 24.0);
  // Sub-pixel crater detail is filtered out rather than becoming swimming grit.
  float detail = 1.0 - smoothstep(0.018, 0.10, max(length(fwidth(p)), 0.00001));
  float ejecta = pow(max(0.0, 1.0 - length((q - vec2(0.18,-0.52)) / vec2(0.20,0.16))), 4.0);
  return clamp(highland - 0.44 * smoothstep(0.16, 0.95, maria) + 0.14 * ejecta * detail, 0.44, 1.0);
}`;
// Kept out of ATM_FRAG: point sources must not be baked into the low-res PMREM.
export const CELESTIAL_FRAG = `
  float skyHorizon = smoothstep(uAtm.y - 0.0003, uAtm.y + 0.0003, asin(clamp(d.y, -1.0, 1.0)));
  float c = dot(d, uAtmSun), ang = acos(clamp(c, -1.0, 1.0));
  const float SR = ${SUN_RADIUS.toFixed(9)};
  float sunAA = max(fwidth(ang), 0.000035);
  float solarDisc = 1.0 - smoothstep(SR - sunAA, SR + sunAA, ang);
  float limb = 0.3 + 0.7 * sqrt(max(0.0, 1.0 - pow(ang / SR, 2.0)));
  float clearBeam = exp(-3.0 * uAtmWeather.x - 1.5 * uAtmWeather.y - 2.0 * uAtmWeather.w);
  // Broad, low-energy aureole. The physical Mie lobe is already in atmSky.
  float glare = 0.038 * exp(-pow(ang / 0.018, 1.3)) + 0.006 * exp(-ang / 0.070);
  L += uSunDiscTrans * clearBeam * (${SOLAR_RADIANCE.toFixed(1)} * solarDisc * limb + glare * smoothstep(-0.018, 0.006, asin(clamp(uAtmSun.y, -1.0, 1.0)) - uAtm.y)) * skyHorizon;
  vec3 md = uMoon.xyz;
  float mc = dot(d, md);
  // Never project a lunar disc onto the opposite hemisphere (same tangent coords).
  if (mc > 0.97 && skyHorizon > 0.0) {
    float MR = uMoonRadius;
    vec3 axis = abs(md.y) > 0.98 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 e1 = normalize(cross(md, axis)), e2 = cross(e1, md);
    vec2 q = vec2(dot(d, e1), dot(d, e2)) / sin(MR);
    float rr = length(q), mz = sqrt(max(0.0, 1.0 - rr * rr));
    // The visible face points back to the eye, i.e. -md. Full moon: sun=-md.
    vec3 nw = e1 * q.x + e2 * q.y - md * mz;
    float mu0 = max(0.0, dot(nw, uAtmSun)), mu = max(0.001, mz);
    // Rough airless regolith is not a glowing ball: Lommel-Seeliger scattering
    // keeps the full face relatively flat while graduating the quarter terminator.
    float terminator = smoothstep(-0.006, 0.012, dot(nw, uAtmSun));
    float reflectance = mix(mu0, 2.0 * mu0 / max(0.025, mu0 + mu), 0.78) * terminator;
    float albedo = 1.0;
    if (rr < 1.04) albedo = lunarAlbedo(vec3(q, mz));
    vec3 alb = vec3(0.98, 0.96, 0.92) * albedo;
    float aa = max(fwidth(rr), 0.008), disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, rr);
    float ma = acos(clamp(mc, -1.0, 1.0));
    float phase = clamp((1.0 - dot(md, uAtmSun)) * 0.5, 0.0, 1.0);
    float halo = 0.00065 * exp(-ma / 0.014) * phase * phase;
    L += (alb * (0.24 * reflectance + 0.00022 * (1.0 - phase)) * disc + vec3(0.78, 0.83, 0.93) * halo) * uMoonTrans * clearBeam * skyHorizon;
  }
`;
// Pin to the far plane even in telephoto cameras. Reversed depth uses the
// [0, 1] clip interval and the far endpoint is zero there.
export const FAR_CLIP = `
vec4 farClip(vec4 p) {
#ifdef USE_REVERSED_DEPTH_BUFFER
  p.z = 0.0;
#else
  p.z = p.w;
#endif
  return p;
}`;
export const STAR_VERTEX = `${FAR_CLIP}
attribute float aSize, aBrightness;
attribute vec3 aColor;
uniform mat3 uRotation;
uniform float uPixelRatio;
varying vec3 vColor, vDirection;
varying float vBrightness;
void main() {
  vec3 d = uRotation * position;
  vDirection = d; vColor = aColor; vBrightness = aBrightness;
  gl_Position = farClip(projectionMatrix * vec4(mat3(viewMatrix) * d, 1.0));
  gl_PointSize = aSize * uPixelRatio;
}`;
export const STAR_FRAGMENT = `
uniform float uVisibility;
varying vec3 vColor, vDirection;
varying float vBrightness;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  vec3 d = normalize(vDirection);
  float alt = asin(clamp(d.y, -1.0, 1.0));
  float horizon = smoothstep(uAtm.y + 0.002, uAtm.y + 0.06, alt);
  float haze = exp(-0.14 * uAtm.w * exp(-uAtm.x / 8000.0) / max(0.09, d.y + 0.09));
  float skyLum = dot(atmSky(d), vec3(0.2126, 0.7152, 0.0722));
  float contrast = 1.0 / (1.0 + 350.0 * skyLum);
  float moonGlare = 1.0 - 0.75 * uMoon.w * exp(-(1.0 - dot(d, uMoon.xyz)) * 90.0);
  float alpha = exp(-3.5 * r2) * horizon * haze * contrast * moonGlare * uVisibility * vBrightness;
  gl_FragColor = vec4(vColor, alpha);
  #include <colorspace_fragment>
}`;

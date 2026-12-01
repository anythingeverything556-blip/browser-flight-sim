// Small, deterministic ephemeris: local apparent-solar hours, day-of-year in a fixed
// reference year (2026). No longitude/UTC is available in Environment's public API.
// Low-order Kepler elements + principal lunar perturbations: visual, not navigation.
const RAD = Math.PI / 180, TAU = 2 * Math.PI;
export const SUN_RADIUS = 0.2666 * RAD;
export const MOON_RADIUS = 0.259 * RAD;
// Display-energy calibrated: retain a white core without clipping the entire limb.
export const SOLAR_RADIANCE = 0.9;
// CPU twin of the rendered radial solar profile, including angular AA.
export function solarDiscRadiance(angle, aa = 0.000035) {
  const disc = 1 - smoothstep(SUN_RADIUS - aa, SUN_RADIUS + aa, angle);
  const limb = 0.3 + 0.7 * Math.sqrt(Math.max(0, 1 - (angle / SUN_RADIUS) ** 2));
  return SOLAR_RADIANCE * disc * limb;
}
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export function smoothstep(a, b, x) { const q = clamp((x - a) / (b - a)); return q * q * (3 - 2 * q); }
const angle = d => ((d % 360) + 360) % 360 * RAD;
function orbit(M, e) {
  let E = M + e * Math.sin(M) * (1 + e * Math.cos(M));
  for (let i = 0; i < 3; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  return [Math.atan2(Math.sqrt(1 - e * e) * Math.sin(E), Math.cos(E) - e), 1 - e * Math.cos(E)];
}
const norm = v => { const k = Math.hypot(...v); return v.map(c => c / k); };
const dot = (a, b) => a.reduce((s, c, i) => s + c * b[i], 0);
export const moonIllumination = (sun, moon) => clamp((1 - dot(sun, moon)) / 2);
// The near-side surface normal points TOWARDS the observer, opposite moonDir.
export const moonFaceLight = (sun, moon) => Math.max(0, -dot(sun, moon));
function solarOrbit(day, hour) {
  const d = 9497 + day + hour / 24; // 2026 Jan 0 = 9497 days after 2000 Jan 0
  const ob = (23.4393 - 3.563e-7 * d) * RAD;
  const Ms = angle(356.047 + 0.9856002585 * d), ws = angle(282.9404 + 4.70935e-5 * d);
  const [vs] = orbit(Ms, 0.016709 - 1.151e-9 * d), sl = vs + ws;
  return { d, ob, Ms, sl };
}
export function solarAltitudeSine(latitude, day, hour) {
  const { ob, sl } = solarOrbit(day, hour);
  const lat = clamp(latitude, -90, 90) * RAD, sinDec = Math.sin(sl) * Math.sin(ob);
  return Math.sin(lat) * sinDec + Math.cos(lat) * Math.sqrt(1 - sinDec * sinDec) * Math.cos((hour - 12) * Math.PI / 12);
}
export function celestialState(latitude, day, hour, altitude = 0) {
  const { d, ob, Ms, sl } = solarOrbit(day, hour);
  const sunEq = [Math.cos(sl), Math.sin(sl) * Math.cos(ob), Math.sin(sl) * Math.sin(ob)];
  const raSun = Math.atan2(sunEq[1], sunEq[0]), lst = raSun + (hour - 12) * Math.PI / 12;
  const lat = clamp(latitude, -90, 90) * RAD, sp = Math.sin(lat), cp = Math.cos(lat), ss = Math.sin(lst), cs = Math.cos(lst);
  // Equatorial xyz -> east/up/south. Column-major, suitable for THREE.Matrix3.
  const rotation = [-ss, cp * cs, sp * cs, cs, cp * ss, sp * ss, 0, sp, -cp];
  const local = v => [rotation[0] * v[0] + rotation[3] * v[1], rotation[1] * v[0] + rotation[4] * v[1] + rotation[7] * v[2], rotation[2] * v[0] + rotation[5] * v[1] + rotation[8] * v[2]];
  const N = angle(125.1228 - 0.0529538083 * d), inc = 5.1454 * RAD;
  const w = angle(318.0634 + 0.1643573223 * d), M = angle(115.3654 + 13.0649929509 * d);
  const [v, dist] = orbit(M, 0.0549), r = dist * 60.2666, vw = v + w;
  const mx = r * (Math.cos(N) * Math.cos(vw) - Math.sin(N) * Math.sin(vw) * Math.cos(inc));
  const my = r * (Math.sin(N) * Math.cos(vw) + Math.cos(N) * Math.sin(vw) * Math.cos(inc));
  const mz = r * Math.sin(vw) * Math.sin(inc);
  let ml = Math.atan2(my, mx), mb = Math.atan2(mz, Math.hypot(mx, my));
  const Lm = M + w + N, D = Lm - sl, F = Lm - N;
  ml += RAD * (-1.274 * Math.sin(M - 2 * D) + 0.658 * Math.sin(2 * D) - 0.186 * Math.sin(Ms) - 0.059 * Math.sin(2 * M - 2 * D) - 0.057 * Math.sin(M - 2 * D + Ms) + 0.053 * Math.sin(M + 2 * D));
  mb += RAD * (-0.173 * Math.sin(F - 2 * D) - 0.055 * Math.sin(M - F - 2 * D) - 0.046 * Math.sin(M + F - 2 * D));
  const xe = Math.cos(ml) * Math.cos(mb), ye = Math.sin(ml) * Math.cos(mb), ze = Math.sin(mb);
  const moonGeo = local([xe, ye * Math.cos(ob) - ze * Math.sin(ob), ye * Math.sin(ob) + ze * Math.cos(ob)]);
  const sun = local(sunEq), moon = norm([moonGeo[0] * r, moonGeo[1] * r - (1 + Math.max(0, altitude) / 6371008.8), moonGeo[2] * r]);
  return { sun, moon, rotation, elevation: Math.asin(clamp(sun[1], -1, 1)), azimuth: Math.atan2(sun[0], -sun[2]), phase: moonIllumination(sun, moon), moonRadius: Math.asin(0.2725 / r) };
}
export function smoothWeather(previous, target, dt) {
  const t = { cover: clamp(target.cover ?? 0), precip: clamp(target.precip ?? 0), visibility: clamp(target.visibility ?? 1, 0.08, 4), storm: clamp(target.storm ?? 0) };
  if (!previous) return t;
  const a = -Math.expm1(-Math.max(0, dt) / 0.85);
  return Object.fromEntries(Object.keys(t).map(k => [k, previous[k] + (t[k] - previous[k]) * a]));
}
export function makeStarCatalog(count = 3200, seed = 0x45a7b39) {
  let s = seed >>> 0;
  const random = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const positions = new Float32Array(count * 3), colors = new Float32Array(count * 3), sizes = new Float32Array(count), brightness = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const z = 2 * random() - 1, az = TAU * random(), r = Math.sqrt(1 - z * z), mag = random(), temp = random();
    positions.set([r * Math.cos(az), r * Math.sin(az), z], i * 3);
    colors.set(temp < 0.23 ? [1, 0.76 + temp * 0.7, 0.59 + temp] : temp > 0.78 ? [0.76, 0.85, 1] : [1, 0.96, 0.88], i * 3);
    brightness[i] = 0.12 + 0.88 * mag ** 5;
    sizes[i] = 1.15 + 1.65 * mag ** 7;
  }
  return { positions, colors, sizes, brightness };
}

// Display-referred mesopic calibration, NOT physical solar/lunar irradiance.
// A screen cannot reproduce the eye's many-stop dark adaptation. Compress the
// night range locally (sky/scene light only); keep the renderer/UI exposure fixed.
// Lunar energy still follows phase, elevation, horizon and weather in Environment.
export function nightAdaptation(night, moonI, cover, altitude = 0) {
  const amount = clamp(night), moon = clamp(moonI / 0.26);
  const access = 1 - 0.55 * clamp(cover);
  const air = 1 - 0.85 * smoothstep(12000, 60000, altitude);
  const sky = [0.0030, 0.00315, 0.0034].map(c => c * amount * air);
  const hemi = [0.025, 0.027, 0.030].map((c, k) => amount * air * (c * access + [0.052, 0.054, 0.058][k] * moon));
  return { amount, moon, access, air, sky, hemi };
}

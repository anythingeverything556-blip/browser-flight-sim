// Visual-only inputs. Never write back into weather presets, METARs or the flight model.
export const clamp01 = (x) => Math.min(1, Math.max(0, x));
const finite = (v, fallback) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
export const visualSmooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
// Optional out avoids a per-frame allocation in every renderer. Visibility is meteorological metres.
export function visualWeather(weather, cover = 0, precip = 0, out = {}) {
  out.cover = clamp01(finite(weather?.cover, cover));
  out.precip = clamp01(finite(weather?.precip, precip));
  out.visibility = Math.min(100000, Math.max(100, finite(weather?.visibility, 100000)));
  out.storm = clamp01(finite(weather?.storm, 0));
  return out;
}
// Broad, billowing body with a soft cap. Coverage is a threshold on 3D shape, not a multiplier
// on the entire height profile (that collapsed the upper lobes into a flat grey band).
export function cloudBodyDensity(shape, hn, cov) {
  if (hn <= 0 || hn >= 1) return 0;
  const top = (0.54 + 0.46 * cov) * (0.78 + 0.22 * shape);
  const profile = visualSmooth(0, 0.055, hn) * (1 - visualSmooth(top * 0.65, top, hn));
  const threshold = (1 - cov) * (0.93 + 0.25 * hn);
  return clamp01((shape - threshold) / Math.max(cov * 0.55, 0.06)) * profile;
}
// Exact coarse-density twin, shared by the march and the existing shadow map.
export const CLOUD_BODY_GLSL = `
float cloudBodyDensity(float shape, float hn, float cov) {
  float top = mix(0.54, 1.0, cov) * mix(0.78, 1.0, shape);
  float profile = smoothstep(0.0, 0.055, hn) * (1.0 - smoothstep(top * 0.65, top, hn));
  float threshold = (1.0 - cov) * (0.93 + 0.25 * hn);
  return clamp((shape - threshold) / max(cov * 0.55, 0.06), 0.0, 1.0) * profile;
}`;
export const CLOUD_WEATHER_GLSL = `
uniform vec4 uWeather; // precip, visibility metres, storm, cloud base metres
vec3 cloudLightning(vec3 rel) {
  return vec3(.16, .20, .30) * uWxFlash * (1.0 - smoothstep(1200.0, 26000.0, length(rel)));
}`;
export function rainExposure(weather) {
  const shelter = clamp01(finite(weather?.shelter, 0));
  // Rain persists inside the lower deck and below it, but never falls from clear air above it.
  const above = Number.isFinite(weather?.camAlt) && Number.isFinite(weather?.cloudBase)
    ? 1 - visualSmooth(weather.cloudBase + 120, weather.cloudBase + 700, weather.camAlt) : 1;
  return (1 - shelter) * above;
}
export function rainDistanceFade(distance, box, nearCut, visibility = 100000) {
  return visualSmooth(nearCut, nearCut + 1.6, distance)
    * (1 - visualSmooth(box * 0.32, box * 0.48, distance))
    * Math.exp(-distance / Math.max(12, Math.min(45, visibility * 0.025)));
}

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
// Adapted from FableFlight common.wgsl seg_dist/flash_light and clouds.wgsl
// flash_cloud (MIT, Copyright 2026 Rolandjg). All positions are camera-relative.
export const FLASH_LIGHT_GLSL = `
uniform float uFlashCount;
uniform vec4 uFlashA[4], uFlashB[4];
float flashDist(vec3 p, vec3 a, vec3 b) {
  vec3 ab = b - a, ap = p - a;
  float t = clamp(dot(ap, ab) / max(dot(ab, ab), 0.001), 0.0, 1.0);
  return length(ap - ab * t);
}
vec3 flashIllumination(vec3 rel) {
  float e = 0.0;
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uFlashCount) break;
    float d = flashDist(rel, uFlashA[i].xyz, uFlashB[i].xyz);
    e += uFlashA[i].w * 400000.0 * (0.5 + 0.5 * uFlashB[i].w) / (d * d + 4000000.0);
  }
  return vec3(0.82, 0.86, 1.0) * e;
}`;
// Install the same local flash lighting on every aircraft's PBR surfaces. Keep
// existing cockpit/decal shader customizations, including their program keys.
// The caller supplies the shared uniforms to avoid an atmos.js import cycle.
const flashMaterials = new WeakSet();
export function installAircraftFlash(root, uniforms) {
  if (!root?.traverse) return 0;
  let installed = 0;
  root.traverse((object) => {
    if (!object.isMesh) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!material?.isMeshStandardMaterial || flashMaterials.has(material)) continue;
      flashMaterials.add(material);
      const before = material.onBeforeCompile, key = material.customProgramCacheKey;
      material.onBeforeCompile = function (shader, renderer) {
        before.call(this, shader, renderer);
        Object.assign(shader.uniforms, {
          uFlashCount: uniforms.uFlashCount, uFlashA: uniforms.uFlashA, uFlashB: uniforms.uFlashB,
        });
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>\n${FLASH_LIGHT_GLSL}`)
          .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
            reflectedLight.indirectDiffuse += diffuseColor.rgb * flashIllumination(transpose(mat3(viewMatrix)) * -vViewPosition);`);
      };
      material.customProgramCacheKey = function () { return key.call(this) + '|aircraft-flash-v1'; };
      material.needsUpdate = true;
      installed++;
    }
  });
  return installed;
}

export const CLOUD_WEATHER_GLSL = `
uniform vec4 uWeather; // precip, visibility metres, storm, cloud base metres
vec3 cloudLightning(vec3 rel) {
  float e = 0.0;
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uFlashCount) break;
    float d = flashDist(rel, uFlashA[i].xyz, uFlashB[i].xyz);
    e += uFlashA[i].w * 3000000.0 * (1.0 + 6.0 * exp(-d / 2500.0)) / (d * d + 1000000.0);
  }
  return vec3(0.82, 0.86, 1.0) * (0.1 * e);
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

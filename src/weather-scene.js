const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const smooth01 = value => { const t = clamp(value, 0, 1); return t * t * (3 - 2 * t); };
// Keep reported visibility separate from the renderer's manual haze setting.
export function sceneVisibility(scale, observation) {
  const value = clamp(Number.isFinite(scale) ? scale : 1.8, .3, 3);
  const estimated = 3300 * (value / .3) ** 1.75;
  const measured = observation?.visibilityMeters;
  if (!Number.isFinite(measured) || measured < 0) return estimated;
  const mode = observation.visibilityQualifier;
  const distance = mode === 'at-least' ? Math.max(estimated, measured) : mode === 'less-than' ? Math.min(estimated, measured) : measured;
  return clamp(distance, 250, 180000);
}
// Optical extinction comes from METAR/preset visibility. Fog traps it in a
// shallow layer instead of whitening the aircraft and the whole sky.
export function surfaceHaze(visibility, fog, rain, cameraAgl, out = {}) {
  out.extinction = Math.max(0, 3.912 / Math.max(250, visibility) - 3.912 / 76000);
  const depth = 620 + 440 * clamp(rain, 0, 1);
  out.height = depth + (150 - depth) * smooth01((fog - .16) / .67);
  out.cameraAgl = Math.max(0, cameraAgl);
  return out;
}
// Fade falling rain before reaching clear air on top of the modeled deck.
export function rainLayerFactor(alt, top) {
  if (!Number.isFinite(alt) || !Number.isFinite(top)) return 1;
  return 1 - smooth01((alt - top + 650) / 950);
}
export function weatherVeil(gloom, fog, surfaceFactor, daylight, overcast) {
  const day = clamp(daylight, 0, 1);
  // Support distance fog without filtering the whole foreground or lighting nighttime fog white.
  return { gloom:gloom * (.18 + .22 * overcast) * (.36 + .64 * day), fog:fog * surfaceFactor * (.20 + .62 * day) };
}

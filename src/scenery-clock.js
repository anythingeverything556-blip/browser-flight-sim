import { solarAltitudeSine } from './celestial-math.js';

// A visual clock, independent of the flight dynamics and elapsed flight timer.
// Day is continuous across years so a lunar orbit doesn't jump on New Year's Day.
const RAD = Math.PI / 180;
export const CLOCK_RATES = Object.freeze([1, 60, 600, 1200]);
export const clockRate = value => CLOCK_RATES.includes(Number(value)) ? Number(value) : 1;
export const wrapHour = hour => Number.isFinite(hour) ? ((hour % 24) + 24) % 24 : 15;
export function advanceSceneryClock(clock, seconds, rate, running = true) {
  if (!running || !Number.isFinite(seconds) || seconds <= 0) return;
  const hour = wrapHour(clock.hour) + (seconds / 3600) * clockRate(rate);
  const days = Math.floor(hour / 24);
  clock.hour = hour - 24 * days;
  if (days) clock.day = (Number.isFinite(clock.day) ? clock.day : 172) + days;
}
export function formatSceneryTime(hour) {
  const minutes = Math.floor(wrapHour(hour) * 60 + 1e-7) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
const sunAt = (hour, latitude, day) => solarAltitudeSine(latitude || 0, Number.isFinite(day) ? day : 172, hour);
export function lightPhase(hour, latitude, day) {
  const h = wrapHour(hour), s = sunAt(h, latitude, day);
  const elev = Math.asin(Math.max(-1, Math.min(1, s))) / RAD;
  return elev < -12 ? 'Night' : elev < 0 ? (h < 12 ? 'Dawn' : 'Dusk') : elev < 7 ? 'Low sun' : 'Daylight';
}
export function solarShortcut(name, latitude, day) {
  const ascending = name === 'dawn', target = Math.sin((ascending ? -4 : -0.83) * RAD);
  let lo = ascending ? 0 : 12, hi = ascending ? 12 : 24;
  const side = h => (sunAt(h, latitude, day) - target) * (ascending ? 1 : -1);
  if (side(lo) > 0 || side(hi) < 0) return null;
  // Solve with the same ephemeris as the sky, including declination drift
  // during the day (relevant for grazing sunsets near the Arctic Circle).
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) * 0.5;
    if (side(mid) < 0) lo = mid; else hi = mid;
  }
  return (lo + hi) * 0.5;
}

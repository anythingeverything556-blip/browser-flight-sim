// Optional frame-rate cap for the main requestAnimationFrame loop.
// 0 means off (unlimited / display refresh rate), which is the default.
export const FPS_LIMITS = [0, 30, 45, 60, 90, 120];

export function normalizeFpsLimit(v) {
  if (v === false || v === null || v === undefined || v === '' || v === 'off') return 0;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(15, Math.min(240, n));
}

export function createFpsLimiter() {
  let nextAt = 0;
  let lastLimit = 0;
  // Small vsync tolerance (1.2 ms) keeps a 60 FPS cap from missing 60/120 Hz
  // rAF ticks due to sub-millisecond timer jitter.
  const TOL_MS = 1.2;
  return {
    reset() {
      nextAt = 0;
    },
    shouldDraw(now, limit) {
      const cap = normalizeFpsLimit(limit);
      if (cap <= 0) {
        nextAt = 0;
        lastLimit = 0;
        return true;
      }
      const interval = 1000 / cap;
      if (cap !== lastLimit || nextAt === 0) {
        lastLimit = cap;
        nextAt = now + interval;
        return true;
      }
      if (now + TOL_MS < nextAt) return false;
      // Avoid burst catch-up after a tab switch or hitch.
      nextAt = now - nextAt > interval * 1.5 ? now + interval : nextAt + interval;
      return true;
    },
  };
}

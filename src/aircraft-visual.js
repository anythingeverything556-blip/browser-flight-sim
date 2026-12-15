// Explicit import functions let Vite split aircraft visuals without pulling the
// six unselected airframes (and their decoders/panels) into the first load.
const visuals = {
  // Available to the 737 prototype only; it is not yet a selectable aircraft.
  b738: () => import('./b738visual.js'),
  f18c: () => import('./f18c-visual.js'),
  c172: () => import('./c172visual.js'),
  da40: () => import('./da40visual.js'),
  f27: () => import('./f27visual.js'),
  sf50: () => import('./sf50visual.js'),
  il76: () => import('./il76visual.js'),
  sr71: () => import('./sr71visual.js'),
};

function sleep(ms) {
  if (typeof setTimeout !== 'function') return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function loadAircraftVisual(aircraft, attempts = 3, baseDelayMs = 250) {
  const loader = Object.hasOwn(visuals, aircraft) ? visuals[aircraft] : visuals.da40;
  return (async () => {
    let lastErr;
    for (let i = 0; i < Math.max(1, attempts); i++) {
      try {
        return await loader();
      } catch (err) {
        lastErr = err;
        if (i + 1 < attempts) await sleep(baseDelayMs * (2 ** i));
      }
    }
    throw lastErr;
  })();
}

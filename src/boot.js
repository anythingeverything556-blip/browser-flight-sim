import { mountSetupAccessibility } from './setup-accessibility.js';
import { diagnostics, installRuntimeDiagnostics } from './telemetry.js';
// Check for WebGL 2 (required by three.js r180) before loading the simulator, so an unsupported
// browser gets an explanation on the start screen instead of an uncaught exception.
import { showStartupError as msg } from './startup.js';
import { touchOnly } from './touchcontrols.js';
import { aircraftChoice, AIRCRAFT_TYPES } from './aircrafts.js';
import { loadAircraftVisual } from './aircraft-visual.js';

const CHUNK_RELOAD_KEY = 'earthwing.chunkReloaded';
function isChunkError(err) {
  const m = String(err && (err.message || err.reason || err) || '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk|ChunkLoadError|Unable to preload CSS|error loading dynamically imported module/i.test(m);
}
function tryChunkReloadOnce(err) {
  if (!isChunkError(err)) return false;
  try {
    if (sessionStorage.getItem(CHUNK_RELOAD_KEY)) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    location.reload();
    return true;
  } catch { return false; }
}
window.addEventListener('vite:preloadError', (ev) => {
  if (tryChunkReloadOnce(ev && ev.payload ? ev.payload : 'ChunkLoadError')) ev.preventDefault();
});
async function retryDynamic(fn, attempts = 3, baseDelayMs = 300) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (err) {
      lastErr = err;
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, baseDelayMs * (2 ** i)));
    }
  }
  throw lastErr;
}

function savedSettings() { try { return JSON.parse(localStorage.getItem('sr71sim.settings') || '{}'); } catch { return {}; } }
const selectedAircraft = aircraftChoice(savedSettings(), location.search, 'b738');
mountSetupAccessibility(selectedAircraft);
const cruiseButton = document.querySelector('#start-mode [data-v="cruise"]');
if (cruiseButton) cruiseButton.textContent = ({
  b738: 'FL350 cruise', c172: '8,000 ft cruise', da40: '8,000 ft cruise', f27: '15,000 ft cruise',
  sf50: 'FL250 cruise', f18c: 'FL250 cruise', il76: 'FL330 cruise', sr71: 'Mach 3.2 cruise',
})[selectedAircraft] || 'Cruise';
installRuntimeDiagnostics(window);
diagnostics.record('start_screen_viewed', 'screen');
diagnostics.record('aircraft_chosen', selectedAircraft);

// Name the explicit quick-start aircraft before enabling the early-click queue.
const quickChoice = AIRCRAFT_TYPES[selectedAircraft] ? selectedAircraft : 'sr71';
const quickButton = document.getElementById('just-fly');
if (quickButton) { quickButton.textContent = `Just fly · ${AIRCRAFT_TYPES[quickChoice].short}`; quickButton.disabled = false; }

// Start flight answers the first click even while the simulator is still loading: the loading screen opens at once and main.js replays the
// click when setup handlers are ready (window.__simReady). Aircraft assets are prepared only by the explicit start action in main.js.
window.__startQueued = null;
document.addEventListener('click', (e) => {
  const clicked = e.target instanceof Element && e.target.closest('#start-btn, #home-go, #just-fly, #resume-flight');
  if (clicked && !clicked.disabled && e.isTrusted) diagnostics.record('start_clicked', ({'start-btn':'custom','home-go':'home','just-fly':'quick','resume-flight':'resume'})[clicked.id]);
  const aircraftCard = e.target instanceof Element && e.target.closest('#ac-cards [data-v]');
  if (aircraftCard && e.isTrusted) diagnostics.record('aircraft_chosen', aircraftCard.dataset.v);
  if (window.__simReady) return;
  const b = e.target instanceof Element && e.target.closest('#start-btn, #home-go, #just-fly, #resume-flight');
  if (!b || b.disabled) return;
  e.stopImmediatePropagation(); e.preventDefault();
  window.__startQueued = b.id;
  const ls = document.getElementById('loadscreen'); if (ls) { ls.hidden = false; ls.classList.remove('out'); }
}, true);

// The check opens the game's own context on the game's canvas, without hardware MSAA, so the
// renderer's getContext gets this same context back. A throwaway probe context here cost ~1 s of a SwiftShader boot and meant a second GPU context.
function startSimulator() {
  document.querySelectorAll('link[data-flight-preload]').forEach(link => { link.media = 'all'; });
let gl = null;
try {
  const view = document.getElementById('view'), attrs = { alpha: false, depth: true, stencil: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: false };
  gl = (view || document.createElement('canvas')).getContext('webgl2', attrs);
} catch { /* reported below */ }
if (!gl) {
  diagnostics.record('load_failure', 'webgl');
  msg('This simulator needs WebGL 2. Turn on hardware acceleration in your browser settings or try another browser.');
} else {
  retryDynamic(() => Promise.all([import('./main.js'), loadAircraftVisual(selectedAircraft)]))
    .then(([simulator, visual]) => {
      try { sessionStorage.removeItem(CHUNK_RELOAD_KEY); } catch {}
      return simulator.startSimulator(visual);
    })
    .catch((e) => {
      if (tryChunkReloadOnce(e)) return;
      console.error(e);
      msg('Failed to start: ' + (e && e.message ? e.message : e));
    });
}

}
if (touchOnly()) {
  const gate = document.getElementById('touch-gate');
  gate.showModal();
  diagnostics.record('mobile_gate_shown', 'touch');
  gate.addEventListener('cancel', e => e.preventDefault());
  document.getElementById('touch-continue').addEventListener('click', () => { gate.close(); startSimulator(); }, { once: true });
} else startSimulator();

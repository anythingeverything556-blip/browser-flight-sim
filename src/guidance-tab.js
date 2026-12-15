// The guidance window: opened from the simulator (Settings → Guidance display, or Shift+M) and linked to it by a BroadcastChannel
// named after the sim tab's link id, so two simulator tabs never cross-talk. It shows the same PFD / ILS guidance and moving map.
import { drawPfd } from './guidance.js';
import { CockpitMap } from './cockpitmap.js';
import { NavaidDb, FixDb, inUsFixArea } from './navaids.js';
import './guidance-tab.css';

const link = new URLSearchParams(location.search).get('link') || '';
const $ = (id) => document.getElementById(id);
const canvas = $('gt-pfd'), ctx = canvas.getContext('2d'), memo = {};
let snap = null, lastAt = 0;
// the window has no airport database: the simulator sends the nearby airports with its map feed
const navaids = new NavaidDb(); navaids.load(new URL('data/navaids.json', location.href).href);
const fixes = new FixDb();
const map = new CockpitMap($('gt-nd'), { near: () => (snap?.map?.airports || []) }, { navaids, fixes });
map.toggle(true);
const prefs = (() => { try { return JSON.parse(localStorage.getItem('ew-guidance-window') || '{}'); } catch { return {}; } })();
$('gt-skin').value = prefs.skin || ''; $('gt-layout').value = prefs.layout || 'both';
const save = () => { try { localStorage.setItem('ew-guidance-window', JSON.stringify({ skin: $('gt-skin').value, layout: $('gt-layout').value })); } catch { /* private mode */ } };
const layout = () => { document.body.dataset.layout = $('gt-layout').value; resize(); };
$('gt-skin').addEventListener('change', () => { save(); map._dirty = true; });
$('gt-layout').addEventListener('change', () => { save(); layout(); });

const ch = link && 'BroadcastChannel' in window ? new BroadcastChannel('ew-guidance-' + link) : null;
if (!ch) $('gt-status').textContent = 'Open this window from the simulator (Settings → Guidance display).';
ch?.addEventListener('message', (e) => { const m = e.data; if (m?.type === 'snap' && m.snap) { snap = m.snap; lastAt = performance.now(); } });
const hello = () => ch?.postMessage({ type: 'hello' });
hello(); setInterval(hello, 500);
addEventListener('pagehide', () => ch?.postMessage({ type: 'bye' }));

function resize() {
  const r = canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
}
addEventListener('resize', resize); layout();

let shown = '';
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now(), stale = !snap || now - lastAt > 1000;
  const status = !ch ? null : !snap ? 'Waiting for the simulator…' : stale ? 'NO DATA: the simulator tab is paused, hidden or closed' : `Linked · ${snap.ils?.valid ? 'ILS ' + snap.ils.ident : snap.nav?.wpt ? 'GPS ' + snap.nav.wpt : 'no guidance tuned'}`;
  if (status && status !== shown) { shown = status; $('gt-status').textContent = status; }
  const s = snap ? { ...snap, skin: $('gt-skin').value || snap.skin, stale } : { t: now, skin: $('gt-skin').value || 'boeing', stale: true };
  const dpr = canvas.width / Math.max(1, canvas.clientWidth);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (document.body.dataset.layout !== 'nd') drawPfd(ctx, canvas.clientWidth, canvas.clientHeight, s, memo);
  if (snap?.map && !fixes.ready && !fixes.loading && inUsFixArea(snap.map.lat, snap.map.lon)) fixes.load(new URL('data/fixes-us.json', location.href).href);
  if (snap?.map && document.body.dataset.layout !== 'pfd') { map.setSkin(s.skin); map.update(snap.map, now); }
}
requestAnimationFrame(frame);

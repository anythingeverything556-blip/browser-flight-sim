import * as THREE from 'three';
import { PMTiles } from 'pmtiles';
import { D2R, R_EARTH, lat2ty, lon2tx, tx2lon, ty2lat } from './geo.js';
import { SHADOW_LAYER, SHADOW_UNIFORMS, sd } from './shadows.js';
import { applyCurvature } from './terrain.js';
import { optimizeLocalLightMaterial } from './f27lights.js';
import { ATMOS_UNIFORMS } from './atmos.js';
import { FLASH_LIGHT_GLSL } from './weather-visuals.js';

const to = 256,
  Qp = 18,
  Yb = 4,
  rd = 3.2,
  Jb = to / Yb,
  Qb = to / rd,
  Ca = (s) => (s < 0 ? 0 : s > 1 ? 1 : s),
  y0 = (s, t, e) => {
    let n = (Math.imul(s | 0, 374761393) + Math.imul(t | 0, 668265263) + Math.imul(e | 0, 1442695041)) | 0;
    return ((n = Math.imul(n ^ (n >>> 13), 1274126177)), ((n ^ (n >>> 16)) >>> 0) / 4294967296);
  },
  ac = (s, t) => ((s % t) + t) % t;
function od(s, t, e, n, i) {
  const r = Math.floor(s),
    a = Math.floor(t),
    l = s - r,
    h = t - a,
    u = l * l * (3 - 2 * l),
    f = h * h * (3 - 2 * h),
    d = (p, v) => y0(ac(r + p, e), ac(a + v, n), i);
  return (d(0, 0) * (1 - u) + d(1, 0) * u) * (1 - f) + (d(0, 1) * (1 - u) + d(1, 1) * u) * f;
}
const Zt = (s, t, e, n, i, r) => Ca(Math.min(Math.min(s - e, i - s) * Jb, Math.min(t - n, r - t) * Qb) + 0.5),
  $b = [
    [58, 92, 124],
    [46, 98, 96],
    [60, 56, 54],
    [112, 142, 168],
  ];
function Ul(s) {
  const t = $b[s];
  return (e, n, i, r, a) => {
    a(156, 160, 166, 0.35, 0.85, 0, 0);
    const l = Math.max(Zt(e, n, 0.07, 0.05, 1.96, 2.98), Zt(e, n, 2.04, 0.05, 3.93, 2.98));
    r(l, t[0] * 0.55, t[1] * 0.55, t[2] * 0.55, 0.22, 0.55, 0, 0);
    const h = Math.max(Zt(e, n, 0.07, 0.95, 1.96, 2.98), Zt(e, n, 2.04, 0.95, 3.93, 2.98)),
      u = 0.7 + 0.5 * (n / rd) + 0.12 * od(e * 3, n * 3, 12, 10, 3);
    r(h, t[0] * u, t[1] * u, t[2] * u, 0.06, 0.9, 1, 0);
  };
}
function $p(s) {
  return (t, e, n, i, r) => {
    if (!s)
      (r(204, 200, 190, 0.85, 0, 0, 1),
        i(Zt(t, e, 0.18, 0.9, 3.82, 2.55), 38, 60, 82, 0.08, 0.85, 1, 0),
        i(Zt(t, e, 1.97, 0.9, 2.03, 2.55), 92, 96, 100, 0.4, 0.8, 0, 0),
        i(Zt(t, e, 0.18, 0.84, 3.82, 0.9), 120, 118, 112, 0.7, 0.2, 0, 0.5));
    else {
      r(214, 205, 188, 0.88, 0, 0, 1);
      for (const a of [0.35, 2.25]) {
        const l = a + 1.4;
        (i(Zt(t, e, a - 0.1, 0.7, l + 0.1, 0.8), 230, 226, 216, 0.8, 0, 0, 0.6),
          i(Zt(t, e, a - 0.07, 0.8, l + 0.07, 2.57), 232, 230, 224, 0.55, 0, 0, 0.3),
          i(Zt(t, e, a, 0.87, l, 2.5), 40, 62, 84, 0.08, 0.85, 1, 0),
          i(Zt(t, e, a + 0.68, 0.87, a + 0.72, 2.5), 232, 230, 224, 0.55, 0, 0, 0.3),
          i(Zt(t, e, a, 1.86, l, 1.9), 232, 230, 224, 0.55, 0, 0, 0.3));
      }
    }
  };
}
function tS(s, t, e, n, i) {
  (i(224, 218, 206, 0.9, 0, 0, 1),
    n(Zt(s, t, 0.68, 0.28, 3.32, 2.55), 236, 236, 232, 0.5, 0.1, 0, 0.2),
    n(Zt(s, t, 0.74, 0.3, 3.26, 2.5), 34, 52, 68, 0.07, 0.85, 1, 0),
    n(Zt(s, t, 1.96, 0.3, 2.04, 2.5), 236, 236, 232, 0.5, 0.1, 0, 0.2),
    n(Zt(s, t, 0.1, 0.28, 3.9, 1.1), 120, 140, 148, 0.1, 0.5, 0, 0.1),
    n(Zt(s, t, 0.1, 1.06, 3.9, 1.1), 200, 204, 206, 0.4, 0.8, 0, 0),
    n(Zt(s, t, 0, 0, 4, 0.28), 196, 192, 184, 0.9, 0, 0, 0.8),
    n(Ca((t - 2.85) * 6) * 0.35, 40, 38, 34, 0.9, 0, 0, 0.5));
}
function eS(s, t, e, n, i) {
  i(228, 220, 204, 0.92, 0, 0, 1);
  for (const r of [0.55, 2.45])
    (n(Zt(s, t, r - 0.3, 0.85, r - 0.04, 2.35), 84, 106, 90, 0.6, 0, 0, 0),
      n(Zt(s, t, r + 1.04, 0.85, r + 1.3, 2.35), 84, 106, 90, 0.6, 0, 0, 0),
      n(Zt(s, t, r - 0.12, 0.7, r + 1.12, 0.8), 214, 208, 196, 0.8, 0, 0, 0.5),
      n(Zt(s, t, r - 0.04, 0.85, r + 1.04, 2.35), 240, 240, 236, 0.5, 0, 0, 0.2),
      n(Zt(s, t, r, 0.9, r + 1, 2.3), 38, 54, 70, 0.07, 0.85, 1, 0),
      n(Zt(s, t, r + 0.48, 0.9, r + 0.52, 2.3), 240, 240, 236, 0.5, 0, 0, 0.2));
}
function nS(s, t, e, n, i) {
  (i(236, 232, 222, 0.93, 0, 0, 1),
    n(Zt(s, t, 1, 0.78, 3, 0.88), 220, 216, 208, 0.8, 0, 0, 0.5),
    n(Zt(s, t, 1.1, 0.88, 2.9, 2.42), 244, 244, 240, 0.5, 0, 0, 0.15),
    n(Zt(s, t, 1.18, 0.96, 2.82, 2.34), 38, 54, 70, 0.07, 0.85, 1, 0),
    n(Zt(s, t, 1.97, 0.96, 2.03, 2.34), 244, 244, 240, 0.5, 0, 0, 0.15),
    n(Zt(s, t, 1.18, 1.62, 2.82, 1.66), 244, 244, 240, 0.5, 0, 0, 0.15));
  const r = od(s * 14, 0.5, 56, 1, 9) * Ca((0.9 - t) * 3 + 0.6) * Zt(s, t, 1.1, 0, 2.9, 0.9) * 0.5;
  n(r, 120, 114, 104, 0.95, 0, 0, 0.6);
}
function tm(s) {
  const t = s ? [176, 140, 108] : [150, 72, 56],
    e = rd / 42;
  return (n, i, r, a, l) => {
    const h = Math.floor(i / e),
      u = n + (h & 1 ? 0.125 : 0),
      f = Math.floor(u / 0.25),
      d = u / 0.25 - f,
      p = Math.min(d, 1 - d) * 0.25,
      v = i / e - h,
      y = Math.min(v, 1 - v) * e,
      x = Ca(1 - (Math.min(p, y) - 0.004) * 90),
      g = 0.82 + 0.34 * y0(ac(f, 16), ac(h, 42), 5);
    (l(t[0] * g, t[1] * g, t[2] * g, 0.88, 0, 0, 0.25),
      a(x, 176, 170, 158, 0.95, 0, 0, 0.1),
      a(Zt(n, i, 1, 2.35, 3, 2.5), 196, 190, 178, 0.8, 0, 0, 0.3),
      a(Zt(n, i, 1, 0.7, 3, 0.8), 120, 116, 110, 0.8, 0, 0, 0.1),
      a(Zt(n, i, 1.1, 0.8, 2.9, 2.35), 232, 230, 224, 0.5, 0, 0, 0.1),
      a(Zt(n, i, 1.17, 0.87, 2.83, 2.28), 36, 52, 66, 0.07, 0.85, 1, 0),
      a(Zt(n, i, 1.97, 0.87, 2.03, 2.28), 232, 230, 224, 0.5, 0, 0, 0.1));
  };
}
function em(s) {
  return (t, e, n, i, r) => {
    const a = 0.86 + 0.14 * Math.cos((t * Math.PI * 2) / 0.25);
    (r(182 * a, 186 * a, 184 * a, 0.45, 0.35, 0, 0.9),
      i(Zt(t, e, 0, 1.6, 4, 1.63), 120, 122, 120, 0.5, 0.4, 0, 0.5),
      i(Zt(t, e, 0, 0, 4, 0.8), 150, 148, 142, 0.9, 0, 0, 0.3),
      s &&
        (i(Zt(t, e, 0.25, 1.95, 3.75, 2.85), 120, 124, 126, 0.5, 0.5, 0, 0),
        i(Zt(t, e, 0.3, 2, 3.7, 2.8), 44, 60, 74, 0.1, 0.8, 0.8, 0),
        i(Zt(t, e, 1.17, 2, 1.2, 2.8), 120, 124, 126, 0.5, 0.5, 0, 0),
        i(Zt(t, e, 2.37, 2, 2.4, 2.8), 120, 124, 126, 0.5, 0.5, 0, 0)));
  };
}
function iS(s, t, e, n, i) {
  (i(176, 174, 168, 0.9, 0, 0, 0.7),
    n(Zt(s, t, 0.45, 0.95, 3.55, 2.15), 70, 70, 70, 0.6, 0.2, 0, 0),
    n(Zt(s, t, 0.5, 1, 3.5, 2.1), 36, 52, 68, 0.08, 0.85, 1, 0),
    n(Zt(s, t, 1.97, 1, 2.03, 2.1), 70, 70, 70, 0.6, 0.2, 0, 0),
    n(Zt(s, t, 1.97, 0, 2.03, 3.2), 120, 118, 114, 0.9, 0, 0, 0.4),
    n(Zt(s, t, 0, 0, 4, 0.03), 120, 118, 114, 0.9, 0, 0, 0.4));
  const r =
    od(s * 12, 0.3, 48, 1, 4) * Ca((t - 0.9) * 1.2) * (Zt(s, t, 0.4, 0, 0.6, 1) + Zt(s, t, 3.4, 0, 3.6, 1)) * 0.5;
  n(r, 90, 88, 84, 0.95, 0, 0, 0.7);
}
function nm(s) {
  const t = s ? [232, 228, 218] : [40, 42, 48];
  return (e, n, i, r, a) => {
    (a(200, 196, 188, 0.9, 0, 0, 1),
      r(Zt(e, n, 0, 2.5, 4, 3.15), t[0], t[1], t[2], 0.6, 0.1, 0, s ? 0.8 : 0),
      r(Zt(e, n, 0.05, 0.08, 3.95, 2.45), 120, 124, 128, 0.4, 0.8, 0, 0),
      r(Zt(e, n, 0.1, 0.14, 3.9, 2.4), 30, 46, 56, 0.05, 0.85, 1, 0));
    for (const l of [1.3, 2.7]) r(Zt(e, n, l - 0.03, 0.14, l + 0.03, 2.4), 120, 124, 128, 0.4, 0.8, 0, 0);
    (r(Zt(e, n, 1.7, 0.1, 2.3, 2.2), 120, 124, 128, 0.4, 0.8, 0, 0),
      r(Zt(e, n, 1.75, 0.14, 2.25, 2.15), 26, 40, 50, 0.05, 0.85, 1, 0));
  };
}
function sS(s, t, e, n, i) {
  (i(218, 212, 200, 0.92, 0, 0, 1),
    n(Zt(s, t, 0, 0, 4, 0.45), 150, 146, 138, 0.95, 0, 0, 0.5),
    n(Zt(s, t, 1.4, 0, 2.6, 2.3), 226, 224, 218, 0.6, 0, 0, 0.2),
    n(Zt(s, t, 1.5, 0, 2.5, 2.2), 84, 58, 42, 0.55, 0, 0, 0),
    n(Zt(s, t, 1.62, 1.2, 2.38, 2.05), 40, 56, 70, 0.07, 0.8, 0.6, 0));
}
function rS(s, t, e, n, i) {
  (i(214, 208, 196, 0.92, 0, 0, 1), n(Zt(s, t, 0.3, 0, 3.7, 2.4), 226, 224, 218, 0.6, 0, 0, 0.2));
  const r = 0.9 + 0.1 * Math.cos((t * Math.PI * 2) / 0.4);
  n(Zt(s, t, 0.38, 0, 3.62, 2.32), 196 * r, 198 * r, 196 * r, 0.5, 0.3, 0, 0.3);
}
(Ul(0), Ul(1), Ul(2), Ul(3), $p(!1), $p(!0), tm(!1), tm(!0), em(!1), em(!0), nm(!1), nm(!0));
const BS = 'https://tiles.openfreemap.org/planet',
  kS = 'https://stac.overturemaps.org/catalog.json',
  zS = (s) => `https://overturemaps-extras-us-west-2.s3.amazonaws.com/tiles/${s}/buildings.pmtiles`,
  HS = '2026-09-23.0',
  Kn = 14,
  im = 4,
  Ol = [3500, 5e3],
  GS = 15e5,
  VS = 26e4,
  xn = 33,
  WS = 3,
  jh = 250 * 2 ** 20,
  Zh = (s) => {
    const t = 256 << (s - 14);
    return t * t * 4 * 1.34;
  },
  qS = (s) => (s < 700 ? 17 : s < 2500 ? 16 : 15);

// Heavy city tile geometry: two of these per frame already cost ~10 ms of first-render upload.
const HEAVY_TILE_BYTES = 1.5 * 2 ** 20;
class Buildings {
  constructor(t, e, n, i) {
    ((this.scene = t),
      (this.geo = e),
      (this.terrain = n),
      (this.db = i),
      (this.enabled = !0),
      (this.triBudget = GS),
      (this.sitMs = WS),
      (this.radiusScale = 1),
      (this.altGrowth = 1),
      (this.group = new THREE.Group()),
      t.add(this.group),
      (this.tiles = new Map()),
      (this.budgetDeferred = new Map()),
      (this.frame = 0),
      (this.schedT = 0),
      (this.sitCheckT = 0),
      (this.lastKey = ''),
      (this.radius = 5e3),
      (this.fetching = 0),
      (this.template = null),
      (this.templateAt = 0),
      (this.stats = {
        tiles: 0,
        ready: 0,
        tris: 0,
        fetching: 0,
        decoding: 0,
        buildings: 0,
        lastWorkerMs: 0,
        drawCalls: 0,
      }),
      (this.env = null),
      (this.anisotropy = 8),
      (this.roofGain = 1),
      (this.roofMaxZoom = 18),
      (this.casterMat = (() => {
        // the shadow caster fades exactly like the visible building (altitude and distance dither), so a building that has dissolved away
        // no longer leaves its shadow behind
        const m = applyCurvature(new THREE.MeshBasicMaterial({ colorWrite: !1 })), prev = m.onBeforeCompile, key = m.customProgramCacheKey, self = this;
        m.onBeforeCompile = (sh, r) => {
          prev(sh, r); sh.uniforms.uB = self.uni.uB;
          sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCW;').replace('gl_Position = projectionMatrix * mvPosition;', 'gl_Position = projectionMatrix * mvPosition; vCW = wpos.xyz;');
          sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCW; uniform vec3 uB;')
            .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          { float f = uB.x * (1.0 - smoothstep(uB.y, uB.z, length(vCW)));
            if (f < 0.5) discard; }`);
        };
        m.customProgramCacheKey = () => (key ? key.call(m) : '') + '|bfade';
        return m;
      })()),
      (this.uni = {
        uWetB: { value: 0 },
        uB: { value: new THREE.Vector3(1, 1e8, 2e8) },
        uNight: { value: 0 },
        uGain: { value: this.roofGain },
        uFA: { value: null },
        uFD: { value: null },
      }),
      (this.blank = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1)),
      (this.blank.colorSpace = THREE.SRGBColorSpace),
      (this.blank.needsUpdate = !0),
      (this.facReady = !1),
      (this._matPool = []), (this._sitList = []), (this._uploadList = []), (this.deferGpuUpload = !1), (this.didHeavyUpload = !1),
      (this.atlases = new Map()),
      (this.imgJob = null),
      (this.imgId = 0),
      (this.texBytes = 0),
      (this.renderer = null),
      (this.uploadBudget = 8 * 2 ** 20),
      (this.texQ = []));
    // Optional scenery must not create workers during core flight startup.
    const count = Math.max(1, Math.min(2, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
    this.workers = Array.from({ length: count }, () => ({ w: null, busy: null, failures: 0, retryAt: 0, deadline: 0 }));
    this.jobs = [];
    this.jobId = 0;
    this.imgWorker = null;
    this.imgFailures = 0;
    this.imgRetryAt = 0;
    this.imgDeadline = 0;
  }
  _failDecode(job, delay = 15000) {
    if (!job || job.state === 'disposed') return;
    job.decodeFailures = (job.decodeFailures || 0) + 1;
    job.state = 'failed';
    job.retryAt = job.decodeFailures >= 3 ? Infinity : performance.now() + delay;
  }
  _failWorker(slot, error) {
    console.warn('buildings worker unavailable', error?.message || error);
    const worker = slot.w;
    slot.w = null; // Invalidate callbacks before termination; never reuse a failed worker.
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    this._failDecode(slot.busy);
    slot.busy = null;
    slot.deadline = 0;
    slot.retryAt = ++slot.failures >= 3 ? Infinity : performance.now() + 15000;
  }
  shiftDeadlines(ms) {
    if (!ms || ms <= 0) return;
    if (this.imgDeadline) this.imgDeadline += ms;
    for (const slot of this.workers) if (slot.busy && slot.deadline) slot.deadline += ms;
  }
  _checkWorkers() {
    const now = performance.now();
    if (this.imgWorker && this.imgDeadline && now >= this.imgDeadline) this._failImagery('imagery timeout');
    for (const slot of this.workers)
      if (slot.busy && now >= slot.deadline) this._failWorker(slot, 'decode timeout');
  }
  _ensureWorkers() {
    if (!this.enabled) return false;
    this._checkWorkers();
    for (const slot of this.workers) {
      if (slot.w || performance.now() < slot.retryAt) continue;
      try {
        const worker = new Worker(new URL('./buildings-worker.js', import.meta.url), { type: 'module' });
        slot.w = worker;
        worker.onmessage = (event) => {
          if (slot.w === worker) this._decoded(slot, event.data);
        };
        worker.onerror = worker.onmessageerror = (event) => {
          event.preventDefault?.();
          if (slot.w === worker) this._failWorker(slot, event);
        };
      } catch (error) { this._failWorker(slot, error); }
    }
    return this.workers.some((slot) => slot.w);
  }
  _failImagery(error) {
    console.warn('buildings imagery worker unavailable', error?.message || error);
    const worker = this.imgWorker;
    this.imgWorker = null;
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    if (this.imgJob && this.imgJob.t.state !== 'disposed') {
      const tile = this.imgJob.t;
      tile.imgFailures = (tile.imgFailures || 0) + 1;
      tile.imgRetry = tile.imgFailures >= 3 ? Infinity : performance.now() + 20e3;
    }
    this.imgJob = null;
    this.imgDeadline = 0;
    this.imgRetryAt = ++this.imgFailures >= 3 ? Infinity : performance.now() + 20e3;
  }
  _ensureImagery() {
    if (!this.enabled || performance.now() < this.imgRetryAt) return false;
    if (this.imgWorker) return true;
    try {
      const worker = new Worker(new URL('./buildings-worker.js', import.meta.url), { type: 'module' });
      this.imgWorker = worker;
      worker.onmessage = (event) => {
        if (this.imgWorker !== worker) { event.data?.bitmap?.close(); return; }
        if (event.data.type === 'facades') this._facades(event.data);
        else this._atlas(event.data);
      };
      worker.onerror = worker.onmessageerror = (event) => {
        event.preventDefault?.();
        if (this.imgWorker === worker) this._failImagery(event);
      };
      if (!this.facReady) {
        this.imgDeadline = performance.now() + 30e3;
        worker.postMessage({ type: 'facades' });
      }
      return true;
    } catch (error) { this._failImagery(error); return false; }
  }
  _facades(t) {
    if (t?.error || !t?.alb || !t?.dat) { this._failImagery(new Error(t?.error || 'facades failed')); return; }
    this.imgFailures = 0;
    this.imgDeadline = 0;
    const e = (n, i) => {
      const r = new THREE.DataArrayTexture(n, to, to, Qp);
      return (
        (r.colorSpace = i ? THREE.SRGBColorSpace : ''),
        (r.generateMipmaps = !0),
        (r.minFilter = 1008),
        (r.magFilter = 1006),
        (r.wrapS = r.wrapT = 1e3),
        (r.anisotropy = this.anisotropy),
        (r.needsUpdate = !0),
        r
      );
    };
    ((this.uni.uFA.value = e(t.alb, !0)), (this.uni.uFD.value = e(t.dat, !1)), (this.facReady = !0));
  }
  // City tiles share ONE compiled program via the 'buildings' customProgramCacheKey,
  // but three r180 uploads material uniforms only when the drawn material changes
  // (material.id !== _currentMaterialId in setProgram), so a single shared
  // MeshStandardMaterial would freeze per-tile uRoof/uImg/uBorn after the first
  // draw. Instead the per-tile MeshStandardMaterial OBJECTS are pooled: dropping a
  // tile recycles its material (with its uniform block) for the next tile.
  _material() {
    const pooled = this._matPool && this._matPool.pop();
    if (pooled) {
      const own = pooled.userData.own;
      ((own.uRoof.value = this.blank), (own.uImg.value = 0), (own.uBorn.value = 1));
      return pooled;
    }
    const t = new THREE.MeshStandardMaterial({ vertexColors: !0, roughness: 0.9, metalness: 0 });
    ((t.defines = { WORLD_SHADOWS: '' }), applyCurvature(t));
    const e = t.onBeforeCompile,
      n = this.uni,
      i = { uRoof: { value: this.blank }, uImg: { value: 0 }, uBorn: { value: 1 } };
    return (
      (t.userData.own = i),
      (t.onBeforeCompile = (r, a) => {
        (e(r, a),
          Object.assign(r.uniforms, n, i, SHADOW_UNIFORMS, {
            uFlashCount: ATMOS_UNIFORMS.uFlashCount, uFlashA: ATMOS_UNIFORMS.uFlashA, uFlashB: ATMOS_UNIFORMS.uFlashB,
          }),
          (r.vertexShader = r.vertexShader
            .replace(
              '#include <common>',
              `#include <common>
          attribute vec2 aUv; attribute vec4 aFac; attribute vec2 aCen;
          varying vec2 vBu; varying vec4 vBf; varying vec2 vBc;
          varying vec3 vBWPos; varying vec3 vBWNor;`,
            )
            .replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
vBu = aUv; vBf = aFac; vBc = aCen;
vBWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vBWNor = normalize(mat3(modelMatrix) * objectNormal);`,
            )),
          (r.fragmentShader = r.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>
          uniform vec3 uB; uniform float uNight, uGain, uImg, uWetB, uBorn;
          uniform sampler2D uRoof; uniform highp sampler2DArray uFA, uFD;
          varying vec2 vBu; varying vec4 vBf; varying vec2 vBc;
          varying vec3 vBWPos; varying vec3 vBWNor;
          ${sd}
          ${FLASH_LIGHT_GLSL}
          float bh(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
          float bNoise2(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(mix(bh(vec3(i, 1.0)), bh(vec3(i + vec2(1.0, 0.0), 1.0)), u.x),
                       mix(bh(vec3(i + vec2(0.0, 1.0), 1.0)), bh(vec3(i + vec2(1.0, 1.0), 1.0)), u.x), u.y);
          }
          // Roof coverings: laid patterns in metres (ported idea, MIT, (c) 2026 Rolandjg).
          float bBox(float x, float hw, float fw) { return clamp((hw - abs(x)) / fw + 0.5, 0.0, 1.0); }
          float bFade(float period, float fw) { return smoothstep(2.5, 7.0, period / fw); }
          float bH1(float x) { return bh(vec3(x, 1.7, 3.1)); }
          float bH2(vec2 x) { return bh(vec3(x, 5.3)); }
          vec3 bPitchedRoof(vec2 uv, vec2 fw, vec3 base, float mat, float seed, float wealth, out float bend, out float rough, out float metal) {
            float fwm = max(fw.x, fw.y);
            vec2 sd = vec2(seed * 17.3, seed * 9.1);
            float pat = 1.0, weather = 1.0; bend = 0.0; rough = 0.85; metal = 0.0;
            vec3 alb = base;
            if (mat < 1.5) { // clay barrel tiles
              float fine = bFade(0.22, fw.x) * bFade(0.34, fw.y);
              float row = floor(uv.y / 0.34);
              float u = uv.x / 0.22 + 0.15 * bH1(row + seed * 41.0);
              float sn = sin(u * 3.14159);
              float lap = 0.72 + 0.28 * smoothstep(-fw.y / 0.34, 0.3 + fw.y / 0.34, fract(uv.y / 0.34));
              pat = mix(0.95, (0.8 + 0.25 * abs(sn)) * lap * (0.86 + 0.28 * bH2(vec2(floor(u), row))), fine);
              bend = 0.55 * cos(u * 3.14159) * sign(sn) * fine;
              rough = 0.7; weather = 0.6;
            } else if (mat < 2.5 || (mat > 3.5 && mat < 4.5)) { // sheet metal: standing seams or corrugation
              bool corr = mat > 3.5;
              float period = corr ? 0.076 : 0.45;
              float fine = bFade(period, fw.x);
              float sx = fract(uv.x / period) - 0.5;
              if (corr) bend = 0.5 * sin(sx * 6.283) * fine;
              else {
                float rib = bBox(sx * period, 0.02, fw.x);
                bend = 0.6 * (bBox(sx * period - 0.012, 0.012, fw.x) - bBox(sx * period + 0.012, 0.012, fw.x)) * fine;
                pat = mix(1.0, 1.0 - 0.08 * rib, fine);
                pat *= 0.95 + 0.1 * bH1(floor(uv.x / period) + seed * 13.0);
              }
              float n1 = bNoise2(uv / 6.0 + sd), n2 = bNoise2(uv / 0.9 + sd.yx);
              float rust = smoothstep(0.55 + 0.4 * wealth, 0.85 + 0.3 * wealth, n1 * 0.7 + n2 * 0.4);
              float grey = 1.0 - smoothstep(0.03, 0.12, (max(base.r, max(base.g, base.b)) - min(base.r, min(base.g, base.b))) / max(dot(base, vec3(0.3, 0.59, 0.11)), 0.01) * 0.3);
              alb = mix(base, vec3(0.16, 0.07, 0.035) * (0.7 + 0.6 * n2), rust * 0.8);
              metal = grey * (1.0 - rust) * 0.7;
              rough = mix(mix(0.38, 0.5, n2), 0.9, rust);
              weather = 0.3;
            } else { // asphalt shingle, slate, flat interlocking tile
              float slate = step(2.5, mat) * (1.0 - step(3.5, mat));
              float ftile = step(5.5, mat);
              float rh = ftile > 0.5 ? 0.33 : slate > 0.5 ? 0.2 : 0.14;
              float tw = ftile > 0.5 ? 0.42 : slate > 0.5 ? 0.28 : 0.33;
              float fine = bFade(tw, fw.x) * bFade(rh, fw.y);
              float row = floor(uv.y / rh);
              float off = row * 0.5 + bH1(row) * 0.3;
              float tab = floor(uv.x / tw + off);
              float fy = fract(uv.y / rh), fyw = fw.y / rh;
              float lap = 0.74 + 0.26 * smoothstep(-fyw, 0.22 + fyw, fy) - 0.12 * bBox(fy - 0.96, 0.04, fyw);
              float gap = 1.0 - 0.3 * bBox(fract(uv.x / tw + off) - 0.5, 0.035, fw.x / tw);
              pat = mix(0.95, lap * gap * (0.86 + 0.28 * bH2(vec2(tab, row) + seed)), fine);
              rough = slate > 0.5 ? 0.55 : 0.9;
              weather = slate > 0.5 ? 0.5 : 1.0;
            }
            // batch mottling, sun-bleached patches and rain/algae streaks down the slope
            float mott = (bNoise2(uv / 1.3 + sd * 1.7) - 0.5) * 2.0 * bFade(1.3, fwm);
            float patchy = (bNoise2(uv / 4.3 + sd.yx * 1.3) - 0.5) * 2.0 * bFade(4.3, fwm);
            float blot = bNoise2(uv / 11.0 + sd);
            float streak = bNoise2(vec2(uv.x / 1.6, uv.y / 22.0) + sd * 0.37);
            vec3 c = alb * pat * (1.0 + 0.07 * mott + 0.07 * patchy + 0.25 * (blot - 0.5));
            float algae = smoothstep(0.55, 0.8, streak) * smoothstep(0.35, 0.6, blot + 0.2) * weather * (0.3 + 0.6 * (1.0 - wealth)) * bFade(1.6, fw.x);
            return mix(c, c * vec3(0.55, 0.58, 0.56), algae * 0.65);
          }
          vec3 bFlatRoof(vec2 p, vec2 fw, vec3 base, float seed, float wealth, out float rough) {
            float ang = floor(seed * 8.0) * 0.196;
            vec2 cs = vec2(cos(ang), sin(ang));
            vec2 uv = vec2(cs.x * p.x - cs.y * p.y, cs.y * p.x + cs.x * p.y);
            float fwm = max(fw.x, fw.y);
            vec2 sd = vec2(seed * 13.7, seed * 5.3);
            float big = bNoise2(uv / 23.0 + sd), mid = bNoise2(uv / 5.3 + sd.yx);
            float dirt = (big - 0.5) * 1.5 * bFade(23.0, fwm) + (mid - 0.5) * 1.1 * bFade(5.3, fwm) + (bNoise2(uv / 0.7 + sd) - 0.5) * 0.12 * bFade(0.7, fwm);
            float worn = 1.0 - wealth;
            float kind = fract(seed * 5.37);
            vec3 c = base; rough = 0.85;
            if (kind < 0.34) { // single-ply membrane, welded laps
              float w = 1.83;
              float x = (fract(uv.x / w + 0.5) - 0.5) * w;
              float sheet = floor(uv.x / w + 0.5);
              float ey = (fract(uv.y / 12.0 + bH1(sheet + seed * 31.0)) - 0.5) * 12.0;
              float fine = bFade(w, fwm);
              float lapw = bBox(x - 0.04, 0.04, fw.x) + bBox(ey - 0.04, 0.04, fw.y);
              c = base * (1.0 + 0.08 * lapw * fine) * (1.0 + dirt * mix(0.24, 0.45, worn));
              float pond = smoothstep(0.6, 0.7, big * 0.7 + mid * 0.3);
              c = mix(c, c * vec3(0.76, 0.72, 0.64), pond * (0.25 + 0.5 * worn));
              rough = 0.42;
            } else if (kind < 0.62) { // bitumen cap sheet in rolls
              float w = 0.94;
              float y = fract(uv.y / w) * w;
              float fine = bFade(w, fwm);
              float lap = bBox(y - 0.05, 0.05, fw.y);
              c = base * mix(1.0, (1.0 - 0.28 * lap) * (0.92 + 0.16 * bH1(floor(uv.y / w) + seed * 7.0)), fine);
              c *= 1.0 + dirt * 0.3 + (bNoise2(uv / 0.31 + sd) - 0.5) * 0.3 * bFade(0.31, fwm);
              c *= 1.0 + 0.22 * smoothstep(0.7, 0.72, mid) * step(0.5, bH1(floor(big * 6.0) + seed));
              rough = 0.8;
            } else if (kind < 0.86) { // gravel ballast, swept thin in places
              float sp = bNoise2(uv / 0.37 + sd), sp2 = bNoise2(uv / 0.09 + sd.yx);
              c = base * (0.78 + 0.3 * sp * bFade(0.37, fwm) + 0.35 * (sp2 - 0.5) * bFade(0.09, fwm) + 0.1 * (1.0 - bFade(0.37, fwm))) * (1.0 + dirt * 0.3);
              c = mix(c, vec3(0.03), smoothstep(0.62, 0.74, mid * 0.6 + big * 0.4) * (0.3 + 0.7 * worn) * 0.7);
              rough = 1.0;
            } else { // pavers on pedestals
              vec2 g = uv / 0.6; vec2 f = fract(g) - 0.5;
              float fine = bFade(0.6, fwm);
              float joint = 1.0 - bBox(f.x, 0.48, fw.x / 0.6) * bBox(f.y, 0.48, fw.y / 0.6);
              c = base * mix(0.96, (0.9 + 0.2 * bH2(floor(g) + seed * 7.0)) * (1.0 - 0.7 * joint), fine) * (1.0 + dirt * 0.28);
              rough = 0.8;
            }
            return c;
          }`,
            )
            .replace(
              '#include <clipping_planes_fragment>',
              `#include <clipping_planes_fragment>
          float buildingCoverage = uBorn * uB.x * (1.0 - smoothstep(uB.y, uB.z, length(vViewPosition)));
          if (buildingCoverage < 0.999 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= buildingCoverage) discard;`,
            )
            .replace(
              '#include <color_fragment>',
              `#include <color_fragment>
          vec4 fD = vec4(0.0, 0.9, 0.0, 0.0); vec3 fE = vec3(0.0); bool isRoof = vBf.x < -0.5;
          float bDist = length(vViewPosition);
          float bDetailFade = 1.0 - smoothstep(220.0, 680.0, bDist);
          float bGlassFresnel = 0.0; vec2 bPanePillow = vec2(0.0);
          vec2 bdx = dFdx(vBu), bdy = dFdy(vBu); // outside the roof/wall branch: implicit-gradient lookups in divergent flow warn on D3D (X3595)
          float bRoughR = 0.85, bMetalR = 0.04, bBend = 0.0; vec2 bAcross = vec2(1.0, 0.0);
          float bWealth = 0.3 + 0.6 * bh(vec3(vBf.z * 29.0, 2.0, 4.0));
          vec3 rN = normalize(vBWNor);
          float rMat = isRoof ? floor(vBf.y + 0.5) : 0.0;
          bool bPlain = isRoof && rMat > 8.5; // rooftop plant, awnings, chimneys: vertex colour as is
          bool pitchedRoof = isRoof && rMat > 0.5 && !bPlain && rN.y < 0.985;
          vec2 rD = normalize(rN.xz + vec2(1e-5));
          bAcross = vec2(-rD.y, rD.x);
          vec2 rUv = vec2(dot(vBWPos.xz, bAcross), -dot(vBWPos.xz, rD) / max(rN.y, 0.2));
          vec2 rFw = max(abs(dFdx(rUv)) + abs(dFdy(rUv)), vec2(0.0015));
          vec2 rFwF = max(abs(dFdx(vBWPos.xz)) + abs(dFdy(vBWPos.xz)), vec2(0.002));
          if (isRoof) {
            float roofPhoto = 0.0;
            if (uImg > 0.0 && !bPlain) { // satellite roof colour, except where tree canopy hides the roof
              vec3 im = textureGrad(uRoof, vBu, bdx, bdy).rgb * uGain;
              float veg = clamp(((2.0 * im.g - im.r - im.b) / (im.r + im.g + im.b + 1e-4) - 0.02) / 0.08, 0.0, 1.0);
              roofPhoto = uImg * (1.0 - veg);
              diffuseColor.rgb = mix(diffuseColor.rgb, im, roofPhoto);
            }
            // A flat roof photo already has real seams, plant and dirt. Do not
            // paint random dark patches or synthetic normal noise over it.
            if (!pitchedRoof) bDetailFade *= 1.0 - roofPhoto;
            if (bDetailFade > 0.01 && !bPlain) {
              vec3 rc;
              if (pitchedRoof) rc = bPitchedRoof(rUv, rFw, diffuseColor.rgb, rMat, vBf.z, bWealth, bBend, bRoughR, bMetalR);
              else rc = bFlatRoof(vBWPos.xz, rFwF, diffuseColor.rgb, vBf.z, bWealth, bRoughR);
              diffuseColor.rgb = mix(diffuseColor.rgb * mix(0.95, 1.0, roofPhoto), rc, bDetailFade);
              bBend *= bDetailFade; bMetalR *= bDetailFade; bRoughR = mix(0.85, bRoughR, bDetailFade);
            } else {
              diffuseColor.rgb *= mix(0.95, 1.0, roofPhoto);
            }
          } else {
            vec2 tc = vec2(vBu.x, -vBu.y);
            float lay = floor((vBu.y < 1.0 ? vBf.y : vBf.x) + 0.5);
            vec3 fl = vec3(tc, lay);
            vec2 tdx = vec2(bdx.x, -bdx.y), tdy = vec2(bdy.x, -bdy.y); vec3 fa = textureGrad(uFA, fl, tdx, tdy).rgb; fD = textureGrad(uFD, fl, tdx, tdy);
            vec3 tint = diffuseColor.rgb;
            if (uImg > 0.0) { // hue of the roof imagery under this building nudges the wall colour
              vec3 s = textureLod(uRoof, vBc, 4.0).rgb; float l = dot(s, vec3(0.3, 0.59, 0.11)) + 1e-3;
              tint *= mix(vec3(1.0), clamp(s / l, 0.6, 1.6), 0.3 * uImg);
            }
            vec2 id = floor(vBu);
            vec2 cellUv = fract(vBu);
            // Grounded vertical contact AO (0-3.2 m ground seam + window recess darkening)
            float groundAO = mix(0.56, 1.0, smoothstep(0.0, 3.2, vBf.w));
            float sillAO = mix(1.0, 0.84, smoothstep(0.02, 0.12, cellUv.y) * (1.0 - smoothstep(0.12, 0.24, cellUv.y)) * (1.0 - fD.r));
            float grime = 1.0;
            if (bDetailFade > 0.01) {
              float streak = bNoise2(vec2(vBu.x * 4.5 + vBf.z * 17.0, vBu.y * 0.45));
              grime = 1.0 - (0.09 * (0.55 + 0.9 * (1.0 - bWealth)) * streak * (1.0 - smoothstep(0.0, 0.35, cellUv.y)) * (1.0 - fD.r)) * bDetailFade;
            }
            // per-building glazing: clear, green, bronze or blue (one hash, no texture fetch)
            float gSeed = bh(vec3(vBf.z * 13.0, 7.0, 3.0));
            vec3 gTint = gSeed < 0.4 ? vec3(1.0) : gSeed < 0.6 ? vec3(0.92, 1.06, 0.98) : gSeed < 0.8 ? vec3(1.14, 1.0, 0.84) : vec3(0.88, 0.98, 1.12);
            fa *= mix(vec3(1.0), (0.8 + 0.4 * bh(vec3(id, vBf.z * 41.0))) * gTint, fD.r);
            vec3 wallCol = fa * mix(vec3(1.0), tint, fD.a) * groundAO * sillAO * grime;

            // Single-pass analytic raycast 3D interior mapping on window panes (zero extra geometry)
            if (fD.r > 0.18 && bDist < 650.0) {
              vec3 wN = normalize(vBWNor);
              vec3 wU = vec3(0.0, 1.0, 0.0);
              vec3 wT = normalize(cross(wU, wN) + vec3(1e-5, 0.0, 0.0));
              vec3 wV = normalize((transpose(mat3(viewMatrix)) * vViewPosition));
              vec3 rDir = vec3(dot(-wV, wT), dot(-wV, wU), max(0.12, dot(wV, wN)));
              float rDepth = 0.65 + 0.70 * bh(vec3(id, vBf.z * 23.0 + 3.0));
              vec2 rPos = cellUv * 2.0 - 1.0;
              vec3 invR = 1.0 / (abs(rDir) + vec3(1e-4));
              vec2 tWall = (sign(rDir.xy) - rPos) / (rDir.xy + sign(rDir.xy + 1e-5) * 1e-4);
              float tBack = rDepth * invR.z;
              float tHit = min(min(max(tWall.x, 0.0), max(tWall.y, 0.0)), tBack);
              vec3 hitP = vec3(rPos, 0.0) + rDir * tHit;
              float roomSeed = bh(vec3(id, vBf.z * 53.0 + 11.0));
              bool isBack = (tHit >= tBack - 1e-3);
              bool isFloor = (!isBack && abs(hitP.y + 1.0) < 0.08);
              bool isCeil = (!isBack && abs(hitP.y - 1.0) < 0.08);
              vec3 rCol = isCeil ? vec3(0.62, 0.64, 0.66) : (isFloor ? vec3(0.24, 0.22, 0.20) : mix(vec3(0.42, 0.40, 0.37), vec3(0.32, 0.36, 0.40), roomSeed));
              float furn = smoothstep(-0.35, -0.85, hitP.y) * smoothstep(0.2, 0.7, sin(hitP.x * 5.0 + roomSeed * 12.0));
              rCol *= (1.0 - 0.35 * furn);
              rCol *= mix(0.88, 0.24, clamp(hitP.z / max(rDepth, 0.2), 0.0, 1.0));
              float blindDrop = smoothstep(0.35, 0.92, bh(vec3(id, vBf.z * 19.0 + 5.0))) * 0.58;
              float inBlind = step(1.0 - blindDrop, cellUv.y);
              float slat = 0.82 + 0.18 * sin(cellUv.y * 55.0);
              rCol = mix(rCol, vec3(0.58, 0.57, 0.54) * slat, inBlind * 0.75);

              bPanePillow = (cellUv - 0.5) * 0.085 * fD.r * bDetailFade;
              float ndv = clamp(dot(wN, wV), 0.0, 1.0);
              bGlassFresnel = (0.06 + 0.94 * pow(1.0 - ndv, 4.2)) * fD.r;
              float dayInteriorVis = (1.0 - bGlassFresnel * 0.65) * 0.42;
              wallCol = mix(wallCol, mix(wallCol * 0.28, rCol * 0.52, dayInteriorVis), fD.r * (1.0 - uNight * 0.55));

              if (uNight > 0.01) {
                float pOn = uNight * (0.22 + 0.56 * (0.3 + 0.7 * bh(vec3(vBf.z * 91.0, 3.0, 5.0))));
                if (lay > 13.5 && lay < 15.5) pOn = uNight * 0.85;
                float threshold = bh(vec3(id, vBf.z * 77.0 + 1.0));
                float distFade = 1.0 - smoothstep(uB.y * 0.72, uB.z * 0.98, bDist);
                float roomLit = smoothstep(threshold, threshold + 0.11, pOn) * smoothstep(0.0, 0.85, buildingCoverage) * distFade;
                vec3 roomEc = mix(vec3(1.0, 0.66, 0.34), vec3(0.76, 0.87, 1.0), step(0.68, bh(vec3(id, vBf.z * 13.0 + 7.0))));
                float ceilLight = isCeil ? 1.45 : (isBack ? 1.05 : 0.78);
                float blindAtten = mix(1.0, 0.45, inBlind);
                fE = roomEc * rCol * ceilLight * blindAtten * roomLit * fD.r * (1.05 + 0.85 * bh(vec3(id, vBf.z * 5.0 + 2.0))) * 2.2;
              }
            } else if (uNight > 0.01 && fD.r > 0.02) {
              float pOn = uNight * (0.2 + 0.55 * (0.3 + 0.7 * bh(vec3(vBf.z * 91.0, 3.0, 5.0))));
              if (lay > 13.5 && lay < 15.5) pOn = uNight * 0.85;
              float threshold = bh(vec3(id, vBf.z * 77.0 + 1.0));
              float distFade = 1.0 - smoothstep(uB.y * 0.72, uB.z * 0.98, bDist);
              float lit = smoothstep(threshold, threshold + 0.11, pOn) * smoothstep(0.0, 0.85, buildingCoverage) * distFade;
              vec3 ec = mix(vec3(1.0, 0.62, 0.32), vec3(0.72, 0.84, 1.0), step(0.72, bh(vec3(id, vBf.z * 13.0 + 7.0))));
              fE = ec * lit * fD.r * (0.7 + 0.8 * bh(vec3(id, vBf.z * 5.0 + 2.0))) * 1.8;
            }
            diffuseColor.rgb = wallCol;
          }`,
            )
            .replace(
              '#include <normal_fragment_maps>',
              `#include <normal_fragment_maps>
          if (bDetailFade > 0.01) {
            if (isRoof) {
              float rn0 = bNoise2(vBWPos.xz * 1.6);
              float rnX = bNoise2(vBWPos.xz * 1.6 + vec2(0.08, 0.0)) - rn0;
              float rnZ = bNoise2(vBWPos.xz * 1.6 + vec2(0.0, 0.08)) - rn0;
              vec3 rBump = vec3(rnX, 0.0, rnZ) * (0.18 * bDetailFade) + vec3(bAcross.x, 0.0, bAcross.y) * (bBend * 0.35);
              normal = normalize(normal + mat3(viewMatrix) * rBump);
            } else {
              vec2 cu = fract(vBu);
              float edgeX = smoothstep(0.06, 0.0, min(cu.x, 1.0 - cu.x)) * (cu.x < 0.5 ? -1.0 : 1.0);
              float edgeY = smoothstep(0.08, 0.0, min(cu.y, 1.0 - cu.y)) * (cu.y < 0.5 ? -1.0 : 1.0);
              float mortar = (bNoise2(vBu * vec2(12.0, 24.0)) - 0.5) * (1.0 - fD.r) * 0.09;
              vec2 bump = (vec2(edgeX, edgeY) * 0.22 * (1.0 - fD.r * 0.5) + bPanePillow + vec2(mortar)) * bDetailFade;
              normal = normalize(normal + vec3(bump.x, bump.y, 0.0));
            }
          }`,
            )
            .replace(
              '#include <roughnessmap_fragment>',
              `float rBase = isRoof ? bRoughR : max(fD.g, 0.04);
          rBase = mix(rBase, 0.055, fD.r * 0.88);
          float roughnessFactor = mix(rBase, isRoof ? 0.34 : rBase * 0.38, uWetB);
          diffuseColor.rgb *= 1.0 - 0.3 * uWetB;`,
            )
            .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = isRoof ? bMetalR : clamp(fD.b * 0.52 + bGlassFresnel * 0.32, 0.0, 0.92);')
            .replace(
              '#include <lights_fragment_end>',
              `#include <lights_fragment_end>
          // Roofs must not receive moving shadow-map blotches. Keep the
          // ordinary sun/sky lighting, wall shadows and ground shadows.
          if (!isRoof) {
            mat3 iv = transpose(mat3(viewMatrix)); float ws = worldShadow(iv * -vViewPosition, normalize(iv * normal));
            reflectedLight.directDiffuse *= ws; reflectedLight.directSpecular *= ws;
          }
          reflectedLight.indirectDiffuse += diffuseColor.rgb * flashIllumination(vBWPos);`,
            )
            .replace(
              '#include <emissivemap_fragment>',
              `#include <emissivemap_fragment>
totalEmissiveRadiance += fE;`,
            )));
      }),
      (t.customProgramCacheKey = () => 'buildings'),
      optimizeLocalLightMaterial(t),
      t
    );
  }
  _reclaimMaterial(m) {
    if (m && m.isMeshStandardMaterial && this._matPool) this._matPool.push(m);
    else if (m && m.dispose) m.dispose();
  }
  async _template() {
    return this.template
      ? this.template
      : (this.templatePromise ||
          (this.templatePromise = fetch(BS)
            .then((t) => t.json())
            .then((t) => ((this.template = t.tiles[0]), this.template))
            .catch(() => ((this.templatePromise = null), null))),
        this.templatePromise);
  }
  _tile(t, e, n, i) {
    const r = `${t}/${e}`;
    let a = this.tiles.get(r);
    if (!a) {
      const l = ty2lat(e, Kn),
        h = ty2lat(e + 1, Kn),
        u = tx2lon(t, Kn),
        f = tx2lon(t + 1, Kn);
      ((a = {
        key: r,
        x: t,
        y: e,
        lat0: h,
        lat1: l,
        lon0: u,
        lon1: f,
        clat: ty2lat(e + 0.5, Kn),
        clon: tx2lon(t + 0.5, Kn),
        state: 'new',
        mesh: null,
        dist: 0,
        tris: 0,
        retryAt: 0,
        abort: null,
        wver: -1,
        wx: 0,
        wz: 0,
      }),
        (a.cosT = Math.cos(a.clat * D2R)),
        (a.W = (f - u) * D2R * R_EARTH * a.cosT),
        (a.H = (l - h) * D2R * R_EARTH),
        (a.dist = this._dist(a, n, i)));
      const defer = this.budgetDeferred.get(r);
      if (defer && defer.budget === this.triBudget && a.dist > 100 && a.dist >= defer.dist - 150) {
        // Don't periodically redownload and decode the same distant tile when
        // it still cannot fit. Retry when the aircraft approaches, the budget
        // changes, or enough of the existing geometry has actually gone away.
        let resident = 0;
        for (const tile of this.tiles.values()) if (tile.mesh) resident += tile.tris;
        if (this.schedT < defer.until || resident + defer.tris > this.triBudget) return a;
      }
      this.budgetDeferred.delete(r);
      if (a.dist < this.radius) this.tiles.set(r, a);
    }
    return a;
  }
  // Aircraft position in the tile's metres (east, north from its centre): the worker spends rooftop detail near it.
  _acOffset(t) {
    const a = this._ac;
    return a ? [(a[1] - t.clon) * D2R * R_EARTH * t.cosT, (a[0] - t.clat) * D2R * R_EARTH] : null;
  }
  _dist(t, e, n) {
    const i = Math.min(t.lat1, Math.max(t.lat0, e)),
      r = Math.min(t.lon1, Math.max(t.lon0, n));
    return Math.hypot((i - e) * D2R * R_EARTH, (r - n) * D2R * R_EARTH * Math.cos(e * D2R));
  }
  _drop(t) {
    (t.abort && (t.abort.abort(), (t.abort = null)),
      t.state === 'fetching' && this.fetching--,
      this.imgJob && this.imgJob.t === t && this._abortImg(),
      t.mesh && (this.group.remove(t.mesh), t.mesh.geometry.dispose(), this._reclaimMaterial(t.mesh.material), (t.mesh = null)),
      t.atlas && ((t.atlas.owner = null), (t.atlas.last = performance.now()), (t.atlas = null)),
      (t.state = 'disposed'),
      (t.buf = null),
      this.tiles.delete(t.key));
  }
  clear() {
    for (const slot of this.workers) {
      if (!slot.busy) continue;
      const worker = slot.w;
      slot.w = null;
      slot.busy = null;
      slot.deadline = 0;
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    for (const t of [...this.tiles.values()]) this._drop(t);
    this.jobs.length = 0;
    this.budgetDeferred.clear();
    for (const t of this.atlases.values()) this._disposeAtlas(t);
    (this.atlases.clear(), (this.texQ.length = 0), (this.texBytes = 0));
  }
  _runways(t) {
    const e = [];
    if (!this.db.ready) return e;
    for (const { a: n } of this.db.near(t.clat, t.clon, 7))
      for (const i of n.runways) {
        const r = (i.lon - t.clon) * D2R * R_EARTH * t.cosT,
          a = (i.lat - t.clat) * D2R * R_EARTH;
        e.push([r, a, i.sinH, i.cosH, i.len / 2 + 30, i.width / 2 + 30]);
      }
    return e;
  }
  async _overture() {
    return this.ovPromise
      ? this.ovPromise
      : ((this.ovPromise = (async () => {
          let t = [];
          try {
            t = (await (await fetch(kS)).json()).links
              .filter((n) => n.rel === 'child')
              .map((n) => (n.href.match(/(\d{4}-\d{2}-\d{2}\.\d+)/) || [])[1])
              .filter(Boolean)
              .sort()
              .reverse();
          } catch {}
          for (const e of [...t.slice(0, 3), HS])
            try {
              const n = new PMTiles(zS(e));
              return (await n.getHeader(), (this.release = e), n);
            } catch {}
          return null;
        })()),
        this.ovPromise);
  }
  async _fetch(t) {
    const e = this.source !== 'ofm' ? await this._overture() : null;
    if (t.state === 'disposed') return;
    if (e) {
      t.abort = new AbortController();
      try {
        const i = await e.getZxy(Kn, t.x, t.y, t.abort.signal);
        if (t.state === 'disposed') return;
        if (((t.abort = null), this.fetching--, !i || !i.data || !i.data.byteLength)) {
          t.state = 'ready';
          return;
        }
        ((t.state = 'queued'), (t.buf = i.data), (t.src = 'overture'), this.jobs.push(t));
        return;
      } catch {
        if (t.state === 'disposed') return;
        if (((t.abort = null), (t.ovFails = (t.ovFails || 0) + 1), t.ovFails < 2)) {
          (this.fetching--, (t.state = 'failed'), (t.retryAt = performance.now() + 5e3));
          return;
        }
      }
    }
    const n = await this._template();
    if (t.state !== 'disposed') {
      if (!n) {
        ((t.state = 'failed'), (t.retryAt = performance.now() + 8e3), this.fetching--);
        return;
      }
      t.abort = new AbortController();
      try {
        const i = await fetch(n.replace('{z}', Kn).replace('{x}', t.x).replace('{y}', t.y), { signal: t.abort.signal });
        if (t.state === 'disposed') return;
        if (i.status === 404 || i.status === 204) {
          ((t.abort = null), this.fetching--, (t.state = 'ready'));
          return;
        }
        if (!i.ok) throw new Error(`HTTP ${i.status}`);
        const r = await i.arrayBuffer();
        if (t.state === 'disposed') return;
        ((t.abort = null), this.fetching--, (t.state = 'queued'), (t.buf = r), (t.src = 'ofm'), this.jobs.push(t));
      } catch {
        if (t.state === 'disposed') return;
        ((t.abort = null), this.fetching--, (t.state = 'failed'), (t.retryAt = performance.now() + 1e4));
      }
    }
  }
  _pump() {
    if (!this._ensureWorkers()) return;
    if (this.fetching < im) {
      const t = [...this.tiles.values()]
        .filter((e) => e.state === 'new' || (e.state === 'failed' && performance.now() > e.retryAt))
        .sort((e, n) => e.dist - n.dist);
      for (const e of t) {
        if (this.fetching >= im) break;
        e.dist > this.radius || ((e.state = 'fetching'), this.fetching++, this._fetch(e));
      }
    }
    if (!(!this.db.ready || !this.jobs.length))
      for (const t of this.workers) {
        if (!t.w || t.busy) continue;
        if (((this.jobs = this.jobs.filter((i) => i.state === 'queued')), !this.jobs.length)) break;
        this.jobs.sort((i, r) => i.dist - r.dist);
        const e = this.jobs.shift();
        ((e.state = 'decoding'), (t.busy = e));
        const n = e.buf;
        e.buf = null;
        t.id = ++this.jobId;
        t.deadline = performance.now() + 30e3;
        try {
          t.w.postMessage(
            { id: t.id, buf: n, src: e.src, W: e.W, H: e.H, runways: this._runways(e), maxTris: VS, lat: e.clat, lon: e.clon, ac: this._acOffset(e) },
            [n],
          );
        } catch (error) { this._failWorker(t, error); }
      }
  }
  _decoded(t, e) {
    if (!e || e.id !== t.id || !t.busy) return;
    const n = t.busy;
    t.busy = null;
    t.deadline = 0;
    t.failures = 0;
    this.stats.lastWorkerMs = e.ms || 0;
    if (n.state !== 'decoding') return;
    if (e.error) {
      console.warn('buildings decode', e.error);
      this._failDecode(n, 30e3);
      return;
    }
    if (e.empty || !e.count) {
      n.state = 'ready';
      return;
    }
    const i = new THREE.BufferGeometry();
    (i.setAttribute('position', new THREE.BufferAttribute(e.pos, 3)),
      i.setAttribute('normal', new THREE.BufferAttribute(e.nor, 3, !0)),
      i.setAttribute('color', new THREE.BufferAttribute(e.col, 3, !0)),
      i.setAttribute('aUv', new THREE.BufferAttribute(e.uv, 2)),
      i.setAttribute('aFac', new THREE.BufferAttribute(e.fac, 4)),
      i.setAttribute('aCen', new THREE.BufferAttribute(e.cen, 2, !0)));
    if (e.index) i.setIndex(new THREE.BufferAttribute(e.index, 1));
    const r = new THREE.Mesh(i, this._material());
    ((r.userData.casterMat = this.casterMat),
      r.layers.enable(SHADOW_LAYER),
      (r.visible = !1),
      (r.frustumCulled = !0),
      (r.castShadow = !1),
      (r.receiveShadow = !1),
      this.group.add(r),
      (n.mesh = r),
      (n.tris = e.verts / 3),
      (n.count = e.count),
      (n.ms = e.ms),
      (n.bStart = e.bStart),
      (n.bCount = e.bCount),
      (n.faceStart = e.faceStart),
      (n.faceCount = e.faceCount),
      (n.bInfo = e.bInfo),
      (n.base = new Float32Array(e.count)),
      (n.state = 'ready'),
      (n.sited = !1),
      (n.uploaded = !1),
      (n.fine = !1),
      (n.gridI = -1),
      (n.atlas = null),
      (n.want = 15),
      (n.imgRetry = 0));
    const a = this.atlases.get(n.key);
    a && this._attach(n, a);
  }
  _attach(t, e) {
    if (((e.owner = t), (e.last = performance.now()), (t.atlas = e), this.renderer && !e.ready)) {
      this.texQ.includes(e) || this.texQ.push(e);
      return;
    }
    this._showAtlas(t, e);
  }
  _showAtlas(t, e) {
    const n = t.mesh.material.userData.own;
    if (e.ready && n.uRoof.value === e.tex) return;
    const previous = e.previous, replacingVisible = previous && n.uRoof.value === previous.tex;
    e.ready = true;
    n.uRoof.value = e.tex;
    // First arrivals fade in; a replacement must not flash back to blank.
    if (!replacingVisible) { t.atlasAt = performance.now(); n.uImg.value = this.renderer ? 0 : 1; }
    t.mesh.material.uniformsNeedUpdate = true;
    if (previous) {
      e.previous = null;
      this._disposeAtlas(previous);
      this.texBytes -= previous.bytes;
    }
  }
  _disposeAtlas(a) {
    a.tex.dispose();
    a.bitmap?.close(); a.bitmap = null;
    if (a.previous) { this._disposeAtlas(a.previous); a.previous = null; }
  }
  _geoBytes(t) {
    let e = t.mesh.geometry.index?.array.byteLength ?? 0;
    for (const n of Object.values(t.mesh.geometry.attributes)) e += n.array.byteLength;
    return e;
  }
  _uploads(deferGpu = false, maxAtlas = Infinity) {
    let t = 0, heavy = 0, atlasesUploaded = 0;
    this.didHeavyUpload = false;
    const e = this._uploadList || (this._uploadList = []);
    e.length = 0;
    for (const n of this.tiles.values()) if (n.mesh && n.sited && !n.uploaded) e.push(n);
    if (e.length > 1) e.sort((n, i) => n.dist - i.dist);
    const maxHeavy = deferGpu ? 0 : 2;
    for (let k = 0; k < e.length; k++) {
      const n = e[k], i = this._geoBytes(n);
      if (t > 0 && t + i > this.uploadBudget) break;
      // At most two heavy city tiles become visible per frame (0 when PMREM/terrain photo just uploaded).
      if (i > HEAVY_TILE_BYTES) {
        if (++heavy > maxHeavy) { if (maxHeavy === 0) continue; break; }
        this.didHeavyUpload = true;
      }
      ((t += i), (n.uploaded = !0), (n.bornAt = performance.now()), (n.mesh.visible = !0));
    }
    e.length = 0;
    if (this.renderer && this.texQ.length && !deferGpu && !(maxAtlas < Infinity && heavy > 0)) {
      let w = 0;
      for (let k = 0; k < this.texQ.length; k++) {
        const n = this.texQ[k];
        if (n.owner && n.owner.atlas === n && n.owner.mesh && this.atlases.get(n.key) === n && !n.ready) this.texQ[w++] = n;
      }
      this.texQ.length = w;
      if (w > 1) this.texQ.sort((n, i) => n.owner.dist - i.owner.dist);
      for (; this.texQ.length && atlasesUploaded < maxAtlas;) {
        const n = this.texQ[0];
        if (t > 0 && t + n.bytes > this.uploadBudget) break;
        (this.texQ.shift(), (t += n.bytes), atlasesUploaded++, this.didHeavyUpload = true, this.renderer.initTexture(n.tex), (n.ready = !0), this._showAtlas(n.owner, n));
      }
    }
    this.stats.uploadMB = t / 2 ** 20;
    this.stats.uploadQ = this.texQ.length;
  }
  _abortImg() {
    try { this.imgJob && this.imgWorker?.postMessage({ type: 'abort', id: this.imgJob.id }); }
    catch (error) { this._failImagery(error); }
  }
  _imgPump() {
    if (!this._ensureImagery() || !this.facReady) return;
    const t = performance.now();
    if (!this.imgJob && this.terrain.stats.imgWait > 30 && (this.deferAt || (this.deferAt = t), t - this.deferAt < 6e3))
      return;
    if (((this.deferAt = 0), this.imgJob)) {
      const r = this.imgJob;
      r.t.state === 'disposed' && !r.aborting && ((r.aborting = !0), this._abortImg());
      return;
    }
    const e = [...this.tiles.values()].filter((r) => r.mesh).sort((r, a) => r.dist - a.dist);
    // Dubai's closest roofs were capped at zoom 17 even when zoom 18 imagery
    // had finer detail. Upgrade only the containing tile, and only on GPUs
    // that support its 4096px atlas; the existing total-memory budget applies.
    const ac = this._ac, dubai = ac && ac[0] >= 24.7 && ac[0] <= 25.5 && ac[1] >= 54.7 && ac[1] <= 55.8;
    const hiTile = dubai && (this.roofMaxZoom ?? 18) >= 18 && this.renderer?.capabilities?.maxTextureSize >= 4096 ? e.find((r) => r.dist === 0) : null;
    let n = 0;
    for (const r of e) {
      let a = Math.min(this.roofMaxZoom ?? 18, r === hiTile ? 18 : qS(r.dist));
      for (; a > 15 && n + Zh(a) > jh * 0.8;) a--;
      ((n += Zh(a)), (r.want = a));
    }
    const i = e.filter((r) => t > r.imgRetry && (!r.atlas || r.atlas.z < r.want));
    i.sort((r, a) => !!r.atlas - !!a.atlas || r.dist - a.dist);
    for (const r of i) {
      const a = this.atlases.get(r.key);
      if (a && a.z >= r.want) {
        r.atlas !== a && this._attach(r, a);
        continue;
      }
      // Show the standard atlas first; don't hold a blank city roof while the
      // larger Dubai upgrade downloads. Replacements keep the old atlas visible.
      const z = !r.atlas ? Math.min(r.want, 17) : r.want;
      this.imgJob = { id: ++this.imgId, t: r, z };
      this.imgDeadline = performance.now() + 45e3;
      try { this.imgWorker.postMessage({ type: 'atlas', id: this.imgJob.id, x14: r.x, y14: r.y, z }); }
      catch (error) { this._failImagery(error); }
      return;
    }
  }
  _atlas(t) {
    const e = this.imgJob;
    if (!e || e.id !== t.id) {
      t.bitmap && t.bitmap.close();
      return;
    }
    this.imgJob = null;
    this.imgDeadline = 0;
    this.imgFailures = 0;
    const n = e.t;
    if (t.aborted) return;
    if (t.none) {
      n.imgRetry = performance.now() + 3e4;
      return;
    }
    if (n.state === 'disposed') {
      t.bitmap.close();
      return;
    }
    const i = new THREE.Texture(t.bitmap), r = this.atlases.get(n.key);
    const a = { tex: i, bitmap: t.bitmap, key: n.key, z: t.z, bytes: Zh(t.z), last: performance.now(), owner: null, ready: !1,
      previous: r?.ready ? r : r?.previous ?? null };
    if (r && !r.ready) { r.previous = null; this._disposeAtlas(r); }
    if (a.previous) a.previous.owner = null;
    ((i.colorSpace = THREE.SRGBColorSpace),
      (i.flipY = !1),
      (i.generateMipmaps = !0),
      (i.minFilter = 1008),
      (i.magFilter = 1006),
      (i.anisotropy = this.anisotropy),
      (i.onUpdate = () => {
        i.onUpdate = null; a.bitmap?.close(); a.bitmap = null;
      }),
      (i.needsUpdate = !0));
    (this.atlases.set(n.key, a), n.mesh && this._attach(n, a), this._trim());
  }
  _trim() {
    let t = 0;
    const bytes = a => a.bytes + (a.previous?.bytes ?? 0);
    for (const e of this.atlases.values()) t += bytes(e);
    if (t > jh) {
      const e = [...this.atlases.entries()].sort(
        ([, n], [, i]) => !!n.owner - !!i.owner || (n.owner ? i.owner.dist - n.owner.dist : n.last - i.last),
      );
      for (const [n, i] of e) {
        if (t <= jh) break;
        if (i.owner) {
          i.owner.atlas = null;
          const r = i.owner.mesh.material.userData.own;
          ((r.uImg.value = 0), (r.uRoof.value = this.blank), (i.owner.mesh.material.uniformsNeedUpdate = !0));
        }
        t -= bytes(i); this._disposeAtlas(i); this.atlases.delete(n);
      }
    }
    this.texBytes = t;
  }
  _sample(t, e) {
    const n = this.terrain;
    if (t.gridI < 0) {
      if (n.heightAt(t.clat, t.clon) === null) return !1;
      ((t.grid = new Float32Array(xn * xn).fill(NaN)),
        (t.gridI = 0),
        (t.fineAtStart = n.heightReady(t.clat, t.clon)),
        (t.gLat = Array.from({ length: xn }, (i, r) => ty2lat(t.y + r / (xn - 1), Kn))),
        (t.gLon = Array.from({ length: xn }, (i, r) => tx2lon(t.x + r / (xn - 1), Kn))));
    }
    for (; t.gridI < xn * xn;) {
      const i = (t.gridI / xn) | 0,
        r = t.gridI % xn,
        a = n.heightAt(t.gLat[i], t.gLon[r]);
      if (((t.grid[t.gridI++] = a === null ? NaN : a), (t.gridI & 7) === 0 && performance.now() > e))
        return t.gridI >= xn * xn;
    }
    return !0;
  }
  _applyHeights(t, deadline = Infinity) {
    const e = t.grid,
      n = e.find((d) => !Number.isNaN(d)) ?? 0;
    for (let d = 0; d < e.length; d++) Number.isNaN(e[d]) && (e[d] = n);
    const i = (d, p) => {
        const v = Math.min(1, Math.max(0, d / t.W + 0.5)) * (xn - 1),
          y = Math.min(1, Math.max(0, 0.5 - p / t.H)) * (xn - 1),
          x = Math.min(xn - 2, v | 0),
          g = Math.min(xn - 2, y | 0),
          _ = v - x,
          w = y - g,
          b = g * xn + x;
        return (e[b] * (1 - _) + e[b + 1] * _) * (1 - w) + (e[b + xn] * (1 - _) + e[b + xn + 1] * _) * w;
      },
      r = t.mesh.geometry.attributes.position,
      a = r.array,
      l = t.bInfo;
    // Initial placement can take many milliseconds for a dense tile. Process
    // it incrementally while the tile is invisible and not collision-active.
    // Refits of already visible tiles stay atomic to avoid partially moved
    // buildings or stale collision boxes.
    const work = !t.uploaded ? (t.sitWork ||= { next: 0, min: 1e9, max: -1e9,
      boxes: new Float32Array(t.count * 6), maxY: -1e9 }) : null;
    let h = work?.min ?? 1e9,
      u = work?.max ?? -1e9,
      c = 0,
      m = 0,
      k = -1,
      q = 0;
    const flush = () => k >= 0 && (t.uploaded && r.addUpdateRange(k * 3, (q - k) * 3), (m += q - k), (k = -1));
    for (let d = work?.next ?? 0; d < t.count; d++) {
      const p = d * 6,
        v = l[p],
        y = l[p + 1],
        x = l[p + 2],
        g = l[p + 3],
        _ = l[p + 4],
        w = l[p + 5];
      let b = i(v, y);
      Math.hypot(_ - x, w - g) > 8 &&
        (b = Math.min(b, i(x, y), i(_, y), i(v, g), i(v, w), i(x, g), i(_, g), i(x, w), i(_, w)));
      const S = b - t.base[d];
      if (((t.base[d] = b), b < h && (h = b), b > u && (u = b), !(Math.abs(S) < 0.01))) {
        const E = t.bStart[d],
          A = E + t.bCount[d];
        for (let F = E; F < A; F++) a[F * 3 + 1] += S;
        c++;
        (k >= 0 && E === q) || (flush(), (k = E));
        q = A;
      }
      if (work) {
        // Build the exact collision bounds during the same time-sliced pass,
        // instead of scanning a whole city tile when the aircraft nears it.
        let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
        for (let F = t.bStart[d], A = F + t.bCount[d]; F < A; F++) {
          const o = F * 3, x = a[o], y = a[o + 1], z = a[o + 2];
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
          if (z < z0) z0 = z; if (z > z1) z1 = z;
        }
        work.boxes.set([x0, y0, z0, x1, y1, z1], d * 6);
        if (y1 > work.maxY) work.maxY = y1;
      }
      if (work && (d & 31) === 31 && d + 1 < t.count && performance.now() > deadline) {
        work.next = d + 1; work.min = h; work.max = u;
        return false;
      }
    }
    t.sitWork = null;
    flush();
    if (work) { t.cb = work.boxes; t.cbVer = r.version ?? 0; t.cbMaxY = work.maxY; r.clearUpdateRanges(); }
    else if (c) m < a.length / 3 / 2 ? (r.needsUpdate = !0) : (r.clearUpdateRanges(), (r.needsUpdate = !0));
    const f = (h + u) / 2;
    ((t.mesh.geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(0, f + 150, 0),
      Math.hypot(t.W, t.H) / 2 + (u - h) / 2 + 700,
    )),
      (t.sited = !0),
      (t.fine = t.fineAtStart),
      (t.gridI = -1),
      t.uploaded && (t.mesh.visible = !0));
    return true;
  }
  _evict() {
    let t = 0;
    const e = [];
    for (const n of this.tiles.values()) {
      if (n.dist > this.radius * (n.mesh || n.state === 'ready' ? 1.35 : 1.1) && n.state !== 'decoding') {
        this._drop(n);
        continue;
      }
      n.mesh && ((t += n.tris), e.push(n));
    }
    if (t > this.triBudget) {
      e.sort((n, i) => i.dist - n.dist);
      for (const n of e) {
        if (t <= this.triBudget) break;
        t -= n.tris;
        // Avoid immediately refetching and decoding the same farther tile in
        // the next scenery tick. Approaching it or raising the budget clears it.
        this.budgetDeferred.set(n.key, { dist: n.dist, tris: n.tris, budget: this.triBudget, until: this.schedT + 20000 });
        if (this.budgetDeferred.size > 256) this.budgetDeferred.delete(this.budgetDeferred.keys().next().value);
        this._drop(n);
      }
    }
  }
  update(t, e, n, i, r) {
    this._checkWorkers(); // Also release timed-out ownership while disabled or above the scenery ceiling.
    if (!this.enabled) {
      (this.tiles.size && this.clear(), (this.group.visible = !1));
      return;
    }
    this.frame++;
    const a = performance.now(),
      l = this.geo,
      h = 1 - Math.min(1, Math.max(0, (i - Ol[0]) / (Ol[1] - Ol[0]))),
      u = i > Ol[1];
    if (
      ((r = r || this.env),
      (this.uni.uNight.value = r ? r.night : 0),
      (this.uni.uGain.value = this.roofGain),
      (this.group.visible = !u && this.facReady),
      (this.radius = (5800 + Math.min(Math.max(i, 0), 5e3) * 1.1 * this.altGrowth) * this.radiusScale),
      this.uni.uB.value.set(h * h * (3 - 2 * h), this.radius * 0.52, this.radius * 1.02),
      !u && a - this.schedT > 250)
    ) {
      this.schedT = a;
      const g = this.radius / R_EARTH / D2R,
        _ = g / Math.max(0.05, Math.cos(e * D2R)),
        w = 1 << Kn,
        b = Math.floor(lon2tx(n - _, Kn)),
        S = Math.floor(lon2tx(n + _, Kn)),
        E = Math.max(0, Math.floor(lat2ty(Math.min(85, e + g), Kn))),
        A = Math.min(w - 1, Math.floor(lat2ty(Math.max(-85, e - g), Kn)));
      for (let D = E; D <= A; D++)
        for (let N = b; N <= S; N++) {
          const R = ((N % w) + w) % w;
          this._tile(R, D, e, n);
        }
      for (const D of this.tiles.values()) D.dist = this._dist(D, e, n);
      this._ac = [e, n];
      (this._evict(), this._pump(), this._imgPump());
    }
    if (u) return;
    const f = performance.now() + this.sitMs, d = this._sitList;
    d.length = 0;
    for (const g of this.tiles.values()) {
      if (g.mesh && (!g.sited || (!g.fine && a - (g.refitT || 0) > 1500 && this.terrain.heightReady(g.clat, g.clon)) || g.gridI >= 0)) d.push(g);
    }
    if (d.length > 1) d.sort((g, _) => g.sited - _.sited || g.dist - _.dist);
    for (let k = 0; k < d.length; k++) {
      if (performance.now() > f) break;
      const g = d[k];
      (g.sited && g.gridI < 0 && ((g.refitT = a), (g.gridI = -1)), this._sample(g, f) && this._applyHeights(g, f));
    }
    d.length = 0;
    this._uploads(this.deferGpuUpload, 1);
    let p = 0,
      v = 0,
      y = 0;
    for (const g of this.tiles.values())
      if (g.mesh) {
        if (g.wver !== l.version) {
          const _ = l.toXZ(g.clat, g.clon);
          ((g.wx = _.x), (g.wz = _.z), (g.wver = l.version), g.mesh.scale.set(l.cos0 / g.cosT, 1, 1));
        }
        g.mesh.position.set(g.wx - t.x, -t.y, g.wz - t.z);
        // A whole tile outside the distance-fade range need not submit any
        // vertices. Keep one tile half-diagonal of margin around its centre.
        const margin = Math.hypot(g.W * l.cos0 / g.cosT, g.H) * 0.5 + 120;
        const tileDist = Math.hypot(g.mesh.position.x, g.mesh.position.z);
        g.mesh.visible = g.uploaded && tileDist <= this.radius + margin;
        if (g.mesh.visible && tileDist <= 3200 + margin) g.mesh.layers.enable(SHADOW_LAYER);
        else g.mesh.layers.disable(SHADOW_LAYER);
        const own = g.mesh.material.userData.own;
        own.uBorn.value = g.uploaded ? THREE.MathUtils.smoothstep(a - g.bornAt, 0, 750) : 0;
        if (g.atlas?.ready) own.uImg.value = THREE.MathUtils.smoothstep(a - g.atlasAt, 0, 650);
        if (g.mesh.visible) p += g.tris;
        v++; if (g.sited) y++;
      }
    const x = this.stats;
    ((x.texMB = (this.texBytes + (this.facReady ? 2 * Qp * to * to * 5.33 : 0)) / 2 ** 20),
      (x.atlases = this.atlases.size),
      (x.tiles = this.tiles.size),
      (x.ready = v),
      (x.tris = p),
      (x.fetching = this.fetching),
      (x.drawCalls = y),
      (x.decoding = this.workers.filter((g) => g.busy).length),
      (x.buildings = [...this.tiles.values()].reduce((g, _) => g + (_.count || 0), 0)));
  }
}

export { Buildings };

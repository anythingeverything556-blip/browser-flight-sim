import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { PostFX } from '../src/post.js';
import { SilShadow } from '../src/silshadow.js';
import { Weather } from '../src/weather.js';
if (typeof globalThis.OffscreenCanvas === 'undefined') {
  globalThis.OffscreenCanvas = class { getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(64 * 64 * 4) }) }; } };
}
const { flightCorridorDistance } = await import('../src/terrain.js');
const hudSrc = fs.readFileSync(new URL('../src/flight-hud.js', import.meta.url), 'utf8').replace("import './flight-hud.css';", '');
const { mountFlightHud } = await import('data:text/javascript,' + encodeURIComponent(hudSrc));

// 1. PostFX skips empty/zero-instance overlay passes and guards redundant setSize calls
{
  let setSizeCount = 0;
  const mkRt = () => ({
    width: 1, height: 1, depthTexture: {}, texture: { type: 1016 },
    setSize(w, h) { setSizeCount++; this.width = w; this.height = h; },
  });
  const p = Object.create(PostFX.prototype);
  p.smaa = true; p.lowBandwidth = false;
  for (const k of ['sceneRT', 'fxRT', 'aoRT', 'aoMaskRT', 'compRT', 'outRT', 'bloom', 'smaaPass']) p[k] = mkRt();
  p.setSize(1280, 720, 1280, 720, 1);
  const afterFirst = setSizeCount;
  assert.ok(afterFirst > 0, 'initial setSize resizes targets');
  p.setSize(1280, 720, 1280, 720, 1);
  assert.equal(setSizeCount, afterFirst, 'repeated identical setSize is a no-op');

  // Zero-instance instanced overlay child must not trigger buffered compRT or depth resolve
  const emptyInst = new THREE.InstancedBufferGeometry();
  emptyInst.instanceCount = 0;
  const overlayChild = { visible: true, geometry: emptyInst };
  const stop = Symbol('stop');
  const rt = { resolveDepthBuffer: true, depthTexture: {}, texture: {} };
  let resolvedDepth = null;
  const p2 = Object.create(PostFX.prototype);
  Object.assign(p2, {
    enabled: true, aoStrength: 0, bloomStrength: 0, smaa: false, dbg: {}, fxOn: false, fxRT: null,
    sceneRT: rt, compRT: { texture: {} }, aoRT: { width: 1, height: 1, texture: {} }, aoMaskRT: { texture: {} },
    glassWater: null, clouds: null, cloudParams: null, overlay: { children: [overlayChild] },
    renderer: {
      capabilities: { reversedDepthBuffer: false },
      setRenderTarget() {},
      render() { resolvedDepth = rt.resolveDepthBuffer; throw stop; },
    },
  });
  try { p2.render({}, { near: 0.1, far: 1000, layers: { disable() {} } }); } catch (e) { if (e !== stop) throw e; }
  assert.equal(resolvedDepth, false, 'zero-instance overlay child must not force scene depth resolve');
}

// 2. flightCorridorDistance out-buffer reuse matches allocating call exactly
{
  const a = { e: 5000, n: -3000, u: 0 };
  const alloc = flightCorridorDistance(1200, -900, a, 250, 250);
  const out = { f: -1, d: -1 };
  const ret = flightCorridorDistance(1200, -900, a, 250, 250, out);
  assert.equal(ret, out);
  assert.equal(out.f, alloc.f);
  assert.equal(out.d, alloc.d);
}

// 3. SilShadow caches draped ground vertices when aircraft/sun stay put and camera orbits
{
  const scene = new THREE.Scene();
  const sil = new SilShadow(scene, []);
  let groundCalls = 0;
  const groundAt = (x, z) => { groundCalls++; return 100 + 0.05 * x; };
  const fdm = { pos: new THREE.Vector3(10, 105, 20), quat: new THREE.Quaternion() };
  const env = { elev: 0.5, sunDir: new THREE.Vector3(0.4, 0.8, 0.4).normalize() };
  sil.place(fdm, new THREE.Vector3(0, 108, 0), env, 100, 5, groundAt);
  const firstCalls = groundCalls;
  assert.ok(firstCalls >= 81, 'first drape queries grid vertices');
  // Orbit camera without moving aircraft or sun
  sil.place(fdm, new THREE.Vector3(35, 112, -25), env, 100, 5, groundAt);
  assert.equal(groundCalls, firstCalls + 5, 'stationary aircraft reuses cached draped vertices during camera orbit');
  // Terrain elevation version bump invalidates cached draped vertices immediately
  groundAt._ver = 1;
  sil.place(fdm, new THREE.Vector3(35, 112, -25), env, 100, 5, groundAt);
  assert.ok(groundCalls > firstCalls + 10, 'terrain elevation version bump re-drapes cached shadow vertices');
  // Flat terrain uses 5-sample fast path with zero grid re-draping
  let flatCalls = 0;
  const flatGround = () => { flatCalls++; return 10; };
  sil.place(fdm, new THREE.Vector3(35, 112, -25), env, 10, 5, flatGround);
  assert.equal(flatCalls, 5, 'flat ground uses 5-point fast path instead of 81-vertex drape');
}

// 4. Weather dirty-checks gloom and fog DOM opacity writes
{
  let gloomWrites = 0, fogWrites = 0;
  const mkStyle = (onWrite) => ({
    _op: '',
    get opacity() { return this._op; },
    set opacity(v) { onWrite(); this._op = String(v); },
  });
  const w = new Weather({ width: 0, height: 0, style: {}, getContext: () => ({ clearRect() {}, beginPath() {}, stroke() {}, setTransform() {} }) });
  w.gloom = { style: mkStyle(() => gloomWrites++) };
  w.fog = { style: mkStyle(() => fogWrites++) };
  const cam = { agl: 100, daylight: 1, overcast: 0, geometryFog: false, weatherBelow: 1 };
  w.update(0.016, cam);
  w.update(0.016, cam);
  w.update(0.016, cam);
  assert.equal(gloomWrites, 1, 'unchanged gloom opacity writes once');
  assert.equal(fogWrites, 1, 'unchanged fog opacity writes once');
}

// 5. F27 setEnv/prepareF27Part do not recompile materials on non-null envMap swap
{
  const f27v = fs.readFileSync(new URL('../src/f27visual.js', import.meta.url), 'utf8');
  const f27l = fs.readFileSync(new URL('../src/f27lights.js', import.meta.url), 'utf8');
  assert.match(f27v, /!!m\.envMap !== !!tex/, 'f27visual guards needsUpdate to null<->non-null envMap transitions');
  assert.match(f27l, /!!material\.envMap !== !!envMap/, 'f27lights guards needsUpdate to null<->non-null envMap transitions');
}

// 6. Crash particles start hidden and stay hidden when cleared
{
  const crashSrc = fs.readFileSync(new URL('../src/crash.js', import.meta.url), 'utf8');
  assert.match(crashSrc, /this\.mesh\.visible\s*=\s*false/, 'crash particle mesh starts hidden');
  assert.match(crashSrc, /this\.mesh\.visible\s*=\s*n\s*>\s*0/, 'crash particle mesh visibility tracks live count');
}

// 7. flight-hud sync avoids redundant setProperty / attribute mutations
{
  let propWrites = 0, attrRemovals = 0;
  const props = new Map();
  const mkEl = (id, rect) => ({
    id, scrollHeight: 40, clientHeight: 40,
    style: {
      getPropertyValue: (k) => props.get(k) || '',
      setProperty: (k, v) => { propWrites++; props.set(k, v); },
    },
    getClientRects: () => [rect],
    getBoundingClientRect: () => rect,
    toggleAttribute: () => {},
    setAttribute: () => {},
    removeAttribute: () => { attrRemovals++; },
  });
  const radio = mkEl('radio', { left: 16, right: 200, top: 500, bottom: 560, width: 184, height: 60 });
  const strip = mkEl('strip', { left: 100, right: 900, top: 650, bottom: 704, width: 800, height: 54 });
  const status = mkEl('status', { left: 900, right: 1264, top: 16, bottom: 48, width: 364, height: 32 });
  const map = { radio, strip, status };
  const root = mkEl('html', { left: 0, right: 1280, top: 0, bottom: 720, width: 1280, height: 720 });
  let queued = null;
  const doc = {
    documentElement: root, body: {},
    getElementById: (id) => map[id] || null,
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const win = {
    innerWidth: 1280, innerHeight: 720,
    requestAnimationFrame: (fn) => { queued = fn; return 1; },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ display: 'flex', bottom: '16px', right: '16px', getPropertyValue: () => '0' }),
    MutationObserver: class { observe() {} disconnect() {} },
    addEventListener() {}, removeEventListener() {},
  };
  const hud = mountFlightHud(doc, win);
  queued();
  const writesAfter1 = propWrites, removalsAfter1 = attrRemovals;
  hud.sync(); queued();
  assert.equal(propWrites, writesAfter1, 'second identical HUD sync writes zero CSS properties');
  assert.equal(attrRemovals, removalsAfter1, 'second identical HUD sync mutates zero radio attributes');
  hud.destroy();
}

// 8. Hidden static pickTarget with matrixAutoUpdate=false still updates matrixWorld and raycasts under moved root
{
  const root = new THREE.Group();
  const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  child.position.set(1, 0, 0);
  child.visible = false;
  child.matrixAutoUpdate = false;
  child.updateMatrix();
  root.add(child);
  root.position.set(10, 5, -3);
  root.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(11, 5, 2), new THREE.Vector3(0, 0, -1));
  const hits = ray.intersectObjects([child], false);
  assert.ok(hits.length > 0, 'Hidden batched pickTarget must remain raycastable at moved world coordinates');
}

console.log('PASS lag-audit-regression-test');

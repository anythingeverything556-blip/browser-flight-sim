import assert from "node:assert/strict";
import fs from "node:fs";
import * as THREE from "three";
globalThis.OffscreenCanvas ||= class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return null; } };
const { Terrain } = await import("../src/terrain.js");
const { Buildings } = await import("../src/buildings.js");
const { WorldShadows } = await import("../src/shadows.js");

// 1. Terrain upload pacing: 256px base imagery uploads at full speed, >=512px heavy mips paced to 1/frame
{
  const tr = Object.create(Terrain.prototype);
  let uploads = 0;
  Object.assign(tr, {
    uploadQ: [], photoFades: new Set(), now: 1000,
    renderer: { initTexture() { uploads++; } },
    texBytes: 0, texCap: 1e9, loadBoost: false, didLargePhotoUpload: false,
  });
  const mk = (d, sz) => ({
    d, queued: true, disposed: false, built: true, tex: null, prevTex: null, prevTexBytes: 0,
    mesh: null, pendingMask: null,
    pendingTex: { image: { width: sz, height: sz }, generateMipmaps: true },
  });
  // Multiple 256px base tiles upload together in one frame (fast imagery streaming!)
  tr.uploadQ.push(mk(10, 256), mk(20, 256), mk(30, 256), mk(40, 256));
  tr.uploadTextures(1e6, 1, 1.5 * 2 ** 20, 1);
  assert.equal(uploads, 4, "all 4 fast 256px base tiles upload in one frame");
  assert.equal(tr.didLargePhotoUpload, false, "256px tiles do not stall buildings");
  // Heavy 512/1024px mipmapped photos are paced to 1/frame (0 on PMREM frames)
  uploads = 0;
  tr.uploadQ.push(mk(100, 512), mk(200, 512), mk(300, 1024));
  tr.uploadTextures(1e6, 1, 1e9, 0); // PMREM frame
  assert.equal(uploads, 0, "PMREM frame defers heavy >=512px mipmap uploads");
  tr.uploadTextures(1e6, 1, 1e9, 1); // steady frame
  assert.equal(uploads, 1, "steady flight paces heavy >=512px mipmap uploads to 1/frame");
  assert.equal(tr.didLargePhotoUpload, true);
  assert.equal(tr.uploadQ.length, 2, "remaining heavy photos drain on next frames");
  console.log("PASS  terrain upload pacing (full-speed 256px base imagery + 1/frame >=512px pacing)");
}

// 2. Buildings coordinated GPU deferral & 1 atlas/frame cap
{
  const b = Object.create(Buildings.prototype);
  let initCount = 0;
  Object.assign(b, {
    tiles: new Map(), atlases: new Map(), texQ: [], stats: {}, uploadBudget: 1e9,
    renderer: { initTexture() { initCount++; } },
    _showAtlas() {},
  });
  const makeTile = (key, dist, verts) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
    const mesh = new THREE.Mesh(geo); mesh.visible = false;
    return { key, dist, mesh, sited: true, uploaded: false, state: "ready" };
  };
  const t1 = makeTile("h1", 10, 2e6);
  const t2 = makeTile("s1", 20, 50000);
  b.tiles.set("h1", t1); b.tiles.set("s1", t2);
  const a1 = { key: "k1", owner: t2, bytes: 1e6, tex: {}, ready: false };
  const a2 = { key: "k2", owner: t2, bytes: 1e6, tex: {}, ready: false };
  t2.atlas = a1; b.atlases.set("k1", a1); b.atlases.set("k2", a2);
  b.texQ.push(a1, a2);
  b._uploads(true, 1); // deferred frame: skips heavy tile + atlas initTexture, small tile still shows
  assert.equal(t1.mesh.visible, false, "heavy city tile deferred on PMREM/terrain-upload frame");
  assert.equal(t2.mesh.visible, true, "small city tile still promotes immediately");
  assert.equal(initCount, 0, "roof atlas initTexture deferred on busy GPU frame");
  b._uploads(false, 1); // next frame: heavy tile promotes, atlas waits 1 frame so VBO + mipmap never collide
  assert.equal(t1.mesh.visible, true, "heavy tile promotes on next frame");
  assert.equal(initCount, 0, "roof atlas yields to heavy tile VBO upload");
  b._uploads(false, 1); // following frame: atlas uploads
  assert.equal(initCount, 1, "at most 1 roof atlas uploads per frame");
  console.log("PASS  buildings GPU upload pacing & deferral");
}

// 3. Shadows 1-cascade steady-state stagger & PMREM yield
{
  const dummyRenderer = {
    capabilities: { isWebGL2: false, reverseDepthBuffer: false },
    getRenderTarget: () => null, setRenderTarget() {},
    autoClear: true, shadowMap: { autoUpdate: true, needsUpdate: false },
    clear() {}, clearDepth() {}, render() { dummyRenderer.draws++; }, draws: 0,
  };
  const scene = new THREE.Scene();
  const root = new THREE.Group(); scene.add(root);
  const sh = new WorldShadows([root], dummyRenderer, false);
  sh.configure(3, 512, [60, 240, 1200]);
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 10000);
  const cw = new THREE.Vector3(0, 200, 0);
  const sun = new THREE.Vector3(0.4, 0.7, 0.5).normalize();
  // First frame draws initial uninitialized cascades
  sh.update(dummyRenderer, scene, cam, cw, 200, sun, 200, false);
  assert.deepEqual(sh.fresh, [true, true, true]);
  // Simulate altitude scale-step crossing while fresh -> staggered across frames, never all 3 at once!
  dummyRenderer.draws = 0;
  sh.update(dummyRenderer, scene, cam, cw, 260, sun, 260, false);
  assert.equal(dummyRenderer.draws, 1, "altitude scale step draws at most 1 cascade on first frame (got " + dummyRenderer.draws + ")");
  dummyRenderer.draws = 0;
  sh.update(dummyRenderer, scene, cam, cw, 260, sun, 260, false);
  assert.ok(dummyRenderer.draws <= 1, "second frame draws at most 1 cascade (got " + dummyRenderer.draws + ")");
  // Simulate PMREM frame deferring outer cascades
  sh.lastFrame[1] = sh.frame - 50; // due by age (36) but not overdue (120)
  sh.lastFrame[2] = sh.frame - 130; // due by age (120) but not overdue (240)
  dummyRenderer.draws = 0;
  sh.update(dummyRenderer, scene, cam, cw, 260, sun, 260, true);
  assert.equal(dummyRenderer.draws, 0, "PMREM frame defers non-overdue outer cascades by 1 frame");
  console.log("PASS  shadows 1-cascade steady-state stagger & PMREM yield");
}

// 4. Verify terrain.js paced eviction & trees.js cached-clock + staggered near activation
const terrainSrc = fs.readFileSync(new URL("../src/terrain.js", import.meta.url), "utf8");
assert(terrainSrc.includes("const maxDispose = this.texBytes > this.texCap * 1.15 ? 16 : 6;"), "terrain eviction is paced");
const treesSrc = fs.readFileSync(new URL("../src/trees.js", import.meta.url), "utf8");
assert(treesSrc.includes("v.userData.bornDone") && treesSrc.includes("newNear >= 4"), "trees use cached clock and staggered near activation");
const mainSrc = fs.readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
assert(mainSrc.includes("terrain.deferGpuUpload =") && mainSrc.includes("buildings.deferGpuUpload ="), "main coordinates frame GPU spikes");
console.log("ALL ANTI-STUTTER TESTS PASSED");

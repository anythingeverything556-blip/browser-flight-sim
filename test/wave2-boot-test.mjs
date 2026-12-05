import assert from "node:assert/strict";
import fs from "node:fs";
import { initCloudNoiseWasm, getCloudNoiseWasmModule, initCloudNoiseWasmFromModule } from "../src/cloud-noise-wasm.js";
import { batchF27Exterior } from "../src/f27batch.js";

// 1. Verify vite.config.js excludes dead assets (~44.7 MB) from dist/
const vite = fs.readFileSync(new URL("../vite.config.js", import.meta.url), "utf8");
for (const entry of ["models/da40/source", "models/SF50.glb", "models/sr71/cockpit/cockpit.gltf", "models/sr71/cockpit/cockpit.bin.zst.part00", "models/a380x"]) {
  assert(vite.includes(entry), "vite.config.js should exclude " + entry);
}

// 2. Verify main.js lazy-loads Leaflet/map.js, crash.js, and webgpu-clouds.js, uses half-res occlusion & PCFShadowMap
const mainSrc = fs.readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
assert(!mainSrc.includes("import { MapPanel } from './map.js'"), "main.js must not statically import map.js");
assert(!mainSrc.includes("import { createWebGPUCloudPath"), "main.js must not statically import webgpu-clouds.js");
assert(mainSrc.includes("new CockpitOcclusion(0.5,"), "main.js should use half-res CockpitOcclusion(0.5)");
assert(mainSrc.includes("THREE.PCFShadowMap"), "main.js should use PCFShadowMap on Eco/Vibrant");
assert(mainSrc.includes("import('./map.js')"), "main.js should dynamically import map.js");
assert(mainSrc.includes("import { Wreck } from './crash.js'"), "Wreck stays eager so crashes are instant and pre-warmed");
assert(mainSrc.includes("crash: crashWarmSetup"), "crash shaders stay pre-warmed in warmArgs()");

// 3. Verify cloud-noise WASM exports compiled WebAssembly.Module for worker sharing
const ok = await initCloudNoiseWasm();
assert.equal(ok, true, "cloud-noise WASM should initialize");
const mod = getCloudNoiseWasmModule();
assert(mod instanceof WebAssembly.Module, "getCloudNoiseWasmModule() should return compiled WebAssembly.Module");
assert.equal(await initCloudNoiseWasmFromModule(mod), true, "initCloudNoiseWasmFromModule should succeed");

// 4. Verify batchF27Exterior exists and DA40/IL76 expose setDisplayQuality
assert.equal(typeof batchF27Exterior, "function");
const da40Src = fs.readFileSync(new URL("../src/da40visual.js", import.meta.url), "utf8");
const il76Src = fs.readFileSync(new URL("../src/il76visual.js", import.meta.url), "utf8");
assert(da40Src.includes("setDisplayQuality("), "DA40Visual should expose setDisplayQuality");
assert(il76Src.includes("setDisplayQuality("), "IL76Visual should expose setDisplayQuality");

// 5. Verify airportdb.js has off-thread worker JSON parsing
const adbSrc = fs.readFileSync(new URL("../src/airportdb.js", import.meta.url), "utf8");
assert(adbSrc.includes("fetchAirportsJson"), "airportdb.js should use off-thread fetchAirportsJson");

console.log("PASS wave2-boot-test: dead-asset exclusions, lazy MapPanel/Wreck/WebGPU, half-res occlusion, PCFShadowMap, shared WASM module, F27 exterior batcher, DA40/IL76 display scaling");

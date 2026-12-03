import { initBetWasm, betWasmInfo } from './bet-wasm.js';
import { initTerrainWasm, terrainWasmInfo } from './terrain-wasm.js';
import { initBuildingsWasm, buildingsWasmInfo } from './buildings-wasm.js';
import { initTreesWasm, treesWasmInfo } from './trees-wasm.js';
import { initCloudNoiseWasm, cloudNoiseWasmInfo } from './cloud-noise-wasm.js';
import { loadAudioDspWasm, audioDspWasmInfo } from './audio-dsp-wasm.js';
import { loadCrashWasm, crashWasmInfo } from './crash-wasm.js';

export type WasmLanguage = 'rust' | 'zig' | 'cpp17' | 'c11' | 'assemblyscript';

/** Core engines are fixed; optional kernels (e.g. audioDsp, crash) extend the registry with any id. */
export type WasmModuleLanguage = WasmLanguage | (string & {});

/** Loose readiness snapshot the per-language info() helpers may return. */
export interface WasmModuleInfo {
  readonly engine?: string;
  readonly ready?: boolean;
  readonly wasmBytes?: number | null;
  readonly bytes?: number | null;
  readonly size?: number | null;
  readonly byteLength?: number | null;
  readonly binaryBytes?: number | null;
}

export interface WasmModuleDescriptor {
  readonly id: string;
  readonly language: WasmModuleLanguage;
  readonly subsystem: string;
  readonly init: (baseUrl?: string) => Promise<unknown>;
  readonly info: () => WasmModuleInfo | null | undefined;
}

export interface WasmModuleStatus {
  readonly id: string;
  readonly language: WasmModuleLanguage;
  readonly subsystem: string;
  readonly ready: boolean;
  readonly wasmBytes: number;
  readonly engine: string;
}

export interface PolyglotWasmSummary {
  readonly coordinator: 'typescript';
  readonly readyCount: number;
  readonly totalCount: number;
  readonly totalWasmBytes: number;
  readonly modules: readonly WasmModuleStatus[];
}

const coreModules: readonly WasmModuleDescriptor[] = [
  { id: 'bet_core', language: 'rust', subsystem: '120 Hz Blade Element Theory aerodynamics', init: initBetWasm, info: betWasmInfo },
  { id: 'terrain_dem', language: 'zig', subsystem: 'Terrarium DEM decode, spike repair & photo balance', init: initTerrainWasm, info: terrainWasmInfo },
  { id: 'buildings_mesh', language: 'cpp17', subsystem: 'City mesh vertex indexing & building collision', init: initBuildingsWasm, info: buildingsWasmInfo },
  { id: 'trees_raster', language: 'c11', subsystem: 'Polygon/line mask rasterization & forest scatter', init: initTreesWasm, info: treesWasmInfo },
  { id: 'cloud_noise', language: 'assemblyscript', subsystem: '3D Perlin-Worley cauliflower cloud noise', init: initCloudNoiseWasm, info: cloudNoiseWasmInfo },
  { id: 'audio_dsp', language: 'c11', subsystem: 'AudioWorklet engine, prop, wind & gear DSP', init: loadAudioDspWasm, info: audioDspWasmInfo },
  { id: 'crash_physics', language: 'rust', subsystem: 'Mesh plane splitting & rigid-body debris physics', init: loadCrashWasm, info: crashWasmInfo },
];

// Optional kernels registered by the app (e.g. audio DSP, crash mesh splitting).
const extraModules: WasmModuleDescriptor[] = [];
let bootPromise: Promise<PolyglotWasmSummary> | null = null;
let bootBaseUrl: string | undefined;

/** Register an optional kernel so it joins boot and status reporting. Safe before or after initPolyglotWasm(). */
export function registerExtraWasmModule(mod: WasmModuleDescriptor): void {
  extraModules.push(mod);
  if (bootPromise) void mod.init(bootBaseUrl);
}

function readStatus(mod: WasmModuleDescriptor): WasmModuleStatus {
  const info = mod.info();
  return {
    id: mod.id,
    language: mod.language,
    subsystem: mod.subsystem,
    ready: Boolean(info?.ready),
    wasmBytes: Number(info?.wasmBytes ?? info?.bytes ?? info?.size ?? info?.byteLength ?? info?.binaryBytes ?? 0),
    engine: String(info?.engine || `${mod.language}-wasm`),
  };
}

export function polyglotWasmStatus(): PolyglotWasmSummary {
  const modules = [...coreModules, ...extraModules].map(readStatus);
  const readyCount = modules.filter((m) => m.ready).length;
  const totalWasmBytes = modules.reduce((sum, m) => sum + m.wasmBytes, 0);
  return {
    coordinator: 'typescript',
    readyCount,
    totalCount: modules.length,
    totalWasmBytes,
    modules,
  };
}

// Warm the main-thread WASM modules concurrently (workers also preload their own instances).
export function initPolyglotWasm(baseUrl?: string): Promise<PolyglotWasmSummary> {
  if (bootPromise) return bootPromise;
  bootBaseUrl = baseUrl;
  bootPromise = Promise.allSettled([...coreModules, ...extraModules].map((m) => m.init(baseUrl))).then(() => polyglotWasmStatus());
  return bootPromise;
}

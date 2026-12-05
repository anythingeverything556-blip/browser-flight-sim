// GPU & machine classification for automatic first-run mode selection (Eco / Vibrant / Max)
// and hardware-aware caps on macOS (Apple Silicon TBDR / Safari) and Windows integrated GPUs (ANGLE D3D11).
const SOFTWARE = /SwiftShader|llvmpipe|softpipe|Software Rasterizer|Microsoft Basic Render|lavapipe/i;
// discrete parts whose names would otherwise match an integrated pattern below
const DISCRETE = /GeForce|NVIDIA|Quadro|RTX|Radeon\s*(\(TM\)\s*)?(RX|R9|R7|HD\s*[5-8]\d{3}|Pro|VII)|Radeon\s+\d{3,4}M?\s+Series|Arc\(TM\) A\d|Intel\(R\) Arc|Apple M\d+ (Pro|Max|Ultra)/i;
// integrated: Intel HD/UHD/Iris, AMD APUs (Radeon(TM) Graphics, 610M-890M, Vega 3-11), Apple M-series base and Apple GPU (Safari), mobile parts
const INTEGRATED = /Intel|Iris|UHD|HD Graphics|Radeon\(TM\)\s*Graphics|Radeon Graphics|Radeon\s*(\(TM\)\s*)?[6-8][0-9]0M|Radeon\s*(\(TM\)\s*)?Vega\s*\d+\s*Graphics|Vega \d+(?!\d)|Apple M\d+|Apple GPU|Mali|Adreno|PowerVR|Xclipse/i;
// weaker legacy Windows integrated parts that should boot straight into Eco
const LOW_IGPU = /Intel\(R\)\s*(HD|UHD)\s*Graphics|Intel\s+(HD|UHD)|Radeon\s*(\(TM\)\s*)?Vega\s*[3-8]\b|Radeon\s*(\(TM\)\s*)?610M|Mali|Adreno|PowerVR/i;

export const GFX_MODES = ['eco', 'vibrant', 'max'];

export function normalizeGfxMode(name, fallback = 'vibrant') {
  const k = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (k === 'eco' || k === 'low') return 'eco';
  if (k === 'vibrant' || k === 'normal' || k === 'high') return 'vibrant';
  if (k === 'max' || k === 'ultra') return 'max';
  return fallback;
}

export function gpuClass(name) {
  const s = String(name || '');
  if (!s) return 'unknown';
  if (SOFTWARE.test(s)) return 'software';
  if (DISCRETE.test(s)) return 'discrete';
  if (INTEGRATED.test(s)) return 'integrated';
  return 'discrete';
}

export function detectMachineProfile(gl, nav = typeof navigator !== 'undefined' ? navigator : {}) {
  let gpuName = '';
  try {
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      gpuName = String((dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    }
  } catch { /* masked or unavailable */ }
  const ua = String(nav.userAgent || '');
  const isMac = /Macintosh|Mac OS X/i.test(ua);
  const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(ua);
  const gpuKind = gpuClass(gpuName);
  const memRaw = Number(nav.deviceMemory);
  const memoryGB = Number.isFinite(memRaw) && memRaw > 0 ? memRaw : 0;
  const unknownMemory = memoryGB === 0;
  const isWinIGPU = !isMac && (gpuKind === 'integrated' || gpuKind === 'software');
  const isLowEndWinIGPU = isWinIGPU && (gpuKind === 'software' || LOW_IGPU.test(gpuName));
  // Safari omits deviceMemory and Chrome clamps Macs to 8 GB: guard 8 GB / unknown-RAM Macs & all Windows iGPUs.
  const isLean = gpuKind === 'software' || isWinIGPU || (memoryGB > 0 && memoryGB <= 4) || (isMac && unknownMemory);
  return { gpuName, gpuKind, isMac, isSafari, memoryGB, unknownMemory, isWinIGPU, isLowEndWinIGPU, isLean };
}

// First-run mode: Eco on software / low-tier Windows iGPU / <=4 GB RAM, Vibrant on Apple Silicon / mid iGPU / Safari, Max on discrete GPUs.
export function firstRunGfx(name, opts = {}) {
  const cls = gpuClass(name);
  const mem = Number(opts.memoryGB || 0);
  if (cls === 'software') return 'eco';
  if (mem > 0 && mem <= 4) return 'eco';
  if (cls === 'integrated') {
    if (!opts.isMac && LOW_IGPU.test(String(name || ''))) return 'eco';
    return 'vibrant';
  }
  if (opts.isMac && (opts.isSafari || opts.unknownMemory)) return 'vibrant';
  return cls === 'discrete' ? 'max' : 'vibrant';
}

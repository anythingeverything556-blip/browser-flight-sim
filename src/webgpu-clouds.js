// Optional WebGPU compute path for the volumetric clouds.
//
// This module is deliberately self-contained and inert by default: unless a
// WebGPU adapter is present AND a caller asks for the path, every entry point
// resolves to a clean `{ active: false, backend: 'webgl2', reason }` result so
// the WebGL2 raymarcher in vclouds.js keeps rendering seamlessly. Nothing
// throws on unsupported browsers, nothing evals (safe under the production
// _headers CSP), and no state is created before a device is actually handed out.
//
// The WGSL kernels mirror the upgraded cauliflower marcher:
//   - CLOUD_NOISE_WGSL: compute shader baking a 64^3 RGBA Perlin-Worley shape
//     volume (R = Perlin-Worley base remapped against the G/B/A Worley FBM)
//     into a texture_storage_3d<rgba8unorm>. It is the GPU-side twin of
//     cloud-noise.js / cloud_noise.wasm; the hashes differ, the layout matches.
//   - CLOUD_MARCH_WGSL: compute raymarcher with the same two-fetch RGBA
//     remap, sharpened cluster field, height-weighted inverted-Worley erosion,
//     3-octave multi-scatter, dual-lobe Henyey-Greenstein and Beer-Powder
//     lighting as src/vclouds.js.

export const WEBGPU_NOISE_DIM = 64;

export const CLOUD_NOISE_WGSL = /* wgsl */ `
struct NoiseParams {
  dim : u32,
  seed : u32,
};

@group(0) @binding(0) var<uniform> params : NoiseParams;
@group(0) @binding(1) var dst : texture_storage_3d<rgba8unorm, write>;

fn hash31(c : vec3<i32>) -> vec3<f32> {
  var q = vec3<u32>(u32(c.x), u32(c.y), u32(c.z));
  q = q * vec3<u32>(1597334677u, 3812015801u, 2654435761u) + vec3<u32>(0x9e3779b9u, 0x85ebca6bu, 0xc2b2ae35u);
  q = (q ^ (q >> vec3<u32>(15u))) * vec3<u32>(2246822519u, 3266489917u, 668265263u);
  q = q ^ (q >> vec3<u32>(13u));
  let m = vec3<f32>(vec3<u32>(q) & vec3<u32>(16777215u));
  return m / 16777216.0;
}

fn hash33(c : vec3<i32>) -> vec3<f32> {
  // gradients in [-1, 1]
  return hash31(c) * 2.0 - vec3<f32>(1.0);
}

fn fade(t : f32) -> f32 {
  return t * t * (3.0 - 2.0 * t);
}

fn wrapCell(c : vec3<i32>, freq : i32) -> vec3<i32> {
  let f = vec3<i32>(freq, freq, freq);
  return ((c % f) + f) % f;
}

fn gradDot(i0 : vec3<i32>, corner : vec3<i32>, f : vec3<f32>, freq : i32, seed : u32) -> f32 {
  let cell = wrapCell(i0 + corner, freq);
  let g = hash33(cell * 3 + vec3<i32>(i32(seed)));
  let o = f - vec3<f32>(corner);
  return dot(g, o);
}

// one octave of tiling 3D gradient (Perlin) noise
fn perlin(p : vec3<f32>, freq : i32, seed : u32) -> f32 {
  let x = p * f32(freq);
  let i0 = vec3<i32>(floor(x));
  let f = x - vec3<f32>(i0);
  let u = vec3<f32>(fade(f.x), fade(f.y), fade(f.z));
  let d000 = gradDot(i0, vec3<i32>(0, 0, 0), f, freq, seed);
  let d100 = gradDot(i0, vec3<i32>(1, 0, 0), f, freq, seed);
  let d010 = gradDot(i0, vec3<i32>(0, 1, 0), f, freq, seed);
  let d110 = gradDot(i0, vec3<i32>(1, 1, 0), f, freq, seed);
  let d001 = gradDot(i0, vec3<i32>(0, 0, 1), f, freq, seed);
  let d101 = gradDot(i0, vec3<i32>(1, 0, 1), f, freq, seed);
  let d011 = gradDot(i0, vec3<i32>(0, 1, 1), f, freq, seed);
  let d111 = gradDot(i0, vec3<i32>(1, 1, 1), f, freq, seed);
  let x00 = mix(d000, d100, u.x);
  let x10 = mix(d010, d110, u.x);
  let x01 = mix(d001, d101, u.x);
  let x11 = mix(d011, d111, u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

// one octave of tiling inverted-Worley (1 - F1 distance)
fn worley(p : vec3<f32>, freq : i32, seed : u32) -> f32 {
  let x = p * f32(freq);
  let i0 = vec3<i32>(floor(x));
  var best = 9.0;
  for (var k = -1; k <= 1; k++) {
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let c = i0 + vec3<i32>(i, j, k);
        let r = hash31(wrapCell(c, freq) * 5 + vec3<i32>(i32(seed)));
        let d = length(vec3<f32>(c) + r - x);
        best = min(best, d);
      }
    }
  }
  return clamp(1.0 - best, 0.0, 1.0);
}

@compute @workgroup_size(4, 4, 4)
fn genCloudNoise(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dim = params.dim;
  if (gid.x >= dim || gid.y >= dim || gid.z >= dim) {
    return;
  }
  let p = (vec3<f32>(gid) + vec3<f32>(0.5)) / f32(dim);
  let s = params.seed;
  let w4 = worley(p, 4, s + 11u);
  let w8 = worley(p, 8, s + 23u);
  let w16 = worley(p, 16, s + 53u);
  let fbm = w4 * 0.625 + w8 * 0.25 + w16 * 0.125;
  let pl = perlin(p, 4, s + 71u) + perlin(p, 8, s + 87u) * 0.5 + perlin(p, 16, s + 101u) * 0.25;
  // signed 3-octave perlin spans roughly [-1.05, 1.05]; fold into [0, 1]
  let pln = clamp(pl * 0.476 + 0.5, 0.0, 1.0);
  // base = remap(R, FBM - 1, 1, 0, 1): broad perlin billows keep hard worley lobes
  let base = clamp((pln - fbm + 1.0) / (2.0 - fbm), 0.0, 1.0);
  textureStore(dst, vec3<i32>(gid), vec4<f32>(base, w4, w8, w16));
}
`;

export const CLOUD_MARCH_WGSL = /* wgsl */ `
struct CloudUniforms {
  camRot : mat3x3<f32>,   // world-from-view rotation (columns)
  tanHalf : vec2<f32>,    // 1 / projection m00, m11
  off : vec2<f32>,        // full cloud-field offset: anchor + drift + camera xz (vclouds.js uOff)
  camAlt : f32,
  base : f32,
  top : f32,
  cover : f32,
  evo : f32,
  steps : f32,
  lightSteps : f32,
  sceneT : f32,
  sunDir : vec3<f32>,
  padA : f32,
  sunCol : vec3<f32>,
  padB : f32,
  amb : vec3<f32>,
  padC : f32,
  night : vec3<f32>,
  padD : f32,
  fogCol : vec3<f32>,
  aerialK : f32,
  storm : f32,
  precip : f32,
};

@group(0) @binding(0) var<uniform> u : CloudUniforms;
@group(0) @binding(1) var tShape : texture_3d<f32>;
@group(0) @binding(2) var tDetail : texture_3d<f32>;
@group(0) @binding(3) var samp : sampler;
@group(0) @binding(4) var outTex : texture_storage_2d<rgba16float, write>;

const ATM_R : f32 = 6371000.0;

fn h21(pIn : vec2<f32>) -> f32 {
  var p = fract(pIn * vec2<f32>(0.1031, 0.103));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

fn vn2(pIn : vec2<f32>) -> f32 {
  let i = floor(pIn);
  let f = fract(pIn);
  let ff = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2<f32>(1.0, 0.0)), ff.x), mix(h21(i + vec2<f32>(0.0, 1.0)), h21(i + vec2<f32>(1.0, 1.0)), ff.x), ff.y);
}

// macro cluster field, identical weights to src/vclouds.js weather()
fn weather(xz : vec2<f32>) -> f32 {
  let p = xz / 26000.0;
  return 0.28 * vn2(xz / 110000.0 + vec2<f32>(19.0)) + 0.26 * vn2(p) + 0.22 * vn2(p * 2.7 + vec2<f32>(7.1, 3.3)) + 0.12 * vn2(p * 6.3 + vec2<f32>(3.3, 9.1)) + 0.16 * vn2(p * 9.0 + vec2<f32>(11.3, 5.9));
}

fn raySphere(o : vec3<f32>, d : vec3<f32>, r : f32) -> vec2<f32> {
  let b = dot(o, d);
  let c = dot(o, o) - r * r;
  let h = b * b - c;
  if (h < 0.0) {
    return vec2<f32>(-1.0, -1.0);
  }
  let s = sqrt(h);
  return vec2<f32>(-b - s, -b + s);
}

fn worleyFbm(c : vec4<f32>) -> f32 {
  return dot(c.gba, vec3<f32>(0.625, 0.25, 0.125));
}

fn perlinWorley(c : vec4<f32>) -> f32 {
  let f = worleyFbm(c);
  let lo = (1.0 - f) * 0.62; return clamp((c.r - lo) / max(0.38, 1.0 - lo), 0.0, 1.0);
}

fn density(rel : vec3<f32>, h : f32, fine : f32, wv : f32, cov : f32, clearWeight : f32, shapeBlend : f32) -> f32 {
  let hn = (h - u.base) / (u.top - u.base);
  if (hn <= 0.0 || hn >= 1.0) {
    return 0.0;
  }
  let wp = vec3<f32>(rel.x + wv * 5100.0, h, rel.z + wv * 3700.0);
  let wr = vec3<f32>(0.8 * wp.x - 0.6 * wp.z, wp.y, 0.6 * wp.x + 0.8 * wp.z);
  let c1 = textureSampleLevel(tShape, samp, wp * vec3<f32>(1.0 / 3400.0, 1.0 / 2600.0, 1.0 / 3400.0) + vec3<f32>(u.off.x / 3400.0, u.evo, u.off.y / 3400.0), 0.0);
  let rot = vec2<f32>(0.8 * u.off.x - 0.6 * u.off.y, 0.6 * u.off.x + 0.8 * u.off.y);
  let c2 = textureSampleLevel(tShape, samp, wr * vec3<f32>(1.0 / 8800.0, 1.0 / 4400.0, 1.0 / 8800.0) + vec3<f32>(0.37 + rot.x / 8800.0, 0.37 + u.evo * 0.7, 0.37 + rot.y / 8800.0), 0.0);
  var s = perlinWorley(c1) * 0.68 + perlinWorley(c2) * 0.36;
  s = s * (0.9 + 0.1 * smoothstep(0.0, 0.25, hn));
  s = mix(smoothstep(0.60, 0.80, s), 0.5 + 0.5 * smoothstep(0.55, 0.80, s), shapeBlend);
  // cloudBodyDensity (weather-visuals.js)
  let top = mix(0.54, 1.0, cov) * mix(0.78, 1.0, s);
  let profile = smoothstep(0.0, 0.055, hn) * (1.0 - smoothstep(top * 0.65, top, hn));
  let threshold = (1.0 - cov) * (0.93 + 0.25 * hn);
  var d = clamp((s - threshold) / max(cov * 0.55, 0.06), 0.0, 1.0) * profile * clearWeight;
  if (fine > 0.0 && d > 0.0) {
    let e = textureSampleLevel(tDetail, samp, wp / 900.0 + vec3<f32>(u.off.x / 900.0, 0.0, u.off.y / 900.0), 0.0).r;
    d = clamp((d - e * (0.34 + 0.30 * hn + 0.16 * (1.0 - d)) * fine) * 1.72, 0.0, 1.0);
  }
  return d;
}

fn hg(c : f32, g : f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / (12.5663706 * pow(1.0 + g2 - 2.0 * g * c, 1.5));
}

@compute @workgroup_size(8, 8)
fn marchClouds(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dims = vec2<f32>(textureDimensions(outTex));
  if (f32(gid.x) >= dims.x || f32(gid.y) >= dims.y) {
    return;
  }
  let uv = (vec2<f32>(vec2<u32>(gid.xy)) + vec2<f32>(0.5)) / dims;
  let ndc = uv * 2.0 - vec2<f32>(1.0);
  let dir = normalize(u.camRot * vec3<f32>(ndc * u.tanHalf, -1.0));
  let o = vec3<f32>(0.0, ATM_R + u.camAlt, 0.0);
  let si = raySphere(o, dir, ATM_R + u.base);
  let so = raySphere(o, dir, ATM_R + u.top);
  let sg = raySphere(o, dir, ATM_R);
  var t0 = 0.0;
  var t1 = -1.0;
  if (u.camAlt < u.base) {
    t0 = si.y;
    t1 = select(so.y, -1.0, sg.x > 0.0);
  } else if (u.camAlt < u.top) {
    t0 = 0.0;
    t1 = select(so.y, si.x, si.x > 0.0);
  } else {
    t0 = max(so.x, 0.0);
    if (so.x < 0.0) {
      t1 = -1.0;
    } else {
      t1 = select(si.x, so.y, si.x <= 0.0);
    }
  }
  t1 = min(t1, min(u.sceneT, t0 + 70000.0));
  var col = vec3<f32>(0.0);
  var alpha = 0.0;
  if (t1 > t0) {
    let L = t1 - t0;
    let stepN = max(u.steps, 12.0);
    let j = h21(vec2<f32>(gid.xy) * 1.37 + vec2<f32>(17.0));
    let day = smoothstep(-0.06, 0.02, u.sunDir.y);
    let lightDir = normalize(mix(vec3<f32>(0.0, 1.0, 0.0), u.sunDir, day));
    let cosT = dot(dir, lightDir);
    let phF = hg(cosT, 0.66);
    let phB = hg(cosT, -0.26);
    let sunC = u.sunCol * (2.0 * day) + vec3<f32>(0.018, 0.025, 0.04) * (1.0 - day);
    let closed = smoothstep(0.8, 1.0, u.cover);
    let clearLo = mix(0.38, 0.35, smoothstep(0.85, 1.0, u.cover));
    let shapeBlend = smoothstep(0.75, 1.0, u.cover);
    var t = t0;
    var run = 0.0;
    var warm = 0.0;
    var lastOd = 0.0;
    var trans = 1.0;
    var tw = 0.0;
    var ts = 0.0;
    var scat = vec3<f32>(0.0);
    for (var i = 0; i < 64; i++) {
      if (f32(i) >= stepN || t >= t1) {
        break;
      }
      let uu = (f32(i) + j) / stepN;
      let dt = L * (2.0 * uu + 1.0 / stepN) / stepN;
      var adv = dt;
      if (run > 0.0) {
        adv = adv * (1.0 + min(run, 2.4));
      }
      if (warm > 0.0) {
        adv = adv * 0.72;
        warm = warm - 1.0;
      }
      let p = dir * t;
      let h = length(o + p) - ATM_R;
      if (h <= u.base || h >= u.top) {
        run = min(run + 1.0, 2.4);
        t = t + adv;
        continue;
      }
      let wv = weather(p.xz + u.off);
      let clearWeight = mix(smoothstep(clearLo, clearLo + 0.08, wv), 1.0, closed);
      if (clearWeight <= 0.0) {
        run = min(run + 1.0, 2.4);
        t = t + adv;
        continue;
      }
      var wvc = wv * wv * (3.0 - 2.0 * wv);
      wvc = wvc * wvc * (3.0 - 2.0 * wvc);
      wvc = wvc * wvc * (3.0 - 2.0 * wvc);
      let cov = mix(clamp(u.cover * (0.25 + 1.75 * wvc), 0.0, 1.0), 1.0, closed);
      let d = density(p, h, 1.0 - smoothstep(120.0, 460.0, dt), wv, cov, clearWeight, shapeBlend);
      if (d <= 0.003) {
        run = min(run + 1.0, 2.4);
        t = t + adv;
        continue;
      }
      run = 0.0;
      warm = 2.0;
      let sig = mix(0.009, 0.014, u.precip) * d;
      var od = lastOd;
      if (trans > 0.3) {
        od = 0.0;
        var ls = 85.0;
        var q = p;
        for (var k = 0; k < 6; k++) {
          if (f32(k) >= u.lightSteps) {
            break;
          }
          q = q + lightDir * ls;
          od = od + density(q, length(o + q) - ATM_R, 0.0, wv, cov, clearWeight, shapeBlend) * ls;
          ls = ls * 2.1;
        }
        lastOd = od;
      }
      let hn = clamp((h - u.base) / (u.top - u.base), 0.0, 1.0);
      let skyAccess = smoothstep(0.02, 0.85, hn);
      let crown = mix(0.62, 1.26, smoothstep(0.3, 0.72, wv));
      let deep = exp(-0.012 * od);
      let amb = mix(u.amb * 3.14159 * 0.34 * vec3<f32>(0.84, 0.96, 1.18), u.amb * 3.14159 * 0.9, skyAccess);
      let ambG = mix(amb, vec3<f32>(dot(amb, vec3<f32>(0.2126, 0.7152, 0.0722))) * 1.12, 0.35 + 0.55 * (1.0 - deep));
      let bounce = vec3<f32>(0.30, 0.19, 0.10) * day * 0.12 * (1.0 - smoothstep(0.0, 0.45, hn));
      let powder = 1.0 - 0.62 * exp(-od * 0.085);
      var extF = 1.0;
      var lum = 1.0;
      var phA = 1.0;
      var lsc = vec3<f32>(0.0);
      for (var oct = 0; oct < 3; oct++) {
        let tl = exp(-0.012 * od * extF);
        lsc = lsc + sunC * lum * (mix(phF, phB, 0.24) * phA * tl * powder * 1.18 + 0.022 * tl)
                  + ambG * lum * (0.13 + 0.8 * skyAccess * crown)
                  + bounce * lum;
        extF = extF * 0.25;
        lum = lum * 0.52;
        phA = phA * 0.55;
      }
      lsc = lsc + u.night * (0.05 + 0.16 * skyAccess);
      lsc = lsc * (1.0 - 0.22 * u.storm * (1.0 - skyAccess));
      let ext = exp(-sig * dt);
      let a = trans * (1.0 - ext);
      scat = scat + lsc * a;
      ts = ts + a * t;
      tw = tw + a;
      trans = trans * ext;
      if (trans < 0.02) {
        break;
      }
      t = t + adv;
    }
    if (tw > 0.0001) {
      let tm = ts / tw;
      col = mix(u.fogCol, scat / tw, exp(-tm * u.aerialK));
      alpha = 1.0 - trans;
    }
  }
  textureStore(outTex, vec2<i32>(gid.xy), vec4<f32>(col, alpha));
}
`;

let cachedProbe = null;

// Capability probe: navigator.gpu plus a real adapter request. Cached; pass
// { fresh: true } to re-probe. Resolves false (never throws) without WebGPU.
export async function isWebGPUSupported(options = {}) {
  if (!options.fresh && cachedProbe) return cachedProbe;
  const gpu = globalThis.navigator && globalThis.navigator.gpu;
  let ok = false;
  if (gpu) {
    try {
      ok = !!(await gpu.requestAdapter());
    } catch {
      ok = false;
    }
  }
  cachedProbe = ok;
  return ok;
}

// Initializes the WebGPU cloud path when supported and allowed, otherwise
// resolves to a clean WebGL2 fallback descriptor. Never throws.
export async function createWebGPUCloudPath(options = {}) {
  const enabled = options.enabled !== false;
  if (!enabled) return { active: false, backend: 'webgl2', reason: 'webgpu-disabled' };
  const gpu = globalThis.navigator && globalThis.navigator.gpu;
  if (!gpu) return { active: false, backend: 'webgl2', reason: 'webgpu-unavailable' };
  let adapter = null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (e) {
    return { active: false, backend: 'webgl2', reason: 'adapter-request-failed', error: String((e && e.message) || e) };
  }
  if (!adapter) return { active: false, backend: 'webgl2', reason: 'no-adapter' };
  let device = null;
  try {
    device = await adapter.requestDevice();
  } catch (e) {
    return { active: false, backend: 'webgl2', reason: 'device-request-failed', error: String((e && e.message) || e) };
  }
  try {
    const noiseModule = device.createShaderModule({ code: CLOUD_NOISE_WGSL });
    const marchModule = device.createShaderModule({ code: CLOUD_MARCH_WGSL });
    const noisePipeline = device.createComputePipeline({ layout: 'auto', compute: { module: noiseModule, entryPoint: 'genCloudNoise' } });
    const marchPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: marchModule, entryPoint: 'marchClouds' } });
    const dim = WEBGPU_NOISE_DIM;
    const noiseTexture = device.createTexture({
      dimension: '3d',
      size: [dim, dim, dim],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const noiseUniform = device.createBuffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const noiseParams = new ArrayBuffer(8);
    new Uint32Array(noiseParams).set([dim, options.seed ?? 1]);
    device.queue.writeBuffer(noiseUniform, 0, noiseParams);
    const noiseBind = device.createBindGroup({ layout: noisePipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: noiseUniform } },
      { binding: 1, resource: noiseTexture.createView({ dimension: '3d' }) },
    ] });
    const generateNoise = () => {
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(noisePipeline);
      pass.setBindGroup(0, noiseBind);
      pass.dispatchWorkgroups(dim / 4, dim / 4, dim / 4);
      pass.end();
      device.queue.submit([enc.finish()]);
    };
    return {
      active: true,
      backend: 'webgpu',
      device,
      noiseTexture,
      noisePipeline,
      marchPipeline,
      marchModule,
      generateNoise,
      dispose() {
        try { noiseTexture.destroy(); } catch { /* already destroyed */ }
        try { noiseUniform.destroy(); } catch { /* already destroyed */ }
      },
    };
  } catch (e) {
    try { device.destroy(); } catch { /* leave the device to GC */ }
    return { active: false, backend: 'webgl2', reason: 'pipeline-init-failed', error: String((e && e.message) || e) };
  }
}

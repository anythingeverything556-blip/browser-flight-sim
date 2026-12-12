import { MIN_CLOUD_COVER } from './cloudlayer.js';
import * as THREE from 'three';
import { FX_LAYER, subsetScene } from './layers.js';
import { DEPTH_GLSL, depthK, isReversed } from './depth.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';

const lu = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  // sky (cleared depth) is stored as 6e4 m: beyond any reflection and inside half-float range.
  // The own aircraft and cockpit (nearer than uNear) are stored as sky too: from above, screen space only has their top
  // side, so water mirrored the canopy frame, panel or upper fuselage where no reflection can exist.
  SSR_FS = `
uniform sampler2D tScene; uniform highp sampler2D tDepth; uniform float uNear;
${DEPTH_GLSL}
varying vec2 vUv;
void main() {
  float d = texture2D(tDepth, vUv).r, w = depthW(d);
  gl_FragColor = vec4(texture2D(tScene, vUv).rgb, depthSky(d) || w < uNear ? 6e4 : min(w, 6e4));
}`,
  k2 = `
uniform highp sampler2D tDepth; uniform mat4 uProjInv; uniform vec2 uFull; uniform float uProjY, uIntensity, uMaxDist;
${DEPTH_GLSL}
varying vec2 vUv;
float linZ(vec2 uv) { return depthW(textureLod(tDepth, uv, 0.0).r); }
vec3 viewPos(vec2 uv, float z) { vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0); p.xyz /= p.w; return p.xyz * (z / -p.z); }
void main() {
  float d = texture2D(tDepth, vUv).r;
  float z = depthW(d), zo = min(z, 6e4); // g carries the view distance itself (half float, capped) for the depth-aware blur in the composite
  if (depthSky(d) || z > uMaxDist) { gl_FragColor = vec4(1.0, zo, 0.0, 1.0); return; }
  vec3 P = viewPos(vUv, z);
  // normal from the neighbour on each side that is closer in depth, so silhouettes do not smear
  vec2 px = 1.0 / uFull;
  vec3 Pr = viewPos(vUv + vec2(px.x, 0.0), linZ(vUv + vec2(px.x, 0.0))), Pl = viewPos(vUv - vec2(px.x, 0.0), linZ(vUv - vec2(px.x, 0.0)));
  vec3 Pu = viewPos(vUv + vec2(0.0, px.y), linZ(vUv + vec2(0.0, px.y))), Pd = viewPos(vUv - vec2(0.0, px.y), linZ(vUv - vec2(0.0, px.y)));
  vec3 dx = abs(Pr.z - P.z) < abs(P.z - Pl.z) ? Pr - P : P - Pl;
  vec3 dy = abs(Pu.z - P.z) < abs(P.z - Pd.z) ? Pu - P : P - Pd;
  vec3 N = normalize(cross(dx, dy));
  if (dot(N, P) > 0.0) N = -N;
  // world radius grows with distance (a roughly constant screen radius), clamped for cockpit and far terrain
  float rW = clamp(z * 0.035, 0.25, 35.0);
  float rUv = min(rW * uProjY * 0.5 / z, 0.12);
  if (rUv * uFull.y < 1.5) { gl_FragColor = vec4(1.0, zo, 0.0, 1.0); return; }
  float ang = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float occ = 0.0;
  for (int i = 0; i < AO_SAMPLES; i++) {
    float t = (float(i) + 0.6) / float(AO_SAMPLES), a = ang + float(i) * 2.3999632;
    vec2 suv = vUv + vec2(cos(a) * uFull.y / uFull.x, sin(a)) * rUv * t;
    vec3 v = viewPos(suv, linZ(suv)) - P;
    float vv = dot(v, v);
    occ += max(0.0, dot(v, N) * inversesqrt(vv + 1e-6) - 0.12) * max(0.0, 1.0 - vv / (rW * rW));
  }
  float ao = clamp(1.0 - uIntensity * occ / float(AO_SAMPLES), 0.0, 1.0);
  ao = mix(ao, 1.0, smoothstep(uMaxDist * 0.5, uMaxDist, z));
  gl_FragColor = vec4(ao, zo, 0.0, 1.0);
}`,
  AO_TILE = 8,
  aoMaskFrag = `
uniform highp sampler2D tAO;
void main() {
  ivec2 first = ivec2(gl_FragCoord.xy) * ${AO_TILE} - 2;
  ivec2 hi = textureSize(tAO, 0) - 1;
  // The three bilinear taps per axis, at -1.5, 0 and +1.5 texels,
  // can read two source texels past either side of this block.
  for (int j = 0; j < ${AO_TILE + 4}; ++j) for (int i = 0; i < ${AO_TILE + 4}; ++i) {
    if (texelFetch(tAO, clamp(first + ivec2(i, j), ivec2(0), hi), 0).r != 1.0) {
      gl_FragColor = vec4(1.0); return;
    }
  }
  gl_FragColor = vec4(0.0);
}`,
  z2 = `
uniform sampler2D tScene, tAO, tAOMask, tClouds, tDrops, tFx; uniform highp sampler2D tDepth;
uniform float uAO, uAOMaskOn, uClouds, uCloudMinDist, uDrops, uFxOn, uTime;
${DEPTH_GLSL} uniform vec2 uAOTexel; uniform vec3 uDropLight;
varying vec2 vUv;
vec3 s2l(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 l2s(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
// The cloud layer is drawn at the effect scale, below the screen's. Plain bilinear upscaling blended the sky's
// (nearly opaque) cloud into the aircraft's outline and the aircraft's empty texels into the sky beside it: a fringe
// that shimmered as the jet or the clouds moved. Only texels at the pixel's own depth are blended.
vec4 cloudAt(vec2 uv, float zc) {
  vec2 sz = vec2(textureSize(tClouds, 0)), st = uv * sz - 0.5, f = fract(st), i0 = floor(st);
  float lc = log2(1.0 + zc); vec4 acc = vec4(0.0); float ws = 0.0;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    vec2 o = vec2(float(i), float(j)), tc = clamp(i0 + o, vec2(0.0), sz - 1.0);
    float d = textureLod(tDepth, (tc + 0.5) / sz, 0.0).r, z = depthSky(d) ? 6e4 : min(depthW(d), 6e4);
    float w = mix(1.0 - f.x, f.x, o.x) * mix(1.0 - f.y, f.y, o.y) * (abs(log2(1.0 + z) - lc) < 0.35 ? 1.0 : 1e-4) + 1e-6;
    acc += texelFetch(tClouds, ivec2(tc), 0) * w; ws += w;
  }
  return acc / ws;
}
void main() {
  // water on the canopy glass: the picture behind it is bent (offset.xy), darkened at the rim (a) and lit by a highlight (b)
  vec2 uv = vUv; float dDark = 0.0, dSpec = 0.0;
  if (uDrops > 0.5) { vec4 dr = textureLod(tDrops, vUv, 0.0); uv = clamp(vUv + dr.rg, vec2(0.002), vec2(0.998)); dSpec = dr.b; dDark = dr.a; }
  // Smooth-sine screen-space jet exhaust heat-haze distortion behind active nozzles (0 extra RTs)
  if (uFxOn > 0.5) {
    vec4 fxProbe = textureLod(tFx, uv, 0.0);
    float heat = clamp(max(fxProbe.r, max(fxProbe.g, fxProbe.b)) * 1.4, 0.0, 1.0);
    if (heat > 0.02) {
      vec2 haze = vec2(sin(uv.y * 190.0 - uTime * 34.0), cos(uv.x * 160.0 + uTime * 27.0)) * (0.0028 * heat);
      uv = clamp(uv + haze, vec2(0.002), vec2(0.998));
    }
  }
  vec4 scn = texture2D(tScene, uv); mediump vec3 col = scn.rgb;
  // additive effects (afterburner plume, fire) write no depth, so the cloud march cannot know they are in front of the cloud layer. Additive blending also
  // adds to the target's alpha (opaque surfaces leave it at exactly 1), so alpha above 1 marks them and the cloud layer is not composited over them.
  float fx = smoothstep(0.02, 0.25, scn.a - 1.0);
  bool activeAO = uAO > 0.0;
  if (activeAO && uAOMaskOn > 0.5) {
    ivec2 tile = ivec2(uv * vec2(textureSize(tAO, 0))) / ${AO_TILE};
    tile = clamp(tile, ivec2(0), textureSize(tAOMask, 0) - 1);
    activeAO = texelFetch(tAOMask, tile, 0).r > 0.5;
  }
  if (activeAO) {
    float zc = min(depthW(textureLod(tDepth, uv, 0.0).r), 6e4), sum = 0.0, ws = 0.0;
    // depth-aware 3x3 blur of the half-res AO (bilinear taps 1.5 texels apart)
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 a = textureLod(tAO, uv + vec2(float(i), float(j)) * uAOTexel * 1.5, 0.0).rg;
      float z = a.g;
      float w = (i == 0 && j == 0 ? 2.0 : 1.0) * max(0.0, 1.0 - abs(z - zc) / (0.05 * zc + 0.05)) + 1e-4;
      sum += a.r * w; ws += w;
    }
    col *= mix(1.0, sum / ws, uAO * (1.0 - fx)); // not over additive effects (plume, vapour): they have no depth, so AO would use the ground or sky behind them
  }
  // Over an additive effect the cloud layer used to be dropped altogether, so every cloud behind the afterburner plume vanished. The plume is nearer than any
  // cloud: keep its light whole (the cloud no longer dims it) and add the cloud's own light as a veil, half strength at the plume core, so clouds read through it.
  if (uClouds > 0.5) {
    float cd = textureLod(tDepth, uv, 0.0).r;
    bool cloudOccluded = uCloudMinDist > 0.0 && !depthSky(cd) && depthW(cd) < uCloudMinDist;
    if (!cloudOccluded) {
      float zc = depthSky(cd) ? 6e4 : min(depthW(cd), 6e4), lc = log2(1.0 + zc);
      vec4 c = cloudAt(uv, zc);
      // The anti-aliased outline of a nearer object (the jet against cloud) is partly that object, but its resolved
      // depth is the sky's, so it took the full cloud: a bright rim that sparkled as the outline moved by sub-pixels.
      // Each nearer cross neighbour stands for part of the pixel's coverage.
      vec2 px = 1.0 / vec2(textureSize(tDepth, 0)); float cov = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = k == 0 ? vec2(px.x, 0.0) : k == 1 ? vec2(-px.x, 0.0) : k == 2 ? vec2(0.0, px.y) : vec2(0.0, -px.y);
        float dn = textureLod(tDepth, uv + o, 0.0).r;
        if (!depthSky(dn) && lc - log2(1.0 + min(depthW(dn), 6e4)) > 0.35) cov += 0.125;
      }
      c = mix(c, vec4(0.0, 0.0, 0.0, 1.0), cov);
      // Empty samples in front of the panel/glare shield don't change the
      // scene color. Skip the two transfer functions for those pixels.
      if (any(notEqual(c, vec4(0.0, 0.0, 0.0, 1.0)))) {
        vec3 lin = s2l(col); col = l2s(lin * mix(c.a, 1.0, fx) + c.rgb * (1.0 - 0.5 * fx));
      }
    }
  }
  // engine plume and airframe vapour: drawn on their own (depth-tested against the scene) and added here, after the clouds. In the scene target they were
  // dimmed by the cloud layer behind them, so they either vanished over cloud or, with the old alpha mask, erased the clouds around them.
  if (uFxOn > 0.5) col = min(col + textureLod(tFx, uv, 0.0).rgb, vec3(1.0));
  col = col * (1.0 - dDark) + dSpec * uDropLight;
  gl_FragColor = vec4(col, 1.0);
}`;
// Inline 5-pass Dual-Kawase bloom, replacing the ~12-pass three.js bloom pass (no longer imported):
// pass 1 prefilters (luma threshold + soft knee) while downsampling 2x, passes 2-3 Dual-Kawase
// downsample to 1/4 and 1/8, passes 4-5 upsample back with the "dual" skip connection, and the
// last upsample blends additively over the composite at this.strength. Same additive result for
// roughly a third of the bandwidth on TBDR & shared-RAM iGPUs.
const BLOOM_PRE_FS = `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThresh, uKnee; varying vec2 vUv;
void main() {
  vec4 sum = texture2D(tSrc, vUv) * 4.0;
  sum += texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(1.0, -1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(-1.0, 1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(1.0, 1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(-2.0, 0.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(2.0, 0.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(0.0, -2.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(0.0, 2.0) * uTexel);
  mediump vec3 c = sum.rgb * (1.0 / 12.0);
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float knee = uThresh * uKnee + 1e-4;
  float soft = clamp(luma - uThresh + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee);
  float w = max(soft, luma - uThresh) / max(luma, 1e-4);
  gl_FragColor = vec4(c * w, 1.0);
}`;
const BLOOM_DOWN_FS = `
uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
void main() {
  vec4 sum = texture2D(tSrc, vUv) * 4.0;
  sum += texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(1.0, -1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(-1.0, 1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(1.0, 1.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(-2.0, 0.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(2.0, 0.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(0.0, -2.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(0.0, 2.0) * uTexel);
  gl_FragColor = sum * (1.0 / 12.0);
}`;
const BLOOM_UP_FS = `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uStr; varying vec2 vUv;
void main() {
  vec4 sum = texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel) * 2.0;
  sum += texture2D(tSrc, vUv + vec2(1.0, -1.0) * uTexel) * 2.0;
  sum += texture2D(tSrc, vUv + vec2(-1.0, 1.0) * uTexel) * 2.0;
  sum += texture2D(tSrc, vUv + vec2(1.0, 1.0) * uTexel) * 2.0;
  sum += texture2D(tSrc, vUv + vec2(0.0, 2.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(-2.0, 0.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(2.0, 0.0) * uTexel);
  sum += texture2D(tSrc, vUv + vec2(0.0, -2.0) * uTexel);
  gl_FragColor = vec4(sum.rgb * (1.0 / 12.0) * uStr, 1.0);
}`;

class DualKawaseBloom {
  constructor() {
    this.strength = 0.3;
    this.threshold = 0.96;
    this.knee = 0.32;
    const rt = () => new THREE.WebGLRenderTarget(1, 1, { type: 1016, depthBuffer: false });
    this.rtA = rt(); this.rtB = rt(); this.rtC = rt();
    // perf-modes contract: bloom runs at half resolution; renderTargetBright is the 1/2 prefilter target
    this.renderTargetBright = this.rtA;
    this.preMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThresh: { value: this.threshold }, uKnee: { value: this.knee } },
      vertexShader: lu, fragmentShader: BLOOM_PRE_FS, depthTest: false, depthWrite: false,
    });
    this.downMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: lu, fragmentShader: BLOOM_DOWN_FS, depthTest: false, depthWrite: false,
    });
    this.upMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uStr: { value: 1 } },
      vertexShader: lu, fragmentShader: BLOOM_UP_FS, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.quad = new FullScreenQuad(this.preMat);
  }
  // w, h: the half-resolution bloom size PostFX.setSize hands over. Keep rtA at that half-res
  // so pass 1 is a clean 2x prefilter downsample (1/2 -> 1/4 -> 1/8) without highlight aliasing.
  setSize(w, h) {
    const aw = Math.max(1, w >> 1), ah = Math.max(1, h >> 1);
    if (this.rtA.width === aw && this.rtA.height === ah) return;
    this.rtA.setSize(aw, ah);
    this.rtB.setSize(Math.max(1, aw >> 1), Math.max(1, ah >> 1));
    this.rtC.setSize(Math.max(1, aw >> 2), Math.max(1, ah >> 2));
  }
  render(renderer, _write, readBuffer) {
    const prevRT = renderer.getRenderTarget(), prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.quad.material = this.preMat;
    const pre = this.preMat.uniforms;
    pre.tSrc.value = readBuffer.texture;
    pre.uTexel.value.set(1 / readBuffer.width, 1 / readBuffer.height);
    pre.uThresh.value = this.threshold;
    pre.uKnee.value = this.knee;
    renderer.setRenderTarget(this.rtA); // pass 1: prefilter + 2x downsample
    this.quad.render(renderer);
    this.quad.material = this.downMat;
    const down = this.downMat.uniforms;
    down.tSrc.value = this.rtA.texture; down.uTexel.value.set(1 / this.rtA.width, 1 / this.rtA.height);
    renderer.setRenderTarget(this.rtB); // pass 2: downsample 1/2 -> 1/4
    this.quad.render(renderer);
    down.tSrc.value = this.rtB.texture; down.uTexel.value.set(1 / this.rtB.width, 1 / this.rtB.height);
    renderer.setRenderTarget(this.rtC); // pass 3: downsample 1/4 -> 1/8
    this.quad.render(renderer);
    this.quad.material = this.upMat;
    const up = this.upMat.uniforms;
    up.tSrc.value = this.rtC.texture; up.uTexel.value.set(1 / this.rtB.width, 1 / this.rtB.height); up.uStr.value = 0.5;
    renderer.setRenderTarget(this.rtB); // pass 4: upsample 1/8 -> 1/4, added onto the 1/4 skip connection
    this.quad.render(renderer);
    up.tSrc.value = this.rtB.texture; up.uTexel.value.set(1 / this.rtA.width, 1 / this.rtA.height); up.uStr.value = this.strength * 0.5;
    renderer.setRenderTarget(readBuffer); // pass 5: upsample 1/4 -> 1/2, additively over the composite
    this.quad.render(renderer);
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevRT);
  }
  dispose() {
    this.rtA.dispose(); this.rtB.dispose(); this.rtC.dispose();
    this.preMat.dispose(); this.downMat.dispose(); this.upMat.dispose();
  }
}

const RCAS_FS = `
uniform sampler2D t;
uniform float uRcas;
varying vec2 vUv;
// Single-pass AMD FidelityFX RCAS (3x3 clamped texelFetch adaptive sharpening in linear space, zero haloing)
vec3 _s2l(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 _l2s(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  ivec2 sz = textureSize(t, 0);
  ivec2 p = clamp(ivec2(vUv * vec2(sz)), ivec2(0), sz - 1);
  vec3 e = _s2l(texelFetch(t, p, 0).rgb);
  if (uRcas <= 0.001) { gl_FragColor = vec4(_l2s(e), 1.0); return; }
  vec3 b = _s2l(texelFetch(t, clamp(p + ivec2(0, -1), ivec2(0), sz - 1), 0).rgb);
  vec3 d = _s2l(texelFetch(t, clamp(p + ivec2(-1, 0), ivec2(0), sz - 1), 0).rgb);
  vec3 f = _s2l(texelFetch(t, clamp(p + ivec2(1, 0), ivec2(0), sz - 1), 0).rgb);
  vec3 h = _s2l(texelFetch(t, clamp(p + ivec2(0, 1), ivec2(0), sz - 1), 0).rgb);
  float bL = dot(b, vec3(0.25, 0.5, 0.25));
  float dL = dot(d, vec3(0.25, 0.5, 0.25));
  float eL = dot(e, vec3(0.25, 0.5, 0.25));
  float fL = dot(f, vec3(0.25, 0.5, 0.25));
  float hL = dot(h, vec3(0.25, 0.5, 0.25));
  float mn4 = min(min(bL, dL), min(fL, hL));
  float mx4 = max(max(bL, dL), max(fL, hL));
  float hitMin = min(mn4, eL) / max(4.0 * mx4, 1e-4);
  float hitMax = (1.0 - max(mx4, eL)) / max(4.0 * mn4 - 4.0, -1e-4);
  float lobe = max(-hitMin, hitMax);
  float sharp = clamp(uRcas, 0.0, 1.0) * 0.24;
  float w = clamp(max(-sharp, min(lobe, 0.0)), -0.1875, 0.0);
  vec3 outLin = (b * w + d * w + f * w + h * w + e) / (4.0 * w + 1.0);
  vec3 lo = min(min(min(b, d), min(f, h)), e);
  vec3 hi = max(max(max(b, d), max(f, h)), e);
  gl_FragColor = vec4(_l2s(clamp(outLin, lo, hi)), 1.0);
}`;

class PostFX {
  constructor(t, fxRoot = null) {
    this.fxRoot = fxRoot;
    this.fxScene = fxRoot ? subsetScene([fxRoot]) : null;
    ((this.renderer = t),
      (this.enabled = !1),
      (this.overlay = new THREE.Scene()),
      (this.msaa = 0),
      (this.dbg = {}), // F5-F9 debug switches (perf.js): ao, clouds, smaa, bloom
      (this.aoStrength = 0),
      (this.aoSamples = 0),
      (this.bloomStrength = 0),
      (this.rcasStrength = 0.34),
      (this.smaa = !1),
      (this.w = 1),
      (this.h = 1),
      (this.sceneRT = null),
      (this.aoRT = new THREE.WebGLRenderTarget(1, 1, { type: 1016, depthBuffer: !1 })),
      (this.aoMaskRT = new THREE.WebGLRenderTarget(1, 1, { format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false })),
      (this.aoMaskMat = new THREE.ShaderMaterial({ uniforms: { tAO: { value: this.aoRT.texture } }, vertexShader: lu, fragmentShader: aoMaskFrag, depthTest: false, depthWrite: false })),
      (this.lowBandwidth = !1),
      (this.emptyCloudTiles = !1),
      (this.compRT = new THREE.WebGLRenderTarget(1, 1, { type: 1016, depthBuffer: !1 })),
      (this.outRT = new THREE.WebGLRenderTarget(1, 1, { type: 1009, depthBuffer: !1 })),
      (this.rcasRT = new THREE.WebGLRenderTarget(1, 1, { type: 1009, depthBuffer: !1 })),
      // water reflections read last frame's picture: half-res colour + view distance (see terrain-shader ssrTrace)
      (this.ssr = !1), (this.ssrValid = !1), (this.ssrNear = 0),
      (this.ssrRT = new THREE.WebGLRenderTarget(1, 1, { type: 1016, depthBuffer: !1, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: !1 })),
      (this.ssrMat = new THREE.ShaderMaterial({
        uniforms: { tScene: { value: null }, tDepth: { value: null }, uDepthK: { value: new THREE.Vector2() }, uNear: { value: 0 } },
        vertexShader: lu,
        fragmentShader: SSR_FS,
        depthTest: !1,
        depthWrite: !1,
      })),
      (this.aoMat = null),
      (this.compMat = new THREE.ShaderMaterial({
        uniforms: {
          tScene: { value: null },
          tAO: { value: null },
          tAOMask: { value: null },
          uAOMaskOn: { value: 0 },
          tClouds: { value: null },
          tFx: { value: null },
          uFxOn: { value: 0 },
          tDepth: { value: null },
          tDrops: { value: null },
          uDrops: { value: 0 },
          uDropLight: { value: new THREE.Vector3(1, 1, 1) },
          uDepthK: { value: new THREE.Vector2(1, 0) },
          uAO: { value: 0 },
          uClouds: { value: 0 },
          uCloudMinDist: { value: 0 },
          uAOTexel: { value: new THREE.Vector2() },
          uTime: { value: 0 },
        },
        vertexShader: lu,
        fragmentShader: z2,
        depthTest: !1,
        depthWrite: !1,
      })),
      (this.copyMat = new THREE.ShaderMaterial({
        uniforms: { t: { value: null } },
        vertexShader: lu,
        fragmentShader:
          'uniform sampler2D t; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(t, vUv).rgb, 1.0); }',
        depthTest: !1,
        depthWrite: !1,
      })),
      (this.rcasMat = new THREE.ShaderMaterial({
        uniforms: { t: { value: null }, uRcas: { value: 0.34 } },
        vertexShader: lu,
        fragmentShader: RCAS_FS,
        depthTest: !1,
        depthWrite: !1,
      })),
      (this.quad = new FullScreenQuad(this.compMat)),
      (this.bloom = new DualKawaseBloom()),
      (this.smaaPass = new SMAAPass()),
      (this.smaaPass.renderToScreen = !0),
      (this.clouds = null),
      (this.cloudParams = null),
      (this.glassWater = null),
      (this._aoMats = new Map()),
      (this._compRTs = new Map([[this.compRT.texture.type, this.compRT]])));
  }
  configure({ enabled: t, msaa: e = 0, ao: n = 0, aoSamples: i = 12, bloom: r = 0, smaa: a = !1, rcas = 0.34 }) {
    ((this.enabled = t),
      (this.aoStrength = n),
      (this.bloomStrength = r),
      (this.rcasStrength = rcas),
      (this.smaa = a),
      i !== this.aoSamples &&
        ((this.aoSamples = i),
        (this.aoMat = this._aoMats.get(i) || null),
        this.aoMat ||
          ((this.aoMat = new THREE.ShaderMaterial({
            defines: { AO_SAMPLES: i },
            uniforms: {
              tDepth: { value: null },
              uProjInv: { value: new THREE.Matrix4() },
              uFull: { value: new THREE.Vector2() },
              uDepthK: { value: new THREE.Vector2(1, 0) },
              uProjY: { value: 1 },
              uIntensity: { value: 1.6 },
              uMaxDist: { value: 6e3 },
            },
            vertexShader: lu,
            fragmentShader: k2,
            depthTest: !1,
            depthWrite: !1,
          })),
          this._aoMats.set(i, this.aoMat))),
      (this.msaaWanted = e),
      this._applyMsaa(),
      (this.bloom.strength = r));
  }
  _applyMsaa() {
    const e = Math.min(this.msaaWanted ?? 0, this.msaaMax ?? 4);
    if (e !== this.msaa || !this.sceneRT) { this.msaa = e; this._makeSceneRT(); }
  }
  setBandwidthMode(low) {
    const want = !!low;
    if (want === this.lowBandwidth) return;
    this.lowBandwidth = want;
    const type = want ? 1009 : 1016; // RGBA8 on Eco/iGPU halves composite framebuffer traffic
    if (this.compRT.texture.type !== type) {
      const w = this.compRT.width, h = this.compRT.height;
      let rt = this._compRTs.get(type);
      if (!rt) {
        rt = new THREE.WebGLRenderTarget(w, h, { type, depthBuffer: !1 });
        this._compRTs.set(type, rt);
      } else if (rt.width !== w || rt.height !== h) {
        rt.setSize(w, h);
      }
      this.compRT = rt;
    }
  }
  set msaaMax(v) { this._msaaMax = v; if (this.msaaWanted !== undefined) this._applyMsaa(); }
  get msaaMax() { return this._msaaMax; }
  // sizes of every full-frame target, for the F3 resolution check: anything much smaller than the canvas is an intended down-scale
  sizes() {
    const f = (r) => (r ? `${r.width}x${r.height}` : '-');
    const g = this.glassWater;
    return `scene ${f(this.sceneRT)} (msaa ${this.msaa ?? 0}) · ao ${f(this.aoRT)} (half-res by design) · comp ${f(this.compRT)} · out ${f(this.outRT)} · clouds ${f(this.clouds && this.clouds.lowRT)} · glass ${f(g && g.rt)}`;
  }
  _makeSceneRT() {
    this.fxRT && this.fxRT.dispose();
    this.sceneRT && (this.sceneRT.depthTexture.dispose(), this.sceneRT.dispose());
    const t = new THREE.WebGLRenderTarget(this.w, this.h, {
      type: 1016,
      samples: this.msaa,
      depthTexture: new THREE.DepthTexture(this.w, this.h, 1015),
    });
    ((t.isXRRenderTarget = !0), (t.texture.colorSpace = THREE.SRGBColorSpace), (this.sceneRT = t));
    // plume target: same size, same depth texture (so the jet and the ground hide it correctly), its own colour
    const f = new THREE.WebGLRenderTarget(this.w, this.h, { type: 1016, depthTexture: t.depthTexture });
    f.texture.colorSpace = THREE.SRGBColorSpace; this.fxRT = f;
  }
  // fire and smoke: composited after the clouds so the cloud pass cannot paint over them where the depth buffer says "sky"
  _renderOverlay(n, camera, depth, dk) {
    for (const c of this.overlay.children) {
      if (!c.visible) continue;
      const u = c.material && c.material.uniforms;
      if (u && u.tDepth) { u.tDepth.value = depth; u.uDepthK.value.copy(dk); u.uRes.value.set(this.w, this.h); }
    }
    const ac = n.autoClear; n.autoClear = false; n.setRenderTarget(this.compRT); n.render(this.overlay, camera); n.autoClear = ac;
  }
  // nw x nh: the screen's own pixels. At a supersampled render scale the soft passes (AO, bloom, the cloud upsample) run at those, not at the
  // buffer's 2-4x; they are sampled by uv in the composite. SMAA is skipped once the buffer is 1.4x the screen or more: supersampling is the AA.
  setSize(t, e, nw = t, nh = e, softScale = 1) {
    const sw = Math.max(1, Math.min(t, Math.round(nw)));
    // Scale only the soft effects, not scene detail, depth or the AA threshold.
    // At low manual resolutions, never cut the effect size twice.
    const ew = Math.max(1, Math.min(t, Math.round(nw * softScale))), eh = Math.max(1, Math.min(e, Math.round(nh * softScale)));
    const aoW = Math.max(1, ew >> 1), aoH = Math.max(1, eh >> 1);
    const maskW = Math.ceil(aoW / AO_TILE), maskH = Math.ceil(aoH / AO_TILE);
    const ss = t / sw;
    const useSmaa = this.smaa && ss < (this.lowBandwidth ? 1.25 : 1.4);
    const smaaW = useSmaa ? t : 1, smaaH = useSmaa ? e : 1;
    const rcasW = (useSmaa && this.rcasStrength > 0.001) ? t : 1, rcasH = (useSmaa && this.rcasStrength > 0.001) ? e : 1;
    ((this.w = t),
      (this.h = e),
      (this.ew = ew),
      (this.eh = eh),
      (this.ss = ss),
      this.sceneRT && (this.sceneRT.width !== t || this.sceneRT.height !== e) && this.sceneRT.setSize(t, e),
      this.fxRT && (this.fxRT.width !== t || this.fxRT.height !== e) && this.fxRT.setSize(t, e),
      (this.aoRT.width !== aoW || this.aoRT.height !== aoH) && this.aoRT.setSize(aoW, aoH),
      (this.aoMaskRT.width !== maskW || this.aoMaskRT.height !== maskH) && this.aoMaskRT.setSize(maskW, maskH),
      (this.compRT.width !== t || this.compRT.height !== e) && this.compRT.setSize(t, e),
      // Keep legacy outRT at 1x1; use dedicated RGBA8 rcasRT only when SMAA feeds RCAS
      (this.outRT.width !== 1 || this.outRT.height !== 1) && this.outRT.setSize(1, 1),
      this.rcasRT && (this.rcasRT.width !== rcasW || this.rcasRT.height !== rcasH) && this.rcasRT.setSize(rcasW, rcasH),
      this.glassWater && (!this.glassWater.rt || this.glassWater.rt.width !== ew || this.glassWater.rt.height !== eh) && this.glassWater.setSize(ew, eh),
      // Half-res bloom cuts the 5-pass Dual-Kawase bandwidth by ~70% on TBDR & shared-RAM iGPUs
      (this._bloomW !== aoW || this._bloomH !== aoH || this._bloomRef !== this.bloom) && ((this._bloomW = aoW), (this._bloomH = aoH), (this._bloomRef = this.bloom), this.bloom.setSize(aoW, aoH)),
      (this._smaaW !== smaaW || this._smaaH !== smaaH || this._smaaRef !== this.smaaPass) && ((this._smaaW = smaaW), (this._smaaH = smaaH), (this._smaaRef = this.smaaPass), this.smaaPass.setSize(smaaW, smaaH)),
      this.clouds && (this._cloudsW !== ew || this._cloudsH !== eh || this._cloudsRef !== this.clouds) && ((this._cloudsW = ew), (this._cloudsH = eh), (this._cloudsRef = this.clouds), this.clouds.setSize(ew, eh)));
  }
  render(t, e, opaqueSort = null, cockpit = false) {
    const n = this.renderer;
    if (!this.enabled) {
      e.layers.enable(FX_LAYER); // no post pipeline (Low): the plume is drawn with the scene
      (n.setRenderTarget(null), n.render(t, e));
      return;
    }
    e.layers.disable(FX_LAYER);
    const P = this.prof || (() => {});
    const i = depthK(e, isReversed(n), this._dk || (this._dk = new THREE.Vector2())),
      r = this.sceneRT.depthTexture;
    const overlay = this.overlay.children.some(c => c.visible && !(c.geometry?.isInstancedBufferGeometry && c.geometry.instanceCount === 0));
    const a = this.aoStrength > 0 && !this.dbg.ao;
    // the tile mask runs whenever AO is on, at any render scale: the bilateral composite blur always skips unoccluded tiles
    const aoMask = a;
    const clouds = this.clouds && !this.dbg.clouds && this.cloudParams?.coverage > MIN_CLOUD_COVER;
    const fx = this.fxOn && this.fxRT, gw = this.glassWater;
    // Keep the full-resolution depth test and MSAA coverage. Only the depth
    // *copy* to the texture is unnecessary when no later pass reads it.
    const previousResolve = this.sceneRT.resolveDepthBuffer;
    this.sceneRT.resolveDepthBuffer = !!(overlay || a || clouds || fx || this.ssr || (gw && (gw.usesSceneDepth?.() ?? true)));
    P('scene');
    if (opaqueSort) n.setOpaqueSort(opaqueSort);
    try { n.setRenderTarget(this.sceneRT); n.render(t, e); }
    finally {
      if (opaqueSort) n.setOpaqueSort(null);
      this.sceneRT.resolveDepthBuffer = previousResolve;
    }
    this.ssrValid = false;
    if (this.ssr && !this.dbg.ssr) {
      P('ssr copy');
      const sw = Math.max(1, this.w >> 1), sh = Math.max(1, this.h >> 1);
      if (this.ssrRT.width !== sw || this.ssrRT.height !== sh) this.ssrRT.setSize(sw, sh);
      const u = this.ssrMat.uniforms;
      u.tScene.value = this.sceneRT.texture; u.tDepth.value = r; u.uDepthK.value.copy(i); u.uNear.value = this.ssrNear || 0;
      this.quad.material = this.ssrMat;
      n.setRenderTarget(this.ssrRT); this.quad.render(n);
      this.ssrValid = true;
    }
    let fxTex = null;
    if (fx) {
      P('plume');
      // The main pass has just updated the matrices. All layer-7 effects
      // are under the aircraft; don't traverse the rest of the world again.
      const source = this.fxRoot?.parent === t ? this.fxScene : t;
      if (source !== t) source.fog = t.fog;
      const ac = n.autoClear, bg = source.background, mask = e.layers.mask, cc = n.getClearColor(this._cc || (this._cc = new THREE.Color())), ca = n.getClearAlpha();
      try {
        n.autoClear = false; source.background = null; e.layers.set(FX_LAYER);
        n.setRenderTarget(this.fxRT); n.setClearColor(0x000000, 0); n.clear(true, false, false); // colour only: the depth is the scene's
        n.render(source, e);
      } finally {
        e.layers.mask = mask; source.background = bg; n.autoClear = ac; n.setClearColor(cc, ca);
      }
      fxTex = this.fxRT.texture;
    }
    if (a) {
      P('ao');
      const u = this.aoMat.uniforms;
      ((u.tDepth.value = r),
        u.uProjInv.value.copy(e.projectionMatrixInverse),
        u.uFull.value.set(this.w, this.h),
        u.uDepthK.value.copy(i),
        (u.uProjY.value = e.projectionMatrix.elements[5]),
        (this.quad.material = this.aoMat),
        n.setRenderTarget(this.aoRT),
        this.quad.render(n));
      if (aoMask) {
        this.quad.material = this.aoMaskMat;
        n.setRenderTarget(this.aoMaskRT);
        this.quad.render(n);
      }
    }
    P('glass');
    const dropRT = gw ? gw.render(n, t, e, r, i, this.ew || this.w, this.eh || this.h) : null;
    P('clouds');
    let l = null;
    if (clouds) {
      const cp = this._cloudCall || (this._cloudCall = {});
      Object.assign(cp, this.cloudParams);
      cp.camera = e;
      cp.depthTexture = r;
      cp.emptyTiles = cockpit || this.emptyCloudTiles;
      l = this.clouds.render(n, cp);
    }
    P('composite');
    // The composite already writes output-space color. Present it directly
    // when nothing needs to read or blend into an intermediate color buffer.
    const strength = this.bloomStrength * (this.bloomGain ?? 1);
    const bloom = strength > 0.005 && !this.dbg.bloom;
    const aa = this.smaa && !this.dbg.smaa && !(this.ss >= (this.lowBandwidth ? 1.25 : 1.4));
    const rcas = this.rcasStrength > 0.001 && !this.dbg.rcas;
    const identityComp = !a && !dropRT && !fxTex && !l;
    // Fast path: when no composite effects, overlay, bloom, or SMAA run, apply RCAS
    // directly from sceneRT to the screen in one pass (skips full-res compRT copy).
    if (identityComp && !overlay && !bloom && !aa && rcas) {
      P('rcas');
      this.rcasMat.uniforms.t.value = this.sceneRT.texture;
      this.rcasMat.uniforms.uRcas.value = this.rcasStrength;
      this.quad.material = this.rcasMat;
      n.setRenderTarget(null); this.quad.render(n);
      return;
    }
    const buffered = overlay || bloom || aa || rcas;
    if (identityComp) {
      // The full compositor is an identity when nothing modifies scene RGB.
      // Use the same texels and alpha, without the effect shader's branches.
      this.copyMat.uniforms.t.value = this.sceneRT.texture;
      this.quad.material = this.copyMat;
    } else {
      const h = this.compMat.uniforms;
      h.tDrops.value = dropRT ? dropRT.texture : null; h.uDrops.value = dropRT ? 1 : 0;
      if (gw) h.uDropLight.value.copy(gw.light);
      ((h.tScene.value = this.sceneRT.texture),
        (h.tAO.value = this.aoRT.texture),
        (h.tAOMask.value = aoMask ? this.aoMaskRT.texture : null),
        (h.uAOMaskOn.value = aoMask ? 1 : 0),
        (h.tDepth.value = r),
        h.uDepthK.value.copy(i),
        (h.uAO.value = a ? this.aoStrength : 0),
        h.uAOTexel.value.set(1 / this.aoRT.width, 1 / this.aoRT.height),
        (h.tFx.value = fxTex),
        (h.uFxOn.value = fxTex ? 1 : 0),
        (h.uTime.value = performance.now() * 0.001),
        (h.tClouds.value = l),
        (h.uClouds.value = l ? 1 : 0),
        (h.uCloudMinDist.value = l && this.cloudParams
          ? (this.cloudParams.camAlt < this.cloudParams.base
              ? Math.max(18, this.cloudParams.base - this.cloudParams.camAlt - 60)
              : (this.cloudParams.camAlt > this.cloudParams.base + 2400
                  ? Math.max(18, this.cloudParams.camAlt - (this.cloudParams.base + 2400) - 60)
                  : 18))
          : 0),
        (this.quad.material = this.compMat));
    }
    n.setRenderTarget(buffered ? this.compRT : null);
    this.quad.render(n);
    if (!buffered) return;
    if (overlay) this._renderOverlay(n, e, r, i);
    if (bloom) {
      P('bloom'); this.bloom.strength = strength;
      this.bloom.render(n, null, this.compRT, 0, false);
    }
    if (aa) {
      P('smaa');
      this.smaaPass.renderToScreen = !rcas;
      if (rcas && (this.rcasRT.width !== this.w || this.rcasRT.height !== this.h)) this.rcasRT.setSize(this.w, this.h);
      this.smaaPass.render(n, rcas ? this.rcasRT : this.outRT, this.compRT, 0, false);
      if (rcas) {
        P('rcas');
        this.rcasMat.uniforms.t.value = this.rcasRT.texture;
        this.rcasMat.uniforms.uRcas.value = this.rcasStrength;
        this.quad.material = this.rcasMat;
        n.setRenderTarget(null); this.quad.render(n);
      }
    } else if (rcas) {
      P('rcas');
      this.rcasMat.uniforms.t.value = this.compRT.texture;
      this.rcasMat.uniforms.uRcas.value = this.rcasStrength;
      this.quad.material = this.rcasMat;
      n.setRenderTarget(null); this.quad.render(n);
    } else {
      this.copyMat.uniforms.t.value = this.compRT.texture;
      this.quad.material = this.copyMat;
      n.setRenderTarget(null); this.quad.render(n);
    }
  }
  dispose() {
    this.bloom.dispose();
    this.smaaPass.dispose && this.smaaPass.dispose();
    for (const rt of [this.sceneRT, this.fxRT, this.aoRT, this.aoMaskRT, this.compRT, this.outRT, this.rcasRT, this.ssrRT]) rt && rt.dispose();
    this.compMat.dispose(); this.copyMat.dispose(); this.rcasMat.dispose(); this.aoMaskMat.dispose(); this.ssrMat.dispose();
    this.aoMat && this.aoMat.dispose();
  }
}

export { PostFX };

import assert from 'node:assert/strict';
import { terrainMaterial } from '../src/terrain-shader.js';
import { ATM_FRAG } from '../src/atmos.js';
import { FAR_CLIP } from '../src/celestial-shaders.js';
import { chromeExecutable, puppeteer } from '../tools/qa-browser-support.mjs';

// Exercise the production photo functions on a deterministic pixel grid.
const material = terrainMaterial();
const glsl = material.fragmentShader;
const start = glsl.indexOf('const vec3 PHOTO_LUMA');
const end = glsl.indexOf('\nvoid main()', start);
assert.ok(start >= 0 && end > start);
const noise = glsl.slice(glsl.indexOf('float h21('), glsl.indexOf('const vec2 WV['));
const photoGLSL = noise + glsl.slice(start, end);
material.dispose();

const browser = await puppeteer.launch({
  headless: true, executablePath: chromeExecutable(),
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
try {
  const page = await browser.newPage();
  const result = await page.evaluate(({ photoGLSL, ATM_FRAG }) => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { antialias: false });
    if (!gl) throw new Error('WebGL 2 unavailable');
    const program = gl.createProgram();
    const attach = (kind, source) => {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    };
    attach(gl.VERTEX_SHADER, `#version 300 es
    out vec2 vUv;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
      vUv = p * 0.5 + 0.5;
      gl_Position = vec4(p, 0.0, 1.0);
    }`);
    attach(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    in vec2 vUv;
    out vec4 pixel;
    uniform sampler2D uMap;
    uniform int mode;
    uniform float dist, land, footprint, photoMetres, wrapOffset;
    uniform vec3 swatch, ray;
    #define texture2D texture
    ${photoGLSL}
    ${ATM_FRAG}
    void main() {
      vec3 base = texture(uMap, vUv).rgb;
      vec2 size = vec2(textureSize(uMap, 0));
      vec3 col = mode == 0 ? base : mode == 1 ? photoDetail(base, size, dist, land)
        : mode == 2 ? aerialPhotoGrade(swatch) : mode == 3 ? photoHighlightShoulder(swatch)
        : mode == 5 ? atmWeatherHaze(swatch, ray) : swatch * surfaceDetail(swatch, vUv * 64.0 + vec2(wrapOffset, 0.0), 0.94, dist, footprint, photoMetres, land);
      pixel = vec4(col, 1.0);
    }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.disable(gl.DITHER);
    const pattern = new Uint8Array(64 * 64 * 4);
    const peaks = { 19: 60, 20: 105, 21: 115, 22: 180 };
    for (let i = 0; i < 64 * 64; i++) {
      const v = peaks[i % 64] ?? 90;
      pattern.set([v, v, v, 255], 4 * i);
    }
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, pattern);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    const draw = (size, mode, { x = 20, dist = 0, land = 1, swatch = [0, 0, 0], footprint = 0.3, photoMetres = 3, wrapOffset = 0, haze = [0, 150, 0], ray = [0, 0, 0], flash = 0 } = {}) => {
      canvas.width = canvas.height = size;
      gl.viewport(0, 0, size, size);
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, 'mode'), mode);
      gl.uniform1f(gl.getUniformLocation(program, 'dist'), dist);
      gl.uniform1f(gl.getUniformLocation(program, 'land'), land);
      for (const [name, v] of Object.entries({ footprint, photoMetres, wrapOffset })) gl.uniform1f(gl.getUniformLocation(program, name), v);
      for (const [name, value] of Object.entries({ swatch, ray, uAtmGroundHaze: haze, uAtmAmb: [.04, .045, .05] })) gl.uniform3fv(gl.getUniformLocation(program, name), value);
      gl.uniform4f(gl.getUniformLocation(program, 'uAtm'), 0, 0, 1, 1);
      gl.uniform1f(gl.getUniformLocation(program, 'uWxFlash'), flash);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const buf = new Uint8Array(4);
      gl.readPixels(x, size >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL error on imagery probe');
      return [...buf.slice(0, 3)];
    };
    const pair = (size, x) => [draw(size, 0, { x }), draw(size, 1, { x })];
    const surface = ({ swatch = [0.14, 0.26, 0.09], ...opts } = {}) =>
      [3, 11, 29, 41, 53, 58].map(x => draw(64, 4, { x, swatch, ...opts }));
    const fog = (cameraAgl, along, rise, extinction = .008, flash = 0) => draw(64, 5, { haze: [extinction, 150, cameraAgl], ray: [along, rise, 0], swatch: [.5, .22, .08], flash });
    return {
      fogClear: fog(0, 2000, 0, 0), fogNear: fog(0, 3, 0), fogFar: fog(0, 2000, 0),
      fogAbove: fog(2000, 2000, 0), fogLookDown: fog(13000, 0, -13000), fogFlash: fog(0, 2000, 0, .008, 1),
      material: surface(), materialWrap: surface({ wrapOffset: 4096 }), finePhoto: surface({ photoMetres: 0.1 }),
      farSurface: surface({ dist: 1200 }), minSurface: surface({ footprint: 10 }), drySurface: surface({ land: 0 }),
      snow: surface({ swatch: [0.9, 0.9, 0.9] }),
      raw: draw(64, 0), detailed: draw(64, 1), peak: draw(64, 1, { x: 22 }),
      tileEdge: pair(64, 0), magnified: pair(256, 81), minified: pair(16, 5),
      distant: draw(64, 1, { dist: 7000 }), water: draw(64, 1, { land: 0 }),
      neutral: draw(64, 2, { swatch: [0.5, 0.5, 0.5] }),
      shoulder: draw(64, 3, { swatch: [1.15, 0.92, 0.74] }),
    };
  }, { photoGLSL, ATM_FRAG });
  assert.deepEqual(result.raw, [105, 105, 105]);
  assert.ok(result.detailed[0] > 105 && result.detailed[0] < 115, 'refines resolved detail without a halo');
  assert.deepEqual(result.peak, [180, 180, 180], 'no overshoot at a bright edge');
  for (const key of ['tileEdge', 'magnified', 'minified']) assert.deepEqual(...result[key], key);
  assert.deepEqual(result.distant, result.raw, 'far texture keeps its mip filtering');
  assert.deepEqual(result.water, result.raw, 'water bypasses photo sharpening');
  assert.ok(result.neutral[0] > 128 && result.neutral.every(x => x === result.neutral[0]), 'open mids retain gray');
  assert.ok(result.shoulder[0] < 255 && result.shoulder[0] > 235, 'bright highlights do not clip');
  assert.ok(Math.abs(result.shoulder[1] / result.shoulder[0] - 0.8) < 0.01, 'shoulder retains hue');
  const spread = pixels => Math.max(...pixels.map(c => c[1])) - Math.min(...pixels.map(c => c[1]));
  assert.ok(spread(result.material) >= 7, 'coarse photos get resolvable surface texture');
  assert.ok(spread(result.finePhoto) < spread(result.material), 'fine photos retain more of their own detail');
  assert.deepEqual(result.materialWrap, result.material, 'periodic material does not make a tile seam');
  for (const key of ['farSurface', 'minSurface', 'drySurface', 'snow']) assert.equal(spread(result[key]), 0, key);
  assert.ok(result.fogAbove.every((x, i) => Math.abs(x - result.fogClear[i]) <= 1), 'horizontal view above fog stays clear');
  assert.ok(Math.abs(result.fogNear[0] - result.fogClear[0]) <= 4, 'near cockpit does not receive a screen-wide veil');
  assert.ok(result.fogFar[0] < result.fogClear[0] - 30, 'distant terrain is obscured');
  assert.ok(result.fogLookDown[0] < result.fogClear[0] - 25, 'fog near ground stays visible looking down from altitude');
  assert.ok(result.fogFlash[2] > result.fogFar[2] + 15, 'lightning illuminates the haze without changing exposure');
  console.log('PASS WebGL 2 photo and atmosphere: detail, edge/highlight guards, material and water/snow gating, depth-based fog and lightning scatter');
  const backgrounds = await page.evaluate(FAR_CLIP => {
    const canvas = document.createElement('canvas'); canvas.width = 8; canvas.height = 4;
    const gl = canvas.getContext('webgl2', { antialias: false, depth: true });
    const clip = gl.getExtension('EXT_clip_control');
    const probe = rev => {
      if (clip) clip.clipControlEXT(clip.LOWER_LEFT_EXT, rev ? clip.ZERO_TO_ONE_EXT : clip.NEGATIVE_ONE_TO_ONE_EXT);
      const make = (kind, text) => {
        const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, make(gl.VERTEX_SHADER, `#version 300 es
        ${rev ? '#define USE_REVERSED_DEPTH_BUFFER' : ''}
        ${FAR_CLIP}
        uniform bool farPlane;
        void main() {
          vec2 xy = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
          vec4 p = vec4(xy, 0.5, 1.0);
          gl_Position = farPlane ? farClip(p) : p;
        }`));
      gl.attachShader(p, make(gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        uniform vec3 color; out vec4 outColor;
        void main() { outColor = vec4(color, 1.0); }`));
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
      gl.viewport(0, 0, 8, 4); gl.useProgram(p); gl.clearDepth(rev ? 0 : 1);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(rev ? gl.GEQUAL : gl.LEQUAL);
      const pixel = (x) => { const b = new Uint8Array(4); gl.readPixels(x, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return [...b]; };
      const draw = (far, color) => { gl.uniform1i(gl.getUniformLocation(p, 'farPlane'), +far); gl.uniform3fv(gl.getUniformLocation(p, 'color'), color); gl.drawArrays(gl.TRIANGLES, 0, 3); };
      const frame = optimized => {
        gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (!optimized) { gl.disable(gl.DEPTH_TEST); gl.depthMask(false); draw(true, [0, 0, 1]); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); }
        gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 4, 4); draw(false, [1, 0, 0]); gl.disable(gl.SCISSOR_TEST);
        if (optimized) { gl.depthMask(false); draw(true, [0, 0, 1]); }
        return [pixel(1), pixel(6)];
      };
      const old = frame(false), optimized = frame(true);
      if (gl.getError() !== gl.NO_ERROR) throw Error('background depth probe failed');
      return { old, optimized };
    };
    return [probe(false), ...(clip ? [probe(true)] : [])];
  }, FAR_CLIP);
  for (const { old, optimized } of backgrounds) {
    assert.deepEqual(optimized, old);
    assert.deepEqual(optimized, [[255, 0, 0, 255], [0, 0, 255, 255]]);
  }
  console.log(`PASS far-plane sky matches foreground and background pixels in ${backgrounds.length === 2 ? 'standard and reversed' : 'standard'} depth`);
} finally {
  await browser.close();
}

// Real WebGL2 GPU verification that volumetric clouds never bleed through or make the aircraft see-through
// (outside clouds, during half-rate reprojected orbit, with TAA history, thin 1px wings, and inside clouds).
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { VolumetricClouds } from '../src/vclouds.js';
import { PostFX } from '../src/post.js';
import { cloudForegroundDepth } from '../src/cloudlayer.js';
import { chromeExecutable, puppeteer } from '../tools/qa-browser-support.mjs';

const stub = { rt: null, getRenderTarget() { return this.rt; }, setRenderTarget(t) { this.rt = t; }, render() {}, state: { buffers: { depth: { getReversed: () => true } } } };
const vc = new VolumetricClouds(stub);
const upFS = vc.up.fragmentShader;
globalThis.Image ??= class Image {};
const post = new PostFX(stub);
const compositeFS = post.compMat.fragmentShader;

const browser = await puppeteer.launch({
  headless: true,
  executablePath: chromeExecutable(),
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage', '--no-zygote'],
});

try {
  const page = await browser.newPage();
  const res = await page.evaluate(({ upFS, compositeFS, foregroundDepth }) => {
    const W = 64, H = 64, LW = 32, LH = 32;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const gl = canvas.getContext('webgl2', { antialias: false });
    if (!gl) throw new Error('WebGL2 unavailable');
    gl.getExtension('EXT_color_buffer_float');

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src);
      return s;
    };
    const vsSrc = '#version 300 es\nlayout(location=0) in vec3 position; layout(location=1) in vec2 uv; out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    const makeProgram = source => {
      const fsSrc = '#version 300 es\nprecision highp float;\nprecision highp int;\nin vec2 vUv;\nout vec4 outColor;\n#define texture2D texture\n#define gl_FragColor outColor\n'
        + source.replace(/varying\s+vec2\s+vUv;/, '');
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      return prog;
    };
    const prog = makeProgram(upFS), composite = makeProgram(compositeFS);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 0, 0, 0,   3, -1, 0, 2, 0,   -1, 3, 0, 0, 2,
    ]), gl.STATIC_DRAW);
    const locPos = gl.getAttribLocation(prog, 'position');
    const locUv = gl.getAttribLocation(prog, 'uv');
    if (locPos >= 0) { gl.enableVertexAttribArray(locPos); gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, 20, 0); }
    if (locUv >= 0) { gl.enableVertexAttribArray(locUv); gl.vertexAttribPointer(locUv, 2, gl.FLOAT, false, 20, 12); }

    const makeTex = (w, h, internalFmt, fmt, type, data) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFmt, w, h, 0, fmt, type, data);
      return tex;
    };

    // Reversed depth: near=0.1, far=1e6 -> A = f*n/(f-n), B = n/(f-n). Sky d=0, aircraft at w=15m -> d = A/15 - B
    const near = 0.1, far = 1e6;
    const A = (far * near) / (far - near), B = near / (far - near);
    const dPlane = A / 15.0 - B;
    const depthData = new Float32Array(W * H);
    // Put a 12x12 fuselage box in the center (x:26..37, y:26..37) + a 1px thin wing (x:10..53, y:32)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const onFuselage = x >= 26 && x <= 37 && y >= 26 && y <= 37;
        const onThinWing = y === 32 && x >= 10 && x <= 53;
        depthData[y * W + x] = (onFuselage || onThinWing) ? dPlane : 0.0;
      }
    }
    const tDepth = makeTex(W, H, gl.R32F, gl.RED, gl.FLOAT, depthData);

    // Low-res cloud texture: thick bright cloud everywhere EXCEPT shifted fuselage (simulating half-rate orbit shift!)
    const lowData = new Float32Array(LW * LH * 4);
    for (let y = 0; y < LH; y++) {
      for (let x = 0; x < LW; x++) {
        const i = (y * LW + x) * 4;
        // Bright opaque cloud across whole sky & overlapping shifted plane
        lowData[i] = 0.85; lowData[i + 1] = 0.88; lowData[i + 2] = 0.92; lowData[i + 3] = 0.08;
      }
    }
    const tLow = makeTex(LW, LH, gl.RGBA32F, gl.RGBA, gl.FLOAT, lowData);

    // History texture completely filled with thick bright cloud (worst-case TAA bleed test!)
    const histData = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H * 4; i += 4) {
      histData[i] = 0.9; histData[i + 1] = 0.9; histData[i + 2] = 0.95; histData[i + 3] = 0.05;
    }
    const tHist = makeTex(W, H, gl.RGBA32F, gl.RGBA, gl.FLOAT, histData);
    const tEmpty = makeTex(4, 4, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4 * 4 * 4));

    const outTex = makeTex(W, H, gl.RGBA32F, gl.RGBA, gl.FLOAT, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);

    const rotY = (ang) => {
      const c = Math.cos(ang), s = Math.sin(ang);
      return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
    };
    // Look slightly upward toward clouds (pitch +0.25 rad)
    const rotPitch = (p) => {
      const c = Math.cos(p), s = Math.sin(p);
      return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
    };

    const runCase = ({ camAlt, base, top, reproj, taaBlend, yawShift, split = 0, kx = A, ky = B }) => {
      gl.viewport(0, 0, split ? LW : W, split ? LH : H);
      gl.useProgram(prog);
      const bind = (unit, name, tex) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(gl.getUniformLocation(prog, name), unit); };
      bind(0, 'tLow', tLow);
      bind(1, 'tHist', tHist);
      bind(2, 'tEmptyTiles', tEmpty);
      bind(3, 'tDepth', tDepth);
      gl.uniform2f(gl.getUniformLocation(prog, 'uLowRes'), LW, LH);
      gl.uniform1i(gl.getUniformLocation(prog, 'uUseEmptyTiles'), 0);
      gl.uniform2f(gl.getUniformLocation(prog, 'uDepthK'), kx, ky);
      gl.uniform1f(gl.getUniformLocation(prog, 'uCloudMinDist'), split);
      gl.uniform1f(gl.getUniformLocation(prog, 'uReproj'), reproj);
      gl.uniform1f(gl.getUniformLocation(prog, 'uTaaBlend'), taaBlend);
      gl.uniform1f(gl.getUniformLocation(prog, 'uCamAlt'), camAlt);
      gl.uniform1f(gl.getUniformLocation(prog, 'uBase'), base);
      gl.uniform1f(gl.getUniformLocation(prog, 'uTop'), top);
      const pitch = 0.25;
      gl.uniform3f(gl.getUniformLocation(prog, 'uCamFwd'), 0, Math.sin(pitch), -Math.cos(pitch));
      gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uCamRot'), false, rotPitch(pitch));
      gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uPrevRotInv'), false, rotY(yawShift));
      gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uTaaPrevRotInv'), false, rotY(yawShift));
      gl.uniform2f(gl.getUniformLocation(prog, 'uTan'), 0.8, 0.45);
      gl.uniform2f(gl.getUniformLocation(prog, 'uPrevTan'), 0.8, 0.45);
      gl.uniform2f(gl.getUniformLocation(prog, 'uTaaPrevTan'), 0.8, 0.45);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      const px = new Float32Array(W * H * 4);
      if (split) return;
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
      const at = (x, y) => { const i = (y * W + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
      return {
        fuselageCenter: at(32, 32),
        fuselageEdge: at(26, 26),
        thinWing: at(14, 32),
        sky: at(8, 52),
      };
    };

    const regular = {
      belowCloudOrbit: runCase({ camAlt: 1000, base: 1800, top: 3400, reproj: 1, taaBlend: 0.86, yawShift: 0.08 }),
      aboveCloudOrbit: runCase({ camAlt: 5000, base: 1800, top: 3400, reproj: 1, taaBlend: 0.86, yawShift: 0.08 }),
      insideCloudOrbit: runCase({ camAlt: 2200, base: 1800, top: 3400, reproj: 1, taaBlend: 0.80, yawShift: 0.08 }),
    };
    const scene = makeTex(W, H, gl.RGBA32F, gl.RGBA, gl.FLOAT, null),
      resolvedClouds = makeTex(LW, LH, gl.RGBA32F, gl.RGBA, gl.FLOAT, null);
    const moving = [];
    for (const depthMode of ['reversed', 'log']) {
      const kx = depthMode === 'reversed' ? A : Math.log2(1 + far), ky = depthMode === 'reversed' ? B : 0;
      const fg = depthMode === 'reversed' ? dPlane : Math.log2(16) / kx, bg = depthMode === 'reversed' ? 0 : 1;
      let worstForeground = 0, weakestCloud = 1;
      for (let frame = 0; frame < 12; frame++) {
        const rgb = new Float32Array(W * H * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const plane = (x >= 18+frame && x <= 31+frame && y >= 25 && y <= 36) || (x >= 8 && x < 56 && y === 27 + (frame >> 1));
          depthData[i] = plane ? fg : bg;
          rgb.set(plane ? [.23, .28, .35, 1] : [.05, .10, .16, 1], 4*i);
        }
        gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, tDepth);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RED, gl.FLOAT, depthData);
        gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, scene);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.FLOAT, rgb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resolvedClouds, 0);
        runCase({ camAlt: 5000, base: 1800, top: 3400, reproj: frame % 2, taaBlend: 0, yawShift: .023 * frame, split: foregroundDepth, kx, ky });
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
        gl.viewport(0, 0, W, H); gl.useProgram(composite);
        const bind = (unit, name, tex) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(gl.getUniformLocation(composite, name), unit); };
        bind(4, 'tScene', scene); bind(3, 'tDepth', tDepth); bind(5, 'tClouds', resolvedClouds);
        gl.uniform2f(gl.getUniformLocation(composite, 'uDepthK'), kx, ky);
        gl.uniform1f(gl.getUniformLocation(composite, 'uClouds'), 1);
        gl.uniform1f(gl.getUniformLocation(composite, 'uCloudMinDist'), foregroundDepth);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Float32Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
        for (let y = 6; y < 58; y++) for (let x = 10; x < 53; x++) {
          const i = y * W + x, off = 4*i;
          if (depthData[i] === Math.fround(fg)) worstForeground = Math.max(worstForeground, Math.abs(px[off] - rgb[off]));
          else weakestCloud = Math.min(weakestCloud, px[off]);
        }
      }
      moving.push({ depthMode, worstForeground, weakestCloud });
    }
    return { regular, moving };
  }, { upFS, compositeFS, foregroundDepth: cloudForegroundDepth(5000, 1800, 3400, .8, .45) });

  for (const [name, out] of Object.entries(res.regular)) {
    for (const part of ['fuselageCenter', 'fuselageEdge', 'thinWing']) {
      const [r, g, b, a] = out[part];
      assert.ok(r < 1e-3 && g < 1e-3 && b < 1e-3 && a > 0.999, `${name}.${part} leaked cloud: ${JSON.stringify(out[part])}`);
    }
    // Sky pixel must still keep thick cloud
    assert.ok(out.sky[0] > 0.7 && out.sky[3] < 0.2, `${name}.sky lost cloud: ${JSON.stringify(out.sky)}`);
    console.log('PASS ', name, 'fuselage/wing transmittance =', out.fuselageCenter[3].toFixed(3), 'sky cloud =', out.sky[0].toFixed(2));
  }
  for (const { depthMode, worstForeground, weakestCloud } of res.moving) {
    assert.ok(worstForeground < 0.002, `${depthMode} aircraft picked up cloud ${worstForeground}`);
    assert.ok(weakestCloud > 0.85, `${depthMode} exposed an aircraft-shaped hole in the cloud ${weakestCloud}`);
    console.log(`PASS ${depthMode}: all moving solid pixels unchanged; sky stays cloud-filled through 12 frames`);
  }
} finally {
  await browser.close();
}
console.log('vclouds-aircraft-occlusion-test OK');

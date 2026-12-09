import * as THREE from 'three';
import { subsetScene } from './layers.js';

// Ground shadow of a light aircraft (as the Skyhawk has it in c172visual.js): the airframe's own silhouette seen from the sun, drawn white into a
// small target only when its shape changes, projected onto the ground along the sun direction with a penumbra that widens with height. The world
// cascades' 0.25-0.5 m texels smear a 1.5 m wing chord into a dark smudge.
const LAYER = 4;
const FLAT_TOL = 0.25;
export class SilShadow {
  // casters: the opaque meshes of the airframe; r: half-size of the silhouette view (m); d: its distance from the aircraft
  constructor(scene, casters, { size = 512, r = 7, d = 30, fadeEnd = 1500 } = {}) {
    this.scene = scene; this.size = size; this.r = r; this.d = d; this.fadeEnd = fadeEnd;
    // Single-channel R8 target cuts FBO/mipmap/sampling bandwidth 4x with identical .r output.
    this.rt = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.cam = new THREE.OrthographicCamera(-r, r, r, -r, 1, 2 * d);
    this.mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, fog: false, toneMapped: false });
    this.sig = new Float64Array(14); this._cur = new Float64Array(14);
    this.have = false; this.frames = 0; this._sinceRedraw = 99; this.sd = new THREE.Vector3(0, 1, 0); this.vp = new THREE.Matrix4();
    this._visSig = -1;
    this._subRoot = null; this._subScene = null;
    this._isFlat = true;
    this.cam.layers.set(LAYER);
    this._casters = new Set();
    this.setCasters(casters);
    const seg = 8;
    const g = new THREE.PlaneGeometry(1, 1, seg, seg); g.rotateX(-Math.PI / 2);
    // Keep unit grid coordinates so place() can drape vertices directly onto drawn terrain triangles.
    const posAttr = g.attributes.position;
    this._baseXZ = new Float32Array(posAttr.count * 2);
    for (let i = 0; i < posAttr.count; i++) { this._baseXZ[i * 2] = posAttr.getX(i); this._baseXZ[i * 2 + 1] = posAttr.getZ(i); }
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { tSil: { value: this.rt.texture }, uVP: { value: this.vp }, uBlur: { value: 0.01 }, uLod: { value: 0 }, uOpacity: { value: 0 } },
      vertexShader: `#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vW;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
#include <logdepthbuf_vertex>
}`,
      fragmentShader: `#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D tSil; uniform mat4 uVP; uniform float uBlur, uLod, uOpacity; varying vec3 vW;
float tap(vec2 uv) { return textureLod(tSil, uv, uLod).r; }
void main() {
#include <logdepthbuf_fragment>
  vec4 c = uVP * vec4(vW, 1.0); vec2 uv = c.xy * 0.5 + 0.5;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) discard;
  float b = uBlur;
  float s = 0.36 * tap(uv) + 0.16 * (tap(uv + vec2(b, 0.3 * b)) + tap(uv - vec2(b, 0.3 * b)) + tap(uv + vec2(-0.3 * b, b)) + tap(uv - vec2(-0.3 * b, b)));
  float a = s * uOpacity; if (a < 0.004) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}`,
      transparent: true, depthWrite: false, toneMapped: false, fog: false,
    }));
    this.mesh.renderOrder = 1; this.mesh.visible = false; this.mesh.frustumCulled = false; scene.add(this.mesh);
    this.last = null;
  }

  setCasters(casters) {
    for (const o of this._casters) o.layers.disable(LAYER);
    this._casters.clear();
    for (const o of casters || []) {
      if (!o) continue;
      o.layers.enable(LAYER);
      this._casters.add(o);
    }
    this._visSig = -1;
    this.have = false;
  }

  invalidate() {
    this._visSig = -1;
    this.have = false;
  }

  _casterVisSig() {
    let h = 2166136261 >>> 0;
    for (const o of this._casters) {
      let vis = o.visible ? 1 : 0;
      for (let p = o.parent; vis && p; p = p.parent) if (!p.visible) vis = 0;
      h = Math.imul(h ^ (vis + (o.geometry?.index ? o.geometry.index.count : 0)), 16777619) >>> 0;
    }
    return h;
  }

  _resetFlat() {
    const posAttr = this.mesh.geometry.attributes.position, base = this._baseXZ;
    for (let i = 0; i < posAttr.count; i++) posAttr.setXYZ(i, base[i * 2], 0, base[i * 2 + 1]);
    posAttr.needsUpdate = true;
    this._isFlat = true;
    this._drape = null;
  }

  // places the quad on the ground under the sun-shifted aircraft; agl: height of the aircraft's wheels above the ground
  place(fdm, camWorld, env, groundY, agl, groundAt = null) {
    const m = this.mesh; m.visible = !!(env && env.elev > 0.03 && env.sunDir.y > 0.05 && agl < this.fadeEnd);
    if (!m.visible) return;
    const sd = env.sunDir, sy = Math.max(0.05, sd.y);
    this.last = { fdm, sd };
    if (typeof groundAt === 'function') {
      // Drape the subdivided quad directly onto drawn terrain triangles so slopes/coarse LODs never clip the shadow.
      const baseGround = groundAt(fdm.pos.x, fdm.pos.z) ?? groundY;
      // Project from actual airframe root height (not just wheel AGL) so tall airframes stay centered at low sun.
      const hRoot = Math.max(0, fdm.pos.y - baseGround);
      const dist = hRoot / sd.y;
      const cx = fdm.pos.x - sd.x * dist, cz = fdm.pos.z - sd.z * dist;
      const sx = 2.4 * this.r / sy, sz = 2.4 * this.r;
      const hl = Math.hypot(sd.x, sd.z);
      const ax = hl > 1e-5 ? sd.x / hl : 1, az = hl > 1e-5 ? sd.z / hl : 0;
      const bx = -az, bz = ax;
      const camDist = Math.hypot(cx - camWorld.x, cz - camWorld.z);
      const lift = 0.14 + Math.min(0.45, camDist * 0.0012);
      const hx = 0.5 * sx, hz = 0.5 * sz;
      const h0 = groundAt(cx + ax * hx + bx * hz, cz + az * hx + bz * hz) ?? baseGround;
      const h1 = groundAt(cx - ax * hx + bx * hz, cz - az * hx + bz * hz) ?? baseGround;
      const h2 = groundAt(cx + ax * hx - bx * hz, cz + az * hx - bz * hz) ?? baseGround;
      const h3 = groundAt(cx - ax * hx - bx * hz, cz - az * hx - bz * hz) ?? baseGround;
      const flat = Math.abs(h0 - baseGround) <= FLAT_TOL && Math.abs(h1 - baseGround) <= FLAT_TOL &&
        Math.abs(h2 - baseGround) <= FLAT_TOL && Math.abs(h3 - baseGround) <= FLAT_TOL;
      if (flat) {
        if (!this._isFlat) this._resetFlat();
        m.position.set(cx - camWorld.x, baseGround + lift - camWorld.y, cz - camWorld.z);
        m.rotation.set(0, Math.atan2(-sd.z, sd.x), 0);
        m.scale.set(sx, 1, sz);
      } else {
        const ver = groundAt._ver ?? 0;
        const moveTol = Math.max(0.25, agl * 0.025);
        const dk = this._drape;
        const stale = !dk || dk.fn !== groundAt || dk.ver !== ver || ++dk.age >= 20 ||
          Math.abs(cx - dk.cx) > moveTol || Math.abs(cz - dk.cz) > moveTol ||
          Math.abs(baseGround - dk.bg) > 0.05 || Math.abs(sx - dk.sx) > 0.1 || Math.abs(ax - dk.ax) > 2e-3 || Math.abs(az - dk.az) > 2e-3;
        if (stale) {
          const posAttr = m.geometry.attributes.position, base = this._baseXZ;
          for (let i = 0; i < posAttr.count; i++) {
            const ux = base[i * 2] * sx, uz = base[i * 2 + 1] * sz;
            const wx = cx + ax * ux + bx * uz;
            const wz = cz + az * ux + bz * uz;
            const gy = groundAt(wx, wz) ?? baseGround;
            posAttr.setXYZ(i, wx - cx, gy - baseGround, wz - cz);
          }
          posAttr.needsUpdate = true;
          this._isFlat = false;
          if (dk) { dk.fn = groundAt; dk.ver = ver; dk.age = 0; dk.cx = cx; dk.cz = cz; dk.bg = baseGround; dk.sx = sx; dk.ax = ax; dk.az = az; }
          else this._drape = { fn: groundAt, ver, age: 0, cx, cz, bg: baseGround, sx, ax, az };
        }
        const dRef = this._drape;
        m.position.set(dRef.cx - camWorld.x, dRef.bg + lift - camWorld.y, dRef.cz - camWorld.z);
        m.rotation.set(0, 0, 0); m.scale.set(1, 1, 1);
      }
    } else {
      if (!this._isFlat) this._resetFlat();
      const dist = Math.max(0, agl) / sd.y;
      m.position.set(fdm.pos.x - sd.x * dist - camWorld.x, groundY + 0.1 - camWorld.y, fdm.pos.z - sd.z * dist - camWorld.z);
      m.rotation.set(0, Math.atan2(-sd.z, sd.x), 0);
      m.scale.set(2.4 * this.r / sy, 1, 2.4 * this.r);
    }
    // penumbra: the sun's 0.53 deg disc over the distance from the airframe to the ground, plus a few centimetres of softness
    const penDist = Math.max(0, agl) / sd.y;
    const blurUv = (0.05 + 0.0093 * penDist) / (2 * this.r), u = m.material.uniforms;
    u.uBlur.value = blurUv; u.uLod.value = Math.max(0, Math.log2(blurUv * this.size / 2));
    u.uOpacity.value = 0.62 * Math.min(1, env.daylight * 1.5) * (1 - 0.85 * (env.overcast || 0)) * Math.max(0, Math.min(1, (this.fadeEnd - agl) / (this.fadeEnd - 400))); // overcast: no direct sun
  }

  // redraws the silhouette when the airframe's shape as seen from the sun changes; extra: other values that change the shape (flaps, gear...)
  render(renderer, root, extra) {
    if (!this.mesh.visible || !this.last || this.mesh.material.uniforms.uOpacity.value < 0.004) return;
    const { fdm: f, sd } = this.last, q = f.quat, s = f.surf || {}, g = this.sig, ex = extra || [];
    this.frames++; this._sinceRedraw++;
    const cur = this._cur;
    cur[0] = q.x; cur[1] = q.y; cur[2] = q.z; cur[3] = q.w;
    cur[4] = sd.x; cur[5] = sd.y; cur[6] = sd.z;
    cur[7] = ex[0] || 0; cur[8] = s.da || 0; cur[9] = s.de || 0; cur[10] = s.dr || 0;
    cur[11] = ex[1] || 0; cur[12] = ex[2] || 0; cur[13] = ex[3] || 0;
    const visSig = (!this.have || this.frames % 4 === 0) ? this._casterVisSig() : this._visSig;
    let dirty = !this.have || visSig !== this._visSig;
    let major = dirty;
    if (!dirty) {
      for (let i = 0; i < 4; i++) {
        const d = Math.abs(cur[i] - g[i]);
        if (d > 8e-3) { dirty = true; if (d > 4e-2) major = true; }
      }
    }
    if (!dirty) {
      for (let i = 4; i < 7; i++) if (Math.abs(cur[i] - g[i]) > 3e-3) { dirty = true; break; }
    }
    if (!dirty) {
      for (let i = 8; i < 11; i++) if (Math.abs(cur[i] - g[i]) > 0.05) { dirty = true; break; }
    }
    if (!dirty) {
      if (Math.abs(cur[7] - g[7]) > 0.015 || Math.abs(cur[11] - g[11]) > 0.015 || Math.abs(cur[12] - g[12]) > 0.015 || Math.abs(cur[13] - g[13]) > 0.015) dirty = true;
    }
    // Rate-limit steady-state silhouette redraws to avoid per-frame FBO + generateMipmap stalls while banking.
    if (dirty && !major && this._sinceRedraw < 3) dirty = false;
    const cam = this.cam;
    if (dirty) { this.sd.copy(sd); g.set(cur); this._visSig = visSig; this._sinceRedraw = 0; }
    cam.position.copy(root.position).addScaledVector(this.sd, this.d);
    cam.up.set(0, 1, 0); if (Math.abs(this.sd.y) > 0.98) cam.up.set(1, 0, 0);
    cam.lookAt(root.position); cam.updateMatrixWorld(true);
    this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    if (!dirty) return;
    this.have = true;
    if (this._subRoot !== root) { this._subRoot = root; this._subScene = subsetScene([root]); }
    root.updateMatrixWorld();
    const sub = this._subScene, prevRT = renderer.getRenderTarget(), ac = renderer.autoClear;
    const au = renderer.shadowMap.autoUpdate, nu = renderer.shadowMap.needsUpdate, alpha = renderer.getClearAlpha(), col = renderer.getClearColor(this._clearColor || (this._clearColor = new THREE.Color())).getHex();
    try {
      renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = false;
      sub.overrideMaterial = this.mat; renderer.autoClear = false;
      renderer.setRenderTarget(this.rt); renderer.setClearColor(0x000000, 1); renderer.clear(true, false, false);
      renderer.render(sub, cam);
    } finally {
      sub.overrideMaterial = null; renderer.autoClear = ac;
      renderer.setRenderTarget(prevRT); renderer.setClearColor(col, alpha);
      renderer.shadowMap.autoUpdate = au; renderer.shadowMap.needsUpdate = nu;
    }
  }
}

import * as THREE from 'three';

// Ground shadow of a light aircraft (as the Skyhawk has it in c172visual.js): the airframe's own silhouette seen from the sun, drawn white into a
// small target only when its shape changes, projected onto the ground along the sun direction with a penumbra that widens with height. The world
// cascades' 0.25-0.5 m texels smear a 1.5 m wing chord into a dark smudge.
const LAYER = 4;
export class SilShadow {
  // casters: the opaque meshes of the airframe; r: half-size of the silhouette view (m); d: its distance from the aircraft
  constructor(scene, casters, { size = 512, r = 7, d = 30, fadeEnd = 1500 } = {}) {
    this.scene = scene; this.size = size; this.r = r; this.d = d; this.fadeEnd = fadeEnd;
    this.rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.cam = new THREE.OrthographicCamera(-r, r, r, -r, 1, 2 * d);
    this.mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, fog: false, toneMapped: false });
    this.sig = new Float64Array(15); this.have = false; this.frames = 0; this.sd = new THREE.Vector3(0, 1, 0); this.vp = new THREE.Matrix4();
    this._visSig = -1;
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
      const posAttr = m.geometry.attributes.position, base = this._baseXZ;
      for (let i = 0; i < posAttr.count; i++) {
        const ux = base[i * 2] * sx, uz = base[i * 2 + 1] * sz;
        const wx = cx + ax * ux + bx * uz;
        const wz = cz + az * ux + bz * uz;
        const gy = groundAt(wx, wz) ?? baseGround;
        posAttr.setXYZ(i, wx - camWorld.x, gy + lift - camWorld.y, wz - camWorld.z);
      }
      posAttr.needsUpdate = true;
      m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); m.scale.set(1, 1, 1);
    } else {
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
    if (!this.mesh.visible || !this.last) return;
    const { fdm: f, sd } = this.last, q = f.quat, s = f.surf || {}, g = this.sig, ex = extra || [];
    const visSig = this._casterVisSig();
    const cur = [q.x, q.y, q.z, q.w, sd.x, sd.y, sd.z, ex[0] || 0, s.da || 0, s.de || 0, s.dr || 0, ex[1] || 0, ex[2] || 0, ex[3] || 0, visSig];
    let dirty = !this.have || visSig !== this._visSig || ++this.frames % 60 === 0;
    // 2.5e-3 in the quaternion is ~0.3 deg: about one silhouette texel at the wing tips
    for (let i = 0; i < cur.length - 1 && !dirty; i++) if (Math.abs(cur[i] - g[i]) > (i < 4 ? 2.5e-3 : 1e-3)) dirty = true;
    const cam = this.cam;
    if (dirty) { this.sd.copy(sd); g.set(cur); this._visSig = visSig; }
    cam.position.copy(root.position).addScaledVector(this.sd, this.d);
    cam.up.set(0, 1, 0); if (Math.abs(this.sd.y) > 0.98) cam.up.set(1, 0, 0);
    cam.lookAt(root.position); cam.updateMatrixWorld(true);
    this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    if (!dirty) return;
    this.have = true;
    const scene = this.scene, prevRT = renderer.getRenderTarget(), ac = renderer.autoClear, bg = scene.background, ov = scene.overrideMaterial;
    const au = renderer.shadowMap.autoUpdate, nu = renderer.shadowMap.needsUpdate, alpha = renderer.getClearAlpha(), col = renderer.getClearColor(new THREE.Color()).getHex();
    try {
      renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = false;
      scene.background = null; scene.overrideMaterial = this.mat; renderer.autoClear = false;
      renderer.setRenderTarget(this.rt); renderer.setClearColor(0x000000, 1); renderer.clear(true, false, false);
      renderer.render(scene, cam);
    } finally {
      scene.background = bg; scene.overrideMaterial = ov; renderer.autoClear = ac;
      renderer.setRenderTarget(prevRT); renderer.setClearColor(col, alpha);
      renderer.shadowMap.autoUpdate = au; renderer.shadowMap.needsUpdate = nu;
    }
  }
}

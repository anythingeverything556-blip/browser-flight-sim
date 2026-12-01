// Live X-Plane style (Ctrl+M) 3D aerodynamic force vector visualizer for Blade Element Theory.
// Renders per-element Lift (green, amber when stalled), Drag (red), and Propwash/Thrust (cyan)
// in Three.js using pre-allocated Float32Array buffers (zero GC per frame).

import * as THREE from 'three';

const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _v = new THREE.Vector3();

export class BetVectorOverlay {
  constructor(scene, maxElements = 80) {
    // 2 segments per lifting element (lift + drag) + 12 segments for props/thrust
    const maxSegs = maxElements * 2 + 24;
    this._pos = new Float32Array(maxSegs * 6);
    this._col = new Float32Array(maxSegs * 6);
    this._geo = new THREE.BufferGeometry();
    this._posAttr = new THREE.BufferAttribute(this._pos, 3);
    this._colAttr = new THREE.BufferAttribute(this._col, 3);
    this._posAttr.setUsage(THREE.DynamicDrawUsage);
    this._colAttr.setUsage(THREE.DynamicDrawUsage);
    this._geo.setAttribute('position', this._posAttr);
    this._geo.setAttribute('color', this._colAttr);
    this._geo.setDrawRange(0, 0);

    this._mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      depthTest: true,
      depthWrite: false,
    });
    this.mesh = new THREE.LineSegments(this._geo, this._mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 25;
    this.mesh.visible = false;
    this.enabled = false;
    this._maxSegs = maxSegs;
    if (scene) scene.add(this.mesh);
  }

  setEnabled(on) {
    this.enabled = !!on;
    this.mesh.visible = this.enabled;
    if (!this.enabled) this._geo.setDrawRange(0, 0);
  }

  // Update line buffers in-place from the active flight model's BET telemetry.
  update(fdm, originOffset) {
    if (!this.enabled || !fdm || !fdm.bet) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    const bet = fdm.bet;
    const els = bet.elements;
    const q = fdm.quat;
    const ox = fdm.pos.x - (originOffset ? originOffset.x : 0);
    const oy = fdm.pos.y - (originOffset ? originOffset.y : 0);
    const oz = fdm.pos.z - (originOffset ? originOffset.z : 0);
    const cgDx = (fdm.cgx ?? bet.cgModel.x) - bet.cgModel.x;

    // Normalize arrow scale to aircraft weight & wingspan so C172 and A380X both read cleanly
    const mass = fdm.massProps ? fdm.massProps().m : 10000;
    const forceScale = (bet.refB * 0.24) / Math.max(250, (mass * 9.81) / Math.max(8, els.length * 0.5));
    const maxLen = bet.refB * 0.45;

    const pos = this._pos, col = this._col;
    let seg = 0;
    const pushSeg = (x0, y0, z0, x1, y1, z1, r, g, b) => {
      if (seg >= this._maxSegs) return;
      const k = seg * 6;
      pos[k] = x0; pos[k + 1] = y0; pos[k + 2] = z0;
      pos[k + 3] = x1; pos[k + 4] = y1; pos[k + 5] = z1;
      col[k] = r; col[k + 1] = g; col[k + 2] = b;
      col[k + 3] = r; col[k + 4] = g; col[k + 5] = b;
      seg++;
    };

    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      _p0.set(el.px - cgDx, el.py, el.pz).applyQuaternion(q);
      const bx = ox + _p0.x, by = oy + _p0.y, bz = oz + _p0.z;

      // Lift vector: green when attached, blending to bright amber/orange as element stalls
      const lMag = Math.hypot(el.lx, el.ly, el.lz);
      if (lMag > 1) {
        const len = Math.min(maxLen, lMag * forceScale);
        _v.set(el.lx, el.ly, el.lz).multiplyScalar(len / lMag).applyQuaternion(q);
        const st = el.stall;
        const r = 0.15 + 0.85 * st;
        const g = 0.95 - 0.50 * st;
        const b = el.inPropwash > 0.2 ? 0.85 : 0.25 * (1 - st);
        pushSeg(bx, by, bz, bx + _v.x, by + _v.y, bz + _v.z, r, g, b);
      }

      // Drag vector: red (amplified 3x relative to lift so drag distribution is clearly readable)
      const dMag = Math.hypot(el.dx, el.dy, el.dz);
      if (dMag > 1) {
        const len = Math.min(maxLen * 0.8, dMag * forceScale * 3.0);
        _v.set(el.dx, el.dy, el.dz).multiplyScalar(len / dMag).applyQuaternion(q);
        pushSeg(bx, by, bz, bx + _v.x, by + _v.y, bz + _v.z, 1.0, 0.22, 0.18);
      }
    }

    // Propeller thrust vectors (cyan)
    for (let i = 0; i < bet.props.length; i++) {
      const pr = bet.props[i];
      if (Math.abs(pr.thrust) < 10) continue;
      _p0.set(pr.hx - cgDx, pr.hy, pr.hz).applyQuaternion(q);
      const len = Math.min(maxLen, Math.abs(pr.thrust) * forceScale * 0.45);
      _v.set(pr.fx, pr.fy, pr.fz).normalize().multiplyScalar(len).applyQuaternion(q);
      const bx = ox + _p0.x, by = oy + _p0.y, bz = oz + _p0.z;
      pushSeg(bx, by, bz, bx + _v.x, by + _v.y, bz + _v.z, 0.15, 0.90, 1.0);
    }

    this._geo.setDrawRange(0, seg * 2);
    this._posAttr.needsUpdate = true;
    this._colAttr.needsUpdate = true;
  }
}

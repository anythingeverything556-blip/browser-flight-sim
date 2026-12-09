import * as THREE from 'three';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const G = 9.81;

// Per-aircraft physical layout in body frame (+X nose, +Y up, +Z right wing).
export function aircraftDamageSpec(aircraft, fdm) {
  const specs = {
    f18c: {
      halfSpan: 5.72, length: 17.07, wingRootZ: 1.55, bellyY: -0.92,
      bellyFatalSink: 11.8, wingArea: 37.16, massRef: 16800,
      rollStrength: 1.15, maxG: 7.5, negG: -3.0,
      wingFire: { left: [-1.1, -0.05, -1.65], right: [-1.1, -0.05, 1.65] },
      engines: [[-5.6, -0.15, -0.58], [-5.6, -0.15, 0.58]],
      bellyPoints: [
        [8.2, -0.44, 0], [0.4, -0.78, 0], [-7.5, -0.46, 0],
        [-1.8, -0.76, -1.25], [-1.8, -0.76, 1.25],
      ],
    },
    sr71: {
      halfSpan: 8.47, length: 32.74, wingRootZ: 2.35, bellyY: -1.18,
      bellyFatalSink: 10.2, wingArea: 167.2, massRef: 45000,
      rollStrength: 1.05, maxG: 5.2, negG: -2.0,
      wingFire: { left: [-4.0, -0.1, -2.5], right: [-4.0, -0.1, 2.5] },
      engines: [[-8.6, -0.15, -3.55], [-8.6, -0.15, 3.55]],
      bellyPoints: [
        [13.5, -0.95, 0], [0.5, -1.22, 0], [-11.5, -1.05, 0],
        [-3.5, -1.05, -3.4], [-3.5, -1.05, 3.4],
      ],
    },
    il76: {
      halfSpan: 25.25, length: 46.59, wingRootZ: 3.1, bellyY: -1.95,
      bellyFatalSink: 9.2, wingArea: 300.0, massRef: 130000,
      rollStrength: 0.72, maxG: 3.2, negG: -1.2,
      wingFire: { left: [0.5, 1.6, -4.0], right: [0.5, 1.6, 4.0] },
      engines: [[2.5, 0.6, -12.8], [4.2, 0.7, -7.2], [4.2, 0.7, 7.2], [2.5, 0.6, 12.8]],
      bellyPoints: [
        [14.5, -1.85, 0], [0.0, -1.98, 0], [-13.0, -1.75, 0],
        [0.0, -1.88, -2.2], [0.0, -1.88, 2.2],
      ],
    },
    f27: {
      halfSpan: 14.5, length: 23.56, wingRootZ: 1.85, bellyY: -1.12,
      bellyFatalSink: 8.6, wingArea: 70.0, massRef: 17500,
      rollStrength: 0.78, maxG: 3.5, negG: -1.4,
      wingFire: { left: [0.4, 0.95, -2.1], right: [0.4, 0.95, 2.1] },
      engines: [[2.2, 0.72, -3.63], [2.2, 0.72, 3.63]],
      bellyPoints: [
        [7.2, -1.05, 0], [0.2, -1.14, 0], [-7.8, -0.95, 0],
        [0.0, -1.08, -1.2], [0.0, -1.08, 1.2],
      ],
    },
    sf50: {
      halfSpan: 5.9, length: 9.42, wingRootZ: 1.05, bellyY: -0.78,
      bellyFatalSink: 8.2, wingArea: 18.1, massRef: 2350,
      rollStrength: 0.92, maxG: 4.0, negG: -1.6,
      wingFire: { left: [-0.2, -0.22, -1.15], right: [-0.2, -0.22, 1.15] },
      engines: [[-2.5, 1.15, 0]],
      bellyPoints: [
        [2.9, -0.74, 0], [0.0, -0.80, 0], [-3.2, -0.68, 0],
        [-0.3, -0.74, -0.75], [-0.3, -0.74, 0.75],
      ],
    },
    da40: {
      halfSpan: 5.97, length: 8.06, wingRootZ: 0.85, bellyY: -0.62,
      bellyFatalSink: 7.4, wingArea: 13.5, massRef: 1180,
      rollStrength: 0.88, maxG: 4.4, negG: -1.8,
      wingFire: { left: [-0.1, -0.25, -0.95], right: [-0.1, -0.25, 0.95] },
      engines: [[2.15, 0.05, 0]],
      bellyPoints: [
        [2.2, -0.58, 0], [0.0, -0.64, 0], [-2.8, -0.52, 0],
        [-0.2, -0.58, -0.55], [-0.2, -0.58, 0.55],
      ],
    },
    c172: {
      halfSpan: 5.5, length: 8.28, wingRootZ: 0.82, bellyY: -0.72,
      bellyFatalSink: 7.4, wingArea: 16.2, massRef: 1050,
      rollStrength: 0.84, maxG: 4.2, negG: -1.6,
      wingFire: { left: [-0.1, 0.65, -0.92], right: [-0.1, 0.65, 0.92] },
      engines: [[2.1, 0.05, 0]],
      bellyPoints: [
        [2.2, -0.68, 0], [0.0, -0.74, 0], [-2.9, -0.60, 0],
        [-0.2, -0.68, -0.58], [-0.2, -0.68, 0.58],
      ],
    },
  };
  const s = specs[aircraft] || specs.f18c;
  const nEng = Math.max(1, fdm?.engines?.length || s.engines.length);
  const nGear = Math.max(3, fdm?.contacts?.length || 3);
  return { ...s, aircraft, nEng, nGear };
}

// Reusable scratch vectors (zero per-frame heap allocations).
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _qi = new THREE.Quaternion();
const _wWorld = new THREE.Vector3();
const _r = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _f = new THREE.Vector3();
const _t = new THREE.Vector3();
const _fh = new THREE.Vector3();
const _rh = new THREE.Vector3();
const _velBody = new THREE.Vector3();
const _fb = new THREE.Vector3();
const _mb = new THREE.Vector3();
const _emitPos = new THREE.Vector3();
const _emitDir = new THREE.Vector3();
const _localHit = new THREE.Vector3();
const _invRoot = new THREE.Matrix4();
const _meshToRoot = new THREE.Matrix4();
const _box = new THREE.Box3();
const _center = new THREE.Vector3();
const _size = new THREE.Vector3();

const PART_PATTERNS = {
  leftWing: /(^|[_\s.])(left_?wing|wing_?l(eft)?|sr71_wing_l|aileron[_\s.]?l|l_?aileron|flap[_\s.]?l|flaps_?left|left_?flaperon|left_?slat|blue_wingtip_l|wingtip_?l)/i,
  rightWing: /(^|[_\s.])(right_?wing|wing_?r(ight)?|sr71_wing_r|aileron[_\s.]?r|r_?aileron|flap[_\s.]?r|flaps_?right|right_?flaperon|right_?slat|blue_wingtip_r|wingtip_?r)/i,
  noseGear: /(^|[_\s.])(oleo_?(gear|hyd|wheel|scissor)|cwheel|nose_?gear|gear_?nose|wheel_?nose|gear\.f|wheelf|wheelfairingf|nlg)/i,
  leftGear: /(^|[_\s.])(gear_?left|left_?gear|lgear|brakes_?left|gear_?main_?l|wheel_?main_?l|l_?tire|gearl|mlg_?l)/i,
  rightGear: /(^|[_\s.])(right_?gear|gear_?right|rgear|brakes_?right|gear_?main_?r|wheel_?main_?r|tirer|r_?tire|gearr|mlg_?r)/i,
  tail: /(^|[_\s.])(rudder|elevator|vstab|hstab|tailfin|ruddervator)/i,
};

function isCockpitObject(o) {
  for (let p = o; p; p = p.parent) {
    const nm = (p.name || '').toLowerCase();
    if (nm.includes('cockpit') || nm.includes('interior') || nm.includes('cabin') || nm.includes('vc')) return true;
  }
  return false;
}

export class DamageEngine {
  constructor(aircraft, fdm) {
    this.aircraft = aircraft;
    this.spec = aircraftDamageSpec(aircraft, fdm);
    this._hiddenMeshes = [];
    this._slicedMeshes = [];
    this._scrapePool = Array.from({ length: 8 }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, intensity: 0 }));
    this.scrapeCount = 0;
    this.reset(null, fdm);
  }

  reset(visual, fdm) {
    this.restoreVisuals();
    this.parts = {
      leftWing: { hp: 1, detached: false, fire: 0, smoke: 0, heat: 0 },
      rightWing: { hp: 1, detached: false, fire: 0, smoke: 0, heat: 0 },
      tail: { hp: 1, detached: false, fire: 0, smoke: 0, heat: 0 },
      nose: { hp: 1, detached: false, fire: 0, smoke: 0, heat: 0 },
      belly: { hp: 1, detached: false, fire: 0, smoke: 0, heat: 0 },
    };
    this.gear = Array.from({ length: this.spec.nGear }, (_, i) => ({
      index: i,
      name: i === 0 ? 'noseGear' : i === 1 ? 'leftGear' : 'rightGear',
      hp: 1,
      broken: false,
      tireBlown: false,
    }));
    this.engines = Array.from({ length: this.spec.nEng }, (_, i) => ({
      index: i, hp: 1, failed: false, fire: 0, smoke: 0, temp: 0,
    }));
    this.hydraulics = 1;
    this.fuelLeak = 0;
    this.buffet = 0;
    this.aileronBias = 0;
    this.rudderBias = 0;
    this.pitchBias = 0;
    this.bellySlide = 0;
    this.bellyHeat = 0;
    this.hadBellySlide = false;
    this.bellySurvived = false;
    this.scrapeCount = 0;
    this.pendingDetach = [];
    this.events = [];
    this._lastImpactAt = -1e9;
    this._lastBellyShockAt = -1e9;
    this._toastAt = {};
    this._fireAccum = 0;
    this._sparkAccum = 0;
    this._skidAccum = 0;
    this._scrapeAudioAt = 0;
    this._lastHudSig = '';
    if (fdm) {
      fdm.gearBroken = this.gear.map(() => false);
      fdm.damageState = this;
    }
    if (visual?.model) visual.model.visible = true;
  }

  restoreVisuals() {
    for (const item of this._hiddenMeshes) {
      if (item.mesh) item.mesh.visible = item.prevVisible;
    }
    this._hiddenMeshes.length = 0;
    for (const item of this._slicedMeshes) {
      if (item.mesh && item.origGeo) {
        if (item.keptGeo && item.keptGeo !== item.origGeo) item.keptGeo.dispose();
        item.mesh.geometry = item.origGeo;
      }
    }
    this._slicedMeshes.length = 0;
  }

  hasAnyDamage() {
    const p = this.parts;
    if (p.leftWing.detached || p.rightWing.detached || p.leftWing.hp < 0.99 || p.rightWing.hp < 0.99) return true;
    if (p.tail.hp < 0.99 || p.belly.hp < 0.99 || p.nose.hp < 0.99) return true;
    if (this.hydraulics < 0.99 || this.bellySlide > 0.01 || this.hadBellySlide) return true;
    for (const g of this.gear) if (g.broken || g.tireBlown || g.hp < 0.99) return true;
    for (const e of this.engines) if (e.failed || e.fire > 0.01 || e.smoke > 0.01 || e.hp < 0.99) return true;
    return false;
  }

  hasActiveFire() {
    for (const k of Object.keys(this.parts)) if (this.parts[k].fire > 0.05) return true;
    for (const e of this.engines) if (e.fire > 0.05) return true;
    return false;
  }

  structuralIntegrity() {
    const p = this.parts;
    const wingAvg = ((p.leftWing.detached ? 0 : p.leftWing.hp) + (p.rightWing.detached ? 0 : p.rightWing.hp)) * 0.5;
    const gearOk = this.gear.filter((g) => !g.broken).length / Math.max(1, this.gear.length);
    const engOk = this.engines.reduce((s, e) => s + (e.failed ? 0 : e.hp), 0) / Math.max(1, this.engines.length);
    return clamp(wingAvg * 0.42 + p.belly.hp * 0.24 + p.tail.hp * 0.14 + gearOk * 0.1 + engOk * 0.1, 0, 1);
  }

  allGearLost(fdm) {
    if (fdm && fdm.gearPos < 0.85) return true;
    return this.gear.every((g) => g.broken);
  }

  syncGearFlags(fdm) {
    if (!fdm) return;
    if (!fdm.gearBroken || fdm.gearBroken.length !== this.gear.length) {
      fdm.gearBroken = this.gear.map((g) => g.broken);
    } else {
      for (let i = 0; i < this.gear.length; i++) fdm.gearBroken[i] = this.gear[i].broken;
    }
  }

  // Detach left (-1) or right (+1) wing cleanly with fire, fuel leak, asymmetric jolt, and 3D separation.
  detachWing(side, fdm, opts = {}) {
    const key = side < 0 ? 'leftWing' : 'rightWing';
    const otherKey = side < 0 ? 'rightWing' : 'leftWing';
    const part = this.parts[key];
    if (part.detached) return false;
    part.detached = true;
    part.hp = 0;
    part.fire = Math.max(part.fire, opts.fire ?? 0.94);
    part.smoke = 1.0;
    this.hydraulics = Math.max(0.28, this.hydraulics - 0.28);
    this.fuelLeak = Math.min(1, this.fuelLeak + 0.55);
    this.aileronBias += side * 0.28;
    this.rudderBias += side * 0.14;
    this.buffet = Math.max(this.buffet, 0.85);

    if (fdm) {
      fdm.w.x += side * (opts.rollJolt ?? 0.65);
      fdm.w.y -= side * (opts.yawJolt ?? 0.28);
      if (this.engines.length >= 2) {
        const engIdx = side < 0 ? 0 : this.engines.length - 1;
        if (Math.abs(this.spec.engines[engIdx]?.[2] || 0) > this.spec.wingRootZ * 0.85) {
          this.engines[engIdx].hp = 0;
          this.engines[engIdx].failed = true;
          this.engines[engIdx].fire = 0.95;
          this.engines[engIdx].smoke = 1.0;
          if (fdm.engines?.[engIdx]) {
            fdm.engines[engIdx].fail = true;
            fdm.engines[engIdx].dry = 0;
            fdm.engines[engIdx].ab = 0;
            fdm.engines[engIdx].thrust = 0;
          }
        }
      }
      const rootLocal = this.spec.wingFire[side < 0 ? 'left' : 'right'];
      const wp = _emitPos.set(rootLocal[0], rootLocal[1], rootLocal[2]).applyQuaternion(fdm.quat).add(fdm.pos).clone();
      this.pendingDetach.push({ part: key, side, worldPos: wp, fire: part.fire });
      this.events.push({
        kind: 'wing-lost',
        part: key,
        title: side < 0 ? 'LEFT WING SEVERED' : 'RIGHT WING SEVERED',
        detail: this.parts[otherKey].detached
          ? 'Both wings lost — structural breakup!'
          : (opts.reason ? `${opts.reason} — flying on 1 wing! Full opposite stick + power` : 'Flying on 1 wing — hold full opposite aileron, rudder & speed!'),
        severity: 1.0,
        worldPos: wp,
      });
    }
    return true;
  }

  breakGear(legIndices, fdm, opts = {}) {
    const indices = Array.isArray(legIndices) ? legIndices : [legIndices];
    const broke = [];
    for (const idx of indices) {
      const g = this.gear[idx];
      if (!g || g.broken) continue;
      g.broken = true;
      g.hp = 0;
      g.tireBlown = true;
      broke.push(g.name);
      this.pendingDetach.push({ part: g.name, legIndex: idx, fire: opts.fire || 0.25 });
    }
    if (!broke.length) return false;
    this.syncGearFlags(fdm);
    this.hydraulics = Math.max(0.35, this.hydraulics - 0.12 * broke.length);
    this.buffet = Math.max(this.buffet, 0.72);
    if (fdm) {
      if (broke.includes('leftGear') && !broke.includes('rightGear')) fdm.w.x -= 0.42;
      if (broke.includes('rightGear') && !broke.includes('leftGear')) fdm.w.x += 0.42;
      if (broke.includes('noseGear')) fdm.w.z -= 0.32;
      const wp = fdm.pos.clone();
      const allGone = this.gear.every((g) => g.broken);
      this.events.push({
        kind: 'gear-lost',
        title: allGone ? 'LANDING GEAR LOST' : `${broke.map((b) => b.replace('Gear', '').toUpperCase()).join(' + ')} GEAR COLLAPSED`,
        detail: allGone ? 'No landing gear available — prepare for belly landing!' : 'Asymmetric gear failure — hold wings level and fight yaw on rollout!',
        severity: allGone ? 0.85 : 0.65,
        worldPos: wp,
      });
    }
    return true;
  }

  igniteEngine(engIndex, fdm, intensity = 0.95) {
    const idx = clamp(engIndex | 0, 0, this.engines.length - 1);
    const e = this.engines[idx];
    if (!e) return false;
    e.fire = Math.max(e.fire, intensity);
    e.smoke = 1.0;
    e.hp = Math.min(e.hp, 0.45);
    this.fuelLeak = Math.min(1, this.fuelLeak + 0.25);
    this.buffet = Math.max(this.buffet, 0.45);
    if (fdm) {
      const posL = this.spec.engines[idx] || [-4, 0, 0];
      const wp = _emitPos.set(posL[0], posL[1], posL[2]).applyQuaternion(fdm.quat).add(fdm.pos).clone();
      this.events.push({
        kind: 'engine-fire',
        title: `ENGINE ${idx + 1} FIRE`,
        detail: 'Pull throttle to idle, fight yaw asymmetry, and land immediately!',
        severity: 0.8,
        worldPos: wp,
      });
    }
    return true;
  }

  triggerHydraulicLeak(fdm) {
    this.hydraulics = Math.min(this.hydraulics, 0.32);
    this.aileronBias += (Math.random() < 0.5 ? -1 : 1) * 0.08;
    this.events.push({
      kind: 'hydraulics',
      title: 'HYDRAULIC SYSTEM FAILURE',
      detail: 'Flight controls sluggish & heavy — anticipate sluggish roll/pitch response.',
      severity: 0.55,
      worldPos: fdm ? fdm.pos.clone() : new THREE.Vector3(),
    });
    return true;
  }

  // Core decision engine: intercepts raw FDM crash() calls and calculates exact
  // physical survivability (gear collapse vs belly slide vs 1-wing separation vs total crash).
  // Returns true if the aircraft stays alive (damaged/crippled); false triggers full Wreck breakup.
  interceptCrash(fdm, why = '', kind = 'impact', meta = null) {
    if (meta?.forceFatal || meta?.water) return false;
    const reason = String(why || '');
    const low = reason.toLowerCase();
    const vel = fdm.vel;
    const speed = vel.length();
    const sink = Math.max(0, -vel.y);
    const spec = this.spec;

    _fwd.set(1, 0, 0).applyQuaternion(fdm.quat);
    _up.set(0, 1, 0).applyQuaternion(fdm.quat);
    _right.set(0, 0, 1).applyQuaternion(fdm.quat);
    const pitch = Math.asin(clamp(_fwd.y, -1, 1));
    const bank = Math.atan2(-_right.y, _up.y);
    const absBank = Math.abs(bank);
    const absPitch = Math.abs(pitch);

    // 1. In-flight structural over-G or overspeed -> snap ONE wing first instead of instant death!
    if (kind === 'overstress') {
      if (this.parts.leftWing.detached && this.parts.rightWing.detached) return false;
      const nz = Math.abs(fdm.out?.nzAero ?? fdm.out?.nz ?? 1);
      if (nz > spec.maxG * 1.75) return false;
      if (this.parts.leftWing.detached || this.parts.rightWing.detached) return false;
      const side = (fdm.w.x !== 0 ? (fdm.w.x > 0 ? -1 : 1) : (Math.random() < 0.5 ? -1 : 1));
      this.detachWing(side, fdm, { reason, fire: 0.94, rollJolt: 0.72, yawJolt: 0.32 });
      fdm.w.z *= 0.25;
      return true;
    }

    // 2. Building impact: glancing wingtip clip shears 1 wing; direct fuselage hit is fatal.
    if (kind === 'building-impact') {
      const nSpd = meta?.obstacleSpeed ?? speed;
      if (meta?.hitPosition && nSpd < 68 && !(this.parts.leftWing.detached && this.parts.rightWing.detached)) {
        _qi.copy(fdm.quat).invert();
        _localHit.copy(meta.hitPosition).sub(fdm.pos).applyQuaternion(_qi);
        if (Math.abs(_localHit.z) > spec.halfSpan * 0.36 && Math.abs(_localHit.x) < spec.length * 0.42) {
          const side = _localHit.z < 0 ? -1 : 1;
          const part = this.parts[side < 0 ? 'leftWing' : 'rightWing'];
          if (!part.detached) {
            this.detachWing(side, fdm, { reason: 'Wing clipped building', fire: 0.95, rollJolt: 0.9, yawJolt: 0.45 });
            if (meta.normal) {
              fdm.pos.addScaledVector(meta.normal, 1.8);
              fdm.vel.addScaledVector(meta.normal, Math.max(6, nSpd * 0.35));
            }
            fdm.vel.multiplyScalar(0.86);
            return true;
          }
        }
      }
      return false;
    }

    // 3. Tree impact: glancing wing/gear strike shears wing or landing gear!
    if (kind === 'tree-impact') {
      const side = meta?.side ? Math.sign(meta.side) : (Math.random() < 0.5 ? -1 : 1);
      if (fdm.gearPos > 0.7 && !this.allGearLost(fdm) && speed < 85 && Math.abs(meta?.side || 0) < 0.4) {
        this.breakGear([0, 1, 2], fdm, { fire: 0.2 });
        fdm.vel.multiplyScalar(0.88);
        return true;
      }
      const key = side < 0 ? 'leftWing' : 'rightWing';
      if (!this.parts[key].detached && !(this.parts.leftWing.detached || this.parts.rightWing.detached) && speed < 115) {
        this.detachWing(side, fdm, { reason: 'Tree strike tore wing off', fire: 0.85, rollJolt: 0.85, yawJolt: 0.4 });
        fdm.vel.multiplyScalar(0.84);
        return true;
      }
      return false;
    }

    // Ground/terrain impacts below: check catastrophic inverted or steep nose-in impact first.
    if (_up.y < 0.38) return false;
    if (pitch < -0.44 && sink > 8.5) return false;
    if (sink > spec.bellyFatalSink * 1.25) return false;

    // 4. Hard landing on wheels: collapse/shear gear legs instead of instant death!
    const isHardLanding = kind === 'hard-landing' || low.includes('hard landing');
    if (isHardLanding) {
      const sinkMax = Math.max(2.5, fdm.land?.sinkMax || 4.5);
      const ratio = sink / sinkMax;
      if (ratio >= 2.35 || sink > spec.bellyFatalSink * 1.15) return false;

      let legs;
      if (meta?.legIndex !== undefined) legs = [meta.legIndex];
      else if (pitch < -0.10) legs = [0];
      else if (bank < -0.09) legs = [1];
      else if (bank > 0.09) legs = [2];
      else legs = ratio >= 1.45 ? [0, 1, 2] : [1, 2];

      this.breakGear(legs, fdm, { fire: ratio > 1.5 ? 0.55 : 0.15 });
      this.parts.belly.hp = Math.max(0.12, this.parts.belly.hp - clamp((ratio - 1) * 0.28, 0.08, 0.42));
      if (ratio > 1.55 && this.engines.length) {
        this.igniteEngine(bank > 0 ? this.engines.length - 1 : 0, fdm, 0.72);
      }
      if (fdm.vel.y < -1.5) fdm.vel.y *= 0.22;
      this.hadBellySlide = true;
      return true;
    }

    // 5. Wingtip / wing ground strike
    if (low.includes('wing') || low.includes('tip') || absBank > 0.38) {
      const side = low.includes('left') ? -1 : low.includes('right') ? 1 : (bank < 0 ? -1 : 1);
      const key = side < 0 ? 'leftWing' : 'rightWing';
      const part = this.parts[key];
      if (!part.detached) {
        if (speed < 48 && sink < 4.5 && part.hp > 0.35) {
          part.hp = Math.max(0.15, part.hp - 0.38);
          part.smoke = Math.max(part.smoke, 0.45);
          this.aileronBias += side * 0.08;
          fdm.w.x -= side * 0.55;
          fdm.w.y -= side * 0.25;
          if (fdm.vel.y < 0) fdm.vel.y *= 0.3;
          this.events.push({
            kind: 'scrape',
            title: side < 0 ? 'LEFT WINGTIP STRIKE' : 'RIGHT WINGTIP STRIKE',
            detail: 'Wing structure damaged — roll asymmetry increased.',
            severity: 0.45,
            worldPos: fdm.pos.clone(),
          });
          return true;
        }
        const otherDetached = this.parts[side < 0 ? 'rightWing' : 'leftWing'].detached;
        if (!otherDetached && sink < spec.bellyFatalSink && absBank < 1.15) {
          this.detachWing(side, fdm, { reason: 'Wing struck terrain', fire: 0.92, rollJolt: 0.75, yawJolt: 0.38 });
          fdm.pos.y += 0.35;
          if (fdm.vel.y < -1.0) fdm.vel.y *= 0.25;
          return true;
        }
      }
      if (absBank > 0.72 && speed > 40) return false;
    }

    // 6. Propeller strike -> kills engine, bends blades, survivable!
    if (low.includes('propeller')) {
      if (this.engines[0]) {
        this.engines[0].failed = true;
        this.engines[0].hp = 0;
        this.engines[0].smoke = 0.75;
        if (fdm.engines?.[0]) { fdm.engines[0].fail = true; fdm.engines[0].rpm = 0; fdm.engines[0].thrust = 0; }
      }
      fdm.pos.y += 0.14;
      if (fdm.vel.y < 0) fdm.vel.y *= 0.25;
      fdm.w.z += 0.35;
      this.events.push({
        kind: 'prop-strike',
        title: 'PROPELLER STRIKE',
        detail: 'Engine seized on impact — sliding on fuselage/gear.',
        severity: 0.55,
        worldPos: fdm.pos.clone(),
      });
      return true;
    }

    // 7. Tail strike -> survivable scrape with sparks and elevator/rudder degradation
    if (low.includes('tail') && sink < spec.bellyFatalSink * 0.75 && absPitch < 0.48) {
      this.parts.tail.hp = Math.max(0.25, this.parts.tail.hp - 0.18);
      this.parts.tail.smoke = Math.max(this.parts.tail.smoke, 0.3);
      fdm.pos.y += 0.12;
      if (fdm.w.z > 0) fdm.w.z *= 0.15;
      if (fdm.vel.y < 0) fdm.vel.y *= 0.35;
      this.events.push({
        kind: 'scrape',
        title: 'TAIL STRIKE',
        detail: 'Aft fuselage scraped runway — tail authority degraded.',
        severity: 0.4,
        worldPos: fdm.pos.clone(),
      });
      return true;
    }

    // 8. Gear-up / Broken-gear Belly Landing!
    const survivableBelly = sink <= spec.bellyFatalSink && absPitch < 0.48 && absBank < 0.68 && (this.parts.belly.hp > 0.03 || speed < 50);
    if (survivableBelly) {
      const now = performance.now();
      // Apply impact shock damage only on discrete touchdown hits (not every 240 Hz slide substep).
      if (sink > 1.6 && now - this._lastBellyShockAt > 350) {
        this._lastBellyShockAt = now;
        const dmg = clamp((sink - 1.2) / (spec.bellyFatalSink * 2.1), 0.04, 0.32);
        this.parts.belly.hp = Math.max(0.05, this.parts.belly.hp - dmg);
        this.bellyHeat = Math.min(1, this.bellyHeat + 0.18 + clamp(speed / 140, 0, 0.35));
      }
      const wasBelly = this.hadBellySlide;
      this.hadBellySlide = true;
      this.bellySlide = Math.max(this.bellySlide, clamp(speed / 55, 0.25, 1));
      this.buffet = Math.max(this.buffet, 0.75);

      // Only lift minimally on initial penetration so the fuselage stays planted flush on the asphalt (never hovering!)
      if (sink > 0.4) fdm.pos.y += Math.min(0.08, sink * 0.015);
      if (fdm.vel.y < -0.3) fdm.vel.y *= 0.15;
      // Settle pitch flat onto the belly keel instead of standing nose-up on the tail
      fdm.w.z = fdm.w.z * 0.3 - pitch * 0.9;
      fdm.w.x *= 0.55;
      // Instant metal-on-asphalt scrape impulse so hard-point contact bleeds speed even during nose-up flare
      if (speed > 2) {
        const bleed = 0.992;
        fdm.vel.x *= bleed;
        fdm.vel.z *= bleed;
      }

      if ((sink > spec.bellyFatalSink * 0.48 || speed > 82) && !this.hasActiveFire()) {
        this.parts.belly.fire = Math.max(this.parts.belly.fire, 0.72);
        this.parts.belly.smoke = 1.0;
        if (this.engines.length && sink > spec.bellyFatalSink * 0.58) {
          this.igniteEngine(0, fdm, 0.85);
        }
      }

      if (!wasBelly && now - this._lastImpactAt > 10000) {
        this._lastImpactAt = now;
        this.events.push({
          kind: 'belly-touch',
          title: this.allGearLost(fdm) ? 'BELLY LANDING — HOLD STRAIGHT!' : 'FUSELAGE GROUND CONTACT',
          detail: 'Cut throttle, use rudder & wings level to hold centerline while sliding!',
          severity: 0.7,
          worldPos: fdm.pos.clone(),
        });
      }
      return true;
    }

    return false;
  }

  // Called every physics substep (240 Hz) inside simulate(). Zero heap allocations.
  stepPhysics(fdm, dt, groundAt) {
    if (!fdm || fdm.crashed) return;
    this.syncGearFlags(fdm);
    const spec = this.spec;
    const mass = Math.max(400, fdm.mass || spec.massRef);
    const q = fdm.quat;
    _qi.copy(q).invert();
    _fwd.set(1, 0, 0).applyQuaternion(q);
    _up.set(0, 1, 0).applyQuaternion(q);
    _right.set(0, 0, 1).applyQuaternion(q);
    _wWorld.copy(fdm.w).applyQuaternion(q);

    // ----- 1. Engine Fires & Progressive Failure -----
    for (let i = 0; i < this.engines.length; i++) {
      const e = this.engines[i];
      const fEng = fdm.engines?.[i];
      if (e.failed && fEng) {
        fEng.fail = true;
        fEng.thrust = Math.min(0, fEng.thrust || 0);
        fEng.dry = 0;
        fEng.ab = 0;
        fEng.n1 = Math.max(0, (fEng.n1 || 0) * (1 - dt * 0.45));
      }
      if (e.fire > 0.02) {
        const thr = clamp(fdm.throttle || 0, 0, 1.2);
        const fuelAvail = fdm.fuel > 0 || fdm.unlimitedFuel;
        const targetFire = fuelAvail ? clamp(0.48 + thr * 0.52, 0.35, 1.0) : 0.12;
        e.fire += (targetFire - e.fire) * Math.min(1, dt * 0.35);
        e.smoke = Math.max(e.smoke, Math.min(1, e.fire * 1.15));
        e.hp = Math.max(0, e.hp - dt * (0.028 + thr * 0.055));
        if (e.hp <= 0.01 && !e.failed) {
          e.failed = true;
          this.events.push({
            kind: 'engine-failed',
            title: `ENGINE ${i + 1} LOST TO FIRE`,
            detail: 'Engine seized — compensate for asymmetric thrust with rudder!',
            severity: 0.7,
            worldPos: fdm.pos.clone(),
          });
        }
        if (!fdm.unlimitedFuel && fdm.fuel > 0) {
          fdm.fuel = Math.max(0, fdm.fuel - dt * (1.2 + e.fire * 2.2));
        }
      }
    }

    if (this.fuelLeak > 0 && !fdm.unlimitedFuel && fdm.fuel > 0) {
      fdm.fuel = Math.max(0, fdm.fuel - dt * this.fuelLeak * 4.5);
    }
    for (const sideKey of ['leftWing', 'rightWing']) {
      const wp = this.parts[sideKey];
      if (wp.fire > 0.02) {
        const fuelOk = fdm.fuel > 0 || fdm.unlimitedFuel;
        const speed = fdm.vel.length();
        const target = fuelOk ? clamp(0.55 + clamp(speed / 180, 0, 0.45), 0.5, 1.0) : 0.1;
        wp.fire += (target - wp.fire) * Math.min(1, dt * 0.4);
        wp.smoke = Math.max(wp.smoke, Math.min(1, wp.fire * 1.2));
      }
    }

    // ----- 2. Live Belly-Slide & Damaged-Gear Ground Contact Physics -----
    const groundCenter = groundAt(fdm.pos.x, fdm.pos.z);
    const agl = fdm.pos.y - groundCenter;
    let maxSlide = 0;
    let bellyGrounded = false;
    const needBelly = this.allGearLost(fdm) || this.gear.some((g) => g.broken) || this.parts.leftWing.detached || this.parts.rightWing.detached;

    if (agl < Math.abs(spec.bellyY) + 3.2 && needBelly && _up.y > 0.35) {
      const pts = spec.bellyPoints;
      const nPts = pts.length;
      const k = (mass * G * 6.5) / nPts;
      const c = 2 * 0.72 * Math.sqrt(k * (mass / nPts));
      const wet = fdm.surfaceWetness || 0;
      // Bare aluminum/titanium scraping asphalt/concrete: mu ~ 0.44..0.58 dry
      const muLong = (0.44 + 0.14 * (1 - this.parts.belly.hp)) * (1 - 0.32 * wet);
      const muLat = muLong * 0.62;
      _f.set(0, 0, 0);
      _t.set(0, 0, 0);
      let sIdx = 0;

      for (let i = 0; i < nPts; i++) {
        const bp = pts[i];
        _r.set(bp[0], bp[1], bp[2]).applyQuaternion(q);
        const px = fdm.pos.x + _r.x, py = fdm.pos.y + _r.y, pz = fdm.pos.z + _r.z;
        const gy = groundAt(px, pz);
        const pen = gy - py;
        if (pen <= 0) continue;

        bellyGrounded = true;
        this.hadBellySlide = true;
        _vp.crossVectors(_wWorld, _r).add(fdm.vel);
        const Fn = clamp(k * Math.min(pen, 0.85) - c * _vp.y, 0, mass * G * 2.8);
        if (Fn <= 0) continue;

        _fh.set(_fwd.x, 0, _fwd.z);
        if (_fh.lengthSq() < 1e-6) _fh.set(1, 0, 0);
        _fh.normalize();
        _rh.crossVectors(_fh, THREE.Object3D.DEFAULT_UP);

        const vLong = _vp.dot(_fh);
        const vLat = _vp.dot(_rh);
        const vt = Math.hypot(vLong, vLat);
        if (vt > maxSlide) maxSlide = vt;

        const bankAsym = clamp(-_right.y * 2.2, -0.45, 0.45)
          + (this.parts.leftWing.detached ? -0.22 : 0)
          + (this.parts.rightWing.detached ? 0.22 : 0);
        const fLong = -muLong * Fn * Math.tanh(vLong * 0.45);
        const fLat = -muLat * Fn * Math.tanh(vLat * 0.35);

        const fx = _fh.x * fLong + _rh.x * fLat;
        const fz = _fh.z * fLong + _rh.z * fLat;
        _f.x += fx; _f.y += Fn; _f.z += fz;

        _t.x += _r.y * fz - _r.z * Fn;
        _t.y += _r.z * fx - _r.x * fz + bankAsym * Fn * 0.14 * Math.tanh(vt * 0.12);
        _t.z += _r.x * Fn - _r.y * fx;

        if (vt > 6 && sIdx < this._scrapePool.length) {
          const sp = this._scrapePool[sIdx++];
          sp.x = px; sp.y = gy + 0.08; sp.z = pz;
          sp.vx = _vp.x; sp.vy = _vp.y; sp.vz = _vp.z;
          sp.intensity = clamp((vt - 5) / 55, 0.12, 1.0);
        }

        if (pen > 0.28) {
          fdm.pos.y += (pen - 0.20) * 0.55;
          if (fdm.vel.y < 0) fdm.vel.y *= 0.65;
        }
      }
      this.scrapeCount = sIdx;

      if (bellyGrounded) {
        fdm.onGround = true;
        fdm.vel.addScaledVector(_f, dt / mass);
        const Ix = mass * spec.halfSpan * spec.halfSpan * 0.16;
        const Iy = mass * (spec.halfSpan * spec.halfSpan + spec.length * spec.length) * 0.10;
        const Iz = mass * spec.length * spec.length * 0.12;
        _t.applyQuaternion(_qi);
        fdm.w.x += (_t.x / Math.max(1000, Ix)) * dt;
        fdm.w.y += (_t.y / Math.max(1000, Iy)) * dt;
        fdm.w.z += (_t.z / Math.max(1000, Iz)) * dt;
        fdm.w.x *= Math.exp(-2.4 * dt);
        fdm.w.z *= Math.exp(-2.8 * dt);

        this.bellyHeat = clamp(this.bellyHeat + dt * clamp(maxSlide / 55, 0, 1.5) * 0.22, 0, 1);
        this.parts.belly.hp = Math.max(0.02, this.parts.belly.hp - dt * clamp((maxSlide - 15) / 90, 0, 1) * 0.025);
        if (this.bellyHeat > 0.62 && maxSlide > 42) {
          this.parts.belly.fire = Math.max(this.parts.belly.fire, clamp((this.bellyHeat - 0.5) * 1.8, 0.35, 0.92));
          this.parts.belly.smoke = Math.max(this.parts.belly.smoke, 0.9);
        }
        if (this.parts.belly.hp <= 0.03 && maxSlide > 54) {
          fdm.crash('fuselage broke apart during high-speed belly slide', 'impact', { forceFatal: true });
          return;
        }
      }
    } else {
      this.scrapeCount = 0;
      this.bellyHeat = Math.max(0, this.bellyHeat - dt * 0.08);
    }

    this.bellySlide = bellyGrounded ? clamp(maxSlide / 60, 0, 1) : Math.max(0, this.bellySlide - dt * 3.5);

    if (this.hadBellySlide && !this.bellySurvived && bellyGrounded && fdm.vel.length() < 1.3 && _up.y > 0.72) {
      this.bellySurvived = true;
      if (fdm.engines) {
        for (const e of fdm.engines) { e.dry = 0; e.ab = 0; }
      }
      this.events.push({
        kind: 'belly-survived',
        title: 'BELLY LANDING SURVIVED',
        detail: `Airframe slid to a stop (${Math.round(this.structuralIntegrity() * 100)}% intact). Press R to fly again.`,
        severity: 0.3,
        worldPos: fdm.pos.clone(),
      });
    }

    // ----- 3. One-Wing Flight & Asymmetric Damage Aerodynamics -----
    const V = fdm.vel.length();
    if (V > 10) {
      const rho = fdm.out?.rho || 1.225;
      const qbar = Math.min(95000, 0.5 * rho * V * V);
      const qS = qbar * spec.wingArea;
      const Ix = Math.max(1200, mass * spec.halfSpan * spec.halfSpan * 0.14);
      const Iy = Math.max(2000, mass * (spec.halfSpan * spec.halfSpan + spec.length * spec.length) * 0.09);
      const Iz = Math.max(1800, mass * spec.length * spec.length * 0.11);

      _velBody.copy(fdm.vel).applyQuaternion(_qi);
      const alpha = Math.atan2(-_velBody.y, Math.max(5, _velBody.x));
      _fb.set(0, 0, 0);
      _mb.set(0, 0, 0);

      const leftGone = this.parts.leftWing.detached;
      const rightGone = this.parts.rightWing.detached;
      const leftDmg = leftGone ? 1 : (1 - this.parts.leftWing.hp);
      const rightDmg = rightGone ? 1 : (1 - this.parts.rightWing.hp);

      if (leftGone !== rightGone) {
        const missingSide = leftGone ? -1 : 1;
        const clEst = clamp(0.18 + 3.4 * alpha, -0.5, 1.35);
        const wingLiftLost = qS * clEst * 0.43;

        _fb.y -= wingLiftLost;
        const stubDrag = qS * (0.042 + 0.03 * clEst * clEst);
        _fb.x -= stubDrag;

        const maxCounterTorque = Ix * spec.rollStrength * 2.15 * clamp(qbar / 7000, 0.35, 2.2);
        const rawRollTorque = missingSide * Math.min(Math.abs(wingLiftLost) * spec.halfSpan * 0.34, maxCounterTorque * 0.88);
        _mb.x += rawRollTorque;
        _mb.y -= missingSide * stubDrag * spec.wingRootZ * 1.15;

        const oppStick = -missingSide * (fdm.ctrl?.da || 0);
        if (oppStick > 0.15) {
          _mb.x -= missingSide * oppStick * maxCounterTorque * 0.34 * clamp(qbar / 9000, 0.25, 1.25);
        }
        _mb.z -= Math.abs(wingLiftLost) * spec.length * 0.025;
        this.buffet = Math.max(this.buffet, clamp(0.42 + (qbar / 28000) * 0.45, 0.42, 0.95));
      } else if (leftGone && rightGone) {
        _fb.y -= qS * clamp(0.2 + 3.0 * alpha, -0.4, 1.2) * 0.85;
        _fb.x -= qS * 0.11;
        _mb.x += Ix * 2.2 * Math.sin(performance.now() * 0.008);
        _mb.z -= Iz * 0.9;
      } else if (leftDmg > 0.02 || rightDmg > 0.02) {
        const asym = rightDmg - leftDmg;
        _fb.x -= qS * (leftDmg + rightDmg) * 0.018;
        _fb.y -= qS * clamp(0.15 + 2.5 * alpha, -0.3, 1.0) * (leftDmg + rightDmg) * 0.16;
        _mb.x += asym * Ix * 0.75 * clamp(qbar / 10000, 0.2, 1.5);
        _mb.y -= asym * Iy * 0.18 * clamp(qbar / 12000, 0.2, 1.2);
      }

      const tailDmg = 1 - this.parts.tail.hp;
      if (tailDmg > 0.02) {
        _mb.z -= tailDmg * Iz * 0.32 * Math.sin(performance.now() * 0.004);
        _mb.y += tailDmg * Iy * 0.22 * (fdm.out?.beta || 0);
      }

      if (this.hydraulics < 0.95) {
        const hydLoss = 1 - this.hydraulics;
        _mb.x += this.aileronBias * Ix * 0.45 * clamp(qbar / 9000, 0.2, 1.3);
        _mb.y -= this.rudderBias * Iy * 0.25 * clamp(qbar / 9000, 0.2, 1.3);
        fdm.w.multiplyScalar(1 - Math.min(0.25, hydLoss * 0.8 * dt));
      }

      if (_fb.lengthSq() > 0) {
        _fb.applyQuaternion(q);
        fdm.vel.addScaledVector(_fb, dt / mass);
      }
      if (_mb.lengthSq() > 0) {
        fdm.w.x += (_mb.x / Ix) * dt;
        fdm.w.y += (_mb.y / Iy) * dt;
        fdm.w.z += (_mb.z / Iz) * dt;
      }
    }

    const baseBuffet = (this.parts.leftWing.detached || this.parts.rightWing.detached ? 0.38 : 0)
      + this.bellySlide * 0.65
      + (this.hasActiveFire() ? 0.18 : 0);
    this.buffet += (baseBuffet - this.buffet) * Math.min(1, dt * 3.5);
    if (fdm.out) fdm.out.buffet = Math.max(fdm.out.buffet || 0, this.buffet);
  }

  _applyDetachVisual(visual, item, fdm, wreck) {
    if (!visual?.model || !visual?.root) return;
    visual.root.updateMatrixWorld(true);
    _invRoot.copy(visual.root.matrixWorld).invert();

    const partName = item.part;
    const pat = PART_PATTERNS[partName];
    const isWing = partName === 'leftWing' || partName === 'rightWing';
    const wingSign = partName === 'leftWing' ? -1 : 1;
    const matched = [];
    const mergedCandidates = [];

    visual.model.traverse((o) => {
      if (!o.isMesh || !o.visible || o.userData?.shadowProxy || isCockpitObject(o)) return;
      const g = o.geometry;
      if (!g || !g.attributes?.position) return;

      let nameHit = false;
      for (let p = o; p && p !== visual.model; p = p.parent) {
        if (pat && pat.test(p.name || '')) { nameHit = true; break; }
      }

      if (!g.boundingBox) g.computeBoundingBox();
      _meshToRoot.multiplyMatrices(_invRoot, o.matrixWorld);
      _box.copy(g.boundingBox).applyMatrix4(_meshToRoot);
      _box.getCenter(_center);
      _box.getSize(_size);

      if (nameHit) {
        if (!isWing && /door/i.test(o.name || '')) return;
        if (isWing && Math.abs(_center.z) < this.spec.wingRootZ * 0.45 && _size.z > this.spec.halfSpan * 1.1) {
          mergedCandidates.push({ mesh: o, box: _box.clone(), rel: _meshToRoot.clone() });
        } else {
          matched.push(o);
        }
        return;
      }

      if (isWing) {
        const strictlyOnSide = wingSign < 0
          ? (_box.max.z < -this.spec.wingRootZ * 0.72)
          : (_box.min.z > this.spec.wingRootZ * 0.72);
        if (strictlyOnSide) {
          matched.push(o);
        } else {
          const spansSide = wingSign < 0
            ? (_box.min.z < -this.spec.halfSpan * 0.72 && _box.max.z > -this.spec.wingRootZ * 0.6)
            : (_box.max.z > this.spec.halfSpan * 0.72 && _box.min.z < this.spec.wingRootZ * 0.6);
          if (spansSide) mergedCandidates.push({ mesh: o, box: _box.clone(), rel: _meshToRoot.clone() });
        }
      }
    });

    const pieceParts = [];
    for (const m of matched) {
      this._hiddenMeshes.push({ mesh: m, prevVisible: m.visible });
      m.visible = false;
      _meshToRoot.multiplyMatrices(_invRoot, m.matrixWorld);
      pieceParts.push({ geometry: m.geometry, material: m.material, matrix: _meshToRoot.clone() });
    }

    if (isWing && mergedCandidates.length) {
      const cutZ = wingSign * this.spec.wingRootZ;
      for (const cand of mergedCandidates) {
        const sliced = this._sliceMeshAlongRootZ(cand.mesh, cand.rel, cutZ, wingSign);
        if (sliced) {
          this._slicedMeshes.push({ mesh: cand.mesh, origGeo: cand.mesh.geometry, keptGeo: sliced.kept });
          cand.mesh.geometry = sliced.kept;
          if (sliced.detached) {
            pieceParts.push({ geometry: sliced.detached, material: cand.mesh.material, matrix: cand.rel.clone(), disposeGeo: true });
          }
        }
      }
    }

    if (wreck && fdm) {
      const sepVel = fdm.vel.clone();
      const eject = _emitDir.set(-0.35, 0.25, isWing ? wingSign * 1.15 : (partName === 'leftGear' ? -0.6 : partName === 'rightGear' ? 0.6 : 0))
        .applyQuaternion(fdm.quat)
        .multiplyScalar(isWing ? 14 : 9);
      sepVel.add(eject);
      const angVel = new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 5, wingSign * (4 + Math.random() * 4));
      if (pieceParts.length && wreck.spawnLivePiece) {
        wreck.spawnLivePiece(pieceParts, fdm.pos, fdm.quat, sepVel, angVel, {
          burn: isWing ? 0.95 : (item.fire || 0.2),
          mass: isWing ? this.spec.massRef * 0.08 : this.spec.massRef * 0.02,
          scale: this.spec.halfSpan / 8.5,
        });
      }
      if (item.worldPos && wreck.emitFuelBurst) {
        wreck.emitFuelBurst(item.worldPos, fdm.vel, isWing ? 1.15 : 0.45);
      }
    }
  }

  _sliceMeshAlongRootZ(mesh, meshToRoot, cutZ, wingSign) {
    const g = mesh.geometry;
    if (!g || g.groups?.length || Array.isArray(mesh.material)) return null;
    const pos = g.attributes.position;
    if (!pos || pos.count < 3) return null;
    const idx = g.index ? g.index.array : null;
    const triCount = idx ? (idx.length / 3) | 0 : (pos.count / 3) | 0;
    if (triCount < 2) return null;
    const e = meshToRoot.elements;
    // Row 2 of meshToRoot gives root-space Z directly: z = e[2]*x + e[6]*y + e[10]*z + e[14]
    const keptIdx = [], detIdx = [];
    for (let t = 0; t < triCount; t++) {
      const a = idx ? idx[t * 3] : t * 3;
      const b = idx ? idx[t * 3 + 1] : t * 3 + 1;
      const c = idx ? idx[t * 3 + 2] : t * 3 + 2;
      const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
      const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
      const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      const rz = e[2] * cx + e[6] * cy + e[10] * cz + e[14];
      if ((rz - cutZ) * wingSign > 0) detIdx.push(a, b, c);
      else keptIdx.push(a, b, c);
    }
    if (!keptIdx.length || !detIdx.length) return null;
    const build = (tris) => {
      const ng = new THREE.BufferGeometry();
      for (const [k, attr] of Object.entries(g.attributes)) ng.setAttribute(k, attr);
      ng.setIndex(new THREE.BufferAttribute(pos.count > 65535 ? new Uint32Array(tris) : new Uint16Array(tris), 1));
      ng.computeBoundingBox();
      ng.computeBoundingSphere();
      return ng;
    };
    return { kept: build(keptIdx), detached: build(detIdx) };
  }

  updateVisuals(visual, fdm, wreck, dt, camWorld, wind, env, audio, state, toast) {
    if (!fdm || fdm.crashed) return;

    while (this.pendingDetach.length) {
      const item = this.pendingDetach.shift();
      this._applyDetachVisual(visual, item, fdm, wreck);
    }

    while (this.events.length) {
      const ev = this.events.shift();
      const now = performance.now();
      const lastT = this._toastAt[ev.kind] || -1e9;
      if (toast && now - lastT > 9000) {
        this._toastAt[ev.kind] = now;
        toast(`${ev.title} · ${ev.detail}`, ev.kind !== 'belly-survived');
      }
      if (state) state.bump = Math.max(state.bump || 0, ev.severity * 2.2);
      if (audio) {
        if (ev.kind === 'wing-lost') { audio.play('explosion', 0.95); audio.play('crash', 0.85); }
        else if (ev.kind === 'gear-lost') { audio.play('crash', 0.78); audio.play('scrape', 0.75); }
        else if (ev.kind === 'engine-fire') { audio.play('explosion', 0.65); audio.play('fire', 0.55); }
        else if (ev.kind === 'belly-touch' || ev.kind === 'scrape') { audio.play('scrape', 0.72); }
        else if (ev.kind === 'prop-strike') { audio.play('crash', 0.65); }
      }
    }

    if (wreck && !state?.paused) {
      const q = fdm.quat;
      const vel = fdm.vel;
      const scale = clamp(this.spec.halfSpan / 7.5, 0.45, 2.1);

      this._fireAccum += dt;
      const fireStep = 1 / 45;
      if (this._fireAccum >= fireStep) {
        const ticks = Math.min(3, Math.floor(this._fireAccum / fireStep));
        this._fireAccum -= ticks * fireStep;
        let hottestPos = null;
        let hottestInt = 0;

        for (let t = 0; t < ticks; t++) {
          for (const side of ['left', 'right']) {
            const p = this.parts[side === 'left' ? 'leftWing' : 'rightWing'];
            if (p.fire > 0.05 || p.smoke > 0.1) {
              const loc = this.spec.wingFire[side];
              _emitPos.set(loc[0], loc[1], loc[2]).applyQuaternion(q).add(fdm.pos);
              wreck.emitLiveFire(_emitPos, vel, p.fire, p.smoke, scale * 1.15);
              if (p.fire > hottestInt) { hottestInt = p.fire; hottestPos = _emitPos.clone(); }
            }
          }
          for (let i = 0; i < this.engines.length; i++) {
            const e = this.engines[i];
            if (e.fire > 0.05 || e.smoke > 0.1) {
              const loc = this.spec.engines[i] || [-4, 0, 0];
              _emitPos.set(loc[0], loc[1], loc[2]).applyQuaternion(q).add(fdm.pos);
              wreck.emitLiveFire(_emitPos, vel, e.fire, e.smoke, scale * 0.95);
              if (e.fire > hottestInt) { hottestInt = e.fire; hottestPos = _emitPos.clone(); }
            }
          }
          if (this.parts.belly.fire > 0.05 || this.parts.belly.smoke > 0.1) {
            _emitPos.set(0, this.spec.bellyY, 0).applyQuaternion(q).add(fdm.pos);
            wreck.emitLiveFire(_emitPos, vel, this.parts.belly.fire, this.parts.belly.smoke, scale * 0.85);
            if (this.parts.belly.fire > hottestInt) { hottestInt = this.parts.belly.fire; hottestPos = _emitPos.clone(); }
          }
        }
        if (wreck.setLiveFireLight) wreck.setLiveFireLight(hottestPos, hottestInt, camWorld);
      }

      if (this.scrapeCount > 0) {
        this._sparkAccum += dt;
        this._skidAccum += dt;
        if (this._sparkAccum >= 1 / 60) {
          this._sparkAccum = 0;
          for (let i = 0; i < this.scrapeCount; i++) {
            const sp = this._scrapePool[i];
            wreck.emitLiveSparks(sp.x, sp.y, sp.z, sp.vx, sp.vy, sp.vz, sp.intensity, scale);
          }
        }
        if (this._skidAccum >= 0.08 && wreck.ground) {
          this._skidAccum = 0;
          const sp0 = this._scrapePool[0];
          const hdg = Math.atan2(sp0.vx, sp0.vz);
          wreck.ground.skid(sp0.x, sp0.y, sp0.z, hdg, 1.4 * scale, 3.8 * scale, 0.35 + 0.35 * sp0.intensity);
        }
        const now = performance.now();
        if (audio && now - this._scrapeAudioAt > 420 && this.bellySlide > 0.15) {
          this._scrapeAudioAt = now;
          audio.play('scrape', clamp(0.25 + this.bellySlide * 0.65, 0.2, 0.85));
        }
      }
    }
  }

  hudBadges() {
    const out = [];
    if (this.parts.leftWing.detached) out.push({ label: 'L WING LOST', level: 'crit' });
    else if (this.parts.leftWing.hp < 0.85) out.push({ label: `L WING ${Math.round(this.parts.leftWing.hp * 100)}%`, level: 'warn' });
    if (this.parts.rightWing.detached) out.push({ label: 'R WING LOST', level: 'crit' });
    else if (this.parts.rightWing.hp < 0.85) out.push({ label: `R WING ${Math.round(this.parts.rightWing.hp * 100)}%`, level: 'warn' });

    const brokenGear = this.gear.filter((g) => g.broken);
    if (brokenGear.length === this.gear.length) out.push({ label: 'NO GEAR', level: 'crit' });
    else if (brokenGear.length > 0) out.push({ label: `GEAR ${brokenGear.map((g) => g.name[0].toUpperCase()).join('/')} LOST`, level: 'warn' });

    for (let i = 0; i < this.engines.length; i++) {
      const e = this.engines[i];
      if (e.fire > 0.1) out.push({ label: `ENG ${i + 1} FIRE`, level: 'crit' });
      else if (e.failed) out.push({ label: `ENG ${i + 1} OUT`, level: 'warn' });
    }
    if (this.bellySurvived) out.push({ label: 'BELLY LANDED', level: 'ok' });
    else if (this.bellySlide > 0.1) out.push({ label: 'BELLY SLIDE', level: 'crit' });
    else if (this.parts.belly.hp < 0.85) out.push({ label: `HULL ${Math.round(this.parts.belly.hp * 100)}%`, level: 'warn' });
    if (this.parts.tail.hp < 0.85) out.push({ label: `TAIL ${Math.round(this.parts.tail.hp * 100)}%`, level: 'warn' });
    if (this.hydraulics < 0.75) out.push({ label: `HYD ${Math.round(this.hydraulics * 100)}%`, level: 'warn' });
    return out;
  }
}

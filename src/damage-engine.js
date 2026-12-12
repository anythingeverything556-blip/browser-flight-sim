import * as THREE from 'three';
import { F27_TAIL_CONTACTS } from './f27.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const G = 9.81;

// Per-aircraft physical layout in body frame (+X nose, +Y up, +Z right wing), relative to FDM CG (fdm.pos).
// Every contact point is calibrated to the corresponding FDM's CG-relative gear & hardpoint geometry so
// missing-gear tipping, belly slides, and wingtip/nacelle scrapes rest flush on terrain without teleporting.
export function aircraftDamageSpec(aircraft, fdm) {
  const specs = {
    f18c: {
      halfSpan: 5.72, length: 17.07, wingRootZ: 1.55, bellyY: -0.76,
      wingXRange: [-4.75, 2.2],
      bellyFatalSink: 11.8, wingArea: 37.16, massRef: 16800,
      rollStrength: 1.15, maxG: 7.5, negG: -3.0,
      wingFire: { left: [-1.1, -0.05, -1.65], right: [-1.1, -0.05, 1.65] },
      engines: [[-5.6, -0.15, -0.58], [-5.6, -0.15, 0.58]],
      bellyPoints: [
        [8.4, -0.45, 0], [0.2, -0.88, 0], [-7.5, -0.58, 0],
        [-1.4, -0.86, -1.15], [-1.4, -0.86, 1.15],
        [-6.8, -0.64, -1.55], [-6.8, -0.64, 1.55],
      ],
      wingContacts: {
        left: [[-3.63, -0.05, -5.71], [-1.8, -0.45, -3.4]],
        right: [[-3.66, -0.05, 5.71], [-1.8, -0.45, 3.4]],
      },
      stubContacts: {
        left: [[-1.5, -0.45, -1.55]],
        right: [[-1.5, -0.45, 1.55]],
      },
    },
    sr71: {
      halfSpan: 8.47, length: 32.74, wingRootZ: 2.35, bellyY: -0.52,
      wingXRange: [-13.8, 6.2],
      wingMountedFins: true,
      bellyFatalSink: 10.2, wingArea: 167.2, massRef: 45000,
      rollStrength: 1.05, maxG: 5.2, negG: -2.0,
      wingFire: { left: [-3.5, 0.1, -3.6], right: [-3.5, 0.1, 3.6] },
      engines: [[-8.5, -0.1, -4.3], [-8.5, -0.1, 4.3]],
      bellyPoints: [
        [16.5, -0.42, 0], [5.5, -0.68, 0], [-6.5, -0.68, 0], [-12.0, -0.38, 0],
        [-1.5, -0.74, -2.1], [-1.5, -0.74, 2.1],
      ],
      wingContacts: {
        // 4th entry marks inboard nacelle skids so level belly slides don't shear outer wings off.
        left: [[2.0, -0.88, -4.3, true], [-9.6, -0.82, -4.3, true], [-8.5, -0.25, -8.42]],
        right: [[2.0, -0.88, 4.3, true], [-9.6, -0.82, 4.3, true], [-8.5, -0.25, 8.42]],
      },
      stubContacts: {
        left: [[-2.0, -0.52, -2.35]],
        right: [[-2.0, -0.52, 2.35]],
      },
    },
    il76: {
      halfSpan: 25.25, length: 46.59, wingRootZ: 3.1, bellyY: -2.78,
      wingXRange: [-11.5, 8.5],
      bellyFatalSink: 9.2, wingArea: 300.0, massRef: 130000,
      rollStrength: 0.72, maxG: 3.2, negG: -1.2,
      wingFire: { left: [0.5, 1.1, -5.8], right: [0.5, 1.1, 5.8] },
      engines: [[2.9, -1.7, -10.6], [2.9, -1.4, -6.45], [2.9, -1.4, 6.45], [2.9, -1.7, 10.6]],
      bellyPoints: [
        [18.5, -1.35, 0], [7.5, -2.78, 0], [-4.5, -2.72, 0], [-13.2, -1.25, 0],
        [0.0, -2.72, -2.3], [0.0, -2.72, 2.3],
      ],
      wingContacts: {
        left: [[2.87, -1.70, -10.6, true], [2.87, -1.40, -6.45, true], [-7.13, 1.0, -25.2]],
        right: [[2.87, -1.70, 10.6, true], [2.87, -1.40, 6.45, true], [-7.13, 1.0, 25.2]],
      },
      stubContacts: {
        left: [[0.0, -1.9, -3.1]],
        right: [[0.0, -1.9, 3.1]],
      },
    },
    f27: {
      halfSpan: 14.5, length: 23.56, wingRootZ: 1.5, bellyY: -1.64,
      wingXRange: [-4.2, 5.6],
      wingMountedGear: true,
      bellyFatalSink: 8.6, wingArea: 70.0, massRef: 17500,
      rollStrength: 0.78, maxG: 3.5, negG: -1.4,
      wingFire: { left: [0.6, 0.8, -3.7], right: [0.6, 0.8, 3.7] },
      engines: [[2.8, -1.1, -3.63], [2.8, -1.1, 3.63]],
      bellyPoints: [
        [9.8, -0.75, 0], [0.0, -1.68, 0], [-6.5, -1.48, 0],
        ...F27_TAIL_CONTACTS.map(p => p.toArray()),
        [-0.5, -1.66, -1.45], [-0.5, -1.66, 1.45],
      ],
      wingContacts: {
        left: [[2.81, -1.59, -3.63, true], [0.18, 1.21, -14.33]],
        right: [[2.81, -1.59, 3.63, true], [0.18, 1.21, 14.33]],
      },
      stubContacts: {
        left: [[0.0, -1.2, -1.5]],
        right: [[0.0, -1.2, 1.5]],
      },
    },
    sf50: {
      halfSpan: 5.9, length: 9.42, wingRootZ: 0.95, bellyY: -0.65,
      wingXRange: [-2.8, 1.8],
      wingMountedGear: true,
      bellyFatalSink: 8.2, wingArea: 18.1, massRef: 2350,
      rollStrength: 0.92, maxG: 4.0, negG: -1.6,
      wingFire: { left: [-0.2, -0.1, -1.4], right: [-0.2, -0.1, 1.4] },
      engines: [[-3.6, 0.78, 0]],
      bellyPoints: [
        [3.4, -0.42, 0], [0.35, -0.78, 0], [-2.8, -0.64, 0], [-5.2, -0.32, 0],
        [-0.3, -0.76, -0.82], [-0.3, -0.76, 0.82],
      ],
      wingContacts: {
        left: [[-0.69, 0.10, -5.90], [-0.45, -0.25, -2.9]],
        right: [[-0.69, 0.10, 5.90], [-0.45, -0.25, 2.9]],
      },
      stubContacts: {
        left: [[-0.3, -0.48, -0.95]],
        right: [[-0.3, -0.48, 0.95]],
      },
    },
    da40: {
      halfSpan: 5.97, length: 8.06, wingRootZ: 0.72, bellyY: -0.44,
      wingXRange: [-2.1, 1.6],
      bellyFatalSink: 7.4, wingArea: 13.5, massRef: 1180,
      rollStrength: 0.88, maxG: 4.4, negG: -1.8,
      wingFire: { left: [-0.1, -0.1, -1.1], right: [-0.1, -0.1, 1.1] },
      engines: [[1.9, -0.1, 0]],
      bellyPoints: [
        [1.65, -0.46, 0], [0.06, -0.44, 0], [-2.5, -0.35, 0], [-5.4, -0.19, 0],
        [-0.2, -0.42, -0.55], [-0.2, -0.42, 0.55],
      ],
      wingContacts: {
        left: [[-0.04, -0.14, -5.82], [-0.04, -0.28, -2.9]],
        right: [[-0.04, -0.14, 5.82], [-0.04, -0.28, 2.9]],
      },
      stubContacts: {
        left: [[-0.1, -0.38, -0.72]],
        right: [[-0.1, -0.38, 0.72]],
      },
    },
    c172: {
      halfSpan: 5.5, length: 8.28, wingRootZ: 0.72, bellyY: -0.73,
      wingXRange: [-2.6, 0.85],
      bellyFatalSink: 7.4, wingArea: 16.2, massRef: 1050,
      rollStrength: 0.84, maxG: 4.2, negG: -1.6,
      wingFire: { left: [-0.3, 0.45, -1.1], right: [-0.3, 0.45, 1.1] },
      engines: [[1.95, 0.0, 0]],
      bellyPoints: [
        // Forward nose-cowling / prop-tip support keeps nose-gear collapse near -11 deg instead of burying the prop.
        [2.05, -0.88, 0], [0.1, -0.75, 0], [-2.5, -0.48, 0], [-5.3, -0.15, 0],
        [-0.2, -0.72, -0.58], [-0.2, -0.72, 0.58],
      ],
      wingContacts: {
        left: [[-0.4, 0.80, -5.50], [-0.4, 0.65, -2.8]],
        right: [[-0.4, 0.80, 5.50], [-0.4, 0.65, 2.8]],
      },
      stubContacts: {
        left: [[-0.2, -0.55, -0.72]],
        right: [[-0.2, -0.55, 0.72]],
      },
    },
  };
  const s = specs[aircraft] || specs.f18c;
  // Single-engine FDMs (C172, DA40, SF50) alias engines[0] twice for twin-engine callers; deduplicate by reference.
  const uniqueEng = fdm?.engines ? new Set(fdm.engines).size : 0;
  const nEng = Math.max(1, Math.min(uniqueEng || s.engines.length, s.engines.length) || 1);
  const nGear = Math.max(3, fdm?.contacts?.length || (aircraft === 'il76' ? 5 : 3));
  return { ...s, nEng, nGear };
}

// Reusable scratch vectors (zero allocation inside 240 Hz physics loop)
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _qi = new THREE.Quaternion();
const _r = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _wWorld = new THREE.Vector3();
const _f = new THREE.Vector3();
const _t = new THREE.Vector3();
const _fh = new THREE.Vector3();
const _rh = new THREE.Vector3();
const _fb = new THREE.Vector3();
const _mb = new THREE.Vector3();
const _velBody = new THREE.Vector3();
const _emitPos = new THREE.Vector3();
const _emitDir = new THREE.Vector3();
const _localHit = new THREE.Vector3();
const _box = new THREE.Box3();
const _center = new THREE.Vector3();
const _size = new THREE.Vector3();
const _invRoot = new THREE.Matrix4();
const _meshToRoot = new THREE.Matrix4();

// Strict, non-greedy part patterns (always paired with 3D spatial side checks in _applyDetachVisual
// so left/right parts never cross-match and fuselage meshes like Main_Body_details are never matched).
const WING_WORD = /(wing|aileron|flap|slat|spoiler|wingtip|pylon|elevon|wingstrut|strutcuff|strutfoot|nacelle)/i;
const WING_PROP_WORD = /(prop|spinner|blade)/i;
const GEAR_WORD = /(gear|wheel|tire|tyre|strut|bogie|axle|oleo|brake|hubbolt|hub_main|mainleg|legfairing|launch_?bar|drag_?brace|nose_?leg|wheelfairing)/i;
const GEAR_ANCESTOR_WORD = /(gear_?(left|right|main|nose)|oleo_?hyd|main_?gear|nose_?gear|gear_?l\d?|gear_?r\d?|gear_?n\b)/i;
const EXCLUDE_GEAR = /(door|bay|box|hyd_pump|steps|handle|lever|switch|cockpit|body|fuselage|cabin|yoke|column|stick|pedal|wingstrut|strutcuff|strutfoot)/i;
const EXCLUDE_WING = /(door|gear|wheel|tire|tyre|bogie|axle|oleo|brake|courtesy|(?:^|[_.\-\s])tail(?=$|[_.\-\s\d])|stab|hstab|vstab|elevator|rudder|fin\b|nose|cockpit|cabin|window|canopy|yoke|seat|panel)/i;
const WING_FIN_WORD = /(?:^|[_.\-\s])(stab|vstab|rudder|fin)(?=$|[_.\-\s\d])/i;
const WING_GLASS_WORD = /glass/i;
const BODY_WORD = /(fuselage|body)/i;
const LEFT_SIDE_TOKEN = /(^|[_.\-\s])(l|l\d+|left)($|[_.\-\s])|(?:wing|gear|wheel|tire|aileron|flap|slat|spoiler|leg|axle|fairing|strut|foot|cuff)L\b/i;
const RIGHT_SIDE_TOKEN = /(^|[_.\-\s])(r|r\d+|right)($|[_.\-\s])|(?:wing|gear|wheel|tire|aileron|flap|slat|spoiler|leg|axle|fairing|strut|foot|cuff)R\b/i;
const NOSE_SIDE_TOKEN = /(^|[_.\-\s])(nose|nlg|front|center|central|c_gear|c_tire|cwheel|gear\.f|wheelF|wheelfairingF)/i;

function isCockpitObject(obj) {
  for (let p = obj; p; p = p.parent) {
    const n = p.name || '';
    // Do not treat C172 vertex-colored exterior meshes (merged_vc_*) as virtual cockpit interior objects.
    if (/^merged_vc_/i.test(n)) continue;
    if (/(cockpit|interior|cabin|(^|[_.\-\s])vc_|hud|ddi|ufc|seat|panel|gauge|instrument|yoke|column|pedal)/i.test(n)) return true;
  }
  return false;
}

function gearLegMeta(index, nGear) {
  if (index === 0) return { name: 'noseGear', side: 0, label: 'NOSE' };
  if (nGear === 5) {
    // Il-76: [0: nose, 1: L1, 2: L2, 3: R1, 4: R2]
    return index <= 2
      ? { name: 'leftGear', side: -1, label: index === 1 ? 'L1' : 'L2' }
      : { name: 'rightGear', side: 1, label: index === 3 ? 'R1' : 'R2' };
  }
  return index === 1
    ? { name: 'leftGear', side: -1, label: 'LEFT' }
    : { name: 'rightGear', side: 1, label: 'RIGHT' };
}

export class DamageEngine {
  constructor(aircraft, fdm) {
    this.aircraft = aircraft;
    this.spec = aircraftDamageSpec(aircraft, fdm);
    this._hiddenMeshes = [];
    this._slicedMeshes = [];
    this._detachedParts = [];
    this.visualVersion = 0;
    this._scrapePool = Array.from({ length: 12 }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, intensity: 0 }));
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
    this.gear = Array.from({ length: this.spec.nGear }, (_, i) => {
      const m = gearLegMeta(i, this.spec.nGear);
      return {
        index: i,
        name: m.name,
        side: m.side,
        label: m.label,
        hp: 1,
        broken: false,
        tireBlown: false,
      };
    });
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
    this._detachedParts = [];
    this._simT = 0;
    this.events = [];
    this._lastImpactAt = -1e9;
    this._lastBellyShockAt = -1e9;
    this._lastWingStrikeAt = { left: -1e9, right: -1e9 };
    this._toastAt = {};
    this._fireAccum = 0;
    this._sparkAccum = 0;
    this._skidAccum = 0;
    this._scrapeAudioAt = 0;
    this._lastHudSig = null;
    if (fdm) {
      fdm.gearBroken = this.gear.map(() => false);
      fdm.damageState = this;
      if (Array.isArray(fdm.engines)) {
        for (const e of fdm.engines) if (e && typeof e === 'object') e.fail = false;
      }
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
    this.visualVersion++;
  }

  isWingDetached(side) {
    return side < 0 ? this.parts.leftWing.detached : this.parts.rightWing.detached;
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

  handlesGroundContact(fdm) {
    return this.allGearLost(fdm)
      || this.gear.some((g) => g.broken)
      || this.parts.leftWing.detached
      || this.parts.rightWing.detached;
  }

  // Called by FDMs inside their hardpoint loop so damaged/leaning aircraft rest & scrape physically
  // on DamageEngine contact points instead of teleporting pos.y or firing 240 Hz crash loops.
  shouldDeferHardpoint(fdm, name = '', py = 0, gy = 0) {
    if (!fdm) return false;
    const low = String(name || '').toLowerCase();
    // A detached wingtip / outer wing engine cannot strike the ground anymore.
    if (low.includes('left') && (low.includes('wing') || low.includes('tip')) && this.parts.leftWing.detached) return true;
    if (low.includes('right') && (low.includes('wing') || low.includes('tip')) && this.parts.rightWing.detached) return true;

    if (!this.handlesGroundContact(fdm)) return false;

    // Propeller strike must run once to seize the engine; afterwards defer so stopped prop slides cleanly.
    if (low.includes('prop')) {
      const idx = low.includes('right') && this.engines.length > 1 ? this.engines.length - 1 : 0;
      if (this.engines[idx] && !this.engines[idx].failed) return false;
      return true;
    }

    _up.set(0, 1, 0).applyQuaternion(fdm.quat);
    const sink = Math.max(0, -(fdm.vel?.y || 0));
    const speed = fdm.vel ? fdm.vel.length() : 0;
    const bothWingsGone = this.parts.leftWing.detached && this.parts.rightWing.detached;
    if (_up.y <= 0.38) return false;
    if (bothWingsGone && (sink > this.spec.bellyFatalSink * 0.65 || speed > 65)) return false;
    if (sink > this.spec.bellyFatalSink * 0.92) return false;
    // Allow normal survivable resting/leaning/sliding contact to be resolved continuously by stepPhysics().
    if ((low.includes('belly') || low.includes('fuselage') || low.includes('cowling') || low.includes('nose')) && !this.hadBellySlide) {
      this.hadBellySlide = true;
      this.bellySlide = Math.max(this.bellySlide, clamp(speed / 55, 0.25, 1));
      const now = performance.now();
      if (now - this._lastImpactAt > 10000) {
        this._lastImpactAt = now;
        this.events.push({
          kind: 'belly-touch',
          title: this.allGearLost(fdm) ? 'BELLY LANDING — HOLD STRAIGHT!' : 'FUSELAGE GROUND CONTACT',
          detail: 'Cut throttle, use rudder & wings level to hold centerline while sliding!',
          severity: 0.7,
          worldPos: fdm.pos.clone(),
        });
      }
    } else if (low.includes('tail') || low.includes('fin')) {
      this.recordTailScrape(fdm);
    }
    return true;
  }

  recordTailScrape(fdm) {
    const now = performance.now();
    if (now - this._lastBellyShockAt <= 350) return;
    this._lastBellyShockAt = now;
    this.parts.tail.hp = Math.max(0.15, this.parts.tail.hp - 0.14);
    this.parts.tail.smoke = Math.max(this.parts.tail.smoke, 0.3);
    this.events.push({
      kind: 'scrape',
      title: 'TAIL STRIKE',
      detail: 'Aft fuselage scraped runway — tail authority degraded.',
      severity: 0.4,
      worldPos: fdm?.pos ? fdm.pos.clone() : new THREE.Vector3(),
    });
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
  // Supports detaching BOTH wings independently (never blocks the second wing).
  detachWing(side, fdm, opts = {}) {
    side = side === 'left' ? -1 : side === 'right' ? 1 : (side < 0 ? -1 : 1);
    const key = side < 0 ? 'leftWing' : 'rightWing';
    const otherKey = side < 0 ? 'rightWing' : 'leftWing';
    const part = this.parts[key];
    if (part.detached) return false;
    part.detached = true;
    part.hp = 0;
    part.fire = Math.max(part.fire, opts.fire ?? 0.94);
    part.smoke = 1.0;
    this.hydraulics = Math.max(0.12, this.hydraulics - 0.28);
    this.fuelLeak = Math.min(1, this.fuelLeak + 0.55);
    this.aileronBias += side * 0.28;
    this.rudderBias += side * 0.14;
    this.buffet = Math.max(this.buffet, 0.85);

    if (fdm) {
      const bothGone = this.parts[otherKey].detached;
      const joltMul = bothGone ? 1.35 : 1.0;
      fdm.w.x += side * (opts.rollJolt ?? 0.65) * joltMul;
      fdm.w.y -= side * (opts.yawJolt ?? 0.28) * joltMul;
      if (bothGone) fdm.w.z -= 0.45;
      if (this.engines.length >= 2) {
        for (let ei = 0; ei < this.engines.length; ei++) {
          const ez = this.spec.engines[ei]?.[2] || 0;
          if (Math.sign(ez) === side && Math.abs(ez) > this.spec.wingRootZ * 0.85) {
            this.engines[ei].hp = 0;
            this.engines[ei].failed = true;
            this.engines[ei].fire = 0.95;
            this.engines[ei].smoke = 1.0;
            if (fdm.engines?.[ei]) {
              fdm.engines[ei].fail = true;
              fdm.engines[ei].dry = 0;
              fdm.engines[ei].ab = 0;
              fdm.engines[ei].thrust = 0;
            }
          }
        }
      }
      const rootLocal = this.spec.wingFire[side < 0 ? 'left' : 'right'];
      const wp = _emitPos.set(rootLocal[0], rootLocal[1], rootLocal[2]).applyQuaternion(fdm.quat).add(fdm.pos).clone();
      this.pendingDetach.push({ part: key, side, worldPos: wp, fire: part.fire });
      this.events.push({
        kind: bothGone ? 'both-wings-lost' : 'wing-lost',
        part: key,
        title: bothGone ? 'BOTH WINGS SEVERED' : (side < 0 ? 'LEFT WING SEVERED' : 'RIGHT WING SEVERED'),
        detail: bothGone
          ? 'All wing lift lost — ballistic tumble!'
          : (opts.reason ? `${opts.reason} — flying on 1 wing! Full opposite stick + power` : 'Flying on 1 wing — hold full opposite aileron, rudder & speed!'),
        severity: 1.0,
        worldPos: wp,
      });
    }
    // On aircraft whose main landing gear is mounted inside the wing/nacelle
    // (F-27 engine nacelles, SF50 wing spars), losing the wing also severs that
    // side's main gear leg so wheels never float in mid-air or support a missing wing.
    if (this.spec.wingMountedGear) {
      this.breakGearSide(side, fdm, { reason: 'wing-lost', silent: true });
    }
    return true;
  }

  gearIndicesForSide(side) {
    return this.gear.filter((g) => g.side === side).map((g) => g.index);
  }

  breakGearSide(side, fdm, opts = {}) {
    return this.breakGear(this.gearIndicesForSide(side), fdm, opts);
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
      broke.push(g);
      this.pendingDetach.push({ part: g.name, legIndex: idx, side: g.side, fire: opts.fire || 0.22 });
    }
    if (!broke.length) return false;
    this.syncGearFlags(fdm);
    this.hydraulics = Math.max(0.35, this.hydraulics - 0.1 * broke.length);
    this.buffet = Math.max(this.buffet, 0.62);

    if (fdm) {
      // Gentle physical snap shock only — gravity + asymmetric intact gear reaction naturally tip
      // the missing-gear side down without artificial teleportation or huge wild impulses.
      const hasLeft = broke.some((g) => g.side < 0);
      const hasRight = broke.some((g) => g.side > 0);
      const hasNose = broke.some((g) => g.side === 0);
      if (hasLeft && !hasRight) fdm.w.x -= 0.08;
      if (hasRight && !hasLeft) fdm.w.x += 0.08;
      if (hasNose && !hasLeft && !hasRight) fdm.w.z -= 0.06;

      const allGone = this.gear.every((g) => g.broken);
      const uniqueNames = [...new Set(broke.map((g) => g.name.replace('Gear', '').toUpperCase()))];
      if (!opts.silent) this.events.push({
        kind: 'gear-lost',
        title: allGone ? 'LANDING GEAR LOST' : `${uniqueNames.join(' + ')} GEAR COLLAPSED`,
        detail: allGone ? 'No landing gear — prepare for a flat belly slide!' : 'Asymmetric gear failure — hold wings level & steer straight!',
        severity: allGone ? 0.85 : 0.65,
        worldPos: fdm.pos.clone(),
      });
    }
    return true;
  }

  igniteEngine(engIdx, fdm, intensity = 0.92) {
    const e = this.engines[clamp(engIdx, 0, this.engines.length - 1)];
    if (!e) return false;
    e.fire = Math.max(e.fire, intensity);
    e.smoke = 1.0;
    e.hp = Math.min(e.hp, 0.45);
    this.fuelLeak = Math.min(1, this.fuelLeak + 0.25);
    this.buffet = Math.max(this.buffet, 0.42);
    this.events.push({
      kind: 'engine-fire',
      title: `ENGINE ${e.index + 1} FIRE`,
      detail: 'Reduce throttle — fire is burning fuel and will seize the engine!',
      severity: 0.78,
      worldPos: fdm ? fdm.pos.clone() : new THREE.Vector3(),
    });
    return true;
  }

  triggerHydraulicLeak(fdm) {
    this.hydraulics = Math.min(this.hydraulics, 0.32);
    this.aileronBias += (Math.random() < 0.5 ? -1 : 1) * 0.06;
    this.events.push({
      kind: 'hyd-fail',
      title: 'HYDRAULIC PRESSURE LOW',
      detail: 'Flight controls sluggish with roll bias — manage speed carefully.',
      severity: 0.5,
      worldPos: fdm ? fdm.pos.clone() : new THREE.Vector3(),
    });
    return true;
  }

  // Core decision engine: intercepts raw FDM crash() calls and calculates exact
  // physical survivability (gear collapse vs belly slide vs 1-wing/2-wing separation vs total crash).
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

    // 1. In-flight structural over-G or overspeed -> shear 1st wing, then 2nd wing if overstressed again!
    if (kind === 'overstress') {
      const bothGone = this.parts.leftWing.detached && this.parts.rightWing.detached;
      // Once both wings are already gone, ignore further aero wing-overstress checks so the fuselage falls/tumbles to impact.
      if (bothGone) return true;
      // Ignore low-speed ground rollout G transients (e.g. bounce on tarmac).
      if (fdm.onGround && speed < 85 && !low.includes('vmo') && !low.includes('vne')) return true;
      const nz = Math.abs(fdm.out?.nzAero ?? fdm.out?.nz ?? 1);
      if (nz > spec.maxG * 2.15) {
        // Extreme instantaneous overload shears all remaining wings before catastrophic breakup.
        if (!this.parts.leftWing.detached) this.detachWing(-1, fdm, { reason, fire: 0.96, rollJolt: 0.7, yawJolt: 0.3 });
        if (!this.parts.rightWing.detached) this.detachWing(1, fdm, { reason, fire: 0.96, rollJolt: 0.7, yawJolt: 0.3 });
        return false;
      }
      let side;
      if (this.parts.leftWing.detached) side = 1;
      else if (this.parts.rightWing.detached) side = -1;
      else side = (fdm.w.x !== 0 ? (fdm.w.x > 0 ? -1 : 1) : (Math.random() < 0.5 ? -1 : 1));
      this.detachWing(side, fdm, { reason, fire: 0.94, rollJolt: 0.72, yawJolt: 0.32 });
      fdm.w.z *= 0.35;
      return true;
    }

    // 2. Building impact: glancing wingtip clip shears that wing (supports losing either or both wings).
    if (kind === 'building-impact') {
      const nSpd = meta?.obstacleSpeed ?? speed;
      if (meta?.hitPosition && nSpd < 72 && !(this.parts.leftWing.detached && this.parts.rightWing.detached)) {
        _qi.copy(fdm.quat).invert();
        _localHit.copy(meta.hitPosition).sub(fdm.pos).applyQuaternion(_qi);
        if (Math.abs(_localHit.z) > spec.halfSpan * 0.34 && Math.abs(_localHit.x) < spec.length * 0.44) {
          const side = _localHit.z < 0 ? -1 : 1;
          const part = this.parts[side < 0 ? 'leftWing' : 'rightWing'];
          if (!part.detached) {
            this.detachWing(side, fdm, { reason: 'Wing clipped building', fire: 0.95, rollJolt: 0.85, yawJolt: 0.42 });
            if (meta.normal) {
              fdm.vel.addScaledVector(meta.normal, Math.max(5, nSpd * 0.3));
            }
            fdm.vel.multiplyScalar(0.86);
            return true;
          }
        }
      }
      return false;
    }

    // 3. Tree impact: glancing wing/gear strike shears gear or either wing (including the second wing).
    if (kind === 'tree-impact') {
      const side = meta?.side ? Math.sign(meta.side) : (Math.random() < 0.5 ? -1 : 1);
      const sideGear = this.gearIndicesForSide(side).filter((i) => this.gear[i] && !this.gear[i].broken);
      if (fdm.gearPos > 0.7 && speed < 85 && sideGear.length) {
        this.breakGear(sideGear, fdm, { fire: 0.2 });
        fdm.vel.multiplyScalar(0.88);
        return true;
      }
      const key = side < 0 ? 'leftWing' : 'rightWing';
      if (!this.parts[key].detached && speed < 115) {
        this.detachWing(side, fdm, { reason: 'Tree strike tore wing off', fire: 0.85, rollJolt: 0.8, yawJolt: 0.38 });
        fdm.vel.multiplyScalar(0.84);
        return true;
      }
      return false;
    }

    // Ground/terrain impacts below: check catastrophic inverted, wingless plummet, or steep nose-in impact first.
    const bothWingsGone = this.parts.leftWing.detached && this.parts.rightWing.detached;
    if (_up.y < 0.38) return false;
    if (pitch < -0.44 && sink > 8.5) return false;

    // 4. Hard landing on wheels: evaluate before belly-fatal threshold so progressive gear collapse is reachable!
    const isHardLanding = kind === 'hard-landing' || low.includes('hard landing');
    if (isHardLanding) {
      const sinkMax = Math.max(2.5, fdm.land?.sinkMax || 4.5);
      const ratio = sink / sinkMax;
      if (ratio >= 2.65 || sink > spec.bellyFatalSink * 1.45) return false;

      let legs;
      if (meta?.legIndex !== undefined && this.gear[meta.legIndex]) {
        const g = this.gear[meta.legIndex];
        legs = ratio >= 1.55 ? this.gear.map((x) => x.index) : this.gearIndicesForSide(g.side);
      } else if (pitch < -0.10) legs = this.gearIndicesForSide(0);
      else if (bank < -0.09) legs = this.gearIndicesForSide(-1);
      else if (bank > 0.09) legs = this.gearIndicesForSide(1);
      else legs = ratio >= 1.45 ? this.gear.map((x) => x.index) : [...this.gearIndicesForSide(-1), ...this.gearIndicesForSide(1)];

      this.breakGear(legs, fdm, { fire: ratio > 1.5 ? 0.55 : 0.15 });
      this.parts.belly.hp = Math.max(0.12, this.parts.belly.hp - clamp((ratio - 1) * 0.25, 0.06, 0.38));
      if (ratio > 1.55 && this.engines.length) {
        this.igniteEngine(bank > 0 ? this.engines.length - 1 : 0, fdm, 0.72);
      }
      if (fdm.vel.y < -1.5) fdm.vel.y *= 0.35;
      return true;
    }

    if (sink > spec.bellyFatalSink * 1.25) return false;
    if (bothWingsGone && (sink > spec.bellyFatalSink * 0.65 || speed > 72 || _up.y < 0.55)) return false;

    // 5. Propeller strike -> seizes engine, survivable, NO pos.y teleport!
    if (low.includes('propeller') || low.includes('prop')) {
      const engIdx = low.includes('right') && this.engines.length > 1 ? this.engines.length - 1 : 0;
      if (this.engines[engIdx] && !this.engines[engIdx].failed) {
        this.engines[engIdx].failed = true;
        this.engines[engIdx].hp = 0;
        this.engines[engIdx].smoke = 0.75;
        if (fdm.engines?.[engIdx]) {
          fdm.engines[engIdx].fail = true;
          fdm.engines[engIdx].rpm = 0;
          fdm.engines[engIdx].thrust = 0;
        }
        if (fdm.vel.y < -0.5) fdm.vel.y *= 0.4;
        this.events.push({
          kind: 'prop-strike',
          title: 'PROPELLER STRIKE',
          detail: 'Engine seized on impact — sliding on fuselage/gear.',
          severity: 0.55,
          worldPos: fdm.pos.clone(),
        });
      }
      return true;
    }

    // 6. Wingtip / wing ground strike: progressive damage all the way to 0% -> clean detachment (both wings possible!), NO pos.y teleport!
    if (low.includes('wing') || low.includes('tip') || absBank > 0.38) {
      const side = low.includes('left') ? -1 : low.includes('right') ? 1 : (bank < 0 ? -1 : 1);
      const sideName = side < 0 ? 'left' : 'right';
      const key = side < 0 ? 'leftWing' : 'rightWing';
      const part = this.parts[key];
      if (!part.detached) {
        const now = performance.now();
        // Low-speed / low-sink scrape wears the wing down smoothly to 0 -> detaches cleanly (never stuck at 24%!)
        if (speed < 42 && sink < 3.6 && part.hp > 0.25) {
          if (now - this._lastWingStrikeAt[sideName] > 280) {
            this._lastWingStrikeAt[sideName] = now;
            const dmg = clamp(0.26 + speed * 0.004 + sink * 0.04, 0.26, 0.45);
            part.hp = Math.max(0, part.hp - dmg);
            part.smoke = Math.max(part.smoke, 0.45);
            this.aileronBias += side * 0.06;
            if (part.hp <= 0.05) {
              this.detachWing(side, fdm, { reason: 'Wing tore off on ground impact', fire: 0.88, rollJolt: 0.35, yawJolt: 0.25 });
            } else {
              this.events.push({
                kind: 'scrape',
                title: side < 0 ? 'LEFT WINGTIP STRIKE' : 'RIGHT WINGTIP STRIKE',
                detail: `Wing structure damaged (${Math.round(part.hp * 100)}%) — roll asymmetry increased.`,
                severity: 0.45,
                worldPos: fdm.pos.clone(),
              });
            }
          }
          return true;
        }
        // Hard/fast wing strike OR wing already below 25% HP -> cleanly shear this wing (even if the other wing is already gone!)
        if (sink < spec.bellyFatalSink && absBank < 1.25) {
          this.detachWing(side, fdm, { reason: 'Wing struck terrain', fire: 0.92, rollJolt: 0.45, yawJolt: 0.32 });
          if (fdm.vel.y < -1.0) fdm.vel.y *= 0.35;
          return true;
        }
      }
      if (absBank > 0.82 && speed > 45) return false;
    }

    // 7. Tail / fin strike -> survivable scrape with sparks and elevator/rudder degradation, NO pos.y teleport!
    if ((low.includes('tail') || low.includes('fin')) && sink < spec.bellyFatalSink * 0.78 && absPitch < 0.52) {
      const now = performance.now();
      if (now - this._lastBellyShockAt > 350) {
        this._lastBellyShockAt = now;
        this.parts.tail.hp = Math.max(0.15, this.parts.tail.hp - 0.16);
        this.parts.tail.smoke = Math.max(this.parts.tail.smoke, 0.3);
        this.events.push({
          kind: 'scrape',
          title: 'TAIL STRIKE',
          detail: 'Aft fuselage scraped runway — tail authority degraded.',
          severity: 0.4,
          worldPos: fdm.pos.clone(),
        });
      }
      if (fdm.w.z > 0) fdm.w.z *= 0.35;
      if (fdm.vel.y < -0.5) fdm.vel.y *= 0.45;
      return true;
    }

    // 8. Gear-up / Broken-gear Belly Landing — pure physics, NO upward teleport, NO forced roll-leveling!
    const survivableBelly = sink <= spec.bellyFatalSink && absPitch < 0.52 && absBank < 0.75 && (this.parts.belly.hp > 0.03 || speed < 50);
    if (survivableBelly) {
      const now = performance.now();
      if (sink > 1.6 && now - this._lastBellyShockAt > 350) {
        this._lastBellyShockAt = now;
        const dmg = clamp((sink - 1.2) / (spec.bellyFatalSink * 2.1), 0.04, 0.32);
        this.parts.belly.hp = Math.max(0.05, this.parts.belly.hp - dmg);
        this.bellyHeat = Math.min(1, this.bellyHeat + 0.18 + clamp(speed / 140, 0, 0.35));
      }
      const wasBelly = this.hadBellySlide;
      this.hadBellySlide = true;
      this.bellySlide = Math.max(this.bellySlide, clamp(speed / 55, 0.25, 1));
      this.buffet = Math.max(this.buffet, 0.72);

      if (fdm.vel.y < -0.5) fdm.vel.y *= 0.3;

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

  // Called every physics substep (240 Hz) inside simulate(). Zero heap allocations in hot loop.
  stepPhysics(fdm, dt, groundAt) {
    if (!fdm || fdm.crashed) return;
    this._simT = (this._simT || 0) + dt;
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

    // ----- 2. True Multi-Point Rigid-Body Airframe Ground Contact (Belly + Wingtips/Nacelles + Stubs) -----
    const groundCenter = groundAt(fdm.pos.x, fdm.pos.z);
    const agl = fdm.pos.y - groundCenter;
    let maxSlide = 0;
    let maxPen = 0;
    let airframeGrounded = false;
    let leftWingDragSpeed = 0;
    let rightWingDragSpeed = 0;
    const needContact = this.handlesGroundContact(fdm);
    const contactReach = Math.max(Math.abs(spec.bellyY) + 3.2, spec.halfSpan * 0.75 + 2.5);

    if (agl < contactReach && needContact && _up.y > 0.30) {
      const bellyPts = spec.bellyPoints;
      const leftPts = this.parts.leftWing.detached ? (spec.stubContacts?.left || []) : (spec.wingContacts?.left || []);
      const rightPts = this.parts.rightWing.detached ? (spec.stubContacts?.right || []) : (spec.wingContacts?.right || []);
      const totalPts = bellyPts.length + leftPts.length + rightPts.length;

      // Per-point spring-damper calibrated to airframe mass so even 1 leaning point supports the
      // aircraft cleanly via real force & torque without needing any pos.y teleportation.
      const kBelly = (mass * G * 12.0) / Math.max(1, bellyPts.length);
      const cBelly = 2 * 0.82 * Math.sqrt(kBelly * (mass / Math.max(1, bellyPts.length)));
      const kWing = mass * G * 3.8;
      const cWing = 2 * 0.85 * Math.sqrt(kWing * (mass * 0.25));
      const wet = fdm.surfaceWetness || 0;
      const muLongBase = (0.44 + 0.14 * (1 - this.parts.belly.hp)) * (1 - 0.32 * wet);
      const muLatBase = muLongBase * 0.65;

      _f.set(0, 0, 0);
      _t.set(0, 0, 0);
      _fh.set(_fwd.x, 0, _fwd.z);
      if (_fh.lengthSq() < 1e-6) _fh.set(1, 0, 0);
      _fh.normalize();
      _rh.crossVectors(_fh, THREE.Object3D.DEFAULT_UP);

      let sIdx = 0;
      const applyPoint = (bp, k, c, muScale, wingSide) => {
        _r.set(bp[0], bp[1], bp[2]).applyQuaternion(q);
        const px = fdm.pos.x + _r.x, py = fdm.pos.y + _r.y, pz = fdm.pos.z + _r.z;
        const gy = groundAt(px, pz);
        const pen = gy - py;
        if (pen <= 0) return;

        airframeGrounded = true;
        if (pen > maxPen) maxPen = pen;
        _vp.crossVectors(_wWorld, _r).add(fdm.vel);

        // Progressive bump-stop stiffness past 0.18 m prevents underground sink via force, not teleport.
        const extraPen = Math.max(0, pen - 0.18);
        const Fn = clamp(k * (Math.min(pen, 0.85) + extraPen * 2.5) - c * _vp.y, 0, mass * G * 3.2);
        if (Fn <= 0) return;

        const vLong = _vp.dot(_fh);
        const vLat = _vp.dot(_rh);
        const vt = Math.hypot(vLong, vLat);
        if (vt > maxSlide) maxSlide = vt;

        // Inboard nacelle skids (bp[3] === true) support level belly slides without shearing outer wings off unless heavily banked.
        const isNacelleSkid = !!bp[3];
        const bankAbs = Math.abs(Math.atan2(-_right.y, _up.y));
        if (!isNacelleSkid || bankAbs > 0.32) {
          if (wingSide < 0 && !this.parts.leftWing.detached && vt > leftWingDragSpeed) leftWingDragSpeed = vt;
          if (wingSide > 0 && !this.parts.rightWing.detached && vt > rightWingDragSpeed) rightWingDragSpeed = vt;
        }

        const muLong = muLongBase * muScale;
        const muLat = muLatBase * muScale;
        const fLong = -muLong * Fn * Math.tanh(vLong * 0.55);
        const fLat = -muLat * Fn * Math.tanh(vLat * 0.45);

        const fx = _fh.x * fLong + _rh.x * fLat;
        const fz = _fh.z * fLong + _rh.z * fLat;
        _f.x += fx; _f.y += Fn; _f.z += fz;

        // True 3D cross product r × F (gives natural roll support, pitch balance, and yaw pull toward scraping wing!)
        _t.x += _r.y * fz - _r.z * Fn;
        _t.y += _r.z * fx - _r.x * fz;
        _t.z += _r.x * Fn - _r.y * fx;

        if (vt > 4.5 && sIdx < this._scrapePool.length) {
          const sp = this._scrapePool[sIdx++];
          sp.x = px; sp.y = gy + 0.06; sp.z = pz;
          sp.vx = _vp.x; sp.vy = _vp.y; sp.vz = _vp.z;
          sp.intensity = clamp((vt - 3.5) / 50, 0.12, 1.0);
        }
      };

      for (let i = 0; i < bellyPts.length; i++) applyPoint(bellyPts[i], kBelly, cBelly, 1.0, 0);
      for (let i = 0; i < leftPts.length; i++) applyPoint(leftPts[i], kWing, cWing, 1.15, -1);
      for (let i = 0; i < rightPts.length; i++) applyPoint(rightPts[i], kWing, cWing, 1.15, 1);
      this.scrapeCount = sIdx;

      if (airframeGrounded) {
        fdm.onGround = true;
        if (this.allGearLost(fdm) || maxSlide > 4) this.hadBellySlide = true;

        fdm.vel.addScaledVector(_f, dt / mass);
        const Ix = Math.max(1000, mass * spec.halfSpan * spec.halfSpan * 0.16);
        const Iy = Math.max(1200, mass * (spec.halfSpan * spec.halfSpan + spec.length * spec.length) * 0.10);
        const Iz = Math.max(1000, mass * spec.length * spec.length * 0.12);
        _t.applyQuaternion(_qi);
        fdm.w.x += (_t.x / Ix) * dt;
        fdm.w.y += (_t.y / Iy) * dt;
        fdm.w.z += (_t.z / Iz) * dt;
        // Mild contact angular damping so resting on wingtip/belly settles without oscillating.
        fdm.w.x *= Math.exp(-3.2 * dt);
        fdm.w.y *= Math.exp(-1.2 * dt);
        fdm.w.z *= Math.exp(-3.2 * dt);

        // Single gentle anti-burial safety clamp only if extreme penetration occurs (> 0.55 m).
        if (maxPen > 0.55) {
          fdm.pos.y += Math.min(0.04, (maxPen - 0.45) * 0.25);
          if (fdm.vel.y < 0) fdm.vel.y *= 0.7;
        }

        // Continuous wingtip/nacelle scrape wear while dragging at speed -> reaches 0% and shears cleanly (never stuck at 24%!)
        if (leftWingDragSpeed > 10 && !this.parts.leftWing.detached) {
          const wear = dt * clamp((leftWingDragSpeed - 8) / 34, 0.06, 1.35) * 0.48;
          this.parts.leftWing.hp = Math.max(0, this.parts.leftWing.hp - wear);
          this.parts.leftWing.smoke = Math.max(this.parts.leftWing.smoke, 0.45);
          if (this.parts.leftWing.hp <= 0.02) {
            this.detachWing(-1, fdm, { reason: 'Left wing sheared dragging on runway', fire: 0.88, rollJolt: 0.25, yawJolt: 0.25 });
          }
        }
        if (rightWingDragSpeed > 10 && !this.parts.rightWing.detached) {
          const wear = dt * clamp((rightWingDragSpeed - 8) / 34, 0.06, 1.35) * 0.48;
          this.parts.rightWing.hp = Math.max(0, this.parts.rightWing.hp - wear);
          this.parts.rightWing.smoke = Math.max(this.parts.rightWing.smoke, 0.45);
          if (this.parts.rightWing.hp <= 0.02) {
            this.detachWing(1, fdm, { reason: 'Right wing sheared dragging on runway', fire: 0.88, rollJolt: 0.25, yawJolt: 0.25 });
          }
        }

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

    this.bellySlide = airframeGrounded ? clamp(maxSlide / 60, 0, 1) : Math.max(0, this.bellySlide - dt * 3.5);

    if (this.hadBellySlide && !this.bellySurvived && airframeGrounded && fdm.vel.length() < 1.3 && _up.y > 0.65) {
      this.bellySurvived = true;
      if (fdm.engines) {
        for (const e of fdm.engines) { e.dry = 0; e.ab = 0; }
      }
      this.events.push({
        kind: 'belly-survived',
        title: this.allGearLost(fdm) ? 'BELLY LANDING SURVIVED' : 'EMERGENCY ROLLOUT SURVIVED',
        detail: `Airframe came to a stop (${Math.round(this.structuralIntegrity() * 100)}% intact). Press R to fly again.`,
        severity: 0.3,
        worldPos: fdm.pos.clone(),
      });
    }

    // ----- 3. One-Wing & Zero-Wing Asymmetric Damage Aerodynamics -----
    const V = fdm.vel.length();
    if (V > 10) {
      const rho = fdm.out?.rho || 1.225;
      const qbar = Math.min(95000, fdm.out?.qbar || 0.5 * rho * V * V);
      const qS = qbar * spec.wingArea;
      const Ix = Math.max(1200, mass * spec.halfSpan * spec.halfSpan * 0.14);
      const Iy = Math.max(2000, mass * (spec.halfSpan * spec.halfSpan + spec.length * spec.length) * 0.09);
      const Iz = Math.max(1800, mass * spec.length * spec.length * 0.11);

      _velBody.copy(fdm.vel).applyQuaternion(_qi);
      const alpha = Math.atan2(-_velBody.y, Math.max(5, _velBody.x));
      const clActual = Number.isFinite(fdm.out?.CL) ? clamp(fdm.out.CL, -0.8, 1.8) : clamp(0.18 + 3.4 * alpha, -0.5, 1.35);
      _fb.set(0, 0, 0);
      _mb.set(0, 0, 0);

      const leftGone = this.parts.leftWing.detached;
      const rightGone = this.parts.rightWing.detached;
      const leftDmg = leftGone ? 1 : (1 - this.parts.leftWing.hp);
      const rightDmg = rightGone ? 1 : (1 - this.parts.rightWing.hp);

      if (leftGone !== rightGone) {
        const missingSide = leftGone ? -1 : 1;
        const wingLiftLost = qS * clActual * 0.48;

        _fb.y -= wingLiftLost;
        const stubDrag = qS * (0.045 + 0.032 * clActual * clActual);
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
        // Both wings gone: cancel ~92% of wing lift so the fuselage cannot fly or glide, add high stub drag & tumble!
        _fb.y -= qS * clActual * 0.92;
        _fb.x -= qS * 0.14;
        // Cancel phantom aileron roll authority when both wings are missing.
        if (fdm.ctrl?.da) _mb.x -= fdm.ctrl.da * Ix * spec.rollStrength * 1.6 * clamp(qbar / 8000, 0.2, 2.0);
        // Overcome residual FDM wing roll damping on light airframes (e.g. SF50) so a wingless fuselage genuinely tumbles.
        const tSec = this._simT;
        const tumbleScale = clamp(qbar / 2800, 1.0, 2.8);
        const spinDir = fdm.w.x < -0.05 ? -1 : 1;
        _mb.x += Ix * tumbleScale * (spinDir * 2.8 + 2.4 * Math.sin(tSec * 3.8) + clamp(fdm.w.x, -3, 3) * 1.4);
        _mb.y += Iy * tumbleScale * (1.1 * Math.sin(tSec * 2.9) + 0.65 * spinDir);
        _mb.z -= Iz * tumbleScale * (1.65 + 0.75 * Math.sin(tSec * 3.4));
        this.buffet = Math.max(this.buffet, 0.95);
      } else if (leftDmg > 0.02 || rightDmg > 0.02) {
        const asym = rightDmg - leftDmg;
        _fb.x -= qS * (leftDmg + rightDmg) * 0.018;
        _fb.y -= qS * clActual * (leftDmg + rightDmg) * 0.18;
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

  _matchMeshForPart(o, visual, partName, legIndex, box, center, size) {
    const isWing = partName === 'leftWing' || partName === 'rightWing';
    const isGear = partName === 'noseGear' || partName === 'leftGear' || partName === 'rightGear';
    const wingSign = partName === 'leftWing' ? -1 : 1;

    // Collect ancestor names up to visual.model
    let hasWingWord = false, hasGearWord = false, hasGearAncestor = false, hasExcludedGear = false, hasExcludedWing = false;
    let hasFinWord = false, hasGlassWord = false;
    let tokL = false, tokR = false, tokN = false;
    for (let p = o; p && p !== visual.model; p = p.parent) {
      const n = p.name || '';
      if (WING_WORD.test(n)) hasWingWord = true;
      if (WING_PROP_WORD.test(n) && (this.spec.nEngines > 1 || Math.abs(center.z) > this.spec.wingRootZ * 1.1)) hasWingWord = true;
      if (GEAR_WORD.test(n)) hasGearWord = true;
      if (GEAR_ANCESTOR_WORD.test(n)) hasGearAncestor = true;
      if (EXCLUDE_GEAR.test(n)) hasExcludedGear = true;
      if (EXCLUDE_WING.test(n)) hasExcludedWing = true;
      if (WING_FIN_WORD.test(n)) hasFinWord = true;
      if (WING_GLASS_WORD.test(n)) hasGlassWord = true;
      if (LEFT_SIDE_TOKEN.test(n)) tokL = true;
      if (RIGHT_SIDE_TOKEN.test(n)) tokR = true;
      if (NOSE_SIDE_TOKEN.test(n)) tokN = true;
    }

    if (isGear) {
      // Allow hydraulic lines/lights mounted directly under a named gear strut ancestor to detach with the leg.
      if ((!hasGearWord && !hasGearAncestor) || (hasExcludedGear && !hasGearAncestor)) return 'none';
      // Spatial side check in root space (+X nose, +Y up, +Z right wing) prevents cross-side matching!
      if (partName === 'noseGear') {
        if (Math.abs(center.z) > 1.05) return 'none';
        if (tokN || center.x > this.spec.length * 0.08) return 'match';
        return 'none';
      }
      const wantSign = partName === 'leftGear' ? -1 : 1;
      if (tokN && !tokL && !tokR) return 'none';
      // Require spatial confirmation on the requested side (or name token if bounding box is near center).
      if (wantSign < 0 && center.z > 0.15) return 'none';
      if (wantSign > 0 && center.z < -0.15) return 'none';
      // For Il-76 5-gear bogies, also allow matching individual L1/L2 or R1/R2 by node name when present.
      if (this.spec.nGear === 5 && legIndex !== undefined) {
        const wantNum = (legIndex === 1 || legIndex === 3) ? '1' : '2';
        const otherNum = wantNum === '1' ? '2' : '1';
        const fullNames = [];
        for (let p = o; p && p !== visual.model; p = p.parent) fullNames.push(p.name || '');
        const joined = fullNames.join(' ');
        if (new RegExp(`[_\\s][LR]${otherNum}\\b`, 'i').test(joined) && !new RegExp(`[_\\s][LR]${wantNum}\\b`, 'i').test(joined)) {
          return 'none';
        }
      }
      if ((wantSign < 0 && (center.z < -0.25 || (tokL && !tokR))) ||
          (wantSign > 0 && (center.z > 0.25 || (tokR && !tokL)))) {
        return 'match';
      }
      return 'none';
    }

    if (isWing) {
      // Strictly reject meshes lying on the opposite side of the aircraft.
      if (wingSign < 0 && box.min.z > -this.spec.wingRootZ * 0.55) return 'none';
      if (wingSign > 0 && box.max.z < this.spec.wingRootZ * 0.55) return 'none';
      // Allow wing-mounted canted vertical fins (e.g. SR-71 L_Stab/R_Stab on the
      // engine nacelles) to detach with the wing so they never float in empty air.
      const allowOutboardFin = !!(this.spec.wingMountedFins && hasFinWord && Math.abs(center.z) > this.spec.wingRootZ * 0.95);
      // Cabin/canopy glass near the fuselage stays intact, while outboard wingtip
      // nav/landing light lenses (e.g. F-27, DA40) detach cleanly with the wing.
      const blockedGlass = hasGlassWord && Math.abs(center.z) < this.spec.wingRootZ * 1.15;
      // Never hide or slice intact fuselage landing gear, doors, or fuselage empennage as wing meshes.
      if (blockedGlass && !hasWingWord) return 'none';
      if ((hasGearWord || hasGearAncestor || hasExcludedWing) && !hasWingWord && !allowOutboardFin) return 'none';
      const xr = this.spec.wingXRange;
      const inWingX = !xr || (box.max.x >= xr[0] && box.min.x <= xr[1]);

      // Any mesh that sits strictly outboard of the wing root inside wingXRange
      // (e.g. SR-71 L_Burners038..049 under Main_Body_details, L_Eng_Detail012/013,
      // L_Stab, F-27 nacelle gear/wingtip lights, DA40 wingtip lights) would float
      // in mid-air if left behind — detach it whole before BODY_WORD checks.
      const strictlyOnSide = wingSign < 0
        ? (box.max.z < -this.spec.wingRootZ * 0.85)
        : (box.min.z > this.spec.wingRootZ * 0.85);
      if (strictlyOnSide && inWingX) return 'match';

      // Merged wing+fuselage, nacelle-detail, or spanning wing/fairing mesh crossing
      // past wingRootZ (e.g. SR-71 Main_Body001/Main_Body_details/batches, SF50 wing
      // fairings, C172 merged_vc_*) -> slice cleanly along ±wingRootZ!
      const spansSide = wingSign < 0
        ? (box.min.z < -this.spec.wingRootZ - 0.12 && box.max.z > -this.spec.wingRootZ * 0.85)
        : (box.max.z > this.spec.wingRootZ + 0.12 && box.min.z < this.spec.wingRootZ * 0.85);
      if (spansSide && inWingX) return 'slice';

      // Never hide a whole fuselage/body mesh as a wing; it must slice above instead.
      let hasBodyWord = false;
      for (let p = o; p && p !== visual.model; p = p.parent) if (BODY_WORD.test(p.name || '')) { hasBodyWord = true; break; }
      if (hasBodyWord && !hasWingWord) return 'none';

      // Named wing/control mesh on the right side (not spanning centerline into the opposite wing)
      const sideTokenOk = wingSign < 0 ? (tokL && !tokR) : (tokR && !tokL);
      if (hasWingWord && sideTokenOk && inWingX && Math.abs(center.z) > this.spec.wingRootZ * 0.4 &&
          (wingSign < 0 ? center.z < 0 && box.max.z < 0.35 : center.z > 0 && box.min.z > -0.35)) {
        return 'match';
      }
    }

    return 'none';
  }

  _applyDetachVisual(visual, item, fdm, wreck, spawnDebris = true) {
    if (!visual?.model || !visual?.root) return;
    visual.root.updateMatrixWorld(true);
    _invRoot.copy(visual.root.matrixWorld).invert();

    const partName = item.part;
    const isWing = partName === 'leftWing' || partName === 'rightWing';
    const wingSign = partName === 'leftWing' ? -1 : 1;
    const matched = [];
    const mergedCandidates = [];

    visual.model.traverse((o) => {
      if (!o.isMesh || !o.visible || o.userData?.shadowProxy || isCockpitObject(o)) return;
      const g = o.geometry;
      if (!g || !g.attributes?.position) return;

      if (!g.boundingBox) g.computeBoundingBox();
      _meshToRoot.multiplyMatrices(_invRoot, o.matrixWorld);
      _box.copy(g.boundingBox).applyMatrix4(_meshToRoot);
      _box.getCenter(_center);
      _box.getSize(_size);

      const res = this._matchMeshForPart(o, visual, partName, item.legIndex, _box, _center, _size);
      if (res === 'match') matched.push(o);
      else if (res === 'slice') mergedCandidates.push({ mesh: o, box: _box.clone(), rel: _meshToRoot.clone() });
    });

    const pieceParts = [];
    for (const m of matched) {
      if (!this._hiddenMeshes.some((h) => h.mesh === m)) {
        this._hiddenMeshes.push({ mesh: m, prevVisible: m.visible });
      }
      m.visible = false;
      // Hide any glow sprites directly attached to the detached mesh so detached lights leave no ghost halos.
      for (const ch of m.children || []) {
        if (ch.isSprite && ch.visible) {
          if (!this._hiddenMeshes.some((h) => h.mesh === ch)) this._hiddenMeshes.push({ mesh: ch, prevVisible: ch.visible });
          ch.visible = false;
        }
      }
      _meshToRoot.multiplyMatrices(_invRoot, m.matrixWorld);
      pieceParts.push({ geometry: m.geometry, material: m.material, matrix: _meshToRoot.clone() });
    }

    if (isWing && mergedCandidates.length) {
      const cutZ = wingSign * this.spec.wingRootZ;
      const xr = this.spec.wingXRange || null;
      for (const cand of mergedCandidates) {
        const sliced = this._sliceMeshAlongRootZ(cand.mesh, cand.rel, cutZ, wingSign, xr);
        if (sliced) {
          // Support double-slicing (detaching left wing THEN right wing on the same merged mesh)
          // while preserving the untouched origGeo for restoreVisuals()!
          const existing = this._slicedMeshes.find((s) => s.mesh === cand.mesh);
          if (existing) {
            if (existing.keptGeo && existing.keptGeo !== existing.origGeo) existing.keptGeo.dispose();
            existing.keptGeo = sliced.kept;
          } else {
            this._slicedMeshes.push({ mesh: cand.mesh, origGeo: cand.mesh.geometry, keptGeo: sliced.kept });
          }
          cand.mesh.geometry = sliced.kept;
          if (sliced.detached) {
            pieceParts.push({ geometry: sliced.detached, material: cand.mesh.material, matrix: cand.rel.clone(), disposeGeo: true });
          }
        }
      }
    }

    if (matched.length || (isWing && mergedCandidates.length)) {
      this.visualVersion++;
      visual.sil?.invalidate?.();
    }

    if (spawnDebris && wreck && fdm) {
      const sepVel = fdm.vel.clone();
      const eject = _emitDir.set(-0.35, 0.25, isWing ? wingSign * 1.15 : (partName === 'leftGear' ? -0.6 : partName === 'rightGear' ? 0.6 : 0))
        .applyQuaternion(fdm.quat)
        .multiplyScalar(isWing ? 14 : 7);
      sepVel.add(eject);
      const angVel = new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 5, (isWing ? wingSign : 1) * (3 + Math.random() * 4));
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

  _sliceMeshAlongRootZ(mesh, meshToRoot, cutZ, wingSign, wingXRange = null) {
    const g = mesh.geometry;
    if (!g) return null;
    const pos = g.attributes.position;
    if (!pos || pos.count < 3) return null;
    const idx = g.index ? g.index.array : null;
    const triCount = idx ? (idx.length / 3) | 0 : (pos.count / 3) | 0;
    if (triCount < 2) return null;
    const e = meshToRoot.elements;
    const isMultiMat = Array.isArray(mesh.material) && g.groups && g.groups.length > 0;
    const groups = isMultiMat ? g.groups : [{ start: 0, count: triCount * 3, materialIndex: 0 }];
    const keptIdx = [], detIdx = [];
    const keptGroups = [], detGroups = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const grp = groups[gi];
      const start = Math.max(0, grp.start | 0);
      const end = Math.min(triCount * 3, start + (grp.count | 0));
      const kStart = keptIdx.length, dStart = detIdx.length;
      for (let k = start; k + 2 < end; k += 3) {
        const a = idx ? idx[k] : k;
        const b = idx ? idx[k + 1] : k + 1;
        const c = idx ? idx[k + 2] : k + 2;
        const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
        const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
        const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
        const rx = e[0] * cx + e[4] * cy + e[8] * cz + e[12];
        const rz = e[2] * cx + e[6] * cy + e[10] * cz + e[14];
        const inX = !wingXRange || (rx >= wingXRange[0] && rx <= wingXRange[1]);
        if (inX && (rz - cutZ) * wingSign > 0) detIdx.push(a, b, c);
        else keptIdx.push(a, b, c);
      }
      if (isMultiMat) {
        if (keptIdx.length > kStart) keptGroups.push({ start: kStart, count: keptIdx.length - kStart, materialIndex: grp.materialIndex });
        if (detIdx.length > dStart) detGroups.push({ start: dStart, count: detIdx.length - dStart, materialIndex: grp.materialIndex });
      }
    }
    if (!keptIdx.length || !detIdx.length) return null;
    const build = (tris, outGroups) => {
      const ng = new THREE.BufferGeometry();
      for (const [k, attr] of Object.entries(g.attributes)) ng.setAttribute(k, attr);
      ng.setIndex(new THREE.BufferAttribute(pos.count > 65535 ? new Uint32Array(tris) : new Uint16Array(tris), 1));
      if (isMultiMat) for (const og of outGroups) ng.addGroup(og.start, og.count, og.materialIndex);
      const bb = new THREE.Box3();
      const v = new THREE.Vector3();
      for (let i = 0; i < tris.length; i++) {
        v.fromBufferAttribute(pos, tris[i]);
        bb.expandByPoint(v);
      }
      ng.boundingBox = bb;
      ng.boundingSphere = bb.getBoundingSphere(new THREE.Sphere());
      return ng;
    };
    return { kept: build(keptIdx, keptGroups), detached: build(detIdx, detGroups) };
  }

  updateVisuals(visual, fdm, wreck, dt, camWorld, wind, env, audio, state, toast) {
    if (!fdm || fdm.crashed) return;

    // Re-apply prior detachments if an aircraft visual swaps in high-detail exterior meshes (e.g. SR-71 setDetail('high')).
    if (visual?._detailChanged) {
      visual._detailChanged = false;
      for (const prev of this._detachedParts) this._applyDetachVisual(visual, prev, fdm, null, false);
    }

    while (this.pendingDetach.length) {
      const item = this.pendingDetach.shift();
      this._detachedParts.push(item);
      this._applyDetachVisual(visual, item, fdm, wreck);
    }

    // Keep detached/broken meshes hidden even if an aircraft visual's update() toggles gear visibility.
    for (let i = 0; i < this._hiddenMeshes.length; i++) {
      const m = this._hiddenMeshes[i].mesh;
      if (m && m.visible) m.visible = false;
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
        if (ev.kind === 'wing-lost' || ev.kind === 'both-wings-lost') { audio.play('explosion', 0.95); audio.play('crash', 0.85); }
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

      if (this.scrapeCount > 0 && wreck.emitLiveSparks) {
        this._sparkAccum += dt;
        if (this._sparkAccum >= 1 / 60) {
          this._sparkAccum = 0;
          for (let i = 0; i < this.scrapeCount; i++) {
            const sp = this._scrapePool[i];
            wreck.emitLiveSparks(sp.x, sp.y, sp.z, sp.vx, sp.vy, sp.vz, sp.intensity, scale);
          }
        }
        this._skidAccum += dt;
        if (this._skidAccum >= 0.08 && wreck.markGround) {
          this._skidAccum = 0;
          const sp = this._scrapePool[0];
          wreck.markGround(sp.x, sp.y - 0.03, sp.z, 0.9 + scale * 0.6, 0.65);
        }
        const now = performance.now();
        if (audio && this.bellySlide > 0.12 && now - this._scrapeAudioAt > 420) {
          this._scrapeAudioAt = now;
          audio.play('scrape', clamp(this.bellySlide * 0.85, 0.18, 0.88));
        }
      }
    }
  }

  hudBadges() {
    const out = [];
    const p = this.parts;
    if (p.leftWing.detached && p.rightWing.detached) {
      out.push({ label: 'BOTH WINGS LOST', level: 'crit' });
    } else {
      if (p.leftWing.detached) out.push({ label: 'L WING LOST', level: 'crit' });
      else if (p.leftWing.hp < 0.95) out.push({ label: `L WING ${Math.round(p.leftWing.hp * 100)}%`, level: 'warn' });
      if (p.rightWing.detached) out.push({ label: 'R WING LOST', level: 'crit' });
      else if (p.rightWing.hp < 0.95) out.push({ label: `R WING ${Math.round(p.rightWing.hp * 100)}%`, level: 'warn' });
    }

    const brokenGear = this.gear.filter((g) => g.broken);
    if (brokenGear.length === this.gear.length) out.push({ label: 'NO GEAR', level: 'crit' });
    else if (brokenGear.length > 0) {
      const names = [...new Set(brokenGear.map((g) => g.label))].join('/');
      out.push({ label: `GEAR ${names} LOST`, level: 'warn' });
    }

    for (const e of this.engines) {
      if (e.fire > 0.1) out.push({ label: `ENG ${e.index + 1} FIRE`, level: 'crit' });
      else if (e.failed) out.push({ label: `ENG ${e.index + 1} FAIL`, level: 'warn' });
    }
    if (this.bellySurvived) out.push({ label: this.allGearLost() ? 'BELLY LANDED' : 'STOPPED', level: 'ok' });
    else if (this.bellySlide > 0.08) out.push({ label: 'BELLY SLIDE', level: 'crit' });
    else if (p.belly.hp < 0.85) out.push({ label: `HULL ${Math.round(p.belly.hp * 100)}%`, level: 'warn' });
    if (p.tail.hp < 0.92) out.push({ label: `TAIL ${Math.round(p.tail.hp * 100)}%`, level: 'warn' });
    if (this.hydraulics < 0.75) out.push({ label: `HYD ${Math.round(this.hydraulics * 100)}%`, level: 'warn' });
    return out;
  }
}

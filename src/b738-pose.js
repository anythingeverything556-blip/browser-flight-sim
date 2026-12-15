import { B738SurfaceMotion, B738_WING_FLEX } from './b738-surface-motion.js';

// Provisional bridge from Earthwing state to the supplied 3.0.112 exterior
// tracks. Clip direction and travel are approximations until visually checked
// against the source simulation; PMDG's custom L: variables are not emulated.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
const signed = v => (clamp(finite(v), -1, 1) + 1) / 2;
const LESLATS = ['ngx_left_outbd_leslats', 'ngx_right_outbd_leslats'];
export const B738_SEALS = ['ngx_left_krueger_seal_door', 'ngx_right_krueger_seal_door'];
const LEFLAPS = ['ngx_left_inbd_leslats', 'ngx_right_inbd_leslats'];
const FLAPS = ['ngx_left_outbd_trail_flaps', 'ngx_right_outbd_trail_flaps', 'ngx_left_inbd_trail_flaps', 'ngx_right_inbd_trail_flaps'];
const GEAR = ['c_gear', 'l_gear', 'r_gear'];
// Approximate travel measured on the prepared nose and main-gear motions.
// Their first half is a hold; the second half compresses the shock strut.
const OLEO_TRAVEL_M = [0.47, 0.40, 0.40];
// The source uses separate deployment clips for the complete gear assemblies.
const GEAR_EXTENSION = ['7X7X_leftMLG_ext', '7X7X_rightMLG_ext', '7X7X_noseMLG_ext'];
const ENGINE_FANS = ['7X7X_engine1_still', '7X7X_engine2_still'];
const WHEELS = ['c_tire_still_key', 'l_tire_still_key', 'r_tire_still_key'];
export const B738_PASSENGER_DOORS = ['ngx_fwd_left_cabin_door', 'ngx_aft_left_cabin_door', 'ngx_fwd_right_cabin_door', 'ngx_aft_right_cabin_door'];
export const B738_CARGO_DOORS = ['ngx_fwd_cargo_door', 'ngx_aft_cargo_door'];
export const B738_REVERSERS = ['ngx_left_reverser', 'ngx_right_reverser'];
export const B738_SERVICED_CLIPS = [...B738_PASSENGER_DOORS, ...B738_CARGO_DOORS, ...B738_REVERSERS];
const SPOILERS = [...Array.from({length: 6}, (_, i) => `ngx_left_spoiler_${i + 1}`), ...Array.from({length: 6}, (_, i) => `ngx_right_spoiler_${i + 7}`)];
export const B738_POSE_CLIPS = [...GEAR, ...GEAR_EXTENSION, ...ENGINE_FANS, ...WHEELS, ...FLAPS, ...LESLATS, ...LEFLAPS, ...B738_SEALS, ...SPOILERS, ...B738_WING_FLEX, ...B738_SERVICED_CLIPS, 'l_aileron_percent_key', 'r_aileron_percent_key', 'rudder_percent_key', 'elevator_percent_key'];

export class B738PoseDriver {
  constructor(controller) {
    if (!controller || typeof controller.setClipFraction !== 'function' || typeof controller.evaluate !== 'function' || !(controller.clips instanceof Map)) throw new TypeError('Expected a B738AnimationController.');
    for (const name of B738_POSE_CLIPS) if (!controller.clips.has(name)) throw new Error(`737 exterior missing ${name}`);
    this.controller = controller;
    this.surfaces = new B738SurfaceMotion();
    this.fanTurns = [0, 0];
    this.wheelTurns = [0, 0, 0];
    this.doorPositions = { passenger:0, cargo:0 };
  }
  update(fdm, dt = 0) {
    if (!fdm || typeof fdm !== 'object') throw new TypeError('Expected aircraft state.');
    const c = this.controller, surf = fdm.surfN || {};
    const set = (names, fraction) => { for (const name of names) c.setClipFraction(name, fraction); };
    const gear = clamp(finite(fdm.gearPos, 1), 0, 1);
    // Retraction and oleo compression are different animations. Driving the
    // compression clips from the lever forces fully compressed gear at rest
    // and while airborne with the gear down, making the airplane float.
    for (let i = 0; i < GEAR.length; i++) {
      const compression = gear >= 0.98 ? clamp(finite(fdm.compress?.[i]) / OLEO_TRAVEL_M[i], 0, 1) : 0;
      c.setClipFraction(GEAR[i], compression > 0 ? 0.5 + 0.5 * compression : 0);
    }
    // In these source tracks frame 0 is deployed and frame 1 is retracted.
    set(GEAR_EXTENSION, 1 - gear);
    // Display approximation: source fan and wheel rotations, paced by simulated
    // engine N1 and wheel angular velocity, rather than MSFS behavior variables.
    const step = clamp(finite(dt), 0, 0.1);
    for (let i = 0; i < ENGINE_FANS.length; i++) {
      const n1 = clamp(finite(fdm.engines?.[i]?.n1), 0, 110);
      this.fanTurns[i] = (this.fanTurns[i] + step * n1 / 100 * 12) % 1;
      c.setClipFraction(ENGINE_FANS[i], this.fanTurns[i]);
    }
    for (let i = 0; i < WHEELS.length; i++) {
      const angularSpeed = finite(fdm.wheel?.[i]);
      this.wheelTurns[i] = ((this.wheelTurns[i] + step * angularSpeed / (2 * Math.PI)) % 1 + 1) % 1;
      c.setClipFraction(WHEELS[i], this.wheelTurns[i]);
    }
    set(FLAPS, clamp(finite(fdm.flaps) / 40, 0, 1));
    const slats = finite(fdm.slats);
    set(LESLATS, clamp(slats / 25, 0, 1));
    // Krueger panels finish their travel at the intermediate slat setting;
    // they must not stop partly in the wing while Flaps 1–5 are selected.
    set(LEFLAPS, clamp(slats / 14, 0, 1));
    set(B738_SEALS, clamp(slats / 14, 0, 1));
    for (const [group, clips] of [['passenger', B738_PASSENGER_DOORS], ['cargo', B738_CARGO_DOORS]]) {
      const open = fdm.onGround && fdm.b738Doors?.[group];
      const v = this.doorPositions[group];
      this.doorPositions[group] = v + clamp(Number(!!open) - v, -step / 3.33, step / 3.33);
      set(clips, this.doorPositions[group]);
    }
    for (const [i, name] of B738_REVERSERS.entries()) {
      c.setClipFraction(name, clamp(finite(fdm.engines?.[i]?.rev), 0, 1));
    }
    this.surfaces.update(c, fdm, SPOILERS, step);
    c.setClipFraction('elevator_percent_key', signed(surf.el));
    c.evaluate();
  }
}

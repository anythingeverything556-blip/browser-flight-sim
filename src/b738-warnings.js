import { B738 } from './b738-flight.js';

// Earthwing prototype annunciations, not a 737 warning-system emulation. A
// master lamp acknowledges the currently active events, not their conditions.
export class B738Warnings {
  constructor() { this.reset(); }
  reset() {
    this.active = new Map();
    this.acknowledged = new Set();
  }
  acknowledge(level) {
    for (const [id, alert] of this.active) if (alert.level === level) this.acknowledged.add(id);
  }
  get masterWarning() { return this.unacknowledged('warning'); }
  get masterCaution() { return this.unacknowledged('caution'); }
  unacknowledged(level) {
    for (const [id, alert] of this.active) if (alert.level === level && !this.acknowledged.has(id)) return true;
    return false;
  }
  update(fdm, { casKt, agl, damageEngines, running }) {
    if (!running || fdm.crashed) { this.reset(); return this; }
    const next = new Map();
    const add = (id, level, label, condition) => { if (condition) next.set(id, { level, label }); };
    const ground = fdm.onGround;
    const broken = fdm.gearBroken?.some(Boolean);
    const gearLocked = fdm.gearDown && fdm.gearPos >= 1 && !broken;
    const landing = this.active.has('landing-gear');
    add('landing-gear', 'warning', 'GEAR NOT DOWN', !ground && !gearLocked &&
      agl < (landing ? 330 : 300) && casKt < (landing ? 215 : 210) &&
      fdm.vel.y < (landing ? .1 : -.5));
    const mode = this.active.has('takeoff-config');
    add('takeoff-config', 'warning', 'TAKEOFF CONFIG', ground && !fdm.reverserCmd &&
      fdm.throttle >= (mode ? .73 : .82) && (!gearLocked || fdm.parkingBrake ||
        fdm.spoilerCmd || fdm.spoilers > .1 || fdm.flaps < .9 || fdm.flaps > 25.1 || fdm.slats < 13));
    add('gear-damage', 'caution', 'GEAR DAMAGE', broken);
    const out = fdm.out || {};
    const speedWarning = this.active.has('overspeed');
    add('overspeed', 'warning', 'OVERSPEED', casKt > B738.VMO - (speedWarning ? 4 : 0) ||
      out.M > B738.MMO - (speedWarning ? .005 : 0) || out.flapOverspeed || out.gearOverspeed);
    for (const [i, engine] of (fdm.engines || []).entries()) {
      const damage = damageEngines?.[i];
      const fireId = `fire-${i}`;
      const fire = damage?.fire > (this.active.has(fireId) ? .05 : .1);
      add(fireId, 'warning', `ENG ${i + 1} FIRE`, fire);
      add(`engine-${i}`, 'caution', `ENG ${i + 1} FAIL`, !fire && (engine.fail || damage?.failed));
    }
    for (const id of this.acknowledged) if (!next.has(id)) this.acknowledged.delete(id);
    this.active = next;
    return this;
  }
}

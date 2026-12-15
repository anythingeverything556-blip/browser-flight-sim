// The flight director must not replace a pilot-selected speed during FLCH capture.
import assert from 'node:assert/strict';
import { Autopilot, SR71_AP, flightLevelChange } from '../src/autopilot.js';
import { SF50_AP } from '../src/sf50ap.js';
import { IL76_AP } from '../src/il76ap.js';

for (const [name, cfg] of [['SR-71', SR71_AP], ['SF50', SF50_AP], ['Il-76', IL76_AP]]) {
  for (const sign of [-1, 1]) {
    const ap = new Autopilot(cfg);
    Object.assign(ap.modes, { flch: true, alt: false, spd: true, mach: false });
    Object.assign(ap.target, { alt: 3000 + sign * 100, spd: 120, vsLimit: 5 });
    flightLevelChange(ap, { alt: 3000, vs: sign * 2, out: {}, nav: {} }, 80, 40, false);
    assert.equal(ap.modes.alt, true, `${name}: selected altitude was not captured`);
    assert.equal(ap.target.spd, 120, `${name}: selected speed overwritten on capture`);
  }
  {
    const ap = new Autopilot(cfg);
    Object.assign(ap.modes, { flch: true, alt: false, spd: false, mach: false });
    Object.assign(ap.target, { alt: 3100, spd: 120, vsLimit: 5 });
    flightLevelChange(ap, { alt: 3000, vs: 2, out: {}, nav: {} }, 80, 40, false);
    assert.equal(ap.modes.spd, true, `${name}: no-speed-mode handoff must capture current speed`);
    assert.equal(ap.target.spd, 80, `${name}: no-speed-mode handoff should hold current speed`);
  }
  {
    const ap = new Autopilot(cfg);
    Object.assign(ap.modes, { flch: true, alt: false, spd: false, mach: true });
    Object.assign(ap.target, { alt: 3100, mach: 0.6, spd: 120, vsLimit: 5 });
    flightLevelChange(ap, { alt: 3000, vs: 2, out: {}, nav: {} }, 80, 40, false);
    assert.equal(ap.modes.mach, true, `${name}: Mach mode must remain selected`);
    assert.equal(ap.modes.spd, false, `${name}: Mach mode must not turn on SPD`);
    assert.equal(ap.target.mach, 0.6, `${name}: selected Mach overwritten`);
  }
}
console.log('PASS FLCH preserves selected SPD/Mach at selected-altitude capture');

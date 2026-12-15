import assert from 'node:assert/strict';
import { b738GearLamp, makeB738Controls } from '../src/b738-controls.js';
assert.equal(b738GearLamp({ gearPos:0, gearDown:false },0), 'off');
assert.equal(b738GearLamp({ gearPos:0, gearDown:true },0), 'transit');
assert.equal(b738GearLamp({ gearPos:0.99, gearDown:true },0), 'transit');
assert.equal(b738GearLamp({ gearPos:1, gearDown:false },0), 'transit');
const locked = { gearPos:1, gearDown:true, gearBroken:[false,true,false] };
assert.deepEqual([0,1,2].map(leg => b738GearLamp(locked,leg)), ['locked','unsafe','locked']);
const sounds = [], stopped = [], notices = [];
const fdm = {
  flapCmd: 0, flaps: 0, slats: 0, mx: { vlim: 1 }, gearDown: true, onGround: true, spoilerCmd: false, reverserCmd: false,
  setFlaps(n) { this.flapCmd = n; },
  setGear(down) { if (this.onGround && !down) return false; this.gearDown = down; return true; },
  get speedbrakesSelected() { return this.spoilerCmd || this.autoSpeedbrake; },
  setSpoilers(on) { this.spoilerCmd = on; this.autoSpeedbrake = false; },
  setReverser(on) { if (on && !this.onGround) return false; this.reverserCmd = on; return true; },
};
const controls = makeB738Controls({ fdm, casKt: () => 0, toast: (text, warn) => notices.push({text, warn}), sound: { async play(n) { sounds.push(n); }, stop(n) { stopped.push(n); } } });
controls.gear(); assert.equal(fdm.gearDown, true); assert.equal(sounds.length, 0);
fdm.onGround = false; controls.gear(); assert.equal(fdm.gearDown, false); assert.deepEqual(sounds, ['gearLeverUp', 'gearUp']);
controls.gear(); assert.equal(fdm.gearDown, true); assert.deepEqual(sounds.slice(-2), ['gearLeverDown', 'gearDown']);
assert.deepEqual(stopped, ['gearDown','gearLeverDown','gearUp','gearLeverUp']);
controls.reverse(); assert.equal(fdm.reverserCmd, false); assert.equal(sounds.at(-1),'gearDown');
fdm.onGround = true; controls.reverse(); assert.equal(fdm.reverserCmd, true); assert.equal(sounds.at(-1),'reverseEngage');
controls.reverse(); assert.equal(sounds.at(-1),'reverseDisengage');
controls.spoilers(); assert.equal(fdm.spoilerCmd, true); assert.equal(sounds.at(-1),'speedBrakeLever');
controls.spoilers(); assert.equal(fdm.spoilerCmd,false); assert.equal(stopped.at(-1),'speedBrakeLever');
fdm.autoSpeedbrake = true;
controls.spoilers(); assert.equal(fdm.speedbrakesSelected,false,'one press stows the automatically deployed speedbrakes');
stopped.length = sounds.length = 0;
for (let i = 0; i < 20; i++) controls.flapsDown(); assert.equal(fdm.flapCmd, 8);
for (let i = 0; i < 20; i++) controls.flapsUp(); assert.equal(fdm.flapCmd, 0);
assert.deepEqual(sounds.slice(0,2), ['flapLeverDown','flapMovement'], 'a flap selection starts original audio before a frame can run');
assert.equal(sounds.filter(s=>s==='flapLeverDown').length,8,'no repeated lever sounds past the last detent');
assert.equal(sounds.filter(s=>s==='flapLeverUp').length,8,'no repeated lever sounds below the first detent');
assert.deepEqual(stopped, ['flapMovement'], 'returning to the current detent cancels the flap sound');
stopped.length = sounds.length = 0;
controls.doors(); assert.equal(fdm.b738Doors.passenger, true);
controls.cargo(); assert.equal(fdm.b738Doors.cargo, true);
fdm.vel = {x:2,z:0}; controls.frame();
assert.deepEqual(fdm.b738Doors, {passenger:false,cargo:false}, 'doors close on taxi');
controls.doors(); assert.match(notices.at(-1).text, /Stop on the ground at idle/);
fdm.vel.x = 0; fdm.onGround = false;
controls.cargo(); assert.equal(fdm.b738Doors.cargo, false, 'cargo doors cannot open airborne');
fdm.onGround = true;
assert.equal(controls.warnTone({pullUp:true,stall:true}), 2);
assert.equal(controls.warnTone({overspeed:true}), 4);
assert.equal(controls.frame(), 1);
controls.flapsDown(); controls.frame(); controls.frame();
assert.deepEqual(sounds, ['flapLeverDown','flapMovement'], 'additional physics frames do not retrigger the flap motor');
fdm.flaps = 1; fdm.slats = 14; controls.frame(); controls.frame();
assert.deepEqual(stopped, ['flapMovement'], 'reaching the flap detent stops its loop');
controls.flapsUp(); controls.frame();
assert.equal(sounds.at(-1), 'flapMovement', 'retraction restarts sound');
controls.setFlapAudioEnabled(false);
assert.equal(stopped.filter(n => n === 'flapMovement').length, 2, 'pausing stops the motor immediately');
const beforeResume = sounds.length;
controls.setFlapAudioEnabled(true); controls.frame();
assert.equal(sounds.length, beforeResume, 'a static surface does not restart the loop');
fdm.flaps = .8; controls.frame();
assert.equal(sounds.at(-1), 'flapMovement', 'actual resumed motion restarts the motor');
await new Promise(resolve => setTimeout(resolve, 2300));
assert.equal(stopped.filter(n => n === 'flapMovement').length, 3, 'stalled simulation cannot loop forever');
controls.frame();
assert.equal(sounds.length, beforeResume + 1, 'no restart on an unchanged frame');
console.log('PASS experimental 737 gear, flap, spoiler, reverse and audio controls');

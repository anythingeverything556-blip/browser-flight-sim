// Selected-altitude state-machine edge cases against the production AP update.
import assert from 'node:assert/strict';
import { makeRig } from './ap-rig.mjs';
import { attitude } from '../src/autopilot.js';

function fixture() {
  const r=makeRig({altM:3000,kt:250});
  r.fdm.step(1/120,()=>0,r.wind); r.engage({alt:false,vs:true,hdg:true});
  const {ap,fdm}=r;
  const update=(alt,vs)=>ap.update(1/60,{fdm,out:fdm.out,att:attitude(fdm.quat),vs,alt,ias:fdm.out.ias,nav:{}});
  return {ap,update};
}
// Entering V/S at the existing altitude must remain V/S, not unexpectedly cancel.
{
 const {ap,update}=fixture(); Object.assign(ap.target,{alt:3000,vs:3}); update(3000,0);
 assert.equal(ap.modes.vs,true,'no selected altitude ahead');
}
// Capture a nearby selected altitude, even if it was inside the capture zone on selection.
for (const sign of [1,-1]) {
 const {ap,update}=fixture(); Object.assign(ap.target,{alt:3000+sign*5,vs:sign*3}); update(3000,sign*2);
 assert.equal(ap.modes.alt,true,`near selected altitude, sign ${sign}`);
}
// A coarse update that jumps over the target still captures after being armed.
for (const sign of [1,-1]) {
 const {ap,update}=fixture(); Object.assign(ap.target,{alt:3000+sign*100,vs:sign*3});
 update(3000,sign*3); assert.equal(ap.modes.vs,true);
 update(3000+sign*101,sign*3); assert.equal(ap.modes.alt,true,`crossed target, sign ${sign}`);
}
// Rounded current altitude, wrong-direction targets, and mode exit must not latch.
{
 const {ap,update}=fixture(); Object.assign(ap.target,{alt:3000.15,vs:3}); update(3000,0);
 assert.equal(ap.modes.vs,true,'rounded current altitude');
 ap.target.alt=2900; update(3000,3); assert.equal(ap.modes.vs,true,'target behind climb');
 ap.target.alt=3100; update(3000,3); assert.equal(ap.modes.vs,true,'arm ahead');
 Object.assign(ap.modes,{vs:false,alt:false}); update(3101,3);
 Object.assign(ap.modes,{vs:true,alt:false}); ap.target.alt=3000; update(3101,3);
 assert.equal(ap.modes.vs,true,'no stale latch after mode exit');
}
console.log('PASS V/S capture: current altitude, nearby target, crossing and latch resets');

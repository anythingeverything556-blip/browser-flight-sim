// Saturated speed-control warning, including an energy-limited SR-71 case.
// The warning is not an automatic descent or a terrain-clearance system.
import assert from 'node:assert/strict';
import { makeRig } from './ap-rig.mjs';
import { attitude } from '../src/autopilot.js';
{
 const r=makeRig({altM:3000,kt:250});r.fdm.step(1/120,()=>0,r.wind);
 r.engage({alt:true,hdg:true,spd:true});r.ap.target.spd=350/1.943844;
 const s=()=>({fdm:r.fdm,out:r.fdm.out,att:attitude(r.fdm.quat),alt:r.fdm.pos.y,vs:r.fdm.vel.y,ias:r.fdm.out.ias,nav:{}});
 for(let i=0;i<19;i++)r.ap.update(1,s());
 assert.notEqual(r.ap.status.warn,'LOW ENERGY — CHECK SPEED / ALTITUDE','no immediate alarm');
 r.ap.update(1,s());assert.equal(r.ap.status.warn,'LOW ENERGY — CHECK SPEED / ALTITUDE');
 r.ap.target.spd=r.fdm.out.ias;r.ap.update(1,s());assert.equal(r.ap.status.warn,'','clears when target is reachable');
 r.ap.disengage();assert.equal(r.ap.lowEnergyT,0,'disconnect resets timer');
}
{
 const r=makeRig({altM:18000,mach:1.4});r.fdm.realism.unstarts=false;r.fdm.unlimitedFuel=true;r.fdm.step(1/60,()=>0,r.wind);
 r.engage({alt:true,hdg:true,mach:true,spd:false});r.ap.target.mach=1.4;
 let firstWarning=null,firstStall=null;
 for(let i=0;i<1600*60;i++){
  r.step(1/60);
  if(firstWarning===null&&r.ap.status.warn==='LOW ENERGY — CHECK SPEED / ALTITUDE')firstWarning={t:r.t,alt:r.fdm.pos.y};
  if(r.ap.status.prot==='STALL PROTECT'){firstStall=r.t;break;}
 }
 console.log('LOW_ENERGY',JSON.stringify({firstWarning,firstStall}));
 assert.ok(firstWarning&&firstStall&&firstWarning.t<firstStall,'warn before stall in insufficient-thrust fixture');
 assert.ok(firstWarning.alt>17000,'warn before large altitude loss');
}
console.log('PASS low-energy warning is bounded, resettable and precedes stall in tested case');

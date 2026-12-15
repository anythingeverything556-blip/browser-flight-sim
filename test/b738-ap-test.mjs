// Long B738 prototype holds at two cruise conditions, including a bounded wind change.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { B738, B738Model, thrustMax } from '../src/b738-flight.js';
import { B738_AP } from '../src/b738-autopilot.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
const FT=3.28084, KT=1.943844, dt=1/120, ground=()=>0;
for(const [altFt,kias] of [[10000,250],[20000,220]]) {
 const f=new B738Model(),alt=altFt/FT,wind=new THREE.Vector3(); f.setMode('realistic');
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,0);
 f.unlimitedFuel=true; f.setFlaps(0); f.flaps=0; f.slats=0; f.gearDown=false; f.gearPos=0; f.trimLevel(0); f.step(dt,ground,wind);
 const ap=new Autopilot(B738_AP); Object.assign(ap.target,{alt,hdg:90,spd:kias/KT});
 Object.assign(ap.modes,{alt:true,hdg:true,spd:true}); ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 let maxErr=0,min=Infinity,max=0;
 for(let i=0;i<300/dt;i++) {
  const t=i*dt; // vary wind gradually, then let the aircraft settle.
  wind.set(t>240&&t<420 ? 3*Math.sin((t-240)*Math.PI/180)**2 : 0, 0, 0);
  const att=attitude(f.quat),ias=airData(f.out).cas;
  const c=ap.update(dt,{fdm:f,out:f.out,att,vs:f.vel.y,alt:f.pos.y,ias,nav:{}});
  assert.ok(ap.on,ap.status.warn); Object.assign(f.ctrl,{de:c.de,da:c.da,dr:c.dr}); if(ap.modes.spd||c.thrOverride)f.throttle=c.th;
  f.step(dt,ground,wind); assert.equal(f.crashed,null);
  if(t>200) {maxErr=Math.max(maxErr,Math.abs(f.pos.y-alt)*FT); min=Math.min(min,ias*KT); max=Math.max(max,ias*KT);}
 }
 console.log(`B738 prototype FL${Math.round(altFt/100)}: post-disturbance altitude error ${maxErr.toFixed(1)} ft, speed range ${(max-min).toFixed(1)} kt`);
 assert.ok(maxErr<80,'post-disturbance altitude oscillation'); assert.ok(max-min<5,'post-disturbance speed oscillation');
}
console.log('PASS B738 prototype 5-minute cruise stability and wind disturbance');

assert.equal(B738_AP.machLimit, .82);
assert.equal(B738_AP.ceiling / .3048, 41000);
assert.equal(B738_AP.target.mach, .785);
assert.equal(thrustMax(1.225, 0, 0), B738.THRUST0, 'static takeoff thrust stays unchanged');
for (const [altFt, fuel] of [[33000, B738.FUEL_MAX], [35000, 15000], [37000, 10000], [39000, 10000], [41000, 5000]]) {
 const f = new B738Model(), alt = altFt * .3048, wind = new THREE.Vector3(), mach = B738.CRUISE_MACH;
 f.setMode('realistic'); f.fuel = fuel; f.unlimitedFuel = true;
 const tas = mach * isa(alt).a;
 f.reset(new THREE.Vector3(0, alt, 0), 90, tas, false, 0, { gearDown: false, flapNotch: 0 });
 assert.equal(f.fuel, fuel);
 f.step(dt, ground, wind);
 const ap = new Autopilot(B738_AP);
 Object.assign(ap.target, { alt, hdg:90, mach });
 Object.assign(ap.modes, { alt:true, hdg:true, mach:true });
 ap.engage(f);
 let maxM = 0, maxAlt = 0, maxThrottle = 0;
 for (let i=0; i<300/dt; i++) {
  const t = i * dt;
  wind.set(t > 60 && t < 160 ? -5 * Math.sin((t-60)*Math.PI/100)**2 : 0, 0, 0);
  const c = ap.update(dt, { fdm:f, out:f.out, att:attitude(f.quat), vs:f.vel.y, alt:f.pos.y, ias:f.out.cas, nav:{} });
  Object.assign(f.ctrl, { de:c.de, da:c.da, dr:c.dr }); f.throttle = c.th;
  f.step(dt, ground, wind);
  if (t > 200) {
   maxM = Math.max(maxM, Math.abs(f.out.M - mach)); maxAlt = Math.max(maxAlt, Math.abs(f.pos.y-alt)/.3048);
   maxThrottle = Math.max(maxThrottle, f.throttle);
  }
 }
 assert.ok(tas * KT >= 449 && tas * KT <= 460);
 assert.ok(ap.on && !f.crashed && !f.onGround && f.flaps === 0 && !f.gearDown);
 assert.ok(maxM < .003 && maxAlt < 35 && maxThrottle < .98, `FL${altFt/100}, fuel ${fuel}: Mach error ${maxM}, altitude error ${maxAlt} ft, throttle ${maxThrottle}`);
 console.log(`PASS prototype FL${altFt/100}: ${(tas*KT).toFixed(1)} KTAS at M${mach}, ${fuel} kg fuel, <=${maxAlt.toFixed(1)} ft altitude error, peak stabilized throttle ${maxThrottle.toFixed(3)}`);
}

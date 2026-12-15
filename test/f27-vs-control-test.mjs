// F27 sustained V/S with the production flight model. The pilot sets power;
// these synthetic scenarios are neither flight-test data nor a certification.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { F27Model } from '../src/f27.js';
import { F27_AP } from '../src/propap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { apTrimServo } from '../src/sf50ap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';

const FT=3.28084, KT=1.943844, dt=1/60, flat=()=>0;
for (const direction of [1,-1]) for (const gear of [false,true]) {
  const f=new F27Model(), wind=new THREE.Vector3();
  const startAlt=(direction>0?1500:8000)/FT, power=direction>0?1:0.3;
  f.unlimitedFuel=true;
  f.reset(new THREE.Vector3(0,startAlt,0),90,trueAirspeedFromCas(160/KT,isa(startAlt)),false,0,{gearDown:gear,flapNotch:0});
  f.gearDown=gear; f.gearPos=gear?1:0; f.setFlaps(0); f.flaps=0; f.trimLevel(0); f.step(dt,flat,wind);
  const ap=new Autopilot(F27_AP);
  Object.assign(ap.target,{alt:(direction>0?12000:500)/FT,vs:direction*1200/196.85,hdg:90});
  Object.assign(ap.modes,{alt:false,vs:true,hdg:true}); ap.engage({ctrl:f.ctrl,throttle:f.throttle}); f.throttle=power;
  let minRate=Infinity,maxRate=-Infinity;
  for(let i=0;i<180/dt;i++) {
    const output=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),alt:f.pos.y,vs:f.vel.y,ias:airData(f.out).cas,nav:{},rudder:0});
    assert.equal(output.thrOverride,false); assert.equal(output.th,power);
    Object.assign(f.ctrl,{de:output.de,da:output.da,dr:output.dr}); apTrimServo(ap,f,dt,.6); f.step(dt,flat,wind);
    assert.ok(ap.on && !f.crashed);
    if(i>=90/dt){const rate=f.vel.y*196.85;minRate=Math.min(minRate,rate);maxRate=Math.max(maxRate,rate);}
  }
  assert.equal(ap.status.vert,'V/S');
  if(direction>0) assert.ok(minRate>800 && maxRate<1550,`climb gear=${gear}: ${minRate}..${maxRate} fpm`);
  else assert.ok(minRate>-1550 && maxRate< -700,`descent gear=${gear}: ${minRate}..${maxRate} fpm`);
  console.log(`PASS F27 ${direction>0?'climb':'descent'} gear ${gear?'down':'up'}: ${minRate.toFixed(0)}..${maxRate.toFixed(0)} fpm`);
}

// A climb beyond the available manual power must not be silently claimed as
// achievable. Speed protection may reduce the climb or command a descent.
{
  const f=new F27Model(), wind=new THREE.Vector3(), alt=1500/FT;
  f.unlimitedFuel=true; f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(160/KT,isa(alt)),false,0,{gearDown:true,flapNotch:0});
  f.gearDown=true;f.gearPos=1;f.setFlaps(0);f.flaps=0;f.trimLevel(0);f.step(dt,flat,wind);
  const ap=new Autopilot(F27_AP);Object.assign(ap.target,{alt:12000/FT,vs:1200/196.85,hdg:90});
  Object.assign(ap.modes,{alt:false,vs:true,hdg:true});ap.engage({ctrl:f.ctrl,throttle:f.throttle});f.throttle=.65;
  let warned=false;
  for(let i=0;i<180/dt;i++){
    const output=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),alt:f.pos.y,vs:f.vel.y,ias:airData(f.out).cas,nav:{},rudder:0});
    warned ||= /V\/S UNABLE — ADD POWER/.test(ap.status.warn);
    assert.equal(output.thrOverride,false);assert.equal(output.th,.65);
    Object.assign(f.ctrl,{de:output.de,da:output.da,dr:output.dr});apTrimServo(ap,f,dt,.6);f.step(dt,flat,wind);
    assert.ok(ap.on && !f.crashed);
  }
  assert.ok(warned,'warn when sustained selected climb is energy-limited');
  ap.disengage();assert.equal(ap.unableVsT,0,'warning timer resets on disconnect');
  console.log('PASS F27 warns of insufficient manual power without moving throttle');
}

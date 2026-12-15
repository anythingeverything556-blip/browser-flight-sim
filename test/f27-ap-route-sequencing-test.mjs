// F27 actual FDM: follow and sequence a three-fix flight plan with turns.
// Flight plan is a synthetic in-game route, not a published procedure.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { F27Model } from '../src/f27.js';
import { F27_AP } from '../src/propap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { apTrimServo } from '../src/sf50ap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { Navigation } from '../src/nav.js';
import { Geo, destination } from '../src/geo.js';
const FT=3.28084, KT=1.943844, dt=1/60, ground=()=>0;
for (const windZ of [-8,0,8]) {
 const origin={lat:39,lon:-121}, geo=new Geo(origin.lat,origin.lon), nav=new Navigation(), f=new F27Model();
 const a=destination(origin.lat,origin.lon,90,24000), b=destination(a.lat,a.lon,0,24000), c=destination(b.lat,b.lon,90,24000);
 for (const [name,p] of [['EAST',a],['NORTH',b],['FINAL',c]]) nav.add({...p,name});
 nav.activate(0,origin);
 const alt=5000/FT, wind=new THREE.Vector3(0,0,windZ);
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(180/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});
 f.unlimitedFuel=true;f.setFlaps(0);f.gearDown=false;f.gearPos=0;f.trimLevel(0);f.vel.add(wind);f.step(dt,ground,wind);
 const power=f.throttle, ap=new Autopilot(F27_AP);
 Object.assign(ap.target,{alt,hdg:90});Object.assign(ap.modes,{alt:true,hdg:false,nav:true});ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 const visited=new Set(); let maxAltitudeError=0, result;
 for(let i=0;i<1500/dt;i++) {
  result=nav.update(geo.toLatLon(f.pos.x,f.pos.z),f.pos.y,Math.hypot(f.vel.x,f.vel.z),F27_AP.bank());visited.add(nav.active);
  const out=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),alt:f.pos.y,vs:f.vel.y,ias:airData(f.out).cas,nav:result,rudder:0});
  assert.ok(ap.on,`AP disconnected: ${ap.status.warn}`);assert.equal(out.thrOverride,false);
  Object.assign(f.ctrl,{de:out.de,da:out.da,dr:out.dr});apTrimServo(ap,f,dt,.6);f.step(dt,ground,wind);
  assert.equal(f.crashed,null);maxAltitudeError=Math.max(maxAltitudeError,Math.abs(f.pos.y-alt)*FT);
  if(result.routeComplete)break;
 }
 console.log('F27 multi-leg',JSON.stringify({windZ,visited:[...visited],complete:result.routeComplete,xtk:result.xtkNm,altErr:maxAltitudeError,ias:airData(f.out).cas*KT}));
 assert.deepEqual([...visited],[0,1,2],'every route leg must activate in order');
 assert.equal(result.routeComplete,true,'complete the full route');
 assert.ok(Math.abs(result.xtkNm)<1,'arrive near final leg');
 assert.ok(maxAltitudeError<500,'reasonable altitude through route turns');
 assert.equal(f.throttle,power,'manual throttle remains under pilot control');
}
console.log('PASS F27 loaded three-fix route sequencing in calm and steady crosswinds');

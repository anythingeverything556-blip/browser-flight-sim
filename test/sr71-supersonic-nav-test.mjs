// Closed-loop high-altitude navigation in the supplied SR-71 simulator model.
// Fixtures use unlimited fuel, no inlet unstarts, and calm air; not a flight manual.
import assert from 'node:assert/strict';
import { makeRig } from './ap-rig.mjs';
import { attitude } from '../src/autopilot.js';
import { Navigation } from '../src/nav.js';
import { Geo, destination } from '../src/geo.js';
for (const [altM,mach] of [[20000,2],[22000,2.5],[24000,3]]) {
 const r=makeRig({altM,mach}),f=r.fdm,ap=r.ap,nav=new Navigation(),geo=new Geo(39,-121),dt=1/60,origin={lat:39,lon:-121};
 f.realism.unstarts=false;f.unlimitedFuel=true;f.step(dt,()=>0,r.wind);
 const a=destination(39,-121,90,700000),b=destination(a.lat,a.lon,0,700000),c=destination(b.lat,b.lon,90,700000);
 [a,b,c].forEach((p,i)=>nav.add({...p,name:String(i)}));nav.activate(0,origin);
 r.engage({nav:true,hdg:false,alt:true,spd:false,mach:true});ap.target.mach=mach;
 let maxBank=0,maxAltError=0,result,seen=new Set();
 for(let i=0;i<4000/dt;i++){
  const att=attitude(f.quat);result=nav.update(geo.toLatLon(f.pos.x,f.pos.z),f.pos.y,Math.hypot(f.vel.x,f.vel.z),ap.cfg.bank(f.out.M,true));seen.add(nav.active);
  const o=ap.update(dt,{fdm:f,out:f.out,att,alt:f.pos.y,vs:f.vel.y,ias:f.out.ias,nav:result});
  Object.assign(f.ctrl,{de:o.de,da:o.da,dr:o.dr});f.throttle=o.th;f.step(dt,()=>0,r.wind);
  maxBank=Math.max(maxBank,Math.abs(att.bank)*180/Math.PI);maxAltError=Math.max(maxAltError,Math.abs(f.pos.y-altM)*3.28084);
  if(!ap.on||f.crashed||result.routeComplete)break;
 }
 console.log('SUPERSONIC_NAV',JSON.stringify({altM,mach,seen:[...seen],complete:result?.routeComplete,xtk:result?.xtkNm,maxBank,maxAltError,finalMach:f.out.M,crashed:f.crashed,on:ap.on}));
 assert.deepEqual([...seen],[0,1,2]);assert.equal(result?.routeComplete,true);assert.equal(f.crashed,null);assert.equal(ap.on,true);
 assert.ok(maxBank<40,'keep within bank envelope');
 assert.ok(maxAltError<1000,'high-altitude navigation should hold altitude in the tested envelope');
 assert.ok(Math.abs(result.xtkNm)<.5,'finish near the selected route');
}
console.log('PASS SR-71 high-altitude Mach 2, 2.5 and 3 routes');

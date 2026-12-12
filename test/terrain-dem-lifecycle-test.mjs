// E14/E15: production scheduler/inset, deterministic clock and local DEM replies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
let clock=1000;
Object.defineProperty(performance,'now',{value:()=>clock,configurable:true});
globalThis.fetch=()=>{throw Error('Network forbidden in DEM lifecycle fixture');};
globalThis.OffscreenCanvas=class {getContext(){return {};}};
const {Terrain,terrainGridHeight}=await import('../src/terrain.js');
{
  // Nonuniform rows and nonplanar quads expose the difference between the
  // rendered triangles, unstitched DEM and a bilinear quad approximation.
  const rows=[0,2,9],heights=[10,20,32,22,60,40,58,52,12],pos=new Float32Array(27);
  for(let j=0;j<3;j++)for(let i=0;i<3;i++)pos.set([i*3,heights[j*3+i],rows[j]],(j*3+i)*3);
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
  geo.setIndex([0,3,1,1,3,4, 1,4,5,1,5,2, 3,6,7,3,7,4, 4,7,5,5,7,8]);
  const mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial()),ray=new THREE.Raycaster();
  for(let z=.25;z<9;z+=.49)for(let x=.15;x<6;x+=.37){
    ray.ray.origin.set(x,100,z);ray.ray.direction.set(0,-1,0);
    const expected=ray.intersectObject(mesh,false)[0].point.y;
    assert(Math.abs(terrainGridHeight(pos,2,x,z)-expected)<1e-9,'drawn height matches the actual triangle');
  }
  assert.equal(terrainGridHeight(pos,2,6.1,9),null);
  console.log('PASS fast rendered-ground sampler agrees with ray hits on nonuniform grid rows and both diagonals');
}
const {F27RunwayInset,runwayInsetBlend}=await import('../src/f27runway.js');
{
  assert.equal(runwayInsetBlend(0, true, 0, 0), 1, 'grounded aircraft immediately get full inset coverage');
  assert.equal(runwayInsetBlend(0.2, true, 3, 1 / 60), 1, 'partial fade cannot bury an aircraft during loading');
  const fading=runwayInsetBlend(1, false, 0, 1 / 60);
  assert(fading > 0 && fading < 1, 'aligned detailed terrain replaces the inset smoothly');
  assert.equal(runwayInsetBlend(0, true, 100, 0), 0, 'in-flight transition keeps its fade');
  const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
  assert.match(main, /if \(IS_F27\) \{ f27LightRig\.update[^\n]+\}\s*\n\s*updateF27Runway\(cw, agl, dt, ll, now\);/, 'runway alignment must run for the whole fleet, not just F27');
  console.log('PASS fleet runway inset activates immediately at ground level and fades on recovery');
}
const {AirportDB,Runway}=await import('../src/airportdb.js');
const {Geo,tx2lon,ty2lat}=await import('../src/geo.js');
function rig(db=null,lat=34.92,lon=-117.88){
  const geo=new Geo(lat,lon),scene=new THREE.Scene(),terrain=new Terrain(scene,geo,db);
  const pending=new Map(),starts=[];let next=1,peak=0;
  // Mask acquisition is independent of DEM demand; fixture is inland.
  terrain.startMask=t=>{t.mk='ready'; t.water=0;};
  terrain.loader.request=(msg,cb)=>{
    assert.equal(msg.type,'dem','only fixture DEM demand is allowed');
    const key=`${msg.z}/${msg.x}/${msg.y}`;
    assert(![...pending.values()].some(p=>p.key===key),'single-flight per DEM');
    const id=next++;pending.set(id,{msg,cb,key});starts.push({key,at:clock});peak=Math.max(peak,pending.size);return id;
  };
  terrain.loader.cancel=id=>pending.delete(id);
  const flush=reply=>{while(pending.size){const [id,p]=pending.entries().next().value;pending.delete(id);p.cb({id,...(typeof reply==='function'?reply(p.msg):reply)});}};
  const arrive=(L,lat,lon,h)=>{const e=terrain.demAt(L,lat,lon);terrain.startDem(e);flush({data:new Float32Array(65536).fill(h)});return e;};
  return {terrain,scene,geo,pending,starts,flush,arrive,get peak(){return peak;}};
}
function stationary(status){
  clock=1000;const r=rig(),t=r.terrain;
  t.maxZ=6;t.setSeg(8);t.imageryFallback=true;
  const tile=t.getTile(6,36,24);
  tile.img='nodata';t.setRoots=()=>[tile];
  const tick=(dt=100)=>{clock+=dt;t.update({x:0,y:100,z:0},34,34);};
  t.update({x:0,y:100,z:0},34,34);r.flush({status});
  const dependencies=tile.demList.length;assert.equal(dependencies,4);
  const end=clock+130000;
  while(clock<end){tick();r.flush({status});}
  assert(tile.built&&tile.usedFallback,'stationary view builds settled fallback geometry');
  assert.equal(t.stats.demActive,0);assert(r.peak<=12);
  for(const e of tile.demList){
    const attempts=r.starts.filter(s=>s.key===`${e.z}/${e.x}/${e.y}`).map(s=>s.at-1000);
    assert.deepEqual(attempts,status===404||status===410?[0]:[0,600,1800,4200,64200,124200],'bounded exponential then minute cooldown, no frame-rate retries');
  }
  if(status===503){
    const builtCount=t.stats.built,coarse=new Float32Array(65536).fill(180);
    // The same built tile recovers without camera motion or new tile demand.
    clock=Math.max(...tile.demList.map(e=>e.retryAt));tick(0);r.flush({data:coarse});tick();
    assert.equal(t.stats.built,builtCount,'recovery refits rather than rebuilding an already built tile');
    assert(tile.demList.every(e=>e.state==='ready'));assert.equal(tile.usedFallback,false);
    assert(Math.abs(tile.mesh.geometry.attributes.position.getY(40)-180)<1e-5,'rendered terrain refitted after late recovery');
    const p=tile.mesh.geometry.attributes.position,lat=tile.lat[5],lon=tile.lon[5];
    assert(Math.abs(p.getY(40)-t.heightAt(lat,lon))<1e-5,'terrain mesh/collision agree on recovered DEM');
    const requests=r.starts.length;for(let i=0;i<100;i++)tick(1000);
    assert.equal(r.starts.length,requests,'ready data never retried');
  }else{
    clock=601000;tick(0);assert.equal(r.pending.size,dependencies,'permanent misses retry only at ten-minute deadline');r.flush({status});
    const requests=r.starts.length;t.setRoots=()=>[];clock+=600000;tick(0);
    assert.equal(r.starts.length,requests,'unwanted cached failures do not retain demand');
  }
  console.log(`PASS stationary DEM ${status}: ${dependencies} dependencies, bounded retries, fallback${status===503?' and recovery':''}`);
}
stationary(503);stationary(404);stationary(410);
{
  clock=1000;const r=rig(),t=r.terrain;t.maxZ=6;t.imageryFallback=true;
  const roots=[];for(let i=0;i<16;i++){const tile=t.getTile(6,(i%4)*12+4,Math.floor(i/4)*12+4);tile.img='nodata';roots.push(tile);}
  t.setRoots=()=>roots;t.update({x:0,y:100,z:0},34,34);
  assert.equal(r.pending.size,12,'DEM slot cap retained');
  r.flush({status:503});assert.equal(r.peak,12);assert.equal(t.stats.demActive,0);
  const requests=r.starts.length;t.update({x:0,y:100,z:0},34,34);assert.equal(r.starts.length,requests,'no duplicate retries during cooldown');
  console.log('PASS DEM concurrency: twelve slots, single-flight and no cooldown busy loop');
}
{
  clock=1000;
  const runway=new Runway({ident:'LOCAL'},['18','36',34.916,-117.88,34.924,-117.88,100,100,30,1,0]);
  const db=new AirportDB();db.ready=true;db.activeRunways=[runway];db.setActiveBox();
  const r=rig(db,runway.lat,runway.lon),t=r.terrain,inset=new F27RunwayInset(r.scene,t,r.geo),cw={x:0,y:140,z:0};
  inset.requestPhotos=()=>{}; // This fixture isolates DEM traffic from imagery.
  const update=()=>inset.update(runway,cw,1);
  const sample=runway.pointAlong(0,runway.width/2+190-1e-4);
  const verify=()=>{
    const positions=inset.mesh.geometry.attributes.position,c=r.geo.toXZ(runway.lat,runway.lon);let worst=0;
    for(let i=0;i<positions.count;i++){
      const ll=r.geo.toLatLon(positions.getX(i)+c.x,positions.getZ(i)+c.z);
      worst=Math.max(worst,Math.abs(positions.getY(i)-t.heightAt(ll.lat,ll.lon)));
    }
    assert(worst<0.001,`inset vertices match collision to a millimetre (${worst})`);
    const p=r.geo.toXZ(sample.lat,sample.lon),ray=new THREE.Raycaster(new THREE.Vector3(p.x-cw.x,1000,p.z-cw.z),new THREE.Vector3(0,-1,0));
    inset.mesh.updateMatrixWorld(true);const hits=ray.intersectObject(inset.mesh,false);assert(hits.length,'visible apron has collision-test ray hit');
    assert(Math.abs(hits[0].point.y+cw.y-t.heightAt(sample.lat,sample.lon))<0.001,'rendered apron/collision agree at sampled edge');
    return worst;
  };
  update();assert.equal(t.heightAt(sample.lat,sample.lon),100);verify();
  let geometry=inset.mesh.geometry,disposed=0;geometry.addEventListener('dispose',()=>disposed++);
  r.arrive(7,runway.lat,runway.lon,250);update();assert.notEqual(inset.mesh.geometry,geometry);assert.equal(disposed,1);verify();
  const before=t.heightAt(sample.lat,sample.lon);geometry=inset.mesh.geometry;
  r.arrive(15,runway.lat,runway.lon,430);update();assert.notEqual(inset.mesh.geometry,geometry,'first-arrival fine DEM invalidates apron without eviction or prior failure');verify();
  const fineHeight=t.heightAt(sample.lat,sample.lon);
  assert(fineHeight>before+5,'fixture exercises feather region, not just flattened runway');
  geometry=inset.mesh.geometry;r.arrive(15,0,0,900);update();assert.equal(inset.mesh.geometry,geometry,'unrelated arrivals do not refit apron');
  for(let i=0;i<20;i++){clock+=16;update();}assert.equal(inset.mesh.geometry,geometry,'no repeated refit for unchanged DEM');
  // Failed replies do not trigger refits; a later recovery while hidden does.
  const failed=t.demAt(14,runway.lat,runway.lon);t.startDem(failed);r.flush({status:503});
  update();assert.equal(inset.mesh.geometry,geometry,'failure alone is not a DEM arrival');
  inset.update(runway,cw,0);r.arrive(15,runway.lat,runway.lon,550);update();assert.notEqual(inset.mesh.geometry,geometry);verify();
  geometry=inset.mesh.geometry;r.geo.setOrigin(runway.lat+0.01,runway.lon+0.01);update();assert.notEqual(inset.mesh.geometry,geometry);verify();
  geometry=inset.mesh.geometry;t.demEpoch++;update();assert.notEqual(inset.mesh.geometry,geometry,'cache eviction remains an invalidation');
  console.log(`PASS F27 DEM transition: apron ${100} -> ${before.toFixed(3)} -> ${fineHeight.toFixed(3)} -> ${t.heightAt(sample.lat,sample.lon).toFixed(3)} m; mesh/collision error < 1 mm, immediate refits, unrelated arrivals ignored`);
}
{
  // The inset must drape existing imagery, prioritize finer tiles within the
  // shared limits, and never generate painted runway markings.
  const shader=readFileSync(new URL('../src/terrain-shader.js',import.meta.url),'utf8');
  assert(!shader.includes('float threshold='),'no artificial runway markings');
  const runway=new Runway({ident:'PHOTO'},['18','36',34.916,-117.88,34.924,-117.88,100,100,30,1,0]);
  const r=rig(null,runway.lat,runway.lon),t=r.terrain, inset=new F27RunwayInset(r.scene,t,r.geo);
  const calls=[];
  globalThis.OffscreenCanvas=class {constructor(w,h){this.width=w;this.height=h;} getContext(){return {fillRect(){},drawImage(image,...xy){calls.push({image,xy});}};}};
  const starts=[];t.startImage=tile=>{tile.img='loading';t.stats.imgActive++;starts.push(tile);};
  t.now=clock;inset.update(runway,{x:0,y:0,z:0},1);
  assert(inset.photoTiles.length>0&&inset.photoTiles.length<=48,'bounded high-detail runway requests');
  assert(starts.length<=t.imgSlots-3,'reserve slots for normal scenery');
  assert(starts.every(tile=>tile.z===16),'use fine imagery before mesh LOD refines');
  const tile=starts[0], image={width:256,height:256};tile.img='ready';tile.bmp=image;t.stats.imgActive--;
  clock+=800;inset.updatePhoto(clock);
  assert(calls.some(call=>call.image===image),'atlas draws the actual cached imagery');
  assert(inset.photoTexture && inset.mesh.material.uniforms.uMap.value===inset.photoTexture);
  assert.equal(inset.photoTexture.flipY,false,'north-up Mercator atlas orientation');
  const texture=inset.photoTexture; t.tiles.clear();clock+=800;inset.photoTiles=[];inset.updatePhoto(clock);
  assert.equal(inset.photoTexture,texture,'keep last valid imagery if tile cache empties');
  console.log('PASS runway imagery uses cached real tiles, bounded priority requests, and no synthetic markings');
}
{
  // Bicubic taps just across tile edges, including the antimeridian, must count.
  const r=rig(),t=r.terrain,L=15,n=2**L,x=100,y=100;
  const bounds={lon0:tx2lon(x+0.999,L),lon1:tx2lon(x+0.999,L),lat0:ty2lat(y+0.5,L),lat1:ty2lat(y+0.5,L)};
  r.arrive(L,ty2lat(y+0.5,L),tx2lon(x+1.5,L),120);assert.equal(t.elevationRevision(bounds),1);
  r.arrive(L,ty2lat(y+0.5,L),tx2lon(x+2.5,L),120);assert.equal(t.elevationRevision(bounds),1,'outside sample footprint ignored');
  const edge={...bounds,lon0:tx2lon(n-0.001,L),lon1:tx2lon(n+0.001,L)};
  r.arrive(L,ty2lat(y+0.5,L),-180,120);assert.equal(t.elevationRevision(edge),3,'wrapped neighbour included');
  const south={lon0:tx2lon(200.5,L),lon1:tx2lon(200.5,L),lat0:ty2lat(y+0.999,L),lat1:ty2lat(y+0.999,L)};
  r.arrive(L,ty2lat(y+1.5,L),tx2lon(200.5,L),120);assert.equal(t.elevationRevision(south),4,'south bicubic neighbour included');
  console.log('PASS regional elevation invalidation includes bicubic and antimeridian neighbours');
}
{
  // Compare the bulk mesh sampler against independent, scalar Catmull–Rom
  // sampling. The raster varies within each tile and across the world seam.
  const r=rig(null,0,-179.999),t=r.terrain,L=15,n=2**L,z=17,x=0,y=2**(z-1),seg=40,pad=seg+3;
  t.setSeg(seg);
  const source=(l,xx,yy)=>Float32Array.from({length:65536},(_,i)=>
    l*17+(xx&7)*61+(yy&7)*29+Math.sin((i&255)/5)*31.13+Math.cos((i>>8)/7)*19.7);
  const maps=new Map(),put=(l,xx,yy)=>{
    const data=source(l,xx,yy);maps.set(`${l}/${xx}/${yy}`,data);
    const e=t.demEntry(l,xx,yy);t.startDem(e);r.flush({data});
  };
  for(const l of [L-1,L])for(const xx of [2**l-1,0])for(const yy of [2**(l-1)-1,2**(l-1)])if(l<L||xx===0)put(l,xx,yy);
  const pixel=(l,gx,gy)=>{
    const width=2**l*256;gx=((gx%width)+width)%width;gy=Math.min(width-1,Math.max(0,gy));
    for(let src=l;src>=0;src--){
      const scale=2**(l-src),a=Math.floor(gx/scale),b=Math.floor(gy/scale),data=maps.get(`${src}/${Math.floor(a/256)}/${Math.floor(b/256)}`);
      if(data)return data[(b%256)*256+a%256];
    }
    return 0;
  };
  const cubic=(a,b,c,d,t)=>b+0.5*t*(c-a+t*(2*a-5*b+4*c-d+t*(3*(b-c)+d-a)));
  const sample=(l,fx,fy)=>{
    const ix=Math.floor(fx),iy=Math.floor(fy),u=fx-ix,v=fy-iy;
    const p=Array.from({length:4},(_,j)=>Array.from({length:4},(_,i)=>pixel(l,ix+i-1,iy+j-1)));
    const h=cubic(...p.map(row=>cubic(...row,u)),v),inside=[p[1][1],p[1][2],p[2][1],p[2][2]];
    return Math.min(Math.max(...inside),Math.max(Math.min(...inside),h));
  };
  const tile=t.getTile(z,x,y),verify=()=>{
    t.sampleTile(tile);
    for(let j=0;j<pad;j++)for(let i=0;i<pad;i++){
      const lat=ty2lat(y+(j-1)/seg,z),lon=tx2lon(x+(i-1)/seg,z);
      const fx=(x+(i-1)/seg)*64-0.5,fy=(y+(j-1)/seg)*64-0.5;
      assert.equal(tile.raw[j*pad+i],Math.fround(sample(L,fx,fy)),`mesh texel ${i},${j}`);
      if(i>1&&i<pad-1&&j>1&&j<pad-1)assert(Math.abs(t.rawHeight(lat,lon)-sample(L,fx,fy))<1e-7);
    }
  };
  verify();assert(tile.usedFallback);
  // Re-read the very same set of taps on the wrapped edge after a late reply.
  const edge=n/2-0.01;
  assert.equal(t.sampleL(L,0,edge),sample(L,-0.5,edge*256-0.5));
  for(const yy of [n/2-1,n/2])put(L,n-1,yy);
  assert.equal(t.sampleL(L,0,edge),sample(L,-0.5,edge*256-0.5));
  verify();assert.equal(tile.usedFallback,false);
  console.log('PASS bulk DEM mesh samples match scalar interpolation across the antimeridian, with late fallback recovery');
}

{
  const {terrariumToHeights,demStats}=await import('../src/terrain-dem.js');
  const size=32, z=15, pixels=new Uint8Array(size*size*4);
  const set=(x,y,h)=>{const n=(y*size+x)*4, v=h+32768; pixels.set([v>>8,v&255,0,255],n);};
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)set(x,y,140 + Math.floor(x/4));
  for(const y of [12,13])for(const x of [11,12])set(x,y,1800);
  for(let y=4;y<28;y++){set(24,y,210);set(25,y,290);set(26,y,210);}
  const n=demStats.compactSpikes, h=terrariumToHeights(pixels,size,z,16384,16384);
  assert.equal(demStats.compactSpikes-n,4);
  assert(h[12*size+11]<150,'a resampled spike is gone');
  assert(h[16*size+25]>205,'a continuous ridge is preserved');
  console.log('PASS 2×2 DEM spike repair on gently sloped terrain preserves a continuous ridge');
}
{
  const {terrain}=rig();
  let closed=0;
  const bmp=width=>({width,height:width,close(){closed++;}});
  const t={bmp:bmp(256),mesh:{visible:true}};
  terrain.applyTexture(t); terrain.uploadTextures();
  const base=t.tex;
  terrain.now+=20; t.bmp=bmp(512); terrain.applyTexture(t); terrain.uploadTextures();
  assert.equal(t.prevTex,base); assert.equal(closed,0);
  terrain.bindTile(t,{info:{render:{frame:1}},getRenderTarget:()=>null},terrain.material);
  assert.equal(terrain.material.uniforms.uPhotoMix.value,0);
  terrain.now+=350; terrain.bindTile(t,{info:{render:{frame:2}},getRenderTarget:()=>null},terrain.material);
  assert.equal(terrain.material.uniforms.uPhotoMix.value,0.5);
  terrain.now+=350; terrain.uploadTextures();
  assert.equal(t.prevTex,null); assert.equal(closed,1);
  assert.equal(terrain.texBytes,512**2*4*1.34,'old photo released and accounted for');
  console.log('PASS imagery upgrades blend from old to new and retire the old GPU texture');
}

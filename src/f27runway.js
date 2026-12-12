import * as THREE from 'three';
import { lat2ty, lon2tx } from './geo.js';
import { terrainMaterial, TERRAIN_UNIFORMS as U } from './terrain-shader.js';

// At wheel height, partial cross-fades leave the higher terrain visible over
// the aircraft. Show the collision-aligned surface immediately; fade it away
// only after the detailed terrain has caught up.
export function runwayInsetBlend(current, want, agl, dt) {
  if (want && agl < 10) return 1;
  return current + ((want ? 1 : 0) - current) * (1 - Math.exp(-Math.max(0, dt) * 5));
}

// A camera-relative terrain inset for the active runway, shared by all aircraft.
// The scenery shader preserves aircraft lights, ground shadows, haze and depth.
export class F27RunwayInset {
  constructor(scene, terrain, geo) {
    this.terrain=terrain; this.geo=geo;
    const material=terrainMaterial();
    material.defines.F27_RUNWAY_PATCH='';
    this.fallbackMap=material.uniforms.uMap.value;
    this.photoCanvas=null; this.photoTexture=null; this.photoSignature=''; this.photoCheckAt=0;
    this.photoTiles=[]; this.photoIds=new WeakMap(); this.nextPhotoId=1;
    material.uniforms.uTint.value.copy(terrain.fallbackColor);
    this.mesh=new THREE.Mesh(new THREE.BufferGeometry(),material);
    this.mesh.name='F27 collision-aligned runway'; this.mesh.visible=false; this.mesh.frustumCulled=false;
    scene.add(this.mesh);
  }
  fit(runway, center) {
    const length=runway.len/2, width=runway.width/2;
    const rows=[-width-190,-width-120,-width-65,-width-30,-width,0,width,width+30,width+65,width+120,width+190];
    const n=Math.max(2,Math.ceil(runway.len/35)), cols=[-length-240,-length-150,-length-80];
    for(let i=0;i<=n;i++)cols.push(-length+runway.len*i/n);
    cols.push(length+80,length+150,length+240);
    const positions=[],uv=[],locations=[],indices=[];
    const bounds={lat0:Infinity,lat1:-Infinity,lon0:Infinity,lon1:-Infinity};
    for(let j=0;j<rows.length;j++)for(let i=0;i<cols.length;i++){
      const {lat,lon}=runway.pointAlong(cols[i],rows[j]), p=this.geo.toXZ(lat,lon);
      const unwrappedLon=runway.lon+((lon-runway.lon+540)%360)-180;
      bounds.lat0=Math.min(bounds.lat0,lat);bounds.lat1=Math.max(bounds.lat1,lat);
      bounds.lon0=Math.min(bounds.lon0,unwrappedLon);bounds.lon1=Math.max(bounds.lon1,unwrappedLon);
      // AirportDB collision height and published longitudinal slope are shared.
      const height=this.terrain.heightAt(lat,lon)??runway.surfaceAt(cols[i]);
      positions.push(p.x-center.x,height,p.z-center.z); locations.push([lat,unwrappedLon]);
      if(i+1<cols.length&&j+1<rows.length){const k=j*cols.length+i;indices.push(k,k+cols.length,k+1,k+1,k+cols.length,k+cols.length+1);}
    }
    // The inset's geometry follows the runway, but the photography uses the
    // same north-up Web Mercator coordinates as the surrounding terrain tiles.
    const photoBounds={x0:(bounds.lon0+180)/360,x1:(bounds.lon1+180)/360,y0:lat2ty(Math.min(85.05112878,bounds.lat1),0),y1:lat2ty(Math.max(-85.05112878,bounds.lat0),0)};
    for(const [lat,lon] of locations) uv.push(((lon+180)/360-photoBounds.x0)/(photoBounds.x1-photoBounds.x0), (lat2ty(Math.max(-85.05112878,Math.min(85.05112878,lat)),0)-photoBounds.y0)/(photoBounds.y1-photoBounds.y0));
    if(this.runway!==runway){
      this.photoTexture?.dispose(); this.photoTexture=null; this.photoCanvas=null; this.photoSignature=''; this.photoCheckAt=0;
      // Request existing scenery-provider tiles along the runway, not a made-up strip.
      // Keep the number bounded even for unusually long or high-latitude runways.
      const z=16, n=2**z, keys=new Set(); this.photoTiles=[];
      const steps=Math.max(1,Math.ceil((runway.len+480)/180));
      for(let i=0;i<=steps;i++) for(const side of [0,-width-140,width+140]){
        const p=runway.pointAlong(-length-240+(runway.len+480)*i/steps,side);
        const x=((Math.floor(lon2tx(p.lon,z))%n)+n)%n, y=Math.max(0,Math.min(n-1,Math.floor(lat2ty(p.lat,z))));
        const key=`${x}/${y}`;
        if(!keys.has(key)&&this.photoTiles.length<48){keys.add(key);this.photoTiles.push({z,x,y});}
      }
      this.mesh.material.uniforms.uMap.value=this.mesh.material.uniforms.uMapPrev.value=this.fallbackMap;
      this.mesh.material.uniforms.uTint.value.copy(this.terrain.fallbackColor);
    }
    this.photoBounds=photoBounds;
    const geom=new THREE.BufferGeometry();
    geom.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geom.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    geom.setIndex(indices);geom.computeVertexNormals();
    if(geom.attributes.normal.getY(0)<0){
      for(let i=0;i<indices.length;i+=3)[indices[i+1],indices[i+2]]=[indices[i+2],indices[i+1]];
      geom.setIndex(indices);geom.computeVertexNormals();
    }
    this.mesh.geometry.dispose();this.mesh.geometry=geom;
    this.mesh.material.uniforms.uTile.value.set(0,0,Math.max(runway.len,400),0);
    this.runway=runway;this.geoVersion=this.geo.version;this.demEpoch=this.terrain.demEpoch;
    this.bounds=bounds;this.elevationVersion=this.terrain.elevationVersion;this.elevationRevision=this.terrain.elevationRevision(bounds);
    U.uF27PatchArea.value.set(length+65,width+25,length+239,width+189);
  }
  // Prioritize bounded existing-provider photo requests while preserving slots
  // for the rest of scenery. Cached fine tiles need not wait for terrain LOD.
  requestPhotos(now) {
    const terrain=this.terrain;
    for(const p of this.photoTiles){
      const t=terrain.getTile(p.z,p.x,p.y); t.wantedAt=now;
      if((t.img==='none'||(t.img==='failed'&&now>=t.retryAt)) &&
          terrain.imgSlotsFree(t) && terrain.stats.imgActive < Math.max(1,terrain.imgSlots-3)) terrain.startImage(t);
    }
  }
  // Composite imagery from the terrain cache, coarse-to-fine. The atlas owns
  // its pixels and therefore survives tile eviction and bitmap closure.
  updatePhoto(now=performance.now()) {
    if(!this.photoBounds || now<this.photoCheckAt)return;
    this.photoCheckAt=now+750;
    this.requestPhotos(now);
    const b=this.photoBounds, cx=(b.x0+b.x1)/2, tiles=[];
    for(const t of this.terrain.tiles.values()){
      const image=t.tex?.image || t.pendingTex?.image || t.bmp;
      if(!image || !image.width || !image.height)continue;
      const n=2**t.z, size=1/n, tx=t.x/n, x=tx+Math.round(cx-(tx+size/2)), y=t.y/n;
      if(x>=b.x1||x+size<=b.x0||y>=b.y1||y+size<=b.y0)continue;
      if(!this.photoIds.has(image))this.photoIds.set(image,this.nextPhotoId++);
      tiles.push({t,image,x,y,size,id:this.photoIds.get(image)});
    }
    if(!tiles.length)return; // Keep the last valid atlas while the network catches up.
    tiles.sort((a,b)=>a.t.z-b.t.z||a.t.y-b.t.y||a.t.x-b.t.x);
    const signature=tiles.map(a=>`${a.t.z}/${a.t.x}/${a.t.y}:${a.id}`).join('|');
    if(signature===this.photoSignature)return;
    const dx=b.x1-b.x0,dy=b.y1-b.y0, longest=Math.max(dx,dy), cap=2048;
    const w=Math.max(64,Math.round(cap*dx/longest)),h=Math.max(64,Math.round(cap*dy/longest));
    const canvas=this.photoCanvas || new OffscreenCanvas(w,h);
    if(canvas.width!==w)canvas.width=w;if(canvas.height!==h)canvas.height=h;
    const ctx=canvas.getContext('2d');if(!ctx || !ctx.drawImage || !ctx.fillRect)return;
    ctx.fillStyle='#'+this.terrain.fallbackColor.getHexString(THREE.SRGBColorSpace);ctx.fillRect(0,0,w,h);
    let count=0;
    for(const a of tiles){
      try {ctx.drawImage(a.image,(a.x-b.x0)/dx*w,(a.y-b.y0)/dy*h,a.size/dx*w,a.size/dy*h);count++;} catch { /* bitmap was evicted; retry next refresh */ }
    }
    if(!count)return;
    if(!this.photoTexture){
      this.photoCanvas=canvas;this.photoTexture=new THREE.CanvasTexture(canvas);
      this.photoTexture.colorSpace=THREE.SRGBColorSpace;this.photoTexture.flipY=false;
      this.photoTexture.anisotropy=this.terrain.anisotropy || 1;
      this.mesh.material.uniforms.uMap.value=this.mesh.material.uniforms.uMapPrev.value=this.photoTexture;
      this.mesh.material.uniforms.uTint.value.setRGB(1,1,1);
    }
    this.photoTexture.needsUpdate=true;
    // A failed draw must be retried even if the tile set is unchanged.
    this.photoSignature=count===tiles.length?signature:'';
  }
  update(runway,cameraWorld,blend) {
    const show=!!runway&&blend>0.001;
    this.mesh.visible=show;
    if(!show)return;
    const c=this.geo.toXZ(runway.lat,runway.lon);
    // Collision samples new data immediately, so a relevant DEM arrival must
    // refit the visual apron on this update too. Unrelated arrivals do no work.
    let elevationChanged=false;
    if(this.bounds&&this.elevationVersion!==this.terrain.elevationVersion){
      this.elevationVersion=this.terrain.elevationVersion;
      elevationChanged=this.elevationRevision!==this.terrain.elevationRevision(this.bounds);
    }
    if(this.runway!==runway||this.geoVersion!==this.geo.version||this.demEpoch!==this.terrain.demEpoch||elevationChanged)this.fit(runway,c);
    this.updatePhoto();
    this.mesh.position.set(c.x-cameraWorld.x,-cameraWorld.y,c.z-cameraWorld.z);
  }
}

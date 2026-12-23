import {R,rad,clamp} from './rf.mjs?v=canopy-server';
// MAX bounds the shared cache. JOB_MAX bounds one job, about 1 MB per tile.
// WIDE_MAX is the part of a job for coarser tiles, when an area is too large for zoom Z.
const Z=12,T=512,MAX=48,JOB_MAX=128,WIDE_MAX=64;
export const TILE_ENDPOINT='https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
// Web Mercator position in 0..1 from the north-west corner. Samplers take u, v so that
// walking along a path needs no trigonometry per step.
export function mercator(p){
 const lat=clamp(p.lat,-85.05112878,85.05112878);
 return {u:((p.lon+540)%360)/360,v:(1-Math.asinh(Math.tan(rad(lat)))/Math.PI)/2};
}
export function unproject(u,v){return {lat:Math.atan(Math.sinh(Math.PI*(1-2*v)))*180/Math.PI,lon:u*360-180}}
export function tilePosition(p,z=Z){const {u,v}=mercator(p),n=2**z;return {x:u*n,y:v*n}}
// Finds the tile holding u, v. Remembers the last one, which makes walking along a path cheap.
// onAbsent runs for positions in tiles listed in absent, a set of "x/y".
export function tileFinder(tiles,z,absent,onAbsent){
 const n=2**z;let lastX=-1,lastY=-1,tile,gone=false;
 return (u,v,use,missing)=>{
  const x=u*n,y=v*n,ix=Math.floor(x),iy=Math.floor(y);
  if(ix!==lastX||iy!==lastY){lastX=ix;lastY=iy;const key=ix+'/'+iy;tile=tiles.get(key);gone=!tile&&!!absent?.has(key)}
  if(gone)onAbsent();
  return tile?use(tile,x-ix,y-iy):missing;
 };
}
const elevation=(dem,x,y)=>dem[Math.floor(y*T)*T+Math.floor(x*T)];
// Returns (u, v) => elevation from loaded tiles, or NaN. wide = { z, tiles } fills in where they
// have nothing, and sets .missed on the sampler to their pixel width in zoom Z pixels.
export function terrainSampler(tiles,wide){
 const find=tileFinder(tiles,Z),findWide=wide&&tileFinder(wide.tiles,wide.z);
 const sampler=(u,v)=>{
  const h=find(u,v,elevation,NaN);
  if(!findWide||!Number.isNaN(h))return h;
  sampler.missed=2**(Z-wide.z);return findWide(u,v,elevation,NaN);
 };
 sampler.missed=0;return sampler;
}
// Width of an elevation pixel in metres.
export function elevationPixel(p,z){return 2*Math.PI*R*Math.cos(rad(p.lat))/(2**z*T)}
export function decodeElevation(r,g,b){return 256*r+g+b/256-32768}
export class Terrain{
 constructor(){this.tiles=new Map();this.pending=new Map()}
 async load(x,y,z=Z){
  const n=2**z;if(y<0||y>=n)return null;
  x=((x%n)+n)%n;const key=z+'/'+x+'/'+y;
  if(this.tiles.has(key)){const v=this.tiles.get(key);this.tiles.delete(key);this.tiles.set(key,v);return v}
  if(this.pending.has(key))return this.pending.get(key);
  const p=(async()=>{try{
   const url=TILE_ENDPOINT.replace('{z}',z).replace('{x}',x).replace('{y}',y);
   const r=await fetch(url,{signal:AbortSignal.timeout(12000)});if(!r.ok)return null;
   const img=await createImageBitmap(await r.blob(),{colorSpaceConversion:'none'});
   if(img.width!==T||img.height!==T){img.close();return null}
   const canvas=document.createElement('canvas');canvas.width=canvas.height=T;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0);img.close();const rgba=ctx.getImageData(0,0,T,T).data;
   const dem=new Float32Array(T*T);for(let i=0;i<dem.length;i++)dem[i]=rgba[i*4+3]===0?NaN:decodeElevation(rgba[i*4],rgba[i*4+1],rgba[i*4+2]);
   this.tiles.set(key,dem);while(this.tiles.size>MAX)this.tiles.delete(this.tiles.keys().next().value);return dem;
  }catch{return null}finally{this.pending.delete(key)}})();this.pending.set(key,p);return p
 }
 // Loads [x, y] tiles, most important first: a job gets at most JOB_MAX, the rest reads as missing.
 // Returns the loaded tiles. Pass them to terrainSampler(): the shared cache may evict them for another job.
 async collect(entries,z=Z){
  const tiles=new Map();
  entries=entries.slice(0,JOB_MAX);
  for(let i=0;i<entries.length;i+=6)await Promise.all(entries.slice(i,i+6).map(async([x,y])=>{const data=await this.load(x,y,z);if(data)tiles.set(x+'/'+y,data)}));
  return tiles;
 }
 // Elevation for a coverage area, shape comes from coverageShape(). An area with more tiles than
 // a job may load gets zoom Z around the link and wide = { z, tiles } everywhere, at the sharpest
 // zoom that fits. absent lists the "x/y" of zoom Z tiles left out or failed. sharpLink tells
 // whether zoom Z covers all of the link.
 async area(shape){
  const all=shape.tiles(Z);let wide=null,room=JOB_MAX;
  if(all.length>JOB_MAX){
   let z=Z-1,entries;while((entries=shape.tiles(z)).length>WIDE_MAX&&z>0)z--;
   wide={z,tiles:await this.collect(entries,z)};room-=entries.length;
  }
  const tiles=await this.collect(all.slice(0,room));
  const missing=keys=>keys.filter(key=>!tiles.has(key));
  return {tiles,wide,absent:missing(all.map(t=>t.join('/'))),sharpLink:!missing(shape.link(Z)).length};
 }
 async prepare(points){const needed=new Map();for(const p of points){let {x,y}=tilePosition(p);let ix=Math.floor(x),iy=Math.floor(y);needed.set(ix+'/'+iy,[ix,iy])}return this.collect([...needed.values()])}
}

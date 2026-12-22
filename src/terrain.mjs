import {rad,clamp} from './rf.mjs?v=stations-2';
// MAX bounds the shared cache. JOB_MAX bounds one job, about 1 MB per tile.
const Z=12,N=2**Z,T=512,MAX=48,JOB_MAX=128;
export const TILE_ENDPOINT='https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
// Web Mercator position in 0..1 from the north-west corner. Samplers take u, v so that
// walking along a path needs no trigonometry per step.
export function mercator(p){
 const lat=clamp(p.lat,-85.05112878,85.05112878);
 return {u:((p.lon+540)%360)/360,v:(1-Math.asinh(Math.tan(rad(lat)))/Math.PI)/2};
}
export function tilePosition(p,z=Z){const {u,v}=mercator(p),n=2**z;return {x:u*n,y:v*n}}
// Finds the tile holding u, v. Remembers the last one, which makes walking along a path cheap.
export function tileFinder(tiles,z){
 const n=2**z;let lastX=-1,lastY=-1,tile;
 return (u,v,use,missing)=>{
  const x=u*n,y=v*n,ix=Math.floor(x),iy=Math.floor(y);
  if(ix!==lastX||iy!==lastY){lastX=ix;lastY=iy;tile=tiles.get(ix+'/'+iy)}
  return tile?use(tile,x-ix,y-iy):missing;
 };
}
const elevation=(dem,x,y)=>dem[Math.floor(y*T)*T+Math.floor(x*T)];
// Returns (u, v) => elevation from loaded tiles, or NaN.
export function terrainSampler(tiles){const find=tileFinder(tiles,Z);return (u,v)=>find(u,v,elevation,NaN)}
export function decodeElevation(r,g,b){return 256*r+g+b/256-32768}
export class Terrain{
 constructor(){this.tiles=new Map();this.pending=new Map()}
 async load(x,y){
  if(y<0||y>=N)return null;
  x=((x%N)+N)%N;const key=x+'/'+y;
  if(this.tiles.has(key)){const v=this.tiles.get(key);this.tiles.delete(key);this.tiles.set(key,v);return v}
  if(this.pending.has(key))return this.pending.get(key);
  const p=(async()=>{try{
   const url=TILE_ENDPOINT.replace('{z}',Z).replace('{x}',x).replace('{y}',y);
   const r=await fetch(url,{signal:AbortSignal.timeout(12000)});if(!r.ok)return null;
   const img=await createImageBitmap(await r.blob(),{colorSpaceConversion:'none'});
   if(img.width!==T||img.height!==T){img.close();return null}
   const canvas=document.createElement('canvas');canvas.width=canvas.height=T;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0);img.close();const rgba=ctx.getImageData(0,0,T,T).data;
   const dem=new Float32Array(T*T);for(let i=0;i<dem.length;i++)dem[i]=rgba[i*4+3]===0?NaN:decodeElevation(rgba[i*4],rgba[i*4+1],rgba[i*4+2]);
   this.tiles.set(key,dem);while(this.tiles.size>MAX)this.tiles.delete(this.tiles.keys().next().value);return dem;
  }catch{return null}finally{this.pending.delete(key)}})();this.pending.set(key,p);return p
 }
 // Returns the loaded tiles. Pass them to terrainSampler(): the shared cache may evict them for another job.
 async collect(entries){
  if(entries.length>JOB_MAX)throw Error('Area needs '+entries.length+' terrain tiles (limit '+JOB_MAX+'). Reduce the radius.');
  const tiles=new Map();
  for(let i=0;i<entries.length;i+=6)await Promise.all(entries.slice(i,i+6).map(async([x,y])=>{const data=await this.load(x,y);if(data)tiles.set(x+'/'+y,data)}));
  return tiles;
 }
 async prepare(points){const needed=new Map();for(const p of points){let {x,y}=tilePosition(p);let ix=Math.floor(x),iy=Math.floor(y);needed.set(ix+'/'+iy,[ix,iy])}return this.collect([...needed.values()])}
 async prepareBox(w,s,e,n){let a=tilePosition({lat:n,lon:w}),b=tilePosition({lat:s,lon:e});if(b.x<a.x)throw Error('Antimeridian coverage not supported in this preview');let pts=[];for(let x=Math.floor(a.x);x<=Math.floor(b.x);x++)for(let y=Math.floor(a.y);y<=Math.floor(b.y);y++)pts.push([x,y]);return this.collect(pts)}
}

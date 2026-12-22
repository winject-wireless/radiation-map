import {rad,clamp} from './rf.mjs';
const Z=12,N=2**Z,T=512,MAX=48;
export const TILE_ENDPOINT='https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
export function tilePosition(p){let lon=((p.lon+540)%360)-180,lat=clamp(p.lat,-85.05112878,85.05112878);let x=(lon+180)/360*N,y=(1-Math.asinh(Math.tan(rad(lat)))/Math.PI)/2*N;return {x,y}}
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
 async prepare(points){const needed=new Map();for(const p of points){let {x,y}=tilePosition(p);let ix=Math.floor(x),iy=Math.floor(y);needed.set(ix+'/'+iy,[ix,iy])} if(needed.size>MAX)throw new Error('Terrain area exceeds cache limit');const entries=[...needed.values()];for(let i=0;i<entries.length;i+=6)await Promise.all(entries.slice(i,i+6).map(([x,y])=>this.load(x,y)))}
 sample(p){const {x,y}=tilePosition(p),ix=Math.floor(x),iy=Math.floor(y),data=this.tiles.get(ix+'/'+iy);if(!data)return NaN;const px=clamp(Math.floor((x-ix)*T),0,T-1),py=clamp(Math.floor((y-iy)*T),0,T-1);return data[py*T+px]}
 async prepareBox(w,s,e,n){let a=tilePosition({lat:n,lon:w}),b=tilePosition({lat:s,lon:e});if(b.x<a.x)throw Error('Antimeridian coverage not supported in this preview');let pts=[];for(let x=Math.floor(a.x);x<=Math.floor(b.x);x++)for(let y=Math.floor(a.y);y<=Math.floor(b.y);y++)pts.push([x,y]);if(pts.length>MAX)throw Error('Coverage terrain cache limit exceeded');for(let i=0;i<pts.length;i+=6)await Promise.all(pts.slice(i,i+6).map(([x,y])=>this.load(x,y)))}
}

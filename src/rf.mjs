export const R=6371008.8, C=299792458;
export const rad=d=>d*Math.PI/180, deg=r=>r*180/Math.PI;
export const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
export function distance(a,b){
 const p=rad(a.lat),q=rad(b.lat),dl=rad(b.lon-a.lon),dp=q-p;
 return 2*R*Math.asin(Math.sqrt(clamp(Math.sin(dp/2)**2+Math.cos(p)*Math.cos(q)*Math.sin(dl/2)**2,0,1)));
}
export function bearing(a,b){const p=rad(a.lat),q=rad(b.lat),d=rad(b.lon-a.lon);return (deg(Math.atan2(Math.sin(d)*Math.cos(q),Math.cos(p)*Math.sin(q)-Math.sin(p)*Math.cos(q)*Math.cos(d)))+360)%360}
export function interpolate(a,b,t){let dl=((b.lon-a.lon+540)%360)-180;return {lat:a.lat+(b.lat-a.lat)*t,lon:((a.lon+dl*t+540)%360)-180}}
export function fspl(d,f){if(!(d>0&&f>0))return NaN;return 20*Math.log10(4*Math.PI*d*f/C)}
export function knifeLoss(v){return v<=-.78?0:6.9+20*Math.log10(Math.sqrt((v-.1)**2+1)+v-.1)}
export function profilePoints(a,b,step){let d=distance(a,b),n=clamp(Math.ceil(d/step),1,4096);return Array.from({length:n+1},(_,i)=>({...interpolate(a,b,i/n),d:d*i/n}))}
function gain(station,az,el){const peak=station.gain;if(station.pattern!=='beam')return peak;let a=rad(az-station.yaw),e=rad(el),p=rad(station.pitch);let angle=deg(Math.acos(clamp(Math.sin(e)*Math.sin(p)+Math.cos(e)*Math.cos(p)*Math.cos(a),-1,1)));return peak-Math.min(35,12*(angle/station.beamwidth)**2)}
function geometry(profile,a,b,k){
 const d=profile.at(-1).d;
 const zA=profile[0].h+a.agl,zB=profile.at(-1).h+b.agl;
 return {d,zA,zB,slant:Math.hypot(d,zB-zA),points:profile.map(p=>{const t=d?p.d/d:0,bulge=p.d*(d-p.d)/(2*R*k),line=zA+(zB-zA)*t;return {...p,bulge,line,clear:line-p.h-bulge}})};
}
function oneWay(g,a,b,model,reverse){
 const hz=a.freq*1e6,w=C/hz;
 const start=reverse?g.zB:g.zA,end=reverse?g.zA:g.zB;
 let v=-Infinity,clear60=Infinity,blocked=false;
 for(const p of g.points.slice(1,-1)){const r=Math.sqrt(w*p.d*(g.d-p.d)/g.d);if(r>0){v=Math.max(v,-Math.SQRT2*p.clear/r);clear60=Math.min(clear60,p.clear-.6*r);if(p.clear<0)blocked=true}}
 const az=bearing(a,b),back=bearing(b,a),el=deg(Math.atan2(end-start,g.d));
 const g1=gain(a,az,el),g2=gain(b,back,-el);
 const free=fspl(g.slant,hz),diff=model==='terrain'?knifeLoss(v):0,loss=free+diff;
 const rx=a.power+g1+g2-loss-a.cable-b.cable;
 return {rx,margin:rx-b.sensitivity,loss,free,diff,g1,g2,clear60,blocked,frequency:hz};
}
export function link(profile,a,b,{model='terrain',k=4/3}={}){
 if(profile.length<2||profile.some(p=>!Number.isFinite(p.h))||distance(a,b)<1||!(k>0))return null;
 const g=geometry(profile,a,b,k);
 return {g,ab:oneWay(g,a,b,model,false),ba:oneWay(g,b,a,model,true)};
}
export function alignCandidate(c,o,hc,ho){return {...c,yaw:bearing(c,o),pitch:deg(Math.atan2(ho+o.agl-hc-c.agl,distance(c,o)))}}

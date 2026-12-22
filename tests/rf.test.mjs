import test from 'node:test';
import assert from 'node:assert/strict';
import {R,bearing,deg,fspl,link,profilePoints,knifeLoss,distance} from '../src/rf.mjs';
import {tilePosition,decodeElevation} from '../src/terrain.mjs';
const a={lat:9.65,lon:123.85,agl:30,txPower:29,txGain:2,rxGain:0,lnaGain:0,freq:915,sensitivity:-120};
const b={...a,lon:123.9,txPower:19};
const profile=profilePoints(a,b,30).map(p=>({...p,h:0}));
test('free-space reference at 915 MHz, 5 km',()=>assert.ok(Math.abs(fspl(5000,915e6)-105.656)<.02));
test('same-frequency reciprocal loss and asymmetric radio power',()=>{let q=link(profile,a,b,{model:'free'});assert.equal(q.ab.loss,q.ba.loss);assert.ok(Math.abs(q.ab.rx-q.ba.rx-10)<1e-9);assert.ok(Math.abs(q.ab.rx-(31-q.ab.loss))<1e-9)});
test('obstacle increases diffraction loss',()=>{let p=profile.map((x,i)=>({...x,h:i===Math.floor(profile.length/2)?100:0}));let r=link(p,a,b,{model:'terrain'});assert.ok(r.ab.diff>10);assert.equal(r.ab.blocked,true);assert.equal(r.ab.loss,r.ba.loss)});
test('missing data is not replaced by zero',()=>assert.equal(link(profile.map((x,i)=>({...x,h:i===2?NaN:0})),a,b),null));
test('terrain decoding and coordinates',()=>{assert.equal(decodeElevation(128,0,0),0);assert.equal(decodeElevation(127,255,128),-.5);assert.equal(tilePosition({lat:0,lon:0}).x,2048);assert.equal(tilePosition({lat:0,lon:0}).y,2048)});
test('knife edge boundary and distance',()=>{assert.equal(knifeLoss(-1),0);assert.ok(Math.abs(knifeLoss(0)-6.03)<.1);assert.ok(distance(a,b)>5000)});
test('EIRP maps directly to received power with zero receive gain',()=>{const q=link(profile,{...a,txPower:35,txGain:5},b,{model:'free'});assert.ok(Math.abs(q.ab.rx-(40-q.ab.loss))<1e-9)});
test("Each direction uses the sender's TX side and the receiver's RX side", () => {
  const p = { ...a, txPower: 20, txGain: 3, rxGain: 5, lnaGain: 15 },
    q = { ...b, txPower: 10, txGain: 7, rxGain: 1, lnaGain: 0, sensitivity: -90 },
    { ab, ba } = link(profile, p, q, { model: "free" });
  assert.ok(Math.abs(ab.rx - (20 + 3 - ab.loss + 1)) < 1e-9);
  assert.ok(Math.abs(ba.rx - (10 + 7 - ba.loss + 5 + 15)) < 1e-9);
  assert.equal(ab.margin, ab.rx + 90);
  assert.equal(ba.margin, ba.rx + 120);
});
test("Aiming angles include Earth curvature and give zero beam loss", () => {
  const from = { lat: 0, lon: 0, agl: 20, txPower: 30, txGain: 0, rxGain: 0, lnaGain: 0, freq: 915, sensitivity: -120 },
    to = { ...from, lon: 0.9, agl: 520 },
    d = distance(from, to),
    k = 4 / 3,
    flat = [
      { h: 0, d: 0 },
      { h: 0, d },
    ];
  const { ab, ba } = link(flat, from, to, { k });
  assert.equal(Math.round(bearing(from, to)), 90);
  assert.equal(Math.round(bearing(to, from)), 270);
  // 500 m over 100 km rises 0.286 degrees, curvature takes off 0.338.
  assert.ok(Math.abs(ab.elevation + 0.051) < 0.002);
  assert.ok(Math.abs(ba.elevation + 0.624) < 0.002);
  // Both ends together look down by the angle between their verticals.
  assert.ok(Math.abs(ab.elevation + ba.elevation + deg(d / (k * R))) < 1e-9);
  const aimed = (s, other, el) => ({
    ...s,
    beam: 2,
    azimuth: bearing(s, other),
    tilt: el,
  });
  const beams = link(
    flat,
    aimed(from, to, ab.elevation),
    aimed(to, from, ba.elevation),
    { k },
  );
  assert.ok(beams.ab.pattern < 1e-9 && beams.ba.pattern < 1e-9);
});

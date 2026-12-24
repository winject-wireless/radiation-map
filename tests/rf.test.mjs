import test from 'node:test';
import assert from 'node:assert/strict';
import {R,aim,antennaGain,directivity,eirp,receiveGain,beamLoss,elevation,bearing,deg,fspl,link,profilePoints,distance} from '../src/rf.mjs';
import {knifeLoss} from '../src/diffraction.mjs';
import {tilePosition,decodeElevation} from '../src/terrain.mjs';
const a={lat:9.65,lon:123.85,agl:30,txPower:29,gain:2,lnaGain:0,freq:915,sensitivity:-120};
const b={...a,lon:123.9,txPower:19};
const profile=profilePoints(a,b,30).map(p=>({...p,h:0}));
test('free-space reference at 915 MHz, 5 km',()=>assert.ok(Math.abs(fspl(5000,915e6)-105.656)<.02));
test('same-frequency reciprocal loss and asymmetric radio power',()=>{let q=link(profile,a,b,{model:'free'});assert.equal(q.ab.loss,q.ba.loss);assert.ok(Math.abs(q.ab.rx-q.ba.rx-10)<1e-9);assert.ok(Math.abs(q.ab.rx-(31-q.ab.loss+2))<1e-9)});
test('obstacle increases diffraction loss',()=>{let p=profile.map((x,i)=>({...x,h:i===Math.floor(profile.length/2)?100:0}));let r=link(p,a,b,{model:'terrain'});assert.ok(r.ab.diff>10);assert.equal(r.ab.blocked,true);assert.equal(r.ab.loss,r.ba.loss)});
test('missing data is not replaced by zero',()=>assert.equal(link(profile.map((x,i)=>({...x,h:i===2?NaN:0})),a,b),null));
test('terrain decoding and coordinates',()=>{assert.equal(decodeElevation(128,0,0),0);assert.equal(decodeElevation(127,255,128),-.5);assert.equal(tilePosition({lat:0,lon:0}).x,2048);assert.equal(tilePosition({lat:0,lon:0}).y,2048)});
test('knife edge boundary and distance',()=>{assert.equal(knifeLoss(-1),0);assert.ok(Math.abs(knifeLoss(0)-6.03)<.1);assert.ok(distance(a,b)>5000)});
test('EIRP maps directly to received power and receive antenna gain',()=>{const q=link(profile,{...a,txPower:35,gain:5},b,{model:'free'});assert.ok(Math.abs(q.ab.rx-(40-q.ab.loss+2))<1e-9)});
test("Each antenna has the same gain for TX and RX, the LNA counts for RX only", () => {
  const p = { ...a, txPower: 20, gain: 3, lnaGain: 15 },
    q = { ...b, txPower: 10, gain: 7, lnaGain: 0, sensitivity: -90 },
    { ab, ba } = link(profile, p, q, { model: "free" });
  assert.ok(Math.abs(ab.rx - (20 + 3 - ab.loss + 7)) < 1e-9);
  assert.ok(Math.abs(ba.rx - (10 + 7 - ba.loss + 3 + 15)) < 1e-9);
  assert.equal(ab.margin, ab.rx + 90);
  assert.equal(ba.margin, ba.rx + 120);
});
test("Aiming angles include Earth curvature and give zero beam loss", () => {
  const from = { lat: 0, lon: 0, agl: 20, txPower: 30, gain: 0, lnaGain: 0, freq: 915, sensitivity: -120 },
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
    beamH: 2,
    beamV: 2,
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
const near = (x, y, limit = 1e-6) => assert.ok(Math.abs(x - y) < limit, x + " is not " + y);
test("Horizontal and vertical beamwidths act in their own plane", () => {
  const s = { lat: 0, lon: 0, beamH: 60, beamV: 10, azimuth: 90, tilt: 0 },
    east = { lat: 0, lon: 1 },
    loss = (changes, el = 0) => beamLoss({ ...s, ...changes }, east, el);
  near(loss({}), 0);
  near(loss({ azimuth: 120 }), 3);
  near(loss({}, 5), 3);
  near(loss({ tilt: 5 }), 3);
  near(loss({ tilt: 5 }, 5), 0);
  near(loss({ azimuth: 60 }, -5), 3 * Math.cos((5 * Math.PI) / 180) ** 2 + 3);
  assert.equal(loss({ azimuth: 270 }), 30);
  // No roll-off in a plane with 0.
  near(loss({ beamH: 0, azimuth: 0 }), 0);
  near(loss({ beamH: 0, azimuth: 0 }, 5), 3);
  near(loss({ beamV: 0 }, 60), 0);
  near(loss({ beamV: 0, azimuth: 120 }, 5), 3 * Math.cos((5 * Math.PI) / 180) ** 2);
  assert.equal(loss({ beamH: 0, beamV: 0, azimuth: 0 }, 80), 0);
  // An isotropic antenna ignores its beam settings.
  assert.equal(loss({ antenna: "isotropic", azimuth: 270 }, 40), 0);
  assert.equal(loss({ antenna: "directional", azimuth: 270 }, 40), 30);
  // No jump where a target ahead passes 90 degrees from a tilted peak.
  for (const beamV of [0, 180])
    for (let el = -90; el < 90; el++) {
      const wide = { beamV, tilt: 20 };
      near(loss(wide, el), loss(wide, el + 1), 1.5);
    }
  assert.ok(loss({ beamV: 0, tilt: 20 }, -71) < 0.1);
  // Across north, and tilted down in front is up behind.
  near(beamLoss({ ...s, azimuth: 330 }, { lat: 1, lon: 0 }, 0), 3);
  near(loss({ beamH: 0, tilt: -5, azimuth: 270 }, 5), 0);
});
test("A following antenna turns in azimuth only or in both axes", () => {
  const s = { lat: 0, lon: 0, azimuth: 10, tilt: 20 },
    east = { lat: 0, lon: 0.1, z: 1000 },
    north = { lat: 0.1, lon: 0, z: 50 },
    k = 4 / 3,
    turn = (track, from = s) => aim({ ...from, track }, 100, k);
  assert.deepEqual(turn(null), { azimuth: 10, tilt: 20 });
  assert.deepEqual(turn({ both: true, at: east }), {
    azimuth: 90,
    tilt: elevation(900, distance(s, east), k),
  });
  const azimuthOnly = turn({ both: false, at: east });
  near(azimuthOnly.azimuth, 90);
  assert.equal(azimuthOnly.tilt, 20);
  const other = turn({ both: true, at: north });
  near(other.azimuth, 0);
  assert.ok(other.tilt < 0);
  // No direction at the same place, the entered angles stay.
  assert.deepEqual(turn({ both: true, at: { ...s, z: 0 } }), { azimuth: 10, tilt: 20 });
});
test("The gain of a directional antenna follows from its beamwidths", () => {
  const close = (value, expected, by) => assert.ok(Math.abs(value - expected) < by, `${value} ${expected}`);
  close(directivity({ beamH: 0, beamV: 0 }), 0, 1e-4);
  // A narrow Gaussian beam has a solid angle of pi / (4 ln 2) x its half-power widths. The
  // pattern uses 12 dB per squared width, 0.3 % more than ln 2 does.
  const narrow = (h, v) => 10 * Math.log10((4 * Math.PI * 1.2 * Math.LN10) / Math.PI / ((h * v) * (Math.PI / 180) ** 2));
  for (const [h, v] of [[0.1, 0.1], [1, 3], [10, 5]]) close(directivity({ beamH: h, beamV: v }), narrow(h, v), 0.02);
  // The whole sphere in the frame of the antenna, with the loss that links use.
  for (const [beamH, beamV] of [[30, 30], [0, 10], [120, 15], [360, 180], [60, 0]]) {
    let power = 0;
    const s = { lat: 0, lon: 0, azimuth: 0, tilt: 0, beamH, beamV },
      n = 180;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < 2 * n; j++) {
        const el = ((i + 0.5) / n - 0.5) * 180,
          az = ((j + 0.5) / n) * Math.PI,
          to = { lat: 1e-3 * Math.cos(az), lon: 1e-3 * Math.sin(az) };
        const loss = beamLoss(s, to, el);
        if (loss < 30) power += 10 ** (-loss / 10) * Math.cos((el * Math.PI) / 180) * (Math.PI / n) ** 2;
      }
    close(directivity(s), 10 * Math.log10((4 * Math.PI) / power), 0.03);
  }
  // Entered gain for isotropic only, and the derived one for sending and receiving.
  const beam = { ...a, antenna: "directional", beamH: 30, beamV: 20, gain: 2, lnaGain: 5 };
  assert.equal(antennaGain({ ...beam, antenna: "isotropic" }), 2);
  assert.equal(eirp(beam), 29 + directivity(beam));
  assert.equal(receiveGain(beam), directivity(beam) + 5);
});

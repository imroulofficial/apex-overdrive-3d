// Worked examples of the v80 physics for the report: collisions between cars of different
// mass, body motion per car, the grip each tyre keeps on each surface, downforce, coast-down.
//   node tools/qa/physicsExamples.mjs [--json out.json]
import { writeFile } from 'node:fs/promises';
import '../../test/dom-stub.js';
import { Track } from '../../src/race/track.js';
import { Vehicle, carParams } from '../../src/race/vehicle.js';
import { collideCars } from '../../src/race/contact.js';
import { SURFACES, blendSurface } from '../../src/race/surface.js';
import { LEAN } from '../../src/race/raceCars.js';
import { CARS, carById } from '../../src/data/cars.js';
import { physicsFor, TYRES } from '../../src/data/carPhysics.js';
import { EMERALD_COAST } from '../../src/data/tracks.js';

const arg = (n, f) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const DT = 1 / 60;
const track = new Track({ ...EMERALD_COAST, id: 'ring', ramps: [], slaloms: [], barricades: [], trails: [], bridge: null, fruitStalls: [], neonSigns: [], seabirds: [], points: Array.from({ length: 64 }, (_, i) => [4000 * Math.cos((i / 64) * Math.PI * 2), 0, 4000 * Math.sin((i / 64) * Math.PI * 2)]) });
const car = (id) => {
  const c = carById(id);
  const v = new Vehicle(track, carParams(c.stats, c));
  v.reset(100, 0);
  v.size = { halfLength: c.model.length / 2, halfWidth: 0.95 };
  return v;
};
const out = {};
const kmh = (v) => +(v * 3.6).toFixed(1);

// 1. Rear-end hits at 36 km/h closing speed (100 km/h into 64 km/h), square on.
out.rearEnd = [];
for (const [a, b] of [['rb-ridgeback', 'tm-tempesta'], ['tm-tempesta', 'rb-ridgeback'], ['ag-aurelia', 'mz-monza'], ['rp1-vanta', 'kz-kestrel']]) {
  const A = car(a);
  const B = car(b);
  const fx = Math.cos(A.heading);
  const fz = -Math.sin(A.heading);
  const gap = A.size.halfLength + B.size.halfLength - 0.1;
  B.pos.x = A.pos.x + fx * gap;
  B.pos.z = A.pos.z + fz * gap;
  A.vel.set((fx * 100) / 3.6, (fz * 100) / 3.6);
  B.vel.set((fx * 64) / 3.6, (fz * 64) / 3.6);
  collideCars(A, B);
  out.rearEnd.push({ hitter: a, hit: b, hitterAfter: kmh(A.vel.x * fx + A.vel.y * fz), hitAfter: kmh(B.vel.x * fx + B.vel.y * fz) });
}
// 2. Side-swipe: doors rubbing at 180 vs 150 km/h, 7 km/h sideways closing.
out.sideSwipe = [];
for (const [a, b] of [['ag-aurelia', 'mz-monza'], ['rb-ridgeback', 'tm-tempesta']]) {
  const A = car(a);
  const B = car(b);
  const fx = Math.cos(A.heading);
  const fz = -Math.sin(A.heading);
  const rx = -fz;
  const rz = fx;
  B.pos.x = A.pos.x + rx * 1.85;
  B.pos.z = A.pos.z + rz * 1.85;
  A.vel.set((fx * 180) / 3.6 + rx * 1, (fz * 180) / 3.6 + rz * 1);
  B.vel.set((fx * 150) / 3.6 - rx * 1, (fz * 150) / 3.6 - rz * 1);
  collideCars(A, B);
  out.sideSwipe.push({ a, b, aAfter: kmh(A.vel.x * fx + A.vel.y * fz), bAfter: kmh(B.vel.x * fx + B.vel.y * fz), aSide: +(A.vel.x * rx + A.vel.y * rz).toFixed(2), bSide: +(B.vel.x * rx + B.vel.y * rz).toFixed(2) });
}
// 3. Off-centre tap on the rear quarter (36 km/h closing, a bit over half a car width off line):
// the yaw it gives. (The centres must sit within the sum of the half lengths, the quick reject
// collideCars has kept since v74, so the nose sits 0.35 m into the other car's tail.)
out.offCentre = [];
for (const [a, b] of [['ag-aurelia', 'mz-monza'], ['rb-ridgeback', 'kz-kestrel'], ['kz-kestrel', 'rb-ridgeback']]) {
  const A = car(a);
  const B = car(b);
  const fx = Math.cos(A.heading);
  const fz = -Math.sin(A.heading);
  const rx = -fz;
  const rz = fx;
  const gap = A.size.halfLength + B.size.halfLength - 0.35;
  B.pos.x = A.pos.x + fx * gap + rx * 1.1;
  B.pos.z = A.pos.z + fz * gap + rz * 1.1;
  A.vel.set((fx * 100) / 3.6, (fz * 100) / 3.6);
  B.vel.set((fx * 64) / 3.6, (fz * 64) / 3.6);
  collideCars(A, B);
  out.offCentre.push({ hitter: a, hit: b, hitYawDegPerS: +((B.yawRate * 180) / Math.PI).toFixed(1), hitterYawDegPerS: +((A.yawRate * 180) / Math.PI).toFixed(1) });
}
// 4. Body motion: full braking from 150 km/h and a 100 m radius corner at 120 km/h.
out.body = {};
for (const c of CARS) {
  const ph = physicsFor(c.id);
  const v = car(c.id);
  v.vel.set((Math.cos(v.heading) * 150) / 3.6, (-Math.sin(v.heading) * 150) / 3.6);
  for (let i = 0; i < 40; i++) v.step(DT, { steer: 0, throttle: 0, brake: 1, brakePressed: false, nitroTaps: [] }, i * DT);
  const dive = Math.min(LEAN.maxDive, v.load.pitch * LEAN.pitch * ph.soft);
  const bite = 1 + 0.12 * Math.max(0, v.load.pitch);
  // Steady corner: lateral acceleration v^2 / r.
  const ay = (120 / 3.6) ** 2 / 100;
  v.load.roll = 0;
  for (let i = 0; i < 60; i++) v.transfer(0, ay, DT);
  const roll = Math.min(LEAN.maxRoll, v.load.roll * LEAN.roll * ph.soft);
  out.body[c.id] = { mass: ph.mass, brakeDiveDeg: +((dive * 180) / Math.PI).toFixed(2), turnInBite: +bite.toFixed(3), cornerRollDeg: +((roll * 180) / Math.PI).toFixed(2) };
}
// 5. Grip kept on each surface, per tyre (1 = dry asphalt), and top speed held.
out.surfaces = {};
for (const id of Object.keys(SURFACES)) {
  const mix = Object.fromEntries(Object.keys(SURFACES).map((k) => [k, k === id ? 1 : 0]));
  out.surfaces[id] = {};
  for (const [t, tyre] of Object.entries(TYRES)) {
    const s = blendSurface(mix, {}, tyre);
    out.surfaces[id][t] = { grip: +s.grip.toFixed(2), top: +s.top.toFixed(2), drag: +s.drag.toFixed(3) };
  }
}
// 6. Downforce and drag per car at 150 and 250 km/h.
out.aero = {};
for (const c of CARS) {
  const v = car(c.id);
  out.aero[c.id] = { grip150: +(v.downforceAt(150 / 3.6) * 100).toFixed(1), grip250: +(v.downforceAt(250 / 3.6) * 100).toFixed(1), drag200: +v.dragAt(200 / 3.6).toFixed(2) };
}
console.log(JSON.stringify(out, null, 1));
if (arg('json', null)) await writeFile(arg('json', null), JSON.stringify(out, null, 1));

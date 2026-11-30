// versionCode 80: arcade + real elements (mass, momentum contact, weight transfer, surfaces and
// tyres, drag and downforce) and human-like rival drivers with difficulty by career stage.
// The win rates themselves come from tools/qa/raceSim.mjs (every rival stage raced by an
// average and a good player bot); these pin the mechanics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './dom-stub.js';
import { Track } from '../src/race/track.js';
import { Vehicle, statsToParams, carParams, WEIGHT } from '../src/race/vehicle.js';
import { collideCars, boxContact, CONTACT } from '../src/race/contact.js';
import { SURFACES, LOOSE, blendSurface, surfaceMix, roadsideMix } from '../src/race/surface.js';
import { AIDriver, PERSONALITIES } from '../src/race/ai.js';
import { stageLevel, levelProfile, CHAPTER_LEVELS, STAGE_OFFSET } from '../src/race/difficulty.js';
import { playerParams, rivalParams, rivalDriver } from '../src/race/grid.js';
import { CAR_PHYSICS, TYRES, physicsFor } from '../src/data/carPhysics.js';
import { CARS, carById } from '../src/data/cars.js';
import { RIVALS, ALPINE_RIVALS, NEON_RIVALS, BOSSES, ALL_RIVALS, RIVAL_SETS } from '../src/data/rivals.js';
import { STAGES } from '../src/data/career.js';
import { TRACKS, EMERALD_COAST, ALPINE_SUMMIT } from '../src/data/tracks.js';
import { NEON_CITY } from '../src/data/neonCity.js';
import { mulberry32 } from '../src/race/noise.js';
import { LEAN } from '../src/race/raceCars.js';

const DT = 1 / 60;
const ring = () =>
  new Track({ ...EMERALD_COAST, id: 'ring', ramps: [], slaloms: [], barricades: [], trails: [], bridge: null, fruitStalls: [], neonSigns: [], seabirds: [], points: Array.from({ length: 64 }, (_, i) => [4000 * Math.cos((i / 64) * Math.PI * 2), 0, 4000 * Math.sin((i / 64) * Math.PI * 2)]) });
const pedal = (throttle, brake = 0, steer = 0) => ({ steer, throttle, brake, brakePressed: false, nitroTaps: [] });

// ---- Mass ----

test('every car has a believable mass: the Tempesta lightest, the Ridgeback and the Lumen EV heaviest', () => {
  for (const c of CARS) assert.ok(CAR_PHYSICS[c.id], `${c.id} has physics`);
  const m = Object.fromEntries(CARS.map((c) => [c.id, physicsFor(c.id).mass]));
  const sorted = Object.keys(m).sort((a, b) => m[a] - m[b]);
  assert.equal(sorted[0], 'tm-tempesta');
  assert.deepEqual(sorted.slice(-2).sort(), ['rb-ridgeback', 'rp1-vanta']);
  for (const [id, kg] of Object.entries(m)) assert.ok(kg >= 600 && kg <= 2600, `${id} ${kg} kg`);
  for (const p of Object.values(CAR_PHYSICS)) assert.ok(TYRES[p.tyre], p.tyre);
});

test('physics never changes the stats: same params, and full throttle / full brake on dry asphalt drive exactly as with no air at all', () => {
  for (const car of CARS) {
    const plain = statsToParams(car.stats, car.feel);
    const real = carParams(car.stats, car);
    for (const k of Object.keys(plain)) assert.equal(real[k], plain[k], `${car.id} ${k}`);
    const t = ring();
    const run = (params) => {
      const v = new Vehicle(t, params, { passiveNitro: 0 });
      v.reset(10, 0);
      const trace = [];
      for (let i = 0; i < 25 / DT; i++) {
        v.step(DT, pedal(1), i * DT);
        if (i % 60 === 0) trace.push(v.forward);
      }
      // (Until it stops: holding the brake then reverses, which is not braking.)
      for (let i = 0; i < 6 / DT && v.forward > 0.5; i++) {
        v.step(DT, pedal(0, 1), i * DT);
        if (i % 30 === 0) trace.push(v.forward);
      }
      return trace;
    };
    // (Downforce only adds cornering grip; it stays on in both runs.)
    const still = { ...real, phys: { ...real.phys, cdA: 0 } };
    const a = run(real);
    const b = run(still);
    for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-6, `${car.id} sample ${i}: ${a[i]} vs ${b[i]}`);
  }
});

test('off the pedals the air slows a car with the square of its speed: the light, winged Tempesta most', () => {
  const t = ring();
  const coast = (id) => {
    const v = new Vehicle(t, carParams(carById(id).stats, carById(id)), { passiveNitro: 0 });
    v.reset(10, 0);
    v.vel.set(Math.cos(v.heading) * 55, -Math.sin(v.heading) * 55);
    for (let i = 0; i < 4 / DT; i++) v.step(DT, pedal(0), i * DT);
    return 55 - v.forward;
  };
  const tm = coast('tm-tempesta');
  const ev = coast('rp1-vanta');
  assert.ok(tm > ev * 1.3, `Tempesta lost ${tm.toFixed(1)} m/s, Lumen EV ${ev.toFixed(1)}`);
});

// ---- Collisions ----

function pair(idA, idB) {
  const t = ring();
  const a = new Vehicle(t, carParams(carById(idA).stats, carById(idA)));
  const b = new Vehicle(t, carParams(carById(idB).stats, carById(idB)));
  a.reset(100, 0);
  b.reset(100, 0);
  a.size = { halfLength: 2.4, halfWidth: 0.98 };
  b.size = { halfLength: 2.4, halfWidth: 0.98 };
  return { t, a, b };
}

test('a heavy car pushes a light one more and is pushed less, momentum is kept, and nobody bounces like a ball', () => {
  const { a, b } = pair('rb-ridgeback', 'tm-tempesta');
  // Ridgeback behind, closing at 10 m/s on the Tempesta's tail, square on.
  const h = a.heading;
  const fx = Math.cos(h);
  const fz = -Math.sin(h);
  b.pos.x = a.pos.x + fx * 4.7;
  b.pos.z = a.pos.z + fz * 4.7;
  a.vel.set(fx * 30, fz * 30);
  b.vel.set(fx * 20, fz * 20);
  const p0 = a.mass * 30 + b.mass * 20;
  collideCars(a, b);
  const va = a.vel.x * fx + a.vel.y * fz;
  const vb = b.vel.x * fx + b.vel.y * fz;
  const dA = 30 - va;
  const dB = vb - 20;
  assert.ok(dB > 2.8 * dA, `light car +${dB.toFixed(2)} m/s, heavy -${dA.toFixed(2)} m/s`);
  assert.ok(Math.abs(a.mass * va + b.mass * vb - p0) < 1e-6 * p0, 'momentum kept');
  assert.ok(vb - va <= CONTACT.restitution * 10 + 1e-9, `separation ${(vb - va).toFixed(2)} m/s of 10 closing`);
  // Equal masses split it evenly.
  const e = pair('ag-aurelia', 'ag-aurelia');
  e.b.pos.x = e.a.pos.x + fx * 4.7;
  e.b.pos.z = e.a.pos.z + fz * 4.7;
  e.a.vel.set(fx * 30, fz * 30);
  e.b.vel.set(fx * 20, fz * 20);
  collideCars(e.a, e.b);
  const ea = 30 - (e.a.vel.x * fx + e.a.vel.y * fz);
  const eb = e.b.vel.x * fx + e.b.vel.y * fz - 20;
  assert.ok(Math.abs(ea - eb) < 1e-9);
});

test('an off-centre hit turns a car a little; a side-swipe slows both; cars never stay inside each other', () => {
  const { a, b } = pair('ag-aurelia', 'mz-monza');
  const h = a.heading;
  const fx = Math.cos(h);
  const fz = -Math.sin(h);
  const rx = -fz;
  const rz = fx;
  // Nose of A into B's rear quarter, offset to the side.
  b.pos.x = a.pos.x + fx * 4.6 + rx * 1.3;
  b.pos.z = a.pos.z + fz * 4.6 + rz * 1.3;
  a.vel.set(fx * 32, fz * 32);
  b.vel.set(fx * 26, fz * 26);
  a.yawRate = 0;
  b.yawRate = 0;
  collideCars(a, b);
  assert.ok(Math.abs(b.yawRate) > 0.02 && Math.abs(b.yawRate) <= CONTACT.maxSpin, `yaw ${b.yawRate.toFixed(3)} rad/s`);
  // Side by side, rubbing doors at different speeds: both lose some of the difference.
  const s = pair('ag-aurelia', 'mz-monza');
  s.b.pos.x = s.a.pos.x + rx * 1.9;
  s.b.pos.z = s.a.pos.z + rz * 1.9;
  s.a.vel.set(fx * 40 + rx * 2, fz * 40 + rz * 2);
  s.b.vel.set(fx * 30 - rx * 2, fz * 30 - rz * 2);
  collideCars(s.a, s.b);
  const sa = s.a.vel.x * fx + s.a.vel.y * fz;
  const sb = s.b.vel.x * fx + s.b.vel.y * fz;
  assert.ok(sa < 40 && sb > 30, `faster ${sa.toFixed(2)}, slower ${sb.toFixed(2)}: friction drags them together`);
  assert.ok(sa > sb, 'but they do not swap speeds');
  // Two cars dropped half inside each other end up apart within a few steps, and not flung.
  const o = pair('rp1-vanta', 'kz-kestrel');
  o.b.pos.x = o.a.pos.x + fx * 2.5;
  o.b.pos.z = o.a.pos.z + fz * 2.5;
  for (let i = 0; i < 8; i++) collideCars(o.a, o.b);
  const still = boxContact(o.a.pos.x, o.a.pos.z, o.a.heading, 2.4, 0.98, o.b.pos.x, o.b.pos.z, o.b.heading, 2.4, 0.98);
  assert.ok(!still || still.depth < 0.01, `still overlapping ${still?.depth.toFixed(2)} m`);
  assert.ok(o.a.speed < 2 && o.b.speed < 2, 'no launch out of an overlap');
});

test('a car coming down from a jump over another lands beside it, not inside it', () => {
  const { a, b } = pair('tm-tempesta', 'sv-stallion');
  const h = a.heading;
  const rx = Math.sin(h);
  const rz = Math.cos(h);
  // A in the air 3 m above B, half a car width to the side, falling 6 m/s.
  a.pos.x = b.pos.x + rx * 1.0;
  a.pos.z = b.pos.z + rz * 1.0;
  a.pos.y = b.pos.y + 3.2;
  a.airborne = true;
  let worst = 0;
  for (let i = 0; i < 40 && a.pos.y > b.pos.y; i++) {
    a.pos.y -= 6 * DT;
    collideCars(a, b);
    if (Math.abs(a.pos.y - b.pos.y) < 1.8) {
      const c = boxContact(a.pos.x, a.pos.z, a.heading, a.size.halfLength, a.size.halfWidth, b.pos.x, b.pos.z, b.heading, b.size.halfLength, b.size.halfWidth);
      worst = Math.max(worst, c?.depth ?? 0);
    }
  }
  assert.ok(worst < 0.2, `landed ${worst.toFixed(2)} m inside the other car`);
  // A grounded car on a road above another (a fork zone) is left alone.
  const g = pair('tm-tempesta', 'sv-stallion');
  g.a.pos.x = g.b.pos.x + rx;
  g.a.pos.z = g.b.pos.z + rz;
  g.a.pos.y = g.b.pos.y + 2.5;
  const x0 = g.a.pos.x;
  collideCars(g.a, g.b);
  assert.equal(g.a.pos.x, x0);
});

// ---- Weight transfer ----

test('braking loads the nose (sharper turn-in), power squats the tail, cornering rolls the body; a soft SUV moves more than the open-wheeler', () => {
  const t = ring();
  const v = new Vehicle(t, carParams(carById('rb-ridgeback').stats, carById('rb-ridgeback')));
  v.reset(10, 0);
  for (let i = 0; i < 60; i++) v.step(DT, pedal(1), i * DT);
  assert.ok(v.load.pitch < -0.05, `accelerating: pitch ${v.load.pitch.toFixed(2)}`);
  v.vel.set(Math.cos(v.heading) * 40, -Math.sin(v.heading) * 40);
  for (let i = 0; i < 30; i++) v.step(DT, pedal(0, 1), i * DT);
  assert.ok(v.load.pitch > 0.5, `braking: pitch ${v.load.pitch.toFixed(2)}`);
  assert.ok(WEIGHT.turnIn > 0 && WEIGHT.tail > 0);
  // Steady left turn: roll load positive.
  const w = new Vehicle(t, carParams(carById('rb-ridgeback').stats, carById('rb-ridgeback')));
  w.reset(10, 0);
  w.vel.set(Math.cos(w.heading) * 30, -Math.sin(w.heading) * 30);
  for (let i = 0; i < 60; i++) w.step(DT, pedal(0.6, 0, -0.8), i * DT);
  assert.ok(w.load.roll > 0.1, `left turn: roll ${w.load.roll.toFixed(2)}`);
  // How far the body moves per unit of weight transfer: cg / track x softness.
  const lean = (id) => {
    const p = physicsFor(id);
    return (p.cg / p.track) * p.soft;
  };
  assert.ok(lean('rb-ridgeback') > 3 * lean('tm-tempesta'));
  assert.ok(LEAN.maxRoll < 0.1 && LEAN.maxDive < 0.06, 'gentle');
});

// ---- Surfaces and tyres ----

test('dry asphalt is the same for every tyre; rally and all-terrain tyres lose less grip off-road than slicks', () => {
  const pure = (id) => Object.fromEntries(Object.keys(SURFACES).map((k) => [k, k === id ? 1 : 0]));
  for (const tyre of Object.values(TYRES)) {
    const s = blendSurface(pure('asphalt'), {}, tyre);
    assert.equal(s.grip, 1);
    assert.equal(s.top, 1);
    assert.equal(s.drag, 0);
  }
  for (const id of Object.keys(LOOSE)) {
    const rally = blendSurface(pure(id), {}, TYRES.rally).grip;
    const terrain = blendSurface(pure(id), {}, TYRES.terrain).grip;
    const slick = blendSurface(pure(id), {}, TYRES.slick).grip;
    const perf = blendSurface(pure(id), {}, TYRES.performance).grip;
    assert.ok(rally > perf && terrain > perf && perf > slick, `${id}: rally ${rally.toFixed(2)} terrain ${terrain.toFixed(2)} perf ${perf.toFixed(2)} slick ${slick.toFixed(2)}`);
  }
  assert.equal(physicsFor('kz-kestrel').tyre, 'rally');
  assert.equal(physicsFor('rb-ridgeback').tyre, 'terrain');
  assert.equal(physicsFor('tm-tempesta').tyre, 'slick');
  for (const id of ['mz-monza', 'rpx-hyperion']) assert.equal(physicsFor(id).tyre, 'performance');
  // Every surface has its own grip, rolling drag and slide.
  const sig = new Set(Object.values(SURFACES).map((s) => `${s.grip}/${s.drag}/${s.driftGrip}`));
  assert.equal(sig.size, Object.keys(SURFACES).length);
});

test('the roadside is what is drawn there: kerbs through corners, the city shoulder paved, snow above the Alpine snow line', () => {
  const ec = new Track(EMERALD_COAST);
  const k = ec.kerbSpans[0];
  const s = (k.s0 + k.s1) / 2;
  const mix = roadsideMix(ec, s, ec.halfWidth + 0.2, surfaceMix(ec.halfWidth, ec.halfWidth + 0.2, {}));
  assert.ok(mix.kerb > 0.3, `kerb share ${mix.kerb.toFixed(2)}`);
  const nc = new Track(NEON_CITY);
  const verge = roadsideMix(nc, 100, nc.halfWidth + 2.5, surfaceMix(nc.halfWidth, nc.halfWidth + 2.5, {}));
  assert.ok(verge.pavement > 0.9 && verge.gravel === 0 && verge.grass === 0);
  const as = new Track(ALPINE_SUMMIT);
  let high = 0;
  for (let x = 0; x < as.length; x += 5) if (as.roadY(x) > as.roadY(high)) high = x;
  as.snowLine = 1e9;
  const dry = roadsideMix(as, high, as.halfWidth + 3, surfaceMix(as.halfWidth, as.halfWidth + 3, {}));
  assert.equal(dry.snow, 0);
  as.snowLine = 22; // Fresh Snowfall
  const snowy = roadsideMix(as, high, as.halfWidth + 3, surfaceMix(as.halfWidth, as.halfWidth + 3, {}));
  assert.ok(snowy.snow > 0.9, `snow ${snowy.snow.toFixed(2)}`);
});

test('downforce: the Tempesta and the Valkyrie grip harder the faster they go, nobody else', () => {
  const t = ring();
  for (const c of CARS) {
    const v = new Vehicle(t, carParams(c.stats, c));
    const at250 = v.downforceAt(69.4);
    if (c.id === 'tm-tempesta') assert.ok(Math.abs(at250 - 0.22) < 1e-9);
    else if (c.id === 'rpx-hyperion') assert.ok(Math.abs(at250 - 0.12) < 1e-9);
    else assert.equal(at250, 0);
    assert.ok(v.downforceAt(20) < at250 / 8 || at250 === 0, 'falls off with the square of speed');
  }
});

// ---- Rival drivers ----

test('rivals drive their own car with the same physics as the player', () => {
  for (const r of ALL_RIVALS) {
    const p = rivalParams(r, null, 0.5);
    assert.equal(p.phys, physicsFor(r.car), r.id);
    const car = carById(r.car);
    assert.equal(p.steerRate, statsToParams({ speed: 0, accel: 0, handling: 52 + 6 + r.stats.handling + 2, nitro: 0 }, car.feel).steerRate);
  }
  const player = playerParams(carById('mz-monza').stats, carById('mz-monza'));
  assert.equal(player.phys, physicsFor('mz-monza'));
});

test('every crew has all four personalities, every rival one', () => {
  for (const crew of [RIVALS, ALPINE_RIVALS, NEON_RIVALS]) {
    const kinds = new Set(crew.map((r) => r.personality));
    assert.deepEqual([...kinds].sort(), Object.keys(PERSONALITIES).sort());
  }
  for (const r of BOSSES) assert.ok(PERSONALITIES[r.personality], r.id);
});

test('difficulty climbs through every chapter, from an easy start to a hard finale', () => {
  // The chapter's own climb (STAGE_OFFSET moves a few stages that are harder or easier than
  // their place says, for other reasons: the mode, the grid, the rivals' cars).
  for (const [id, off] of Object.entries(STAGE_OFFSET)) {
    assert.ok(STAGES.some((s) => s.stageId === id) && Math.abs(off) <= 0.9, id);
  }
  for (const chapterId of Object.keys(CHAPTER_LEVELS)) {
    const stages = STAGES.filter((s) => s.chapterId === chapterId && RIVAL_SETS[s.rivalSet].rivals.length && s.gameMode !== 'BossDuel');
    let last = -1;
    for (const s of stages) {
      const l = stageLevel({ ...s, stageId: null }, 0.5);
      assert.ok(l >= last, `${s.stageId} ${l}`);
      last = l;
    }
  }
  const first = levelProfile(stageLevel(STAGES[0], RIVAL_SETS[STAGES[0].rivalSet].difficulty));
  const late = levelProfile(stageLevel(STAGES.find((s) => s.stageId === 'nc-19'), RIVAL_SETS['neon-elite'].difficulty));
  assert.ok(first.pace < late.pace && first.mistakes > late.mistakes && first.consistency > late.consistency);
});

function lapWith(level, seed, playerGap = 0) {
  const track = new Track(EMERALD_COAST);
  const r = RIVALS[2];
  const v = new Vehicle(track, rivalParams(r, null, 0.5));
  v.reset(0, 0);
  const ai = new AIDriver(v, track, { aggression: r.aggression, skill: r.skill, laneBias: r.laneBias, rand: mulberry32(seed), personality: r.personality, level });
  const ctx = { time: 0, cars: [], props: { items: [] }, racing: true, playerGap, rival: null };
  const inputs = [];
  for (let i = 0; i < 60 / DT; i++) {
    ctx.time = i * DT;
    const inp = ai.update(DT, ctx);
    if (i % 30 === 0) inputs.push(`${inp.steer.toFixed(4)}/${inp.throttle}/${inp.brake}`);
    v.step(DT, inp, ctx.time);
  }
  return { ai, v, inputs };
}

test('no rubber band: a rival drives exactly the same whether the player is far ahead or far behind', () => {
  const a = lapWith(0.5, 3, 300);
  const b = lapWith(0.5, 3, -300);
  assert.deepEqual(a.inputs, b.inputs);
});

test('human mistakes: an early-career rival gets corners wrong more often than a late one, and both still race', () => {
  let low = 0;
  let high = 0;
  for (let seed = 1; seed <= 6; seed++) {
    low += lapWith(0, seed).ai.mistakes;
    high += lapWith(1, seed).ai.mistakes;
  }
  assert.ok(low > high * 1.5, `mistakes: level 0 ${low}, level 1 ${high}`);
  assert.ok(low > 0);
  const r = lapWith(0.5, 1);
  assert.ok(r.v.mainProj.s > 1500 || r.v.speed > 20, 'still lapping');
});

test('rivals leave the line a moment after the green light', () => {
  const track = new Track(EMERALD_COAST);
  const r = RIVALS[0];
  const v = new Vehicle(track, rivalParams(r, null, 0.5));
  v.reset(0, 0);
  const ai = rivalDriver(v, track, r, { stage: STAGES[0], difficulty: 0.2, rand: mulberry32(5) });
  const ctx = { time: 0, cars: [], props: { items: [] }, racing: true, playerGap: 0, rival: null };
  assert.equal(ai.update(DT, ctx).throttle, 0);
  for (let i = 0; i < 90; i++) ai.update(DT, ctx);
  assert.equal(ai.update(DT, ctx).throttle, 1);
});

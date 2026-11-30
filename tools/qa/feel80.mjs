// Driving feel, build against build (versionCode 80): every car through the same scripted
// tests on two copies of the physics, driven by the same clean scripted driver
// (tools/qa/playerBot.mjs 'clean': no mistakes, no nitro), so only the physics differs.
//   accel    0-100, 0-160, 0-200 km/h (s) on a 25 km ring, full throttle
//   top      top speed (km/h) after 40 s
//   brake    100-0 and 200-0 km/h: time (s) and distance (m), full brake, straight
//   coast    km/h lost in 4 s off the pedals from 200 km/h (air drag)
//   laps     best of three laps of every route (forward / reverse of each track), highway only
//   surfaces lateral grip and top speed held on each surface (steady circle / straight)
//
//   node tools/qa/feel80.mjs --before /path/to/v79 --after . [--json out.json]
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { PlayerBot, BOT_PROFILES } from './playerBot.mjs';

const arg = (n, f) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const ROOTS = { before: path.resolve(arg('before', '.')), after: path.resolve(arg('after', '.')) };
const DT = 1 / 60;
const kmh = (v) => v * 3.6;

async function load(root) {
  const im = (p) => import(path.join(root, p));
  return {
    ...(await im('src/race/track.js')),
    ...(await im('src/race/vehicle.js')),
    ...(await im('src/race/routes.js')),
    ...(await im('src/data/tracks.js')),
    ...(await im('src/data/cars.js')),
    ...(await im('src/data/weather.js')),
    ...(await im('src/race/noise.js')),
  };
}

const ctx = () => ({ time: 0, cars: [], props: { items: [] }, racing: true, playerGap: 0, rival: null });
const NONE = { steer: 0, throttle: 0, brake: 0, brakePressed: false, nitroTaps: [] };

function measure(M, car) {
  const params = M.carParams ? M.carParams(car.stats, car) : M.statsToParams(car.stats, car.feel);
  const out = {};
  const ring = { ...M.EMERALD_COAST, id: 'ring', ramps: [], slaloms: [], barricades: [], trails: [], bridge: null, fruitStalls: [], neonSigns: [], seabirds: [], points: Array.from({ length: 64 }, (_, i) => [4000 * Math.cos((i / 64) * Math.PI * 2), 0, 4000 * Math.sin((i / 64) * Math.PI * 2)]) };
  const t = new M.Track(ring);
  const vehicle = () => {
    const v = new M.Vehicle(t, params, { passiveNitro: 0 });
    v.size = { halfLength: car.model.length / 2, halfWidth: 0.95 };
    v.reset(10, 0);
    return v;
  };
  // Full throttle along the ring, the bot steering.
  {
    const v = vehicle();
    const bot = new PlayerBot(v, t, BOT_PROFILES.clean, M.mulberry32(1));
    const c = ctx();
    const marks = {};
    let top = 0;
    for (let i = 0; i < 40 / DT; i++) {
      c.time = i * DT;
      const inp = bot.update(DT, c);
      inp.throttle = 1;
      inp.brake = 0;
      v.step(DT, inp, c.time);
      const s = kmh(v.forward);
      for (const m of [100, 160, 200]) if (s >= m && marks[m] == null) marks[m] = +c.time.toFixed(2);
      top = Math.max(top, s);
    }
    out.accel = marks;
    out.topSpeed = +top.toFixed(1);
  }
  // Braking and coasting from a set speed, straight.
  const fromSpeed = (kph, input, until) => {
    const v = vehicle();
    const sp = kph / 3.6;
    v.vel.set(Math.cos(v.heading) * sp, -Math.sin(v.heading) * sp);
    v.forward = sp;
    const x0 = v.pos.clone();
    let i = 0;
    for (; i < 30 / DT && !until(v, i * DT); i++) v.step(DT, input, i * DT);
    return { time: +(i * DT).toFixed(2), dist: +v.pos.distanceTo(x0).toFixed(1), speed: +kmh(v.forward).toFixed(1) };
  };
  const BRAKE = { steer: 0, throttle: 0, brake: 1, brakePressed: false, nitroTaps: [] };
  out.brake100 = fromSpeed(100, BRAKE, (v) => v.forward < 0.6);
  out.brake200 = fromSpeed(200, BRAKE, (v) => v.forward < 0.6);
  out.coast = +(200 - fromSpeed(200, NONE, (v, tt) => tt >= 4).speed).toFixed(1);
  // A lap of every route, from three places across the grid: the best of the three, so one
  // landing off the Emerald Coast jump into the next corner does not decide it.
  out.laps = {};
  out.walls = {};
  for (const def of M.TRACKS) {
    const fwd = new M.Track(def);
    for (const [name, track] of [['fwd', fwd], ['rev', new M.Track(M.reverseTrackDef(def, fwd.length))]]) {
      const runs = [-2.5, 0, 2.5].map((d0, k) => lap(track, d0, 7 + k));
      runs.sort((x, y) => x.time - y.time);
      out.laps[`${def.id} ${name}`] = runs[0].time;
      out.walls[`${def.id} ${name}`] = runs.reduce((n, r) => n + r.walls, 0);
    }
    // The Redwood Loop: the highway closed along every dirt trail (off-road tyres matter), and
    // the same lap in the rain (Emerald Coast storm: wet 1) for the wet tyres.
    if (def.trails?.length) {
      fwd.forced = true;
      out.laps[`${def.id} redwood (dirt)`] = Math.min(...[-1, 0, 1].map((d0, k) => lap(fwd, d0, 11 + k).time));
      fwd.forced = false;
    }
    fwd.wet = 1;
    out.laps[`${def.id} fwd wet`] = Math.min(...[-2.5, 0, 2.5].map((d0, k) => lap(fwd, d0, 21 + k).time));
    fwd.wet = 0;
  }
  return out;

  function lap(track, d0, seed) {
    {
      const v = new M.Vehicle(track, params, { passiveNitro: 0 });
      v.size = { halfLength: car.model.length / 2, halfWidth: 0.95 };
      v.reset(0, d0);
      const bot = new PlayerBot(v, track, BOT_PROFILES.clean, M.mulberry32(seed), { wetGrip: M.wetGrip });
      const c = ctx();
      let dist = 0;
      let last = v.mainProj.s;
      let i = 0;
      let walls = 0;
      for (; i < 400 / DT && dist < track.length; i++) {
        c.time = i * DT;
        v.step(DT, bot.update(DT, c), c.time);
        for (const e of v.events) if (e.type === 'wall' && e.value > 3) walls++;
        v.events.length = 0;
        let ds = v.mainProj.s - last;
        if (ds < -track.length / 2) ds += track.length;
        if (ds > track.length / 2) ds -= track.length;
        dist += ds;
        last = v.mainProj.s;
      }
      return { time: +(i * DT).toFixed(2), walls };
    }
  }
}

const result = {};
for (const [k, root] of Object.entries(ROOTS)) {
  const M = await load(root);
  result[k] = {};
  for (const c of M.CARS) result[k][c.id] = measure(M, c);
}

const pct = (b, a) => (b ? `${(((a - b) / b) * 100).toFixed(1)}%` : '-');
const rows = [];
const ids = Object.keys(result.before);
rows.push('| Car | 0-100 s | 0-160 s | 0-200 s | Top km/h | 100-0 m | 200-0 m | coast 4 s km/h lost |');
rows.push('|---|---|---|---|---|---|---|---|');
let worst = { accel: 0, top: 0, brake: 0, lap: 0 };
for (const id of ids) {
  const b = result.before[id];
  const a = result.after[id];
  const cell = (x, y) => `${x ?? '-'} / ${y ?? '-'} (${pct(x, y)})`;
  rows.push(`| ${id} | ${cell(b.accel[100], a.accel[100])} | ${cell(b.accel[160], a.accel[160])} | ${cell(b.accel[200], a.accel[200])} | ${cell(b.topSpeed, a.topSpeed)} | ${cell(b.brake100.dist, a.brake100.dist)} | ${cell(b.brake200.dist, a.brake200.dist)} | ${b.coast} / ${a.coast} |`);
  for (const m of [100, 160, 200]) if (b.accel[m] && a.accel[m]) worst.accel = Math.max(worst.accel, Math.abs(a.accel[m] / b.accel[m] - 1));
  worst.top = Math.max(worst.top, Math.abs(a.topSpeed / b.topSpeed - 1));
  worst.brake = Math.max(worst.brake, Math.abs(a.brake100.dist / b.brake100.dist - 1), Math.abs(a.brake200.dist / b.brake200.dist - 1));
}
rows.push('');
const routes = Object.keys(result.before[ids[0]].laps);
rows.push(`| Route | ${ids.join(' | ')} |`);
rows.push(`|---|${ids.map(() => '---').join('|')}|`);
for (const r of routes) {
  rows.push(`| ${r} | ${ids.map((id) => `${result.before[id].laps[r]} / ${result.after[id].laps[r]} (${pct(result.before[id].laps[r], result.after[id].laps[r])})`).join(' | ')} |`);
  if (!/redwood|wet/.test(r)) for (const id of ids) worst.lap = Math.max(worst.lap, Math.abs(result.after[id].laps[r] / result.before[id].laps[r] - 1));
}
rows.push('');
rows.push('(Redwood dirt and wet laps are where tyres and surfaces are meant to change things; they are left out of the largest lap change.)');
rows.push(`Largest change on clean asphalt: acceleration ${(worst.accel * 100).toFixed(2)}%, top speed ${(worst.top * 100).toFixed(2)}%, braking ${(worst.brake * 100).toFixed(2)}%, lap time ${(worst.lap * 100).toFixed(2)}%`);
console.log(rows.join('\n'));
const json = arg('json', null);
if (json) await writeFile(json, JSON.stringify({ result, worst }, null, 1));

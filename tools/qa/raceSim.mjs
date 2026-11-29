// Win-rate harness: races every career stage with rivals (Classic, Elimination, Boss Duel) in
// node, physics and AI only, the player's car driven by a scripted player bot
// (tools/qa/playerBot.mjs). It rebuilds what Race.js does for a race: the route, the weather's
// wet road and black ice, the grid, the rivals' params and drivers, slipstream, car contact,
// laps and the mode's rules. No rendering, so ~1-3 s per race.
//
//   node tools/qa/raceSim.mjs --root . --bot average --runs 6 [--stages ec-01,ec-20] [--json out.json]
//
// The player car per chapter follows what a player owns by then (two cars each, alternating):
// Emerald Coast Lumen EV / Kestrel, Alpine Stallion / Ridgeback, Neon City Aurelia / Vipera,
// with the upgrades a player has by then (--upgrades, levels per chapter, default 0,1,2).
import path from 'node:path';
import { writeFile, access } from 'node:fs/promises';
import { PlayerBot, BOT_PROFILES } from './playerBot.mjs';

const arg = (n, f) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const ROOT = path.resolve(arg('root', '.'));
const BOT = arg('bot', 'average');
const RUNS = +arg('runs', 6);
const ONLY = arg('stages', '') ? arg('stages', '').split(',') : null;
const SEED = +arg('seed', 1);
const DT = 1 / 60;

const im = (p) => import(path.join(ROOT, p));
const exists = (p) => access(path.join(ROOT, p)).then(() => true, () => false);

const M = {
  ...(await im('src/race/track.js')),
  ...(await im('src/race/vehicle.js')),
  ...(await im('src/race/ai.js')),
  ...(await im('src/race/routes.js')),
  ...(await im('src/race/course.js')),
  ...(await im('src/race/contact.js')),
  ...(await im('src/race/modes/rules.js')),
  ...(await im('src/race/noise.js')),
  ...(await im('src/data/tracks.js')),
  ...(await im('src/data/cars.js')),
  ...(await im('src/data/career.js')),
  ...(await im('src/data/rivals.js')),
  ...(await im('src/data/catalog.js')),
  ...(await im('src/data/weather.js')),
};
const G = (await exists('src/race/grid.js')) ? await im('src/race/grid.js') : null;
// --tune '{"LEVEL_RANGE":{"pace":[0.9,1]}}': try other difficulty numbers without editing the
// source (the exported tables are patched in place).
if (arg('tune', '')) {
  const D = await im('src/race/difficulty.js');
  for (const [k, v] of Object.entries(JSON.parse(arg('tune', '')))) {
    if (D[k] && typeof D[k] === 'object') Object.assign(D[k], v);
    else console.warn('tune: no table', k);
  }
}

// Body size on the ground (m): length from the roster, width from the race models.
const WIDTH = { 'rp1-vanta': 1.9, 'kz-kestrel': 1.82, 'sv-stallion': 1.95, 'rb-ridgeback': 2.0, 'ag-aurelia': 1.9, 'mz-monza': 1.95, 'tm-tempesta': 1.9, 'rpx-hyperion': 2.0 };
// Upgrade levels the bot's car has in every stat by each chapter (a typical career: none on the
// coast, a couple by the Alpine pass, more in the city). Rivals scale with them (grid.js).
const UPGRADES = Object.fromEntries(['emerald-coast', 'alpine-summit', 'neon-city'].map((c, i) => [c, +(arg('upgrades', '0,1,2').split(',')[i] ?? 0)]));
const PLAYER_CARS = { 'emerald-coast': ['rp1-vanta', 'kz-kestrel'], 'alpine-summit': ['sv-stallion', 'rb-ridgeback'], 'neon-city': ['ag-aurelia', 'mz-monza'] };

const tracks = new Map();
function trackFor(seg) {
  const key = `${seg.trackId}:${seg.reverse ? 'r' : 'f'}`;
  if (!tracks.has(key)) {
    const def = M.TRACKS.find((d) => d.id === seg.trackId);
    let fwd = tracks.get(`${seg.trackId}:f`);
    if (!fwd) {
      fwd = new M.Track(def);
      fwd.puddleList = M.generatePuddles(fwd);
      tracks.set(`${seg.trackId}:f`, fwd);
    }
    if (seg.reverse) {
      const t = new M.Track(M.reverseTrackDef(def, fwd.length));
      t.puddleList = M.reversePuddles(fwd.puddleList, t.length);
      tracks.set(key, t);
    }
  }
  return { track: tracks.get(key), def: M.TRACKS.find((d) => d.id === seg.trackId) };
}

function applyWeather(track, def, w) {
  track.setPuddles(w.wet >= 0.5 ? track.puddleList : []);
  track.wet = w.wet;
  track.iceLevel = track.iceSpans.length ? Math.max(def.iceBase ?? 0, w.ice ?? 0) : 0;
  if ('snow' in track || G) track.weather = w;
}

const byPosition = (a, b) => b.progress - a.progress;

export function runStage(stage, playerCarId, botName, seed) {
  const seg = M.TRACK_SEGMENTS[stage.trackSegment];
  const { track, def } = trackFor(seg);
  track.forced = Boolean(seg.forced);
  const weather = M.WEATHER[stage.weatherPreset] ?? M.WEATHER.Midday;
  applyWeather(track, def, weather);
  const course = M.courseFor(stage, track.length);
  const set = M.RIVAL_SETS[stage.rivalSet];
  const mode = { id: stage.gameMode, difficulty: set.difficulty, draft: stage.gameMode === 'BossDuel' ? 2.2 : 1 };
  const rivals = set.rivals.map(M.rivalById);
  const rand = M.mulberry32(seed);
  const car = M.carById(playerCarId);
  const stats = { ...car.stats };
  for (const k of Object.keys(stats)) stats[k] = Math.min(100, stats[k] + UPGRADES[stage.chapterId] * Math.min(M.STAT_PER_LEVEL, (100 - car.stats[k]) / 5));
  const racers = [{ isPlayer: true, car: car.id, stats }, ...rivals.map((r) => ({ ...r, isPlayer: false }))];
  const n = racers.length;
  const order = rivals.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const duel = mode.id === 'BossDuel';
  const upgradeBoost = Math.max(0, (stats.speed + stats.accel + stats.handling + stats.nitro - 200) / 4) * 0.45;
  const boost = upgradeBoost + mode.difficulty * 4;
  racers.forEach((r, idx) => {
    const slot = duel ? (r.isPlayer ? 1 : 0) : r.isPlayer ? n - 1 : order[idx - 1];
    const back = 14 + Math.max(0, Math.floor(slot / 2)) * 11;
    const s = track.wrapS(course.startS - back);
    const d = slot < 0 ? 0 : slot % 2 ? 4.2 : -4.2;
    let params;
    if (G) params = r.isPlayer ? G.playerParams(stats, car) : G.rivalParams(r, stats, mode.difficulty);
    else if (r.isPlayer) params = M.statsToParams(stats, car.feel);
    else params = M.statsToParams({ speed: M.BASE_STATS.speed + r.stats.speed + boost, nitro: M.BASE_STATS.nitro + r.stats.nitro + boost, handling: M.BASE_STATS.handling + r.stats.handling + boost, accel: M.BASE_STATS.accel + r.stats.accel + boost });
    r.vehicle = new M.Vehicle(track, params, { passiveNitro: r.isPlayer ? 0.6 : 3.2, skills: r.isPlayer });
    const cid = r.isPlayer ? car.id : r.car;
    const len = M.carById(cid).model.length;
    r.vehicle.size = { halfLength: len / 2, halfWidth: WIDTH[cid] / 2 };
    r.vehicle.reset(s, d);
    if (r.isPlayer) r.ai = new PlayerBot(r.vehicle, track, BOT_PROFILES[botName], rand, { wetGrip: M.wetGrip });
    else if (G) {
      r.ai = G.rivalDriver(r.vehicle, track, r, { stage, difficulty: mode.difficulty, rand, duel });
      if (r.ai.nitroRate) r.vehicle.passiveNitro = r.ai.nitroRate;
    }
    else r.ai = new M.AIDriver(r.vehicle, track, { aggression: r.aggression, skill: Math.min(1, r.skill + mode.difficulty * 0.01), laneBias: r.laneBias, rand, duel });
    r.dist = -back;
    r.lastS = r.vehicle.proj.s;
    r.progress = r.dist;
    r.finished = false;
    r.out = false;
    r.finishTime = 0;
  });
  const player = racers[0];
  const ctx = { time: 0, cars: null, props: { items: [] }, racing: true, playerGap: 0, rival: player.vehicle };
  const L = track.length;
  const elim = mode.id === 'Elimination' ? new M.EliminationTimer(M.ELIMINATION.interval) : null;
  let time = 0;
  let stuck = 0;
  let result = null;
  const stats2 = { bumps: 0, playerBumps: 0, recoveries: 0 };
  const active = [];
  const limitT = Number.isFinite(course.distance) ? (course.distance / 20) + 60 : 400;
  while (!result && time < limitT) {
    active.length = 0;
    for (const r of racers) if (!r.out) active.push(r);
    ctx.time = time;
    ctx.cars = active;
    for (const r of active) {
      ctx.playerGap = r.isPlayer ? 0 : player.progress - r.progress;
      const input = r.ai.update(DT, ctx);
      r.vehicle.step(DT, input, time);
    }
    // Slipstream (Race.applyDraft).
    for (const r of active) {
      const v = r.vehicle;
      if (v.airborne) continue;
      let best = 0;
      for (const o of active) {
        if (o === r) continue;
        best = Math.max(best, M.draftFactor(track.delta(v.proj.s, o.vehicle.proj.s), o.vehicle.proj.d - v.proj.d, v.speed));
      }
      if (!best) continue;
      const a = M.DRAFT.accel * mode.draft * best * DT;
      v.vel.x += Math.cos(v.heading) * a;
      v.vel.y -= Math.sin(v.heading) * a;
    }
    for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) M.collideCars(active[i].vehicle, active[j].vehicle);
    for (const r of active) {
      for (const e of r.vehicle.events) {
        if (e.type === 'bump') {
          r.lastBump = time;
          stats2.bumps += 0.5;
          if (r.isPlayer) stats2.playerBumps += 1;
        } else if (r.isPlayer && (e.type === 'driftStart' || e.type === 'perfectExit' || e.type === 'blue' || e.type === 'pulse')) stats2[e.type] = (stats2[e.type] ?? 0) + 1;
        else if (!r.isPlayer && e.type === 'blue') stats2.rivalBlue = (stats2.rivalBlue ?? 0) + 1 / (n - 1);
      }
      r.vehicle.events.length = 0;
    }
    // Cars off the edge of the tarmac (the verge, between the road and the wall), and how many
    // of those frames came within 1.5 s of a knock from another car.
    for (const r of active) {
      const v = r.vehicle;
      if (v.airborne || v.trail || v.zone || Math.abs(v.proj.d) < track.halfWidth + 0.5) continue;
      stats2.verge = (stats2.verge ?? 0) + DT;
      if (r.isPlayer) stats2.vergePlayer = (stats2.vergePlayer ?? 0) + DT;
      if (process.env.VERGE_DEBUG && !r.isPlayer) {
        const a = r.ai;
        const key = [a.mistakeKind && a.mistake ? a.mistakeKind : '-', a.passSide ? 'pass' : '-', a.defendT > 0 ? 'def' : '-', a.recoverT > 0 ? 'rec' : '-', Math.round(v.proj.s / 50) * 50].join(' ');
        (globalThis.VD ??= new Map()).set(key, (globalThis.VD.get(key) ?? 0) + DT);
      }
      if (time - (r.lastBump ?? -9) < 1.5) stats2.vergeBump = (stats2.vergeBump ?? 0) + DT;
    }
    time += DT;
    if (process.env.TRACE && Math.abs(time % 10) < DT) console.error(time.toFixed(0), racers.map((r) => `${r.isPlayer ? 'P' : r.id}:${Math.round(r.dist)}/${Math.round(r.vehicle.forward * 3.6)}${r.vehicle.surface[0]}`).join(' '));
    // Progress, laps, finish.
    for (const r of racers) {
      const s = r.vehicle.proj.s;
      if (r.out) continue;
      let ds = s - r.lastS;
      if (ds < -L / 2) ds += L;
      else if (ds > L / 2) ds -= L;
      r.lastS = s;
      r.dist += ds;
      if (!r.finished && r.dist >= course.distance) {
        r.finished = true;
        r.finishTime = time;
        r.place = racers.filter((x) => x.finished).length;
        if (r.isPlayer) result = { position: r.place, time };
      }
      r.progress = r.finished ? course.distance + 1e6 - r.finishTime : r.dist;
    }
    // Player safety net (Race.watchPlayer): pinned for 3 s or wrong way for 4 s.
    const pv = player.vehicle;
    stuck = pv.speed < 2 ? stuck + DT : 0;
    if (stuck > 3 || pv.wrongWay > 4) {
      stuck = 0;
      stats2.recoveries += 1;
      const p = pv.proj;
      pv.recover(p.s, p.trail ? 0 : Math.max(-4, Math.min(4, p.d)));
    }
    if (elim && elim.tick(DT)) {
      const alive = racers.filter((r) => !r.out).sort(byPosition);
      const out = M.pickEliminated(alive);
      if (out) {
        out.out = true;
        if (out.isPlayer) result = { position: alive.length, time };
        else if (alive.length - 1 === 1) result = { position: 1, time };
      }
    }
  }
  if (!result) {
    const sorted = racers.filter((r) => !r.out).sort(byPosition);
    result = { position: sorted.indexOf(player) + 1, time, timeout: true };
  }
  // Seconds between the player and the best rival at the moment the player's run ended
  // (+ = the player was ahead), from distance at the player's speed.
  const best = racers.filter((r) => !r.isPlayer).sort(byPosition)[0];
  const bestDist = best.finished ? course.distance + (time - best.finishTime) * best.vehicle.speed : best.dist;
  result.gap = +((player.dist - bestDist) / Math.max(15, player.vehicle.speed)).toFixed(2);
  Object.assign(result, stats2);
  return result;
}

export const BANDS = { 'emerald-coast': 'early', 'alpine-summit': 'middle', 'neon-city': 'late' };

async function main() {
  const stages = M.STAGES.filter((s) => !M.GAME_MODES[s.gameMode].solo && (!ONLY || ONLY.includes(s.stageId)));
  const out = { root: ROOT, bot: BOT, runs: RUNS, stages: {} };
  for (const st of stages) {
    const cars = PLAYER_CARS[st.chapterId];
    const res = [];
    for (let k = 0; k < RUNS; k++) res.push({ car: cars[k % 2], ...runStage(st, cars[k % 2], BOT, SEED * 1000 + st.index * 37 + k) });
    const wins = res.filter((r) => r.position === 1).length;
    const podiums = res.filter((r) => r.position <= 3).length;
    out.stages[st.stageId] = { mode: st.gameMode, band: BANDS[st.chapterId], wins, podiums, runs: RUNS, pos: res.map((r) => r.position), gap: +(res.reduce((a, r) => a + r.gap, 0) / RUNS).toFixed(2), bumps: +(res.reduce((a, r) => a + r.playerBumps, 0) / RUNS).toFixed(1), recov: res.reduce((a, r) => a + r.recoveries, 0), verge: +res.reduce((a, r) => a + (r.verge ?? 0), 0).toFixed(1), vergeBump: +res.reduce((a, r) => a + (r.vergeBump ?? 0), 0).toFixed(1), vergePlayer: +res.reduce((a, r) => a + (r.vergePlayer ?? 0), 0).toFixed(1) };
    console.log(st.stageId, st.gameMode.padEnd(11), `${wins}/${RUNS}`, res.map((r) => r.position).join(''), 'gap', out.stages[st.stageId].gap, 'bumps', out.stages[st.stageId].bumps, 'recov', out.stages[st.stageId].recov, 'verge', out.stages[st.stageId].verge, out.stages[st.stageId].vergeBump, out.stages[st.stageId].vergePlayer);
  }
  const bands = {};
  for (const s of Object.values(out.stages)) {
    const b = (bands[s.band] ??= { wins: 0, podiums: 0, runs: 0 });
    b.wins += s.wins;
    b.podiums += s.podiums;
    b.runs += s.runs;
  }
  for (const [k, b] of Object.entries(bands)) console.log(k, `${b.wins}/${b.runs}`, `${Math.round((100 * b.wins) / b.runs)}%`);
  out.bands = bands;
  if (arg('json', '')) await writeFile(arg('json', ''), JSON.stringify(out, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
if (globalThis.VD) console.error([...globalThis.VD].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${k}: ${v.toFixed(1)}`).join("\n"));

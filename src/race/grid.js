// Who races with what (versionCode 80): the params of every car on the grid and the driver of
// every rival, in one place so the race (Race.js) and the node harnesses (tools/qa/raceSim.mjs)
// build exactly the same field. Every car, player or rival, is the same Vehicle with its own
// car's feel, mass, weight, tyres and aero (vehicle.js carParams): rivals use the same physics
// as the player. Pure, for the tests.
import { carParams } from './vehicle.js';
import { AIDriver } from './ai.js';
import { stageLevel } from './difficulty.js';
import { carById } from '../data/cars.js';
import { BASE_STATS as BASE } from '../data/catalog.js';

// Rivals scale a little with the player's upgrades (so races stay close in any car) and with
// how hard the stage's rival set pushes. Unchanged since before versionCode 80.
export function rivalBoost(playerStats, difficulty) {
  const upgrade = playerStats ? Math.max(0, (playerStats.speed + playerStats.accel + playerStats.handling + playerStats.nitro - 200) / 4) * 0.45 : 0;
  return upgrade + difficulty * 4;
}

export function playerParams(stats, car) {
  return carParams(stats ?? BASE, car);
}

// A rival's stats: the starter baseline plus its own offsets plus the boost, in its own car.
export function rivalParams(rival, playerStats, difficulty) {
  const boost = rivalBoost(playerStats, difficulty);
  return carParams(
    {
      speed: BASE.speed + rival.stats.speed + boost,
      nitro: BASE.nitro + rival.stats.nitro + boost,
      handling: BASE.handling + rival.stats.handling + boost,
      accel: BASE.accel + rival.stats.accel + boost,
    },
    carById(rival.car)
  );
}

// The rival's driver for this stage: its personality (data/rivals.js) at the stage's level
// (race/difficulty.js), the boss a step above the field.
export function rivalDriver(vehicle, track, rival, { stage = null, difficulty = 0, rand = Math.random, duel = false } = {}) {
  const level = stageLevel(stage, difficulty, { boss: duel || Boolean(rival.title) });
  return new AIDriver(vehicle, track, { aggression: rival.aggression, skill: Math.min(1, rival.skill + difficulty * 0.01), laneBias: rival.laneBias, rand, duel, personality: rival.personality, level });
}

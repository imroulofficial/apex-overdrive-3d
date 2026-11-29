// How hard the rivals drive on each career stage (versionCode 80). The 60 stages run from the
// first Emerald Coast race to the Neon City finale; how far along a stage is (0..1) sets the
// field's level, and the rival set's own difficulty (data/rivals.js, rookie/pro/elite)
// nudges it within the chapter. The level changes how the rivals drive, never their cars or
// the rules:
//   pace         share of the corner speed the track allows that they dare to carry
//   mistakes     how often they get a corner wrong (running wide, braking late, a slide, a
//                missed apex), x the personality's own rate
//   consistency  how much their braking points and lines wander corner to corner (lower =
//                tighter)
//   reaction     x the personality's reaction time
//   aggression   x how hard they pass, defend and use nitro
//   nitro        how well they use it (straights only, the Pulse double tap)
// No rubber band: a rival never speeds up because the player is ahead or slows down because
// the player is behind. Early stages are beatable because the drivers are slower and make
// more mistakes, late ones are hard because they are quick, tidy and fight back.
// Pure, for the tests and tools/qa/raceSim.mjs.

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// Level 0 (the first race) and level 1 (the finale).
export const LEVEL_RANGE = {
  pace: [0.86, 1.0],
  mistakes: [2.2, 0.45],
  consistency: [1.6, 0.6],
  reaction: [1.35, 0.8],
  aggression: [0.7, 1.15],
  nitro: [0.35, 1.0],
};
// How the level climbs with progress (an exponent on 0..1: > 1 keeps the start gentle).
export const LEVEL_CURVE = 1.25;
// How much the rival set's difficulty (0..1 inside its chapter) adds or takes away.
export const SET_WEIGHT = 0.12;
// Boss races: the champion of each region drives a step above the stage around it.
export const BOSS_STEP = 0.1;

// 0..1 along the career: stage index over the last index.
export function stageProgress(stage, total = 60) {
  if (!stage || !Number.isFinite(stage.index)) return 0.5;
  return clamp01(stage.index / Math.max(1, total - 1));
}

// The level (0..1) of a stage's field.
export function stageLevel(stage, setDifficulty = 0.5, { boss = false, total = 60 } = {}) {
  const p = stageProgress(stage, total) ** LEVEL_CURVE;
  return clamp01(p + (setDifficulty - 0.5) * SET_WEIGHT + (boss ? BOSS_STEP : 0));
}

// The driving numbers for a level.
export function levelProfile(level) {
  const t = clamp01(level);
  const out = { level: t };
  for (const [k, [a, b]] of Object.entries(LEVEL_RANGE)) out[k] = lerp(a, b, t);
  return out;
}

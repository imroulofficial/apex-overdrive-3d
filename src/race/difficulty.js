// How hard the rivals drive on each career stage (versionCode 80). The 60 stages run from the
// first Emerald Coast race to the Neon City finale; how far along its chapter a stage is sets
// the field's level (CHAPTER_LEVELS), and the rival set's own difficulty (data/rivals.js,
// rookie/pro/elite) nudges it. The level changes how the rivals drive, never their cars or
// the rules:
//   pace         share of the corner speed the track allows that they dare to carry
//   mistakes     how often they get a corner wrong (running wide, braking late, a slide, a
//                missed apex), x the personality's own rate
//   consistency  how much their braking points and lines wander corner to corner (lower =
//                tighter)
//   reaction     x the personality's reaction time
//   aggression   x how hard they pass, defend and use nitro
//   nitro        how well they use it (straights only, the Pulse double tap)
//   nitroRate    nitro points a second their bar fills while racing (the player's fills at 0.6
//                plus what drifts, smashes and Perfect Exits earn; 3.2 is the pre-v80 rate)
// No rubber band: a rival never speeds up because the player is ahead or slows down because
// the player is behind. Early stages are beatable because the drivers are slower and make
// more mistakes, late ones are hard because they are quick, tidy and fight back.
// Pure, for the tests and tools/qa/raceSim.mjs.

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// Level 0 (the first race) and level 1 (the finale).
export const LEVEL_RANGE = {
  pace: [0.85, 1.0],
  mistakes: [2.2, 0.45],
  consistency: [1.6, 0.6],
  reaction: [1.35, 0.8],
  aggression: [0.7, 1.15],
  nitro: [0.35, 1.0],
  nitroRate: [1.9, 3.2],
};
// The level over each chapter, first stage to last. Every chapter's crew drives faster cars
// than the one before (data/rivals.js stats), so a new chapter's level starts a little below
// where the last one ended and the challenge still climbs smoothly. Unknown chapters (tests)
// run across the whole range by stage index.
export const CHAPTER_LEVELS = {
  'emerald-coast': [0.0, 0.15],
  'alpine-summit': [0.5, 0.83],
  'neon-city': [0.52, 0.94],
};
// How the level climbs inside a chapter (an exponent on 0..1: > 1 keeps the start gentle).
export const LEVEL_CURVE = 1.2;
// How much the rival set's difficulty (0..1 inside its chapter) adds or takes away.
export const SET_WEIGHT = 0.1;
// Boss Duels: how far each region's champion drives above (+) or below (-) the level of its
// stage. The champions' cars are much stronger than their crews' (data/rivals.js BOSSES), so
// the later bosses already have the edge in a straight line and need less of it in the corners.
export const BOSS_STEP = { 'emerald-coast': 0.23, 'alpine-summit': -0.38, 'neon-city': -0.32 };

// A few stages are much harder than their place in the chapter says (a 30 s sprint from the
// back of the grid, a field of the chapter's fastest cars): their level is moved by this much
// so every stage stays winnable (tools/qa/raceSim.mjs: the average bot wins at least ~20% of
// every stage, the good bot at least ~50%). Three easy Neon stages go up a little so the late
// band stays inside its 30-45% target.
export const STAGE_OFFSET = {
  'ec-11': -0.2,
  'as-06': -0.06,
  'as-17': -0.29,
  'as-19': -0.13,
  'nc-01': 0.12,
  'nc-04': -0.24,
  'nc-05': 0.04,
  'nc-06': 0.12,
  'nc-09': -0.84,
  'nc-11': -0.165,
  'nc-14': -0.21,
  'nc-15': -0.31,
  'nc-17': -0.205,
  'nc-19': -0.27,
  'nc-20': -0.09,
};
export const MIN_LEVEL = -0.4;

// 0..1 along the career: stage index over the last index.
export function stageProgress(stage, total = 60) {
  if (!stage || !Number.isFinite(stage.index)) return 0.5;
  return clamp01(stage.index / Math.max(1, total - 1));
}

// The level (0..1) of a stage's field.
export function stageLevel(stage, setDifficulty = 0.5, { boss = false, total = 60 } = {}) {
  const range = stage && CHAPTER_LEVELS[stage.chapterId];
  let base;
  if (range && Number.isFinite(stage.chapterStage)) {
    const t = clamp01((stage.chapterStage - 1) / 19) ** LEVEL_CURVE;
    base = lerp(range[0], range[1], t);
  } else base = stageProgress(stage, total) ** LEVEL_CURVE;
  const step = boss ? BOSS_STEP[stage?.chapterId] ?? 0 : 0;
  const off = STAGE_OFFSET[stage?.stageId] ?? 0;
  const level = clamp01(base + (setDifficulty - 0.5) * SET_WEIGHT + step);
  // A stage's own offset may take it below the first race's level (the same lines carried on:
  // a little slower, a little sloppier), down to MIN_LEVEL.
  return Math.max(MIN_LEVEL, Math.min(1, level + off));
}

// The driving numbers for a level.
export function levelProfile(level) {
  const t = Math.max(MIN_LEVEL, Math.min(1, level));
  const out = { level: t };
  for (const [k, [a, b]] of Object.entries(LEVEL_RANGE)) out[k] = lerp(a, b, t);
  return out;
}

// Road surfaces across the track: smooth asphalt (plus kerbs), a loose gravel/dirt shoulder,
// then a strip of roadside grass up to the guardrail. The car straddles them, so handling is
// blended by how much of its width sits on each one: two wheels on the gravel feels half as
// loose as all four.
//
// Since versionCode 80 the roadside follows what is drawn there (roadsideMix): rumble-strip
// kerbs through the corners, paved shoulders in the city, snow on the verges above the
// Alpine snow line, timber planks on the bridge. Each surface has its own grip, rolling
// resistance and slide, and each car's tyres (data/carPhysics.js TYRES) take a loose surface
// better or worse: a rally or all-terrain tyre loses less of its grip on gravel, dirt and
// snow, a racing slick more. Dry asphalt is the same for every tyre, so the garage stats hold.

export const SURFACES = {
  //            lateral grip, grip while drifting, top speed, rolling drag (1/s), steering, jitter
  asphalt: { id: 'asphalt', grip: 1, driftGrip: 1, top: 1, drag: 0, steer: 1, jitter: 0 },
  gravel: { id: 'gravel', grip: 0.62, driftGrip: 0.8, top: 0.86, drag: 0.08, steer: 0.88, jitter: 0.05 },
  grass: { id: 'grass', grip: 0.48, driftGrip: 0.66, top: 0.74, drag: 0.16, steer: 0.8, jitter: 0.08 },
  // Packed red dirt of the redwood trails: loose enough to slide, firm enough to stay fast.
  dirt: { id: 'dirt', grip: 0.72, driftGrip: 0.86, top: 0.97, drag: 0.02, steer: 0.9, jitter: 0.04 },
  // Rumble-strip kerbs: firm, a touch less grip than the tarmac, and they drum.
  kerb: { id: 'kerb', grip: 0.94, driftGrip: 0.96, top: 1, drag: 0.004, steer: 0.97, jitter: 0.035 },
  // The city's paved shoulder up to the barrier.
  pavement: { id: 'pavement', grip: 0.93, driftGrip: 0.96, top: 0.99, drag: 0.008, steer: 0.97, jitter: 0.01 },
  // Packed snow on the Alpine verges: very little grip, soft, slides a long way.
  snow: { id: 'snow', grip: 0.42, driftGrip: 0.6, top: 0.8, drag: 0.13, steer: 0.74, jitter: 0.04 },
  // Soft sand: the biggest rolling drag of all and a lazy front end.
  sand: { id: 'sand', grip: 0.5, driftGrip: 0.7, top: 0.7, drag: 0.24, steer: 0.78, jitter: 0.06 },
  // The timber bridge deck: planks grip a little less than asphalt and rumble.
  wood: { id: 'wood', grip: 0.93, driftGrip: 0.95, top: 1, drag: 0.005, steer: 0.97, jitter: 0.02 },
};
// Surfaces a knobbly tyre digs into (tyre.loose scales their losses); the rest are firm.
export const LOOSE = { gravel: true, grass: true, dirt: true, snow: true, sand: true };
// Water on a firm surface: how much more of the wet grip loss it suffers than asphalt (painted
// kerbs and wet timber are slick).
export const WET_SLICK = { asphalt: 1, kerb: 1.6, pavement: 1.1, wood: 1.5 };
export const SURFACE_IDS = Object.keys(SURFACES);

// Black ice on the asphalt (Alpine Summit, track def `ice`): multipliers at full strength on
// top of the road's own grip. Sliding still works, so a drift survives it better than grip.
export const ICE = { grip: 0.5, driftGrip: 0.74, steer: 0.86, ramp: 12 };

// Lateral layout from the centre line (metres beyond the asphalt edge).
export const LAYOUT = {
  edgeLine: 0.3, // asphalt (painted edge line, kerb lip) still grips like the road
  gravel: 1.8, // gravel/dirt shoulder width
  grass: 2.2, // grass verge width, up to the guardrail
};
export const VERGE = LAYOUT.gravel + LAYOUT.grass;

const CAR_HALF_WIDTH = 1.0;
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

// Fraction of the car's width over each surface at lateral offset d. `out` is reused.
export function surfaceMix(halfWidth, d, out = {}) {
  const ad = Math.abs(d);
  const lo = ad - CAR_HALF_WIDTH;
  const hi = ad + CAR_HALF_WIDTH;
  const w = hi - lo;
  const roadEdge = halfWidth + LAYOUT.edgeLine;
  const gravelEdge = halfWidth + LAYOUT.gravel;
  out.asphalt = overlap(lo, hi, -Infinity, roadEdge) / w;
  out.gravel = overlap(lo, hi, roadEdge, gravelEdge) / w;
  out.grass = overlap(lo, hi, gravelEdge, Infinity) / w;
  out.dirt = 0;
  out.kerb = 0;
  out.pavement = 0;
  out.snow = 0;
  out.sand = 0;
  out.wood = 0;
  return out;
}

// What the highway's edges are made of at s, on top of surfaceMix: the kerb band through a
// corner (from 0.2 m inside the asphalt edge to the end of the hump, track.js KERB), the paved
// city shoulder, and the snow the Alpine terrain shows on the verges above the weather's snow
// line (track.snowLine, the same smoothstep the ground shader uses, without its noise).
// Moves the shares across in `mix` (from surfaceMix) and returns it.
export const KERB_BAND = { from: -0.2, to: 0.95 };
export function roadsideMix(track, s, d, mix) {
  const hw = track.halfWidth;
  const ad = Math.abs(d);
  const lo = ad - CAR_HALF_WIDTH;
  const hi = ad + CAR_HALF_WIDTH;
  const w = hi - lo;
  if (hi > hw + KERB_BAND.from && track.inKerb(s)) {
    const roadEdge = hw + LAYOUT.edgeLine;
    const fromAsphalt = Math.min(mix.asphalt, overlap(lo, hi, hw + KERB_BAND.from, roadEdge) / w);
    const fromGravel = Math.min(mix.gravel, overlap(lo, hi, roadEdge, hw + KERB_BAND.to) / w);
    mix.asphalt -= fromAsphalt;
    mix.gravel -= fromGravel;
    mix.kerb += fromAsphalt + fromGravel;
  }
  const off = mix.gravel + mix.grass;
  if (off <= 0) return mix;
  if (track.def?.urban) {
    mix.pavement += off;
    mix.gravel = 0;
    mix.grass = 0;
  } else if (track.snowLine < 1e4) {
    const y = track.roadY(s);
    const t = Math.max(0, Math.min(1, (y - (track.snowLine - 10)) / 26));
    const cover = t * t * (3 - 2 * t);
    if (cover > 0) {
      mix.snow += off * cover;
      mix.gravel *= 1 - cover;
      mix.grass *= 1 - cover;
    }
  }
  return mix;
}

// On a trail: asphalt where the car still overlaps the highway (fork and merge zones; dMain is
// null once the highway is out of reach), packed dirt on the lane, grass and leaf litter beyond.
export function trailMix(halfWidth, dMain, dTrail, core, out = {}) {
  const lo = Math.abs(dTrail) - CAR_HALF_WIDTH;
  const hi = Math.abs(dTrail) + CAR_HALF_WIDTH;
  const w = hi - lo;
  let asphalt = 0;
  if (dMain !== null) {
    const am = Math.abs(dMain);
    asphalt = overlap(am - CAR_HALF_WIDTH, am + CAR_HALF_WIDTH, -Infinity, halfWidth + LAYOUT.edgeLine) / w;
  }
  const dirt = Math.max(0, overlap(lo, hi, -Infinity, core) / w - asphalt);
  out.asphalt = asphalt;
  out.dirt = dirt;
  out.gravel = 0;
  out.grass = Math.max(0, 1 - asphalt - dirt);
  out.kerb = 0;
  out.pavement = 0;
  out.snow = 0;
  out.sand = 0;
  out.wood = 0;
  return out;
}

// On the timber bridge the deck runs rail to rail: every wheel is on planks. (The effects
// read this as road, as before; the physics reads `wood`, see roadsideMix's caller.)
export function deckMix(out = {}) {
  for (const k of SURFACE_IDS) out[k] = 0;
  out.asphalt = 1;
  return out;
}

// Handling multipliers for a mix: a weighted blend of the surfaces' coefficients. `tyre`
// (data/carPhysics.js TYRES) scales how much of each loose surface's loss the car suffers:
// coefficient 1 - (1 - c) x loose, rolling drag x loose. Without a tyre (or loose 1) this is
// the v79 blend.
export function blendSurface(mix, out = {}, tyre = null) {
  const loose = tyre?.loose ?? 1;
  // Plain locals and named fields (no keyed loops): this runs for every car every step.
  let grip = 0;
  let driftGrip = 0;
  let top = 0;
  let drag = 0;
  let steer = 0;
  let jitter = 0;
  for (let i = 0; i < SURFACE_IDS.length; i++) {
    const id = SURFACE_IDS[i];
    const m = mix[id];
    if (!m) continue;
    const S = SURFACES[id];
    const kk = LOOSE[id] ? loose : 1;
    grip += m * (1 - (1 - S.grip) * kk);
    driftGrip += m * (1 - (1 - S.driftGrip) * kk);
    top += m * (1 - (1 - S.top) * kk);
    drag += m * S.drag * kk;
    steer += m * (1 - (1 - S.steer) * kk);
    jitter += m * S.jitter;
  }
  out.grip = grip;
  out.driftGrip = driftGrip;
  out.top = top;
  out.drag = drag;
  out.steer = steer;
  out.jitter = jitter;
  return out;
}

// The surface with the largest share (for effects and the HUD).
export function dominantSurface(mix) {
  let best = 'asphalt';
  let top = mix.asphalt ?? 0;
  for (let i = 0; i < SURFACE_IDS.length; i++) {
    const m = mix[SURFACE_IDS[i]] ?? 0;
    if (m > top) {
      top = m;
      best = SURFACE_IDS[i];
    }
  }
  return best;
}

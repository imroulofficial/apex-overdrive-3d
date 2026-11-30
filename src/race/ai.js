import { wrapAngle } from './noise.js';
import { levelProfile } from './difficulty.js';

// Rival drivers (versionCode 80): human-like, not perfect robots. Each driver follows the race
// spline with a pure-pursuit look-ahead toward a chosen lane and drives the same car physics
// as the player through the same inputs (steer, throttle, brake, nitro taps). What makes them
// drive like people:
//   personality  aggressive / careful / inconsistent / defender (PERSONALITIES): how quickly
//                they react, how tidy their lines and braking points are, how often they get
//                a corner wrong, how hard they pass and defend, how much room they leave and
//                how they come back from a knock
//   level        the stage's difficulty (difficulty.js levelProfile): pace, mistakes,
//                consistency, reaction, aggression and nitro craft scale with career progress
//   reaction     they leave the line a moment after the green light, and see a slower corner
//                speed or a car ahead a moment late
//   lines        every corner gets its own braking point and its own line (not the same
//                perfect apex each lap)
//   mistakes     running wide, braking too late, a small slide, a missed apex; each costs a
//                little time and they recover from it
//   racecraft    real passes (tuck into the tow, pick a side, commit to it), defending the
//                inside from a car closing behind (one move, never into a car alongside),
//                giving room to a car alongside, and a lift or a wobble after contact
// No rubber band: a rival's pace never depends on where the player is. Corner speeds follow
// the grip the driver feels (vehicle.js cornerScale: surface, tyres, rain, ice, downforce),
// as a human's would.
// Redwood trails: on the Redwood Loop everyone follows them; elsewhere only the boldest
// drivers dive down an open trail, the rest keep to the highway past the fork.
// A `duel` driver (Boss Duel) races the player alone: it tucks into the player's slipstream,
// pulls out to pass once it is on the bumper and covers the player's line when leading.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const NO_RAMPS = [];

//              reaction s, line error m, braking-point spread, mistakes per corner, pass
//              commitment, passing gap m, defend, block the player, room given, recovery s
//              after a knock, nitro eagerness, pace wobble (lap to lap)
export const PERSONALITIES = {
  aggressive: { id: 'aggressive', reaction: 0.22, lineError: 1.2, brakeSpread: 0.035, mistakes: 0.05, kinds: { late: 0.45, wide: 0.3, slide: 0.25, apex: 0 }, pass: 1, passGap: 2.25, defend: 0.5, block: 0.45, room: 0.25, recover: 0.5, nitro: 1.2, wobble: 0.01 },
  careful: { id: 'careful', reaction: 0.3, lineError: 0.8, brakeSpread: 0.02, mistakes: 0.025, kinds: { late: 0.1, wide: 0.4, slide: 0.1, apex: 0.4 }, pass: 0.45, passGap: 3.0, defend: 0.25, block: 0, room: 0.9, recover: 1.3, nitro: 0.8, wobble: 0.008 },
  inconsistent: { id: 'inconsistent', reaction: 0.34, lineError: 2.0, brakeSpread: 0.06, mistakes: 0.08, kinds: { late: 0.3, wide: 0.3, slide: 0.25, apex: 0.15 }, pass: 0.7, passGap: 2.6, defend: 0.35, block: 0.15, room: 0.5, recover: 0.9, nitro: 1, wobble: 0.03 },
  defender: { id: 'defender', reaction: 0.25, lineError: 1.0, brakeSpread: 0.025, mistakes: 0.035, kinds: { late: 0.25, wide: 0.35, slide: 0.15, apex: 0.25 }, pass: 0.6, passGap: 2.6, defend: 1, block: 0.8, room: 0.35, recover: 0.8, nitro: 0.9, wobble: 0.01 },
};

// A driver with no personality in the data takes one from its aggression.
export function personalityFor(aggression = 0.5) {
  if (aggression >= 0.8) return PERSONALITIES.aggressive;
  if (aggression <= 0.4) return PERSONALITIES.careful;
  return PERSONALITIES.inconsistent;
}

// What a mistake does while it lasts: seconds, extra corner speed carried in, how far to the
// outside of the corner the line goes (share of the lane limit), steering wobble.
export const MISTAKES = {
  late: { time: 1.6, pace: 1.045, wide: 0.5, wobble: 0.1, look: 40 },
  wide: { time: 1.8, pace: 1.04, wide: 1.0, wobble: 0, look: 60 },
  slide: { time: 0.9, pace: 1.0, wide: 0.2, wobble: 0.38, look: 60 },
  apex: { time: 1.6, pace: 0.96, wide: 0.75, wobble: 0, look: 60 },
};

const ORDER = ['late', 'wide', 'slide', 'apex'];

export class AIDriver {
  // personality: a PERSONALITIES entry or its id; level: 0..1 (difficulty.js), or a profile.
  constructor(vehicle, track, { aggression = 0.5, skill = 0.95, laneBias = 0, rand = Math.random, duel = false, personality = null, level = 0.6 } = {}) {
    this.duel = duel;
    this.v = vehicle;
    this.track = track;
    this.skill = skill;
    this.laneBias = laneBias;
    this.rand = rand;
    this.persona = typeof personality === 'string' ? PERSONALITIES[personality] ?? personalityFor(aggression) : personality ?? personalityFor(aggression);
    this.level = typeof level === 'number' ? levelProfile(level) : level;
    this.aggression = clamp(aggression * this.level.aggression, 0, 1);
    // The driver's own boldness, whatever the stage: who swerves round the props (as in v79).
    this.nature = aggression;
    // How fast this driver's nitro bar fills (the race sets the car's passive rate to it).
    this.nitroRate = this.level.nitroRate ?? 3.2;
    this.input = { steer: 0, throttle: 1, brake: false, brakePressed: false, nitroTaps: [] };
    this.reset();
  }

  reset() {
    this.lane = this.v.proj.d ?? 0;
    this.laneTimer = 1 + this.rand() * 2;
    this.stuck = 0;
    this.nitroCooldown = 4 + this.rand() * 4;
    this.pendingPulse = -1;
    this.avoid = this.lane;
    this.trailPicks = new Map();
    this.seen = 0; // the corner speed as the driver has registered it
    this._follow = Infinity; // traffic(): distance to a slower car ahead
    this.cornerS = -1e9; // where the current corner's braking point / line were chosen
    this.cornerPace = 1;
    this.lineOffset = 0;
    this.mistake = null;
    this.mistakeT = 0;
    this.mistakeDir = 0;
    this.recoverT = 0;
    this.passSide = 0; // committed side of a pass in progress (-1 left, +1 right)
    this.passT = 0;
    this.defendT = 0;
    this.wobblePhase = this.rand() * 10;
    // Reaction to the green light: nobody leaves the line on the exact frame.
    this.launch = (0.12 + this.rand() * 0.35) * this.persona.reaction * this.level.reaction * 3;
    this.mistakes = 0; // for the QA harness
  }

  // Whether this driver takes an open trail (decided once per trail per race).
  takesTrail(t) {
    if (!this.trailPicks.has(t.id)) this.trailPicks.set(t.id, this.rand() < (this.aggression - 0.6) * 1.6);
    return this.trailPicks.get(t.id);
  }

  // A new corner ahead: choose this time's braking point and line, and maybe get it wrong.
  nextCorner(pr, k, limit) {
    const P = this.persona;
    const L = this.level;
    const spread = P.brakeSpread * L.consistency;
    // Mostly a touch early on the brakes, now and then a little late (never far over the limit:
    // that is what the late-braking mistake is for).
    this.cornerPace = 1 + (0.3 - this.rand() * 1.5) * spread;
    this.lineOffset = (this.rand() * 2 - 1) * P.lineError * L.consistency;
    // (Never on a narrow trail: there a mistake would only put the car off its edge.)
    if (!this.mistake && !pr.trail && this.rand() < P.mistakes * L.mistakes) {
      let r = this.rand();
      let kind = 'wide';
      for (const id of ORDER) {
        r -= P.kinds[id];
        if (r <= 0) {
          kind = id;
          break;
        }
      }
      this.mistake = MISTAKES[kind];
      this.mistakeKind = kind;
      this.mistakeT = this.mistake.time * (0.8 + this.rand() * 0.4);
      this.mistakeDir = -Math.sign(k) || 1; // to the outside of the corner
      this.mistakes += 1;
    }
    this.cornerS = pr.s;
    void limit;
  }

  // ctx: { time, cars: [{ vehicle, progress }], props: SmashProps, rival (the player's car) }
  // The line through traffic (passing, room, defending, the duel) and round the props; the
  // distance to a slower car ahead goes in this._follow.
  traffic(dt, ctx, pr, limit, speed, onTrail) {
    const v = this.v;
    const track = this.track;
    const P = this.persona;
    // Traffic: pass cars ahead in our lane on a committed side, leave room to a car alongside,
    // and cover the inside from a car closing behind.
    let target = this.lane;
    let follow = Infinity;
    const gap = P.passGap - this.aggression * 0.4;
    const cars = ctx.cars;
    if (this.passT > 0) this.passT -= dt;
    else this.passSide = 0;
    if (this.defendT > 0) this.defendT -= dt;
    let closest = null;
    let closestBehind = Infinity;
    const far = 26 + speed * 0.3; // past this (or 26 m behind) a car does not count
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i].vehicle;
      if (o === v) continue;
      const ahead = track.delta(pr.s, o.proj.s);
      if (ahead > far || ahead <= -26) continue;
      const lateral = o.proj.d - pr.d;
      // Alongside: give room (the careful more than the aggressive).
      if (Math.abs(ahead) < v.size.halfLength + o.size.halfLength + 0.5 && Math.abs(lateral) < 3.4) {
        target = clamp(target - Math.sign(lateral || 1) * P.room * 1.6, -limit, limit);
        continue;
      }
      if (ahead < 0) {
        // Behind us and closing: remember the nearest for defending.
        if (ahead > -26 && o.forward > speed - 1 && -ahead < closestBehind) {
          closestBehind = -ahead;
          closest = o;
        }
        continue;
      }
      if (Math.abs(o.proj.d - target) > gap) continue;
      const slower = o.forward < speed + 0.5;
      // Pass on the side with more room, and stick to that side for the move.
      if (!this.passSide && slower && this.rand() < P.pass * 0.25 + this.aggression * 0.2) {
        const leftRoom = o.proj.d + limit;
        const rightRoom = limit - o.proj.d;
        this.passSide = leftRoom > rightRoom ? -1 : 1;
        if (Math.abs(leftRoom - rightRoom) < 1.5) this.passSide = Math.abs(o.proj.d - gap * 1.25 - pr.d) < Math.abs(o.proj.d + gap * 1.25 - pr.d) ? -1 : 1;
        this.passT = 1.2 + P.pass;
      }
      if (this.passSide) target = clamp(o.proj.d + this.passSide * gap * 1.25, -limit, limit);
      if (slower) follow = Math.min(follow, ahead);
    }
    // Defend: one move toward the line of the car closing behind, taken before it is
    // alongside. Defenders do it every time, aggressive drivers when it is the player.
    if (closest && !this.passSide && closestBehind > 4) {
      const isPlayer = closest === ctx.rival;
      const will = P.defend * this.level.aggression * (isPlayer ? 0.6 + P.block * 0.4 : 0.6);
      if (this.defendT <= 0 && this.rand() < will * dt * 2.5) this.defendT = 1.6;
      if (this.defendT > 0) target = clamp(target + (closest.proj.d - target) * Math.min(0.7, will), -limit, limit);
    }

    // Duel: draft, pass, block (ctx.rival is the player's car).
    if (this.duel && ctx.rival) {
      const o = ctx.rival;
      const ahead = track.delta(pr.s, o.proj.s);
      if (ahead > 0 && ahead < 45) {
        // Tuck in behind for the tow, then slingshot out to the side with more room.
        const pass = o.proj.d > 0 ? o.proj.d - 3.6 : o.proj.d + 3.6;
        target = clamp(ahead > 11 ? o.proj.d : pass, -limit, limit);
        if (ahead < 11) follow = Infinity;
      } else if (ahead <= 0 && ahead > -28) {
        // Leading: sit on the player's line so they cannot draft past cleanly.
        target = clamp(target * 0.3 + o.proj.d * 0.7 * P.block + target * 0.7 * (1 - P.block), -limit, limit);
      }
    }

    // Swerve around props unless we enjoy smashing them.
    if (this.nature < 0.7 && ctx.props && !onTrail) {
      const items = ctx.props.items;
      for (let i = 0; i < items.length; i++) {
        const p = items[i];
        if (p.state !== 'idle' || Math.abs(p.d - target) >= 1.8) continue;
        const ahead = track.delta(pr.s, p.s);
        if (ahead <= 2 || ahead > 40) continue;
        target = clamp(p.d + (p.d > 0 ? -2.6 : 2.6), -limit, limit);
      }
    }
    this._follow = follow;
    return target;
  }

  // Throttle, brake and nitro for this step (into this.input).
  pace(dt, ctx, pr, speed, err, follow, atEdge) {
    const v = this.v;
    const track = this.track;
    const input = this.input;
    const P = this.persona;
    const L = this.level;
    // Speed: the corner profile ahead (as far as this driver looks), scaled by the grip they
    // feel, their own pace, the stage's level, this corner's braking point and any mistake.
    let profile = Infinity;
    const reach = this.mistake ? this.mistake.look : 60;
    for (let d = 0; d <= reach; d += 10) profile = Math.min(profile, track.pathSpeed(pr, d));
    profile *= v.cornerScale ? v.cornerScale(profile) : 1;
    const wobble = 1 + Math.sin(ctx.time * 0.09 + this.wobblePhase) * P.wobble;
    let want = Math.min(profile, v.params.topSpeed * 1.2) * this.skill * L.pace * this.cornerPace * wobble;
    if (this.mistake) want *= this.mistake.pace;
    if (atEdge) want = Math.min(want, speed * 0.94);
    if (this.recoverT > 0) want *= 1 - 0.12 * Math.min(1, this.recoverT / Math.max(0.1, P.recover));
    // Reaction: a slower corner is registered a moment late (a faster one at once).
    const lag = P.reaction * L.reaction;
    this.seen += (want - this.seen) * (want < this.seen ? Math.min(1, dt / lag) : 1);
    let targetSpeed = this.seen;
    if (follow < 12) targetSpeed = Math.min(targetSpeed, speed - 1);
    // Big heading errors mean we are not making the turn; slow down.
    if (Math.abs(err) > 0.5) targetSpeed = Math.min(targetSpeed, 18);
    input.brake = speed > targetSpeed + 2.5;
    input.throttle = speed < targetSpeed ? 1 : 0.2;
    if (this.launch > 0 && ctx.racing) {
      this.launch -= dt;
      input.throttle = 0;
      input.brake = false;
    }

    // Nitro on clear straights (the less skilled fire it anywhere, and seldom pulse).
    this.nitroCooldown -= dt;
    if (this.pendingPulse >= 0 && ctx.time >= this.pendingPulse) {
      input.nitroTaps.push(ctx.time);
      this.pendingPulse = -1;
    }
    if (this.nitroCooldown <= 0 && v.tier === 0 && v.nitro >= 32 && !v.airborne && !this.mistake) {
      let straight = true;
      for (let d = 0; d <= 180; d += 30) if (Math.abs(track.pathCurvature(pr, d)) > 1 / 260) straight = false;
      if ((straight || this.rand() > L.nitro) && speed > 25) {
        input.nitroTaps.push(ctx.time);
        if (v.nitro >= 58 && this.rand() < this.aggression * L.nitro) this.pendingPulse = ctx.time + 0.26;
        this.nitroCooldown = (6 + this.rand() * 8 * (1.2 - this.aggression)) * (this.duel ? 0.55 : 1) / P.nitro;
      }
    }
  }

  update(dt, ctx) {
    const v = this.v;
    const track = this.track;
    const pr = v.proj;
    const input = this.input;
    const P = this.persona;
    const L = this.level;
    input.nitroTaps.length = 0;
    input.brakePressed = false;
    const onTrail = !!pr.trail;
    const limit = onTrail ? Math.max(1.2, pr.trail.halfWidthAt(pr.ls) - 1.8) : track.halfWidth - 1.6;
    const speed = Math.max(0, v.forward);

    // A knock from another car: the careful lift and settle, the aggressive barely flinch.
    if (v.contact > 3) {
      this.recoverT = Math.max(this.recoverT, P.recover * Math.min(1.5, v.contact / 6));
      if (v.contact > 6 && !this.mistake && this.rand() < 0.5) {
        this.mistake = MISTAKES.slide;
        this.mistakeKind = 'slide';
        this.mistakeT = MISTAKES.slide.time;
        this.mistakeDir = this.rand() < 0.5 ? -1 : 1;
      }
    }
    v.contact = 0;
    if (this.recoverT > 0) this.recoverT -= dt;
    if (this.mistake) {
      this.mistakeT -= dt;
      if (this.mistakeT <= 0) this.mistake = null;
    }
    // Running out of road: whatever went wrong, the driver catches it at the edge of the tarmac
    // (a lift and the line back in), so a mistake costs time but never ends on the verge.
    // (Looks 0.6 s ahead along the car's sideways drift, so the catch comes before the edge.)
    let atEdge = false;
    if (!onTrail && !v.zone && Math.abs(pr.d) > track.halfWidth - 5) {
      const ef = this._ef || (this._ef = {});
      track.frame(pr.s, ef);
      const drift = v.vel.x * ef.rx + v.vel.y * ef.rz; // vel is (x, z)
      atEdge = Math.abs(pr.d + drift * 0.6) > track.halfWidth - 1.3 && drift * pr.d > 0;
    }
    if (atEdge || onTrail) this.mistake = null;

    // Corners: each one gets its own braking point, line and maybe a mistake.
    if (track.delta(this.cornerS, pr.s) > 70) {
      const kAhead = track.pathCurvature(pr, 40);
      if (Math.abs(kAhead) > 1 / 250) this.nextCorner(pr, kAhead, limit);
    }

    // Lane planning.
    this.laneTimer -= dt;
    if (this.laneTimer <= 0) {
      this.laneTimer = 2.5 + this.rand() * (5 - this.aggression * 3);
      const k = track.pathCurvature(pr, 60);
      // Aggressive drivers favour the inside line of the next corner.
      const inside = Math.abs(k) > 1 / 300 ? Math.sign(k) * limit * 0.6 * this.aggression : 0;
      this.lane = clamp(this.laneBias * limit + inside + this.lineOffset + (this.rand() - 0.5) * 6, -limit, limit);
    }

    // An open trail fork ahead: keep to the side that leads where we want to go, and aim the
    // look-ahead down that branch (`via`) so a car never drifts onto the wrong one.
    let via = null; // 'trail' | 'main' while choosing at a fork
    let viaTrail = null;
    if (!track.forced) {
      const trails = track.trails;
      for (let i = 0; i < trails.length; i++) {
        const t = trails[i];
        const ahead = track.delta(pr.s, t.s0);
        if (ahead > 110 || ahead < -t.length) continue;
        const ls = t.localS(pr.s);
        if (onTrail ? pr.trail !== t || pr.ls > t.forkEnd : ls > t.forkEnd) continue;
        viaTrail = t;
        via = this.takesTrail(t) ? 'trail' : 'main';
        if (!onTrail) this.lane = via === 'trail' ? t.side * limit : -t.side * limit * 0.35;
        this.laneTimer = Math.max(this.laneTimer, 0.5);
      }
    }
    if (onTrail) this.lane = clamp(this.lane, -limit, limit);

    // Ramps: the bold go for them, the cautious steer around partial ones.
    const ramps = onTrail ? NO_RAMPS : track.ramps;
    for (let i = 0; i < ramps.length; i++) {
      const r = ramps[i];
      const ahead = track.delta(pr.s, r.s0);
      if (ahead < 0 || ahead > 110) continue;
      const centre = (r.from + r.to) / 2;
      const fullWidth = r.to - r.from > track.halfWidth * 1.8;
      if (fullWidth) continue;
      if (this.aggression > 0.55) this.lane = clamp(centre, -limit, limit);
      else if (this.lane > r.from - 1 && this.lane < r.to + 1) {
        this.lane = r.from + track.halfWidth > track.halfWidth - r.to ? clamp(r.from - 2, -limit, limit) : clamp(r.to + 2, -limit, limit);
      }
    }

    // Traffic, the duel and props (their own method: a smaller update keeps the JIT inlining
    // its little helpers, so the per-frame numbers are not boxed on the heap).
    let target = this.traffic(dt, ctx, pr, limit, speed, onTrail);
    const follow = this._follow;
    // A mistake takes the line to the outside of the corner.
    if (this.mistake) target = clamp(target + this.mistakeDir * this.mistake.wide * limit, -limit, limit);
    // Heading for the edge: the line goes back in at once (no reaction delay for this one).
    if (atEdge) {
      const side = Math.sign(pr.d);
      target = side * Math.min(target * side, limit - 1);
      this.avoid = side * Math.min(this.avoid * side, limit - 0.5);
    }
    // The line follows the plan at the driver's speed of reaction.
    this.avoid += (target - this.avoid) * Math.min(1, dt / (0.18 + 0.9 * P.reaction * L.reaction));

    // Pure pursuit toward the look-ahead point.
    const look = 9 + speed * 0.5;
    const f = this._f || (this._f = {});
    if (via === 'trail' && !onTrail) viaTrail.frame(Math.max(0, viaTrail.localS(pr.s)) + look, f);
    else if (via === 'main' && onTrail) track.frame(pr.s + look, f);
    else track.pathFrame(pr, look, f);
    const tx = f.x + f.rx * this.avoid - v.pos.x;
    const tz = f.z + f.rz * this.avoid - v.pos.z;
    const desired = Math.atan2(-tz, tx);
    let err = wrapAngle(desired - v.heading);
    if (v.airborne) err *= 0.3;
    let steer = -err * 2.6;
    if (this.mistake?.wobble) steer += Math.sin((ctx.time + this.wobblePhase) * 9) * this.mistake.wobble;
    input.steer = clamp(steer, -1, 1);

    this.pace(dt, ctx, pr, speed, err, follow, atEdge);

    // Unstick after a crash against the fence.
    if (ctx.racing && speed < 2.5) {
      this.stuck += dt;
      if (this.stuck > 2.5) {
        // Back on the road it is on: a trail car stays on its trail.
        if (pr.trail) v.reset(pr.s, clamp(pr.d, -2, 2), pr.trail);
        else v.reset(pr.s, clamp(pr.d, -4, 4));
        v.nitro = 20;
        this.stuck = 0;
      }
    } else this.stuck = 0;

    return input;
  }
}

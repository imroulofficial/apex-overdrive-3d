// Scripted "player" drivers for the win-rate harness (tools/qa/raceSim.mjs). They drive the
// player's car through the same input the touch pedals give (steer, throttle, analog brake,
// nitro taps) and only read what a player can see: the road ahead, the cars around them and
// their own nitro bar. Self-contained on purpose (only the Track API), so the same bots race
// against any build's AI, before and after.
//
//   average  a casual phone player: a little slow into corners, reacts late, runs wide now and
//            then, fires nitro whenever the bar is full enough, never times the Pulse.
//   good     a practised player: close to the limit, consistent, brakes late but right, hits
//            the Pulse double-tap and keeps nitro for the straights.
// The bots do not drift. A player fills most of the nitro bar by drifting the tight corners
// (about 10-18 points a second while sliding); `driftNitro` (points a second) stands in for
// that income: a casual player drifts now and then, a good one most tight corners.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export const BOT_PROFILES = {
  average: { pace: 0.95, reaction: 0.32, lineNoise: 2.2, mistakesPerMin: 1.6, nitroMin: 40, pulse: false, passGap: 2.6, brakeVar: 0.05, driftNitro: 1.0 },
  // The feel harness's driver (tools/qa/feel80.mjs): the same lap every time, no nitro.
  clean: { avoidRamps: true, pace: 0.97, reaction: 0.001, lineNoise: 0, mistakesPerMin: 0, nitroMin: 999, pulse: false, passGap: 2.4, brakeVar: 0, driftNitro: 0 },
  good: { pace: 0.99, reaction: 0.16, lineNoise: 0.8, mistakesPerMin: 0.35, nitroMin: 55, pulse: true, passGap: 2.3, brakeVar: 0.02, driftNitro: 1.8 },
};

export class PlayerBot {
  constructor(vehicle, track, profile, rand, { wetGrip } = {}) {
    this.v = vehicle;
    this.track = track;
    this.p = profile;
    this.rand = rand;
    this.wetGrip = wetGrip;
    this.input = { steer: 0, throttle: 1, brake: 0, brakePressed: false, nitroTaps: [] };
    this.lane = 0;
    this.laneTimer = 0;
    this.seenSpeed = 0; // target speed as the driver has registered it (reaction lag)
    this.cornerVar = 1;
    this.cornerTimer = 0;
    this.mistake = 0; // seconds left of a mistake (running wide)
    this.mistakeDir = 0;
    this.avoid = 0;
    this.pulseAt = -1;
    this.f = {};
    vehicle.passiveNitro += profile.driftNitro;
  }

  update(dt, ctx) {
    const v = this.v;
    const t = this.track;
    const P = this.p;
    const pr = v.proj;
    const inp = this.input;
    inp.nitroTaps.length = 0;
    inp.brakePressed = false;
    const speed = Math.max(0, v.forward);
    const limit = pr.trail ? Math.max(1.2, pr.trail.halfWidthAt(pr.ls) - 1.8) : t.halfWidth - 1.6;

    this.laneTimer -= dt;
    if (this.laneTimer <= 0) {
      this.laneTimer = 2 + this.rand() * 3;
      const k = t.pathCurvature(pr, 50);
      const inside = Math.abs(k) > 1 / 300 ? Math.sign(k) * limit * 0.45 : 0;
      this.lane = clamp(inside + (this.rand() - 0.5) * 2 * P.lineNoise, -limit, limit);
    }
    // A new corner: this time the driver brakes a bit early or a bit late.
    this.cornerTimer -= dt;
    if (this.cornerTimer <= 0) {
      this.cornerTimer = 3 + this.rand() * 3;
      this.cornerVar = 1 + (this.rand() * 2 - 1) * P.brakeVar;
    }
    // Mistakes: carried too much speed in, the car runs wide.
    if (this.mistake > 0) this.mistake -= dt;
    else if (this.rand() < (P.mistakesPerMin / 60) * dt && Math.abs(t.pathCurvature(pr, 30)) > 1 / 250) {
      this.mistake = 1.2 + this.rand() * 0.8;
      this.mistakeDir = -Math.sign(t.pathCurvature(pr, 30)) || 1;
    }

    // The feel driver keeps off the partial-width ramps, so one landing does not decide a lap.
    if (P.avoidRamps && !pr.trail) {
      for (const r of t.ramps) {
        const ahead = t.delta(pr.s, r.s0);
        if (ahead < 0 || ahead > 110 || r.to - r.from > t.halfWidth * 1.8) continue;
        if (this.lane > r.from - 1.5 && this.lane < r.to + 1.5) this.lane = r.from + t.halfWidth > t.halfWidth - r.to ? clamp(r.from - 2.5, -limit, limit) : clamp(r.to + 2.5, -limit, limit);
      }
    }
    let target = this.lane;
    if (this.mistake > 0) target = clamp(this.mistakeDir * limit * 1.1, -limit - 1, limit + 1);
    // Go round slower cars ahead.
    let follow = Infinity;
    for (const c of ctx.cars) {
      const o = c.vehicle;
      if (o === v) continue;
      const ahead = t.delta(pr.s, o.proj.s);
      if (ahead <= 0 || ahead > 24 + speed * 0.3) continue;
      if (Math.abs(o.proj.d - target) > P.passGap) continue;
      const left = o.proj.d - P.passGap * 1.3;
      const right = o.proj.d + P.passGap * 1.3;
      const pick = left > -limit && (right >= limit || Math.abs(left - pr.d) < Math.abs(right - pr.d)) ? left : right;
      target = clamp(pick, -limit, limit);
      if (o.forward < speed) follow = Math.min(follow, ahead);
    }
    this.avoid += (target - this.avoid) * Math.min(1, dt * 2);

    const look = 9 + speed * 0.5;
    const f = t.pathFrame(pr, look, this.f);
    const desired = Math.atan2(-(f.z + f.rz * this.avoid - v.pos.z), f.x + f.rx * this.avoid - v.pos.x);
    let err = wrap(desired - v.heading);
    if (v.airborne) err *= 0.3;
    inp.steer = clamp(-err * 2.4, -1, 1);

    let profile = Infinity;
    for (let d = 0; d <= 60; d += 10) profile = Math.min(profile, t.pathSpeed(pr, d));
    if (t.wet > 0 && this.wetGrip) profile *= Math.sqrt(this.wetGrip(t.wet).grip);
    let want = Math.min(profile, v.params.topSpeed * 1.2) * P.pace * this.cornerVar;
    if (this.mistake > 0) want *= 1.07;
    // Reaction: the driver registers a lower corner speed a moment late.
    const k = want < this.seenSpeed ? Math.min(1, dt / P.reaction) : 1;
    this.seenSpeed += (want - this.seenSpeed) * k;
    let ts = this.seenSpeed;
    if (follow < 10) ts = Math.min(ts, speed - 1);
    if (Math.abs(err) > 0.5) ts = Math.min(ts, 18);
    const over = speed - ts;
    inp.brake = over > 2.5 ? clamp(over / 8, 0.35, 1) : 0;
    inp.throttle = speed < ts ? 1 : 0.2;

    // Nitro.
    if (this.pulseAt >= 0 && ctx.time >= this.pulseAt) {
      inp.nitroTaps.push(ctx.time);
      this.pulseAt = -1;
    }
    if (v.tier === 0 && v.nitro >= P.nitroMin && !v.airborne && speed > 25) {
      let straight = true;
      for (let d = 0; d <= 150; d += 30) if (Math.abs(t.pathCurvature(pr, d)) > 1 / 240) straight = false;
      if (straight || !P.pulse) {
        inp.nitroTaps.push(ctx.time);
        if (P.pulse && v.nitro >= 52) this.pulseAt = ctx.time + 0.26;
      }
    }
    return inp;
  }
}

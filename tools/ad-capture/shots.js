// The shot scripts (page side, see director.js). For each shot:
//   setup(cap)          starts the stage, puts the cars where the shot needs them (shot time is
//                       negative in the pre-roll: capture.mjs runs meta.preroll seconds first)
//   beat(cap, t)        optional per-frame scripting at shot time t (s from the first kept frame)
//   rig(cap, format, t) the camera for '9x16' or '1x1' at shot time t
// Every clip is 5 s: 0.5 s handle, about 4 s of action, 0.5 s handle.
//
// Rival line-ups never show Vipera R (mz-monza) or Aurelia GT (ag-aurelia): those rivals are
// put in other roster cars for the footage (data/rivals.js objects, in memory only).
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const ramp = (t, a, b) => smooth((t - a) / (b - a));
const mixv = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k);

const COAST_CREW = {
  monarch: { car: 'kz-kestrel', color: '#d4a537', finish: 'metallic' },
};
const ALPINE_CREW = {
  edelweiss: { car: 'tm-tempesta', color: '#e9edf2', finish: 'pearl' },
  cascade: { car: 'rb-ridgeback', color: '#1f7a5c', finish: 'gloss' },
};
const NEON_CREW = {
  glitch: { car: 'tm-tempesta', color: '#ff2bd6', finish: 'pearl' },
  kilowatt: { car: 'kz-kestrel', color: '#f7ff3c', finish: 'gloss' },
};

// Hides the smashable props whose track position lies in [s0, s1] (wrapping).
function clearProps(cap, s0, s1) {
  const r = cap.race;
  const L = r.track.length;
  const props = r.props;
  for (const p of props.items) {
    const ds = (((p.s - s0) % L) + L) % L;
    if (ds > (((s1 - s0) % L) + L) % L) continue;
    p.state = 'broken';
    props.write(p);
  }
  for (const m of props.meshes) m.instanceMatrix.needsUpdate = true;
}

const fullNitro = (cap, id = 'player') => (cap.racer(id).vehicle.nitro = 100);

export const SHOTS = {
  test: {
    watch: ['player'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'ec-01', car: 'tm-tempesta' });
      cap.toRacing();
      cap.aiDrive('player');
      cap.place('player', { s: 300, d: 0, speed: 40 });
      return info;
    },
    rig(cap, fmt) {
      return fmt === '9x16' ? { kind: 'follow', at: [-6.5, 1.6, 0], look: [6, 0.9, 0], fov: 62 } : { kind: 'follow', at: [-6, 1.5, 0], look: [6, 0.8, 0], fov: 50 };
    },
  },

  // 1. HOOK A: low chase behind the player; nitro (blue, then the pulse) and the car squeezes
  // between two rivals running side by side and blasts ahead. Emerald Coast home straight.
  'hook-a-nitro-squeeze': {
    watch: ['player', 'riptide', 'solaris', 'volta'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'ec-01', car: 'tm-tempesta', rivals: COAST_CREW });
      cap.toRacing();
      for (const id of ['noctis', 'monarch']) cap.bench(id);
      const s0 = 2545; // player at the pre-roll start (1.5 s before the first kept frame)
      clearProps(cap, 2530, 2850);
      cap.place('riptide', { s: s0 + 30, d: -3.4, speed: 47 });
      cap.place('solaris', { s: s0 + 31.5, d: 3.4, speed: 47 });
      cap.place('volta', { s: s0 + 85, d: -5.5, speed: 47 });
      cap.place('player', { s: s0, d: 0, speed: 50 });
      cap.direct('riptide', { lane: () => -3.4, speed: () => 47 });
      cap.direct('solaris', { lane: () => 3.4, speed: () => 47 });
      cap.direct('volta', { lane: () => -5.5, speed: () => 47.5 });
      cap.direct('player', { lane: () => 0, speed: (t) => (t < 1.1 ? 50 : null), nitroAt: [1.1, 2.75, 3.0] });
      fullNitro(cap);
      return info;
    },
    rig(cap, fmt, t) {
      const boost = ramp(t, 1.1, 1.8);
      const pulse = ramp(t, 3.0, 3.4);
      const shake = 0.025 + 0.05 * boost + 0.07 * pulse * (1 - ramp(t, 3.9, 4.6));
      if (fmt === '9x16') return { kind: 'follow', at: [-7.6 - boost * 0.5 - pulse * 0.6, 1.55, 0], look: [16, 0.9, 0], fov: 60 + boost * 5 + pulse * 6, yawRate: 7, yRate: 6, shake, lines: true };
      return { kind: 'follow', at: [-7.0 - boost * 0.5 - pulse * 0.6, 1.4, 0], look: [16, 0.9, 0], fov: 46 + boost * 4 + pulse * 5, yawRate: 7, yRate: 6, shake, lines: true };
    },
  },

  // 2. HOOK B: the ramp on the Emerald Coast home straight at golden hour, side tracking with a
  // short orbit as the car flies; landing shake. Rendered at 120 fps (slow-motion capable).
  'hook-b-ramp-jump': {
    watch: ['player', 'volta'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'ec-01', car: 'rpx-hyperion', rivals: COAST_CREW });
      cap.toRacing();
      for (const id of ['riptide', 'solaris', 'noctis', 'monarch']) cap.bench(id);
      const rampS = cap.race.track.ramps[0].s0; // 238 m, right half of the road
      clearProps(cap, 60, 560);
      // The car reaches the ramp lip about 1.6 s into the clip.
      const v = 54;
      const s0 = rampS - v * (1.5 + 1.6) - 6;
      cap.place('player', { s: s0, d: 4.0, speed: v });
      cap.place('volta', { s: s0 - 22, d: -6, speed: v - 2 });
      cap.direct('volta', { lane: () => -6, speed: () => v - 2 });
      cap.direct('player', { lane: () => 4.0, speed: (t) => (t < 0.5 ? v : 64), nitroAt: [0.5] });
      fullNitro(cap);
      return { ...info, rampS };
    },
    rig(cap, fmt, t) {
      const v = cap.racer('player').vehicle;
      if (!v.airborne && cap._wasAir && cap._landT == null) cap._landT = t;
      cap._wasAir = v.airborne;
      const k = ramp(t, 0.6, 3.8);
      const angle = -Math.PI * (0.62 - 0.22 * k); // left side: from just ahead of beside to beside
      const land = cap._landT == null ? 0 : Math.max(0, 1 - (t - cap._landT) * 2.5);
      const shake = 0.015 + 0.1 * land;
      if (fmt === '9x16') return { kind: 'orbit', angle, radius: 13.5, up: 5.0, look: [0.8, 0.6, 0], fov: 50, yawRate: 3, yRate: 2.2, shake };
      return { kind: 'orbit', angle, radius: 13, up: 4.6, look: [0.6, 0.6, 0], fov: 42, yawRate: 3, yRate: 2.2, shake };
    },
  },

  // 3. HOOK C: Neon City at night, two cars side by side down the Neon Mile, the rival a nose
  // ahead and leaning on the player; a last-second nitro overtake under the Metro Expressway
  // overpass. Front camera, low, looking back at both cars.
  'hook-c-neon-battle': {
    watch: ['player', 'overclock'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'nc-01', car: 'rp1-vanta', rivals: NEON_CREW });
      cap.toRacing();
      for (const id of ['glitch', 'kilowatt', 'synth', 'neonoir']) cap.bench(id);
      clearProps(cap, 2800, 320);
      const s0 = 30;
      cap.place('player', { s: s0, d: 2.0, speed: 44 });
      cap.place('overclock', { s: s0 + 2.2, d: 5.6, speed: 44 });
      cap.direct('overclock', { lane: (t) => 5.6 - 0.9 * ramp(t, 1.0, 1.6) * (1 - ramp(t, 2.3, 2.9)), speed: (t) => 45 + 0.25 * Math.sin(t * 2.2) });
      cap.direct('player', { lane: (t) => 2.0 - 0.4 * ramp(t, 1.1, 1.7) * (1 - ramp(t, 2.3, 2.9)), speed: (t) => (t < 3.0 ? 45 : null), nitroAt: [3.0, 3.26] });
      fullNitro(cap);
      return info;
    },
    rig(cap, fmt, t) {
      // On the player's frame, ahead of the pair and between them, looking back: as the
      // player breaks clear the rival falls away behind.
      const k = ramp(t, 3.0, 4.0);
      const shake = 0.012 + 0.05 * k * (1 - ramp(t, 4.0, 4.8));
      if (fmt === '9x16') return { kind: 'follow', at: [8.5 + k * 3, 2.1, 1.9], look: [-1, 0.35, 1.9], fov: 52 + k * 6, yawRate: 6, yRate: 6, shake };
      return { kind: 'follow', at: [8.5 + k * 3, 1.9, 1.9], look: [-1, 0.4, 1.9], fov: 44 + k * 5, yawRate: 6, yRate: 6, shake };
    },
  },

  // 4. Alpine Summit in the snow: a long smooth drift through the third hairpin, tyre smoke,
  // short orbit round the car.
  'alpine-drift': {
    watch: ['player', 'summit'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'as-14', car: 'kz-kestrel', paint: 'apex-red', smoke: 'blue', rivals: ALPINE_CREW });
      cap.toRacing();
      for (const id of ['edelweiss', 'granite', 'frostbite', 'cascade']) cap.bench(id);
      clearProps(cap, 1050, 1340);
      cap.aiDrive('player', { skill: 0.99, seed: 5 });
      cap.aiDrive('summit', { seed: 9 });
      cap.place('player', { s: 1140, d: 0, speed: 34 });
      cap.place('summit', { s: 1124, d: -2, speed: 33 });
      // Handbrake drift on turn-in (as tools/store/shots.mjs does it): tap the brake as the
      // driver turns in, hold the slide while steering.
      cap.wrapDriver('player', (input, x) => {
        const v = x.vehicle;
        if (!v.drifting && Math.abs(input.steer) > 0.3 && v.forward > 14) {
          input.brakePressed = true;
          input.brake = 0.5;
        } else if (v.drifting) {
          input.brake = 0;
          input.throttle = 1;
        }
      });
      return info;
    },
    rig(cap, fmt, t) {
      const k = ramp(t, 0, 4.5);
      const angle = -Math.PI * (0.1 + 0.3 * k); // outside of the right-hand hairpin
      if (fmt === '9x16') return { kind: 'orbit', angle, radius: 7, up: 4.4, look: [0.8, 0.4, 0], fov: 58, yawRate: 2.5, yRate: 3, minUp: 1.5 };
      return { kind: 'orbit', angle, radius: 7, up: 4.1, look: [0.8, 0.4, 0], fov: 46, yawRate: 2.5, yRate: 3, minUp: 1.5 };
    },
  },

  // 5. Emerald Coast: a fast run through the coastal curves and over the gorge bridge with the
  // sea behind, rivals close. Side tracking from the inland side (the sea is to the south, on
  // the right of travel).
  'coast-chase': {
    watch: ['player', 'riptide', 'volta', 'solaris'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'ec-01', car: 'sv-stallion', rivals: COAST_CREW });
      cap.toRacing();
      for (const id of ['noctis', 'monarch']) cap.bench(id);
      clearProps(cap, 2250, 2650);
      const s0 = 2290;
      cap.place('solaris', { s: s0 + 19, d: -4.2, speed: 50 });
      cap.place('riptide', { s: s0 + 7, d: 3.2, speed: 50 });
      cap.place('player', { s: s0, d: -1.0, speed: 50 });
      cap.place('volta', { s: s0 - 10, d: 3.6, speed: 50 });
      cap.direct('solaris', { lane: () => -4.2, speed: () => 50.5 });
      cap.direct('riptide', { lane: () => 3.2, speed: () => 49.6 });
      cap.direct('volta', { lane: () => 3.8, speed: () => 50.6 });
      cap.direct('player', { lane: () => -1.0, speed: () => 52 });
      return info;
    },
    rig(cap, fmt, t) {
      if (fmt === '9x16') return { kind: 'follow', at: [3.5, 4.2, -11], look: [0.5, 0.3, 2.0], fov: 64, yawRate: 3, yRate: 3 };
      return { kind: 'follow', at: [3.5, 3.8, -12.5], look: [0.5, 0.4, 2.0], fov: 52, yawRate: 3, yRate: 3 };
    },
  },

  // 6. Neon City night run through the Arcade District: street level under the crossing
  // freeways and the neon, rivals just ahead. Front-bumper camera.
  'neon-run': {
    watch: ['player', 'synth', 'overclock'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'nc-01', car: 'rpx-hyperion', rivals: NEON_CREW });
      cap.toRacing();
      for (const id of ['glitch', 'kilowatt', 'neonoir']) cap.bench(id);
      cap.aiDrive('player', { skill: 1, seed: 21 });
      cap.aiDrive('synth', { seed: 22 });
      cap.aiDrive('overclock', { seed: 23 });
      const s0 = 1800;
      clearProps(cap, 1780, 2150);
      cap.place('player', { s: s0, d: 0, speed: 32 });
      cap.place('synth', { s: s0 + 9, d: -2.8, speed: 30 });
      cap.place('overclock', { s: s0 + 17, d: 2.8, speed: 30 });
      // Keep the rivals just ahead (the player lifts when it gets close).
      cap.wrapDriver('player', (input, x) => {
        const r = cap.race;
        const lead = Math.min(...['synth', 'overclock'].map((id) => cap.racer(id).dist - x.dist));
        if (lead < 7) input.throttle = 0.3;
      });
      return info;
    },
    rig(cap, fmt) {
      if (fmt === '9x16') return { kind: 'follow', at: [-6.8, 2.3, -2.6], look: [6, 0.9, 0.6], fov: 62, yawRate: 4, yRate: 8, shake: 0.01 };
      return { kind: 'follow', at: [-6.5, 2.0, -2.6], look: [6, 0.9, 0.6], fov: 50, yawRate: 4, yRate: 8, shake: 0.01 };
    },
  },

  // 7. Garage: the hero car turning on the showroom turntable, four quick paint changes and
  // one rim change. No UI (only the canvas is captured), no names.
  garage: {
    async setup(cap) {
      const info = await cap.garage({ car: 'rpx-hyperion' });
      cap.spin = 0.55; // rad/s
      cap.g.showroom.turntable.rotation.y = Math.PI; // front three-quarter at the start
      cap.changes = [
        [0.55, () => cap.g.setPaint('#c8102e', 'metallic')], // Apex Red
        [1.35, () => cap.g.setPaint('#19b5c4', 'pearl')], // Aqua Pearl
        [2.1, () => cap.g.setRim('turbofan')],
        [2.75, () => cap.g.setPaint('#5b2bd1', 'pearl')], // Ultraviolet
        [3.55, () => cap.g.setPaint('#121317', 'gloss')], // Carbon Black
      ];
      return info;
    },
    beat(cap, t) {
      while (cap.changes.length && t >= cap.changes[0][0]) cap.changes.shift()[1]();
    },
    rig(cap, fmt, t) {
      // A slow push-in on a low three-quarter (the turntable does the turning).
      const k = ramp(t, -0.5, 5);
      if (fmt === '9x16') return { pos: [0, 1.35 - 0.1 * k, 13 - 1.5 * k], look: [0, 0.7, 0], fov: 40 };
      return { pos: [0, 1.1 - 0.1 * k, 7.2 - 0.7 * k], look: [0, 0.6, 0], fov: 36 };
    },
  },

  // 8. Finish: last lap, the player edges past the leader just before the line and crosses first.
  // A tracking camera ahead of the pair looks back at the duel; the gantry sweeps overhead.
  'finish-win': {
    watch: ['player', 'riptide', 'volta'],
    async setup(cap) {
      const info = await cap.start({ stageId: 'ec-01', car: 'tm-tempesta', rivals: COAST_CREW });
      cap.toRacing();
      for (const id of ['solaris', 'noctis', 'monarch']) cap.bench(id);
      const r = cap.race;
      const L = r.track.length;
      const D = r.course.distance; // 2 laps
      clearProps(cap, 2500, 60);
      // The leader reaches the line 3.4 s into the clip at 51 m/s; the player starts 7 m back.
      const lead = 51 * (1.5 + 3.4);
      cap.place('riptide', { s: L - lead, d: -2.4, speed: 51, dist: D - lead });
      cap.place('player', { s: L - lead - 6, d: 2.4, speed: 51, dist: D - lead - 6 });
      cap.place('volta', { s: L - lead - 26, d: -0.5, speed: 50, dist: D - lead - 26 });
      cap.direct('riptide', { lane: () => -2.4, speed: (t) => (t < 3.6 ? 51 : 42) });
      cap.direct('volta', { lane: () => -0.5, speed: () => 50 });
      cap.direct('player', { lane: () => 2.4, speed: (t) => (t < 1.7 ? 51 : 56), nitroAt: [1.7] });
      fullNitro(cap);
      for (const x of r.racers) x.lapsDone = 1;
      return { ...info, L, D };
    },
    rig(cap, fmt, t) {
      // In the leader's frame, ahead and to the player's side, looking back between the two;
      // the look turns to the player as it takes the lead.
      const k = ramp(t, 1.6, 3.2);
      const lookMix = 0.35 + 0.5 * k;
      if (fmt === '9x16') return { kind: 'follow', car: 'riptide', at: [17, 1.5, 8.5], look: [0, 0.6, 2.4], lookCar: 'player', lookCarAt: [0.5, 0.6, 0], lookMix, fov: 34 + 12 * ramp(t, 0.3, 3.0), yawRate: 5, yRate: 5, lookRate: 10 };
      return { kind: 'follow', car: 'riptide', at: [17, 1.4, 8.5], look: [0, 0.6, 2.4], lookCar: 'player', lookCarAt: [0.5, 0.6, 0], lookMix, fov: 30 + 9 * ramp(t, 0.3, 3.0), yawRate: 5, yRate: 5, lookRate: 10 };
    },
  },
};

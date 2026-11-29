import * as THREE from 'three';
import { Track } from './track.js';
import { buildTrackMeshes, buildDirectional } from './trackMeshes.js';
import { buildScenery } from './scenery.js';
import { buildAlpineScenery } from './alpineScenery.js';
import { buildNeonScenery } from './neonScenery.js';
import { loadEnvAssets } from '../render/envAssets.js';
import { SmashProps } from './props.js';
import { Vehicle, statsToParams, NITRO } from './vehicle.js';
import { DriftChain } from './driftChain.js';
import { AIDriver } from './ai.js';
import { CarFactory, ContactShadows, FLAME, LIGHTS, PLAYER_CABIN, PLAYER_FRONT, PLAYER_MIRRORS, clearCabinClip } from './raceCars.js';
import { carById } from '../data/cars.js';
import { loadCar, loadCarCockpit } from '../assets/modelLoader.js';
import { shownPaintColor } from '../garage/carPaint.js';
import { ChaseCamera } from './chaseCamera.js';
import { Cockpit, gearGlyph } from './cockpit.js';
import { CarCockpit } from './carCockpit.js';
import { cockpitTier, loadCockpitAsset } from './cockpitAsset.js';
import { tunnelShade } from './alpineSetPieces.js';
import { Gearbox } from '../audio/gearbox.js';
import { Particles, SkidMarks, SpeedLines, softDotTexture } from './effects.js';
import { mulberry32 } from './noise.js';
import { ModeProps } from './modeProps.js';
import { courseFor, raceFraction } from './course.js';
import { createMode } from './modes/index.js';
import { draftFactor, DRAFT } from './modes/rules.js';
import { SMASH_COINS } from '../data/economy.js';
import { raceSfx, raceMusic, createEngineSound, createRainSound } from '../core/audio.js';
import { BASE_STATS as BASE } from '../data/catalog.js';
import { TRACK_SEGMENTS } from '../data/career.js';
import { WEATHER } from '../data/weather.js';
import { reverseTrackDef, generatePuddles, reversePuddles } from './routes.js';
import { Rain, Lightning, LensDrops, buildPuddles } from './atmosphere.js';
import { buildBridge, buildWaterfall, buildTrails, Seabirds } from './setPieces.js';
import { MobileBloom } from '../render/bloom.js';
import { SceneCulling } from '../render/culling.js';
import { RaceQuality } from './quality.js';
import { unifyProgramStates } from '../render/programStates.js';
import { collideCars } from './contact.js';
import { FixedStep, STEP } from './fixedStep.js';
import { FrameGovernor } from '../render/frameGovernor.js';

// One race on a track: owns the 3D scene, the cars, the race state machine
// (intro → countdown → racing → finished) and reports to the HUD every frame. What kind of
// race it is (who is on the grid, how it ends, extra rules) comes from the stage's game mode
// (race/modes/index.js); the host tracks every car's distance along the stage's course.

// Step timer for the loading report: lap(name) adds the ms since the last lap to out[name].
function loadLap(out) {
  let t = performance.now();
  return (name) => {
    const now = performance.now();
    out[name] = (out[name] ?? 0) + Math.round(now - t);
    t = now;
  };
}

// The longest frame the clock takes in one go (a stalled tab); fixed steps: race/fixedStep.js.
const MAX_FRAME = 0.1;
const SMOKE = new THREE.Color(0xe9ebee);
// The player's car is rebuilt when its body, rim or wing changes.
const lookKey = (car, look) => `${car.id}|${look.rim ?? 'stock'}`;
const DUST = new THREE.Color(0xc9b48a);
const GRASS_BITS = new THREE.Color(0x8a9a52);
const SPARK = new THREE.Color(0xffb347);
const PULSE_SPARK = new THREE.Color(0xc062ff);
const PERFECT_SPARK = new THREE.Color(0x7dffe0);
const COUNTDOWN_STEP = 0.9;
const FIRE = new THREE.Color(0xff5a1a);
const EMBER = new THREE.Color(0xffc23a);
const SOOT = new THREE.Color(0x2a2b30);
const RED_DIRT = new THREE.Color(0xb4532c);
const SPRAY = new THREE.Color(0xd9e0e4);
const COAST_INPUT = { steer: 0, throttle: 0, brake: false, brakePressed: false, nitroTaps: [] };
const now = () => performance.now() / 1000;
// Running order: cars still racing by distance, then the knocked-out ones by where they went out.
const byPosition = (a, b) => (a.out !== b.out ? (a.out ? 1 : -1) : a.out ? a.place - b.place : b.progress - a.progress);
// Particle settings, filled in place for each emit (nothing is allocated per frame in a race).
const PUFF = { color: null, size: 0.6, life: 1, grow: 1.5, alpha: 0.5 };
const puff = (color, size, life, grow, alpha) => {
  PUFF.color = color;
  PUFF.size = size;
  PUFF.life = life;
  PUFF.grow = grow;
  PUFF.alpha = alpha;
  return PUFF;
};

// World builders by track biome (data/tracks.js `biome`); the coast is the default.
const SCENERY = { coast: buildScenery, alpine: buildAlpineScenery, neon: buildNeonScenery };

export class Race {
  // lowEnd: a low-end GPU (render/gpuTier.js), which gets the low cockpit tier.
  constructor(renderer, def, { onFps, lowEnd = false } = {}) {
    this.renderer = renderer;
    this.def = def;
    this.onFps = onFps;
    this.lowEnd = lowEnd;
    this.hud = null;
    this.ready = false;
    this.running = false;
    this.frame = this.frame.bind(this);
    this.resize = this.resize.bind(this);
    this.tuner = new RaceQuality();
    // Frame pacing and dynamic resolution while racing (render/frameGovernor.js).
    this.governor = new FrameGovernor();
  }

  // Builds the world once (procedural, a few hundred ms) and pre-compiles its shaders.
  // `look` is the player's rim ({ rim }, from inventory.carLook).
  // `manual`: the player chose this graphics level by hand (settings quality not 'auto').
  async prepare({ quality, manual = false, paint, car, look = {}, stage }) {
    if (this.ready) return;
    const renderer = this.renderer;
    // Where the loading time goes (ms per step, tools/perf/loading.mjs reads it).
    const lap = loadLap((this.loadTimings = {}));
    this.quality = quality;
    this.manual = manual;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(64, 1, 0.3, 3200);
    this.camera.layers.enable(1); // the cockpit (race/cockpit.js) lives on layer 1
    this.camera.layers.enable(2); // the player's car (the cockpit mirrors never see it)
    this.scene.add(this.camera);
    this.track = new Track(this.def);
    // The cabin for this GPU and graphics level (race/cockpitAsset.js): the car's own cockpit
    // model (race/carCockpit.js), fetched while the world builds; the warm-up uploads it with
    // everything else, so switching to the cockpit mid-race never compiles or uploads anything.
    this.cockpitTier = cockpitTier({ lowEnd: this.lowEnd, quality, manual });
    // The low tier (a low-end GPU on Graphics Auto) also gets the lite cars (raceCars.js) and the
    // light cabin file.
    this.liteCars = this.cockpitTier === 'low';
    const cockpitJob = loadCarCockpit(car, { tier: this.cockpitTier });
    // The player's car loads while the world builds, too.
    const playerJob = loadCar(car, { paintColor: paint.color, finish: paint.finish, lod: 'drive', ...look });
    // Route variations: the reversed road is built the first time a stage needs it.
    this.tracks = { forward: this.track, reverse: null };
    // Bundled CC0 scans (road, ground, bark, fronds, rocks); loaded once per session.
    const env = await loadEnvAssets(renderer);
    lap('envAssets');
    this.scenery = (SCENERY[this.def.biome] ?? buildScenery)(this.scene, renderer, this.track, this.def, quality, env);
    const meshes = buildTrackMeshes(this.track, renderer, { groundMaterial: this.scenery.groundMaterial, env });
    this.scene.add(meshes);
    lap('scenery+track');
    this.wet = meshes.userData.wet; // shared rain uniform: asphalt, kerbs, bridge, trails
    this.directional = { forward: meshes.getObjectByName('directional'), reverse: null };
    this.props = new SmashProps(this.track, this.def, this.scene);
    this.propSets = { forward: this.props, reverse: null };
    this.modeProps = new ModeProps(this.scene, this.track);

    // Biome set-pieces.
    const ground = (x, z) => this.scenery.terrain.sample(x, z).h;
    this.setPieces = [buildBridge(this.track, this.wet), buildWaterfall(this.scenery.terrain.gorge, ground), buildTrails(this.track, this.wet, env)].filter(Boolean);
    if (this.setPieces.length) this.scene.add(...this.setPieces);
    this.waterfall = this.setPieces.find((o) => o.name === 'waterfall') ?? null;
    this.trailBarriers = this.setPieces.find((o) => o.name === 'trails')?.userData.barriers ?? null;
    this.seabirds = new Seabirds(this.track, this.def, ground);
    if (this.seabirds.flocks.length) this.scene.add(this.seabirds.mesh);

    // Weather in motion.
    this.puddleList = generatePuddles(this.track);
    this.puddles = buildPuddles(this.track, this.puddleList, this.scenery.waterNormals);
    this.scene.add(this.puddles);
    this.rain = new Rain(this.scene, quality);
    this.lightning = new Lightning();
    this.lens = new LensDrops();
    this.bloom = new MobileBloom(renderer);
    this.weather = null;
    lap('setPieces+weather');

    // The player drives the textured track model of their car; every rival drives the light
    // LOD of the roster car it is assigned (data/rivals.js), one factory per model.
    this.rivalFactories = new Map(); // car id -> Promise<CarFactory>
    this.rivalFactoryList = []; // the ones that have loaded
    const playerTemplate = await playerJob;
    lap('playerModelWait');
    this.factory = new CarFactory(playerTemplate, { lite: this.liteCars, twins: this.playerTwins() });
    this.playerCarKey = lookKey(car, look);
    this.playerFeel = car.feel;
    // (Object3D.add() with no arguments logs an error, so empty lists are skipped.)
    if (this.factory.sharedMeshes.length) this.scene.add(...this.factory.sharedMeshes);
    this.contactShadows = new ContactShadows();
    this.scene.add(this.contactShadows.mesh);
    this.skids = new SkidMarks(this.scene);
    const dot = softDotTexture();
    this.smoke = new Particles(this.scene, { count: 360, texture: dot });
    this.sparks = new Particles(this.scene, { count: 160, additive: true, texture: dot });
    this.speedLines = new SpeedLines(this.camera);
    this.chase = new ChaseCamera(this.camera);
    this.chase.setTrack(this.track);
    // Driver view: the car's cabin, hidden until the camera sits in it (built with the player's
    // car below). Its gearbox mirrors the engine sound's (audio/gearbox.js) to drive the rev
    // counter and the gear readout.
    this.cockpit = null;
    this.cockpitShown = null;
    this.cockpitProj = { i: -1 };
    this.nightGlow = 0;
    this.gearbox = new Gearbox();
    this.gearIn = { dt: 0, speedNorm: 0, throttle: 0, neutral: true, airborne: false };
    this.fitCamera();

    const player = this.factory.build({ player: true });
    this.player = { id: 'player', name: 'You', color: paint.color, isPlayer: true, visual: player };
    player.root.traverse((o) => o.layers.set(2));
    this.factory.frontDrawPlayer(player);
    PLAYER_FRONT.value = 0;
    this.scene.add(player.root);
    lap('playerCar');
    await this.buildCockpit(car, cockpitJob);
    lap('cockpit');
    this.racers = [this.player];
    this.pool = new Map(); // rival id -> racer, built on demand per stage
    // One shader program per material for the whole race (render/programStates.js), then
    // static scenery is culled per cell from here on (render/culling.js).
    unifyProgramStates(this.scene);
    this.culling = new SceneCulling(this.scene);
    lap('culling');
    await this.setStage(stage, { compile: false });
    lap('stage+rivals');

    this.shadowState = renderer.shadowMap.enabled;
    window.addEventListener('resize', this.resize);
    this.resize();
    // Place cars so the compile pass sees a representative frame.
    this.reset({ stats: null });
    this.chase.snap(this.player.vehicle);
    await renderer.compileAsync(this.scene, this.camera);
    lap('shaders');
    this.ready = true;
  }

  // Puts a career stage on the track: its course, its game mode and its rivals. Rivals the
  // stage does not use are thrown away; new ones are baked from the shared coupe.
  async setStage(stage, { compile = true } = {}) {
    this.stage = stage;
    const seg = TRACK_SEGMENTS[stage.trackSegment];
    this.useRoute(Boolean(seg?.reverse), Boolean(seg?.forced));
    this.course = courseFor(stage, this.track.length);
    this.applyWeather(WEATHER[stage.weatherPreset] ?? WEATHER.Midday);
    this.mode = createMode(stage, this);
    const rivals = this.mode.rivals;
    const keep = new Set(rivals.map((r) => r.id));
    for (const [id, r] of this.pool) {
      if (keep.has(id)) continue;
      r.factory.release(r.visual);
      r.visual.dispose();
      this.pool.delete(id);
    }
    // Every new rival model loads at once (not one after another), then each rival is built.
    for (const r of rivals) if (!this.pool.has(r.id)) this.rivalFactory(r.car);
    for (const r of rivals) {
      if (this.pool.has(r.id)) continue;
      const factory = await this.rivalFactory(r.car);
      // Rivals sit on their contact shadow only; the player's car is the one car in the shadow map.
      const racer = { ...r, isPlayer: false, factory, visual: factory.build({ color: r.color, finish: r.finish, castShadow: false }) };
      this.scene.add(racer.visual.root);
      this.pool.set(r.id, racer);
    }
    this.racers = [this.player, ...rivals.map((r) => this.pool.get(r.id))];
    this.mode.layout();
    // Compile whatever this stage shows for the first time (new rivals, the reversed road,
    // rain, puddles, barriers); programs already built are skipped quickly.
    if (compile) {
      this.reset({ stats: null });
      await this.renderer.compileAsync(this.scene, this.camera);
    }
  }

  // The driver view's cheaper bodywork round the cabin (raceCars.js cockpitTwins): Lambert on the
  // low tier, glossy Lambert on the medium one, the full materials on high.
  playerTwins() {
    return this.cockpitTier === 'low' ? 'lambert' : this.cockpitTier === 'mid' ? 'gloss' : null;
  }

  // The factory that builds rivals in `carId` (the rival LOD, loaded once per race).
  rivalFactory(carId) {
    const id = carById(carId).id;
    if (!this.rivalFactories.has(id)) {
      this.rivalFactories.set(id, loadCar(carById(id), { lod: 'race' }).then((template) => {
        const factory = new CarFactory(template, { lite: this.liteCars });
        if (factory.sharedMeshes.length) this.scene.add(...factory.sharedMeshes);
        this.rivalFactoryList.push(factory);
        return factory;
      }));
    }
    return this.rivalFactories.get(id);
  }

  // Switches between the forward and the reversed road, and opens or closes the highway along
  // the redwood trails.
  useRoute(reverse, forced) {
    const key = reverse ? 'reverse' : 'forward';
    if (reverse && !this.tracks.reverse) {
      const def = reverseTrackDef(this.def, this.tracks.forward.length);
      const t = new Track(def);
      t.setPuddles(reversePuddles(this.puddleList, t.length));
      this.tracks.reverse = t;
      this.directional.reverse = buildDirectional(t);
      this.scene.add(this.directional.reverse);
      this.propSets.reverse = new SmashProps(t, def, this.scene);
      unifyProgramStates(this.scene);
      this.culling?.add(this.directional.reverse);
    }
    this.track = this.tracks[key];
    this.track.forced = forced;
    for (const k of ['forward', 'reverse']) {
      if (this.directional[k]) this.directional[k].visible = k === key;
      this.propSets[k]?.setVisible(k === key);
    }
    this.props = this.propSets[key];
    this.modeProps.track = this.track;
    this.chase?.setTrack(this.track);
    for (const r of this.pool?.values() ?? []) if (r.vehicle) r.vehicle.track = this.track;
    if (this.player?.vehicle) this.player.vehicle.track = this.track;
    if (this.trailBarriers) this.trailBarriers.visible = forced;
  }

  // Sky, light, fog, sea, wet road, puddles, rain, lightning and bloom for a weather preset.
  applyWeather(w) {
    if (this.weather === w) return;
    this.weather = w;
    this.scenery.applyWeather(w);
    this.wet.value = w.wet;
    // Standing water only once the road is properly wet.
    const puddles = w.wet >= 0.5;
    this.puddles.visible = puddles;
    const fwd = this.tracks.forward;
    fwd.setPuddles(puddles ? this.puddleList : []);
    this.tracks.reverse?.setPuddles(puddles ? reversePuddles(this.puddleList, this.tracks.reverse.length) : []);
    for (const t of Object.values(this.tracks)) {
      if (!t) continue;
      t.wet = w.wet;
      t.iceLevel = t.iceSpans.length ? Math.max(this.def.iceBase ?? 0, w.ice ?? 0) : 0;
    }
    this.rain.set(w.rain);
    this.lightning.enabled = w.lightning;
    this.lightning.reset();
    this.scenery.setFlash(0);
    this.bloom.setParams(w.bloom);
    // Lights on at dusk, at night and in fog, rain or snow.
    LIGHTS.on = w.sun.intensity < 1.25 || w.sun.elevation < 0.1;
    // The cockpit's gauge backlight glows brighter as the light goes.
    this.nightGlow = Math.min(1, Math.max(0, (1.3 - w.sun.intensity) / 0.9));
    // Cars, glass and puddles reflect the coast under this sky: bake it into the environment
    // cubemap from just above the start line (proxies only, so no car reflects itself).
    const f = fwd.frame(0, {});
    this.culling?.restoreAll();
    this.scenery.bakeEnvironment(new THREE.Vector3(f.x, fwd.roadY(0) + 6, f.z));
  }

  // Swaps the player's car between races (garage selection changed). Physics is untouched:
  // the Vehicle keeps simulating and the new visual just follows it.
  async setPlayerCar(car, paint, look = {}) {
    this.playerFeel = car.feel;
    if (lookKey(car, look) === this.playerCarKey) return;
    const old = this.player.visual;
    const oldFactory = this.factory;
    this.factory = new CarFactory(await loadCar(car, { paintColor: paint.color, finish: paint.finish, lod: 'drive', ...look }), { lite: this.liteCars, twins: this.playerTwins() });
    this.playerCarKey = lookKey(car, look);
    this.player.visual = this.factory.build({ player: true });
    this.player.visual.root.traverse((o) => o.layers.set(2));
    this.factory.frontDrawPlayer(this.player.visual);
    this.scene.remove(...oldFactory.sharedMeshes);
    this.scene.add(this.player.visual.root, ...this.factory.sharedMeshes);
    old.dispose();
    oldFactory.dispose();
    if (this.player.vehicle) this.player.visual.update(this.player.vehicle, 0, 0);
    this.factory.syncWheels();
    await this.buildCockpit(car);
    this.cockpitShown = null; // the new car's body is shown or hidden on the next frame
    this.fitCamera();
    await this.renderer.compileAsync(this.scene, this.camera);
  }

  // The player car's cabin: its own cockpit model when it has one (race/carCockpit.js), else
  // the shared cabin (race/cockpit.js, loaded only then). Its eye and cockpit effects come
  // with it. The windows are always closed (v76: no window button).
  async buildCockpit(car, job = loadCarCockpit(car, { tier: this.cockpitTier })) {
    const own = await job;
    if (this.cockpit) {
      this.cockpit.group.removeFromParent();
      this.cockpit.dispose();
    }
    const t = this.factory.template;
    if (own) {
      const meta = own.meta ?? t.meta ?? {};
      this.cockpit = new CarCockpit({ source: own.scene, meta, modelMatrix: t.modelMatrix, tier: this.cockpitTier });
      const eye = this.cockpit.eye ? new THREE.Vector3().fromArray(this.cockpit.eye).applyMatrix4(t.modelMatrix) : null;
      this.chase.setOwnEye(eye, this.cockpit.view);
      // In the car's own cabin: no nitro streaks across the glass, smoke and sparks fade out
      // near the eye (extras.apex.cockpitFx).
      this.cockpitFx = { speedLines: false, particleNearFade: 2.8, ...(meta.cockpitFx ?? {}) };
    } else {
      this.cockpit = new Cockpit({ lowEnd: this.lowEnd, tier: this.cockpitTier, asset: await loadCockpitAsset(this.cockpitTier) });
      this.chase.setOwnEye(null);
      this.cockpitFx = null;
    }
    this.scene.add(this.cockpit.group);
  }

  // The follow views and the driver's eye need the model's nose and roof line.
  fitCamera() {
    const box = new THREE.Box3();
    const part = new THREE.Box3();
    const group = this.factory.template.group;
    group.updateMatrixWorld(true);
    group.traverse((o) => {
      if (!o.isMesh || !o.visible || o.name === 'beam') return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      if (mats.some((m) => m.blending !== THREE.NormalBlending || m.transparent)) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      box.union(part.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld));
    });
    if (box.isEmpty()) return;
    this.chase.setCarSize(box.max.x, box.max.y);
  }

  // Camera view from settings or the HUD toggle (CAMERA_VIEWS); takes effect immediately.
  // Nothing else ever changes the view.
  setCameraView(view) {
    this.chase.setView(view, this.player?.vehicle);
  }

  // Free look (race/freeLook.js): only while the race camera is following the car, during
  // the countdown and the race, not paused.
  get freeLookAllowed() {
    // Chase and Close only: the cockpit always looks straight ahead.
    return this.running && this.chase.mode === 'chase' && this.chase.view !== 'cockpit' && (this.phase === 'countdown' || this.phase === 'racing');
  }

  freeLookDrag(dx, dy) {
    if (this.freeLookAllowed) this.chase.freeLookDrag(dx, dy);
  }

  freeLookRelease() {
    this.chase?.freeLookRelease();
  }

  resize() {
    if (!this.camera) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const ph = h * this.renderer.getPixelRatio() * (this.bloom?.scale ?? 1);
    this.smoke.setViewport(ph, this.camera.fov);
    this.sparks.setViewport(ph, this.camera.fov);
    this.waterfall?.userData.setViewport(ph, this.camera.fov);
    this.bloom?.resize();
  }

  // stats: player's effective stats (0..100) from the garage upgrades.
  reset({ stats }) {
    const track = this.track;
    const course = this.course;
    const mode = this.mode;
    const rand = mulberry32(Math.floor(Math.random() * 1e9));
    const base = stats ?? BASE;
    // Rivals scale a little with the player's upgrades so races stay close, and with how hard
    // the stage's rival set pushes.
    const upgradeBoost = stats ? Math.max(0, (stats.speed + stats.accel + stats.handling + stats.nitro - 200) / 4) * 0.45 : 0;
    const boost = upgradeBoost + mode.difficulty * 4;
    const rivals = this.racers.filter((r) => !r.isPlayer);
    const order = rivals.map((_, i) => i); // rival grid order (shuffled)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const duel = mode.id === 'BossDuel';
    this.racers.forEach((r) => {
      const slot = mode.gridSlot(r, r.isPlayer ? -1 : order[rivals.indexOf(r)]);
      const back = 14 + Math.max(0, Math.floor(slot / 2)) * 11;
      const s = track.wrapS(course.startS - back);
      const d = slot < 0 ? 0 : slot % 2 ? 4.2 : -4.2;
      let params;
      if (r.isPlayer) params = statsToParams(base, this.playerFeel);
      else {
        params = statsToParams({
          speed: BASE.speed + r.stats.speed + boost,
          nitro: BASE.nitro + r.stats.nitro + boost,
          handling: BASE.handling + r.stats.handling + boost,
          accel: BASE.accel + r.stats.accel + boost,
        });
      }
      if (!r.vehicle) r.vehicle = new Vehicle(track, params, { passiveNitro: r.isPlayer ? 0.6 : 3.2, skills: r.isPlayer });
      r.vehicle.params = params;
      r.vehicle.reset(s, d);
      // Contact footprint from the car's model: a 5.2 m open-wheeler and a 4.2 m rally coupe
      // do not bump at the same distance.
      const ch = r.visual.chassis;
      if (ch) {
        r.vehicle.collider = { offset: Math.max(0.4, (ch.length - ch.width) / 2), radius: ch.width / 2 };
        r.vehicle.size = { halfLength: ch.length / 2, halfWidth: ch.width / 2 };
      }
      r.vehicle.proximity = false;
      if (!r.isPlayer) r.ai = new AIDriver(r.vehicle, track, { aggression: r.aggression, skill: Math.min(1, r.skill + mode.difficulty * 0.01), laneBias: r.laneBias, rand, duel });
      else r.ai = null;
      r.dist = -back; // metres along the course from the start line
      r.lastS = r.vehicle.proj.s;
      r.lapsDone = -1;
      r.progress = r.dist;
      r.finished = false;
      r.out = false;
      r.place = 0;
      r.finishTime = 0;
      r.lapStart = 0;
      r.lapTimes = [];
      r.draft = 0;
      r.visual.root.scale.setScalar(1);
      r.visual.update(r.vehicle, 0, 0);
      r.skidTrails = [null, null];
    });
    this.syncWheels();
    this.props.reset();
    this.seabirds.reset();
    this.lightning.reset();
    this.scenery.setFlash(0);
    this.skids.clear();
    this.smoke.clear();
    this.sparks.clear();
    this.time = 0;
    (this.physicsClock ??= new FixedStep()).reset();
    this.raceTime = 0;
    this.stateTime = 0;
    this.phase = 'intro';
    this.driftTotal = 0;
    this.chain ??= new DriftChain();
    this.chain.reset();
    this.bestCombo = 1;
    this.perfects = 0;
    this.smashes = 0;
    this.bigAirs = 0;
    this.airTotal = 0;
    this.pulses = 0;
    this.topSpeed = 0;
    this.result = null;
    this.lastCountdown = null;
    this.stuckTime = 0;
    this.hits = [];
    this.positions = [...this.racers];
    mode.start();
  }

  // earnedStars: the stage's stars already held, for the intro card's objective list.
  // `startNitro`: the briefing's rewarded "Fill Nitrous Tank" perk (100% nitro on the grid).
  // `fx`: the player's tyre smoke and nitro trail colours ({ smoke, nitro } FX_COLORS entries).
  begin({ stats, paint, fx = null, input, hud, onFinish, autoQuality = false, earnedStars = 0, startNitro = false, bloom = 'low' }) {
    this.autoQuality = autoQuality;
    if (!autoQuality) this.tuner = new RaceQuality();
    this.bloom.setLevel(this.tuner.bloomFor(bloom));
    // Renderer settings are fixed from here to the finish (race/quality.js).
    if (autoQuality) this.tuner.step(this.renderer, this.bloom, () => this.resize());
    FLAME.hdr = this.bloom.enabled ? 2.6 : 1;
    // Each weather preset has its own exposure on top of the renderer's (restored on exit).
    this.baseExposure ??= this.renderer.toneMappingExposure;
    this.renderer.toneMappingExposure = this.baseExposure * this.weather.exposure;
    this.input = input;
    this.hud = hud;
    this.onFinish = onFinish;
    this.factory.setPlayerPaint(paint.color, paint.finish);
    // Factory Livery shows the car's own colour (extras.apex.factoryPaint), never the swatch.
    const shown = shownPaintColor(this.factory.paint, paint.color, paint.finish);
    this.cockpit.setPaint(shown);
    this.player.color = shown;
    this.playerSmoke = fx?.smoke ? new THREE.Color(fx.smoke.color) : SMOKE;
    this.player.visual.setNitroFx(fx?.nitro ?? null);
    if (this.shadowState !== this.renderer.shadowMap.enabled) {
      this.shadowState = this.renderer.shadowMap.enabled;
      this.scene.traverse((o) => o.material && [].concat(o.material).forEach((m) => (m.needsUpdate = true)));
    }
    this.scenery.sun.castShadow = this.renderer.shadowMap.enabled;
    this.reset({ stats });
    if (startNitro) this.player.vehicle.nitro = NITRO.max;
    this.gearbox.reset();
    this.chase.resetFreeLook();
    this.chase.snap(this.player.vehicle);
    // A steady 30 FPS on a low-end GPU on Graphics: Auto, 60 elsewhere; full render scale.
    this.governor.reset({ target: this.lowEnd && autoQuality ? 30 : 60, scale: 1 });
    this.paceTarget = this.governor.target;
    this.applyRenderScale();
    const w0 = performance.now();
    this.warmUp();
    this.warmUpMs = Math.round(performance.now() - w0);
    input.setEnabled(false);
    this.chase.intro(this.player.vehicle, 3.2);
    this.engine?.stop();
    this.engine = createEngineSound();
    this.rainSound?.stop();
    this.rainSound = this.weather.rain > 0 ? createRainSound() : null;
    this.rainSound?.set(this.weather.rain);
    this.lens.set(this.weather.rain);
    raceMusic.start();
    this.hud.intro(this.mode.intro(), this.course, { objectives: this.stage.objectives, earned: earnedStars });
    this.start();
  }

  // Everything the race can draw, made resident before the countdown (the loading wipe still
  // covers the screen): every shader program the scene, its shadow pass and the bloom passes
  // need, every texture uploaded, every vertex and index buffer on the GPU. Objects hidden at
  // the start (rain, snow, puddles, the far LOD batches, flames, sparks, the reversed road)
  // are shown for one draw of the whole world, nothing frustum-culled, into an 8x8 target.
  // Without it three.js compiles and uploads on first sight, in the middle of the race: a
  // stall of 50-500 ms on a phone each time something new comes into view.
  warmUp() {
    const r = this.renderer;
    const scene = this.scene;
    unifyProgramStates(scene); // rivals and set-pieces added since prepare()
    this.culling.restoreAll();
    const shown = [];
    const unculled = [];
    const textures = new Set();
    scene.traverse((o) => {
      if (!o.visible) {
        o.visible = true;
        shown.push(o);
      }
      if (o.frustumCulled) {
        o.frustumCulled = false;
        unculled.push(o);
      }
      for (const m of [].concat(o.material ?? [])) {
        for (const v of Object.values(m)) if (v?.isTexture) textures.add(v);
        for (const u of [...Object.values(m.uniforms ?? {}), ...Object.values(m.userData?.uniforms ?? {})]) if (u?.value?.isTexture) textures.add(u.value);
      }
    });
    // The medium tier's glossy driver-view materials reflect the race's sky (set before compiling).
    this.player?.visual?.setCockpitEnvironment(scene.environment);
    this.cockpit?.setEnvironment?.(scene.environment);
    for (const t of textures) if (!t.isRenderTargetTexture) r.initTexture(t);
    r.compile(scene, this.camera);
    this.warmTarget ??= new THREE.WebGLRenderTarget(8, 8, { depthBuffer: true });
    const target = r.getRenderTarget();
    r.setRenderTarget(this.warmTarget);
    r.render(scene, this.camera);
    r.setRenderTarget(target);
    for (const o of shown) o.visible = false;
    for (const o of unculled) o.frustumCulled = true;
    // Back to what the camera sees (the culler repacks on its next update), then one real
    // frame through the bloom chain: its targets are allocated and its passes compiled.
    this.culling.update(this.camera);
    this.bloom.resize();
    this.bloom.render(scene, this.camera);
    const visual = this.player?.visual;
    // The body twins for the driver view (raceCars.js cockpitTwins), the same way.
    if (visual?.twins?.length) {
      const own = Boolean(this.cockpitShown && this.cockpitFx);
      visual.setCockpitLook(!own);
      r.compile(scene, this.camera);
      const prev = r.getRenderTarget();
      r.setRenderTarget(this.warmTarget);
      r.render(scene, this.camera);
      r.setRenderTarget(prev);
      visual.setCockpitLook(own);
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.governor.lastRun = null;
    this.fpsAcc = 0;
    this.fpsFrames = 0;
    this.renderer.setAnimationLoop(this.frame);
  }

  stop() {
    this.running = false;
    this.renderer.setAnimationLoop(null);
  }

  pause() {
    if (this.phase === 'paused' || !this.running) return;
    this.resumePhase = this.phase;
    this.phase = 'paused';
    this.input.setEnabled(false);
    this.chase.freeLookRelease();
    this.engine?.update({ dt: 0, throttle: 0, volume: 0 });
    this.rainSound?.set(0);
    raceMusic.setPaused(true);
  }

  resume() {
    if (this.phase !== 'paused') return;
    this.phase = this.resumePhase;
    this.rainSound?.set(this.weather.rain);
    raceMusic.setPaused(false);
    this.last = performance.now();
    this.governor.lastRun = null;
    this.input.setEnabled(this.phase === 'racing');
  }

  // QA (?debug): let the AI drive the player's car.
  autopilot(skill = 0.97) {
    this.player.ai = new AIDriver(this.player.vehicle, this.track, { aggression: 0.6, skill });
  }

  get isPaused() {
    return this.phase === 'paused';
  }

  exit() {
    this.stop();
    this.input?.setEnabled(false);
    this.engine?.stop();
    this.engine = null;
    this.rainSound?.stop();
    this.rainSound = null;
    this.lens.set(0);
    this.bloom.dispose();
    if (this.baseExposure != null) this.renderer.toneMappingExposure = this.baseExposure;
    this.renderer.setRenderTarget(null);
    raceMusic.stop();
  }

  // Frees the GPU side of this track (geometries, materials, textures, render targets) when
  // the player moves to a race on another track. The race cannot be used afterwards.
  dispose() {
    this.exit();
    window.removeEventListener('resize', this.resize);
    const textures = new Set();
    this.culling?.dispose();
    this.modeProps?.dispose();
    this.scene?.traverse((o) => {
      o.geometry?.dispose();
      o.shadow?.dispose(); // the sun's shadow map
      if (o.isInstancedMesh) o.dispose();
      for (const m of [].concat(o.material ?? [])) {
        for (const v of Object.values(m)) if (v?.isTexture) textures.add(v);
        for (const u of [...Object.values(m.uniforms ?? {}), ...Object.values(m.userData.uniforms ?? {})]) if (u?.value?.isTexture) textures.add(u.value);
        m.dispose();
      }
    });
    // Shared photo assets (render/envAssets.js) stay loaded for the next track.
    for (const t of textures) if (!t.userData?.shared) t.dispose();
    this.scenery?.disposeEnvironment();
    this.bloom?.destroy();
    this.warmTarget?.dispose();
    this.cockpit?.dispose();
    this.scene?.environment?.dispose();
    this.scene = null;
    this.culling = null;
    this.ready = false;
  }

  frame(nowMs) {
    // Frame pacing (v76): only once a whole frame interval of the target rate has passed.
    if (!this.governor.shouldRun(nowMs)) return;
    // rAF stamps a frame with the time it began, which can be earlier than a long task that
    // ran just before it (the warm-up): never let that run time backwards.
    const dt = Math.max(0, Math.min(MAX_FRAME, (nowMs - this.last) / 1000));
    this.last = nowMs;
    this.trackPerformance(dt);
    if (this.phase !== 'paused') this.update(dt);
    // Dynamic resolution: late frames lower the render scale a little (only while racing).
    if (this.phase === 'racing' && this.governor.sample(dt * 1000)) this.applyRenderScale();
    this.render();
  }

  // The governor's render scale to the scene target, and the point sprites' pixel scale with it.
  applyRenderScale() {
    this.bloom.setScale(this.governor.scale);
    this.resize();
  }

  // One frame on screen: the scene through bloom (v76: no mirror pass).
  render() {
    // Driver view of a car with its own cabin: the body cut away inside the greenhouse
    // (raceCars.js cabinClip), in this frame's camera space.
    if (!(this.cockpitShown && this.cockpitFx && this.cockpit?.clipMatrix)) clearCabinClip();
    else {
      this.camera.updateMatrixWorld();
      if (!this.cockpit.clipMatrix(this.camera, PLAYER_CABIN.value, PLAYER_MIRRORS.value)) clearCabinClip();
    }
    this.bloom.render(this.scene, this.camera);
  }

  // Frame rate for the FPS readout and, while racing, for auto quality (race/quality.js), which
  // only ever acts between races.
  trackPerformance(dt) {
    this.fpsAcc += dt;
    this.fpsFrames += 1;
    if (this.fpsAcc < 1) return;
    const fps = this.fpsFrames / this.fpsAcc;
    this.fpsAcc = 0;
    this.fpsFrames = 0;
    this.onFps?.(fps);
    // Judged against the rate the race started at (a low-end 30 FPS race is not "slow"; a 60
    // that had to drop to 30 is).
    if (this.autoQuality && this.phase === 'racing') this.tuner.sample(fps, this.paceTarget);
  }

  update(dt) {
    this.time += dt;
    this.stateTime += dt;
    const player = this.player.vehicle;

    if (this.phase === 'intro') {
      if (this.chase.mode !== 'intro') this.toPhase('countdown');
    } else if (this.phase === 'countdown') {
      const n = 3 - Math.floor(this.stateTime / COUNTDOWN_STEP);
      if (n !== this.lastCountdown) {
        this.lastCountdown = n;
        if (n > 0) {
          raceSfx.beep();
          this.hud.countdown(String(n));
        } else {
          raceSfx.go();
          this.hud.countdown('GO!');
          this.toPhase('racing');
          this.input.setEnabled(true);
        }
      }
    }

    const simulate = this.phase === 'racing' || this.phase === 'finished';
    const playerInput = this.input.read(dt);
    if (!simulate) {
      playerInput.nitroTaps.length = 0;
    } else {
      this.raceTime += dt;
      this.stepPhysics(dt, playerInput);
      this.updateProgress();
      this.onChain(this.chain.update(dt));
      if (this.phase === 'racing') {
        this.mode.update(dt);
        this.watchPlayer(dt, playerInput);
      }
    }

    // Visuals, drawn where the cars are at this instant (between the last two steps).
    this.blendCars();
    for (const r of this.racers) {
      if (r.out && !r.isPlayer) continue;
      if (r.isPlayer) r.visual.steerInput = r.ai ? r.ai.input.steer : r.out ? 0 : playerInput.steer;
      else r.visual.steerInput = r.ai.input.steer;
      r.visual.update(r.vehicle, dt, this.time);
      this.emitEffects(r, dt);
    }
    this.syncWheels();
    this.skids.update(dt);
    this.smoke.update(dt, -0.6);
    this.sparks.update(dt, 9);
    this.props.update(dt);
    this.modeProps.update(dt, this.time);
    this.scenery.update(this.time, this.camera, player, this.racers);
    this.scenery.follow(player.pos);
    this.updateAtmosphere(dt, player, simulate);

    const chaseOpts = (this.chaseOpts ??= { boostTier: 0 });
    chaseOpts.boostTier = player.tier;
    // Driver view of a car with its own cabin (v76): the eye and the cabin ride on the car
    // body's own world matrix (suspension, lean and squat included), the same one the bonnet,
    // the wings and the pillars seen through the glass are drawn with.
    if (this.cockpitFx && this.chase.view === 'cockpit') {
      const body = this.player.visual.frame;
      body.updateWorldMatrix(true, false);
      this.chase.frame = body.matrixWorld;
    } else this.chase.frame = null;
    this.chase.update(dt, player, chaseOpts);
    this.updateCockpit(dt, playerInput);
    this.culling.update(this.camera);
    const lineLevel = player.tier === 2 ? 1 : player.tier === 1 ? 0.5 : 0;
    // In the car's own cabin the nitro streaks stay off (extras.apex.cockpitFx.speedLines).
    const lines = this.cockpitShown && this.cockpitFx && !this.cockpitFx.speedLines ? 0 : lineLevel;
    this.speedLines.update(dt, simulate ? lines : 0, Math.max(20, player.speed), player.tier);

    this.processEvents();
    this.updateEngine(playerInput, dt);
    this.updateHud();

    if (this.phase === 'finished' && !this.resultShown && this.stateTime > 1.6) {
      this.resultShown = true;
      this.hud.results(this.result);
    }
    this.unblendCars();
  }

  // Runs whole STEP-long physics steps until the simulation has caught up with the clock
  // (C10: the same steps at 120, 60, 45, 30, 20 or 15 fps, no slow motion above 10 fps).
  // One-shot inputs (nitro taps, the drift press) wait for the next frame that steps.
  stepPhysics(dt, playerInput) {
    const n = this.physicsClock.frame(dt);
    const pend = (this.pending ??= { taps: [], brakePressed: false });
    if (n === 0) {
      // No step this frame: keep the edges for the next one.
      for (const t of playerInput.nitroTaps) pend.taps.push(t);
      pend.brakePressed ||= playerInput.brakePressed;
      return;
    }
    if (pend.taps.length || pend.brakePressed) {
      playerInput.nitroTaps.unshift(...pend.taps);
      playerInput.brakePressed ||= pend.brakePressed;
      pend.taps.length = 0;
      pend.brakePressed = false;
    }
    for (let k = 0; k < n; k++) {
      this.saveCars();
      this.simStep(STEP, playerInput, k === 0);
    }
  }

  // Each car's pose before the step, for drawing between steps.
  saveCars() {
    for (const r of this.racers) {
      const v = r.vehicle;
      if (!v) continue;
      const p = (v.prevPose ??= { x: 0, y: 0, z: 0, heading: 0, pitch: 0, forward: 0, vx: 0, vz: 0, yawRate: 0 });
      p.x = v.pos.x;
      p.y = v.pos.y;
      p.z = v.pos.z;
      p.heading = v.heading;
      p.pitch = v.pitch;
      p.forward = v.forward;
      p.vx = v.vel.x;
      p.vz = v.vel.y;
      p.yawRate = v.yawRate;
    }
  }

  // While the simulation is ahead of the clock, moves every car back to where it was at this
  // instant (between its last two steps) for the visuals, cameras and effects of this frame;
  // unblendCars() puts the simulated pose back.
  // v76: k < 0 (the simulation a little behind the clock) draws them that much further along
  // their last step, and the speeds the visuals and cameras read (forward speed, velocity, yaw
  // rate) blend too, so nothing measured from them changes in steps.
  blendCars() {
    this.blended = false;
    const k = this.physicsClock.blend;
    if (Math.abs(k) <= 1e-4) return;
    for (const r of this.racers) {
      const v = r.vehicle;
      const p = v?.prevPose;
      if (!p) continue;
      const c = (v.simPose ??= { x: 0, y: 0, z: 0, heading: 0, pitch: 0, forward: 0, vx: 0, vz: 0, yawRate: 0 });
      c.x = v.pos.x;
      c.y = v.pos.y;
      c.z = v.pos.z;
      c.heading = v.heading;
      c.pitch = v.pitch;
      c.forward = v.forward;
      c.vx = v.vel.x;
      c.vz = v.vel.y;
      c.yawRate = v.yawRate;
      v.pos.x -= (c.x - p.x) * k;
      v.pos.y -= (c.y - p.y) * k;
      v.pos.z -= (c.z - p.z) * k;
      let dh = c.heading - p.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      v.heading -= dh * k;
      v.pitch -= (c.pitch - p.pitch) * k;
      v.forward -= (c.forward - p.forward) * k;
      v.vel.x -= (c.vx - p.vx) * k;
      v.vel.y -= (c.vz - p.vz) * k;
      v.yawRate -= (c.yawRate - p.yawRate) * k;
    }
    this.blended = true;
  }

  unblendCars() {
    if (!this.blended) return;
    this.blended = false;
    for (const r of this.racers) {
      const v = r.vehicle;
      const c = v?.simPose;
      if (!c || !v.prevPose) continue;
      v.pos.set(c.x, c.y, c.z);
      v.heading = c.heading;
      v.pitch = c.pitch;
      v.forward = c.forward;
      v.vel.set(c.vx, c.vz);
      v.yawRate = c.yawRate;
    }
  }

  // Track boundary safety net for the player: pinned against a fence with the throttle open
  // for 3 s, driving the wrong way for 4 s, or (should the physics ever fail) off the road or
  // not a number. The car is put back on the road where it is, facing the right way.
  watchPlayer(dt, input) {
    const r = this.player;
    const v = r.vehicle;
    if (r.out || r.ai) return;
    const p = v.proj;
    const limit = p.trail ? p.trail.wallLimitAt(p.ls) : this.track.wallLimit;
    const lost =
      !Number.isFinite(v.pos.x + v.pos.y + v.pos.z + v.vel.x + v.vel.y) ||
      (!v.zone && Math.abs(p.d) > limit + 12) ||
      (!v.airborne && v.pos.y < v.groundY - 4);
    const pushing = v.speed < 2 && (input.throttle ?? 1) > 0.5 && !(+input.brake > 0);
    this.stuckTime = pushing ? this.stuckTime + dt : 0;
    if (!lost && this.stuckTime < 3 && v.wrongWay < 4) return;
    this.stuckTime = 0;
    const s = Number.isFinite(p.s) ? p.s : 0;
    v.recover(s, p.trail || !Number.isFinite(p.d) ? 0 : Math.max(-4, Math.min(4, p.d)));
    // No camera cut: the follow views glide after the car to its new spot.
    this.hud.callout('BACK ON TRACK', 'cam');
  }

  // Lightning and thunder, rain around the camera and on the lens, puddle ripples, the
  // waterfall, and the seabirds (which only scatter for a car that is racing).
  updateAtmosphere(dt, player, racing) {
    const { flash, thunder } = this.lightning.update(dt);
    this.scenery.setFlash(flash);
    this.bloom.flash = flash * 0.8;
    if (thunder) raceSfx.thunder(thunder);
    this.rain.update(this.time, this.camera, player, flash);
    this.lens.update(dt, player.speed);
    if (this.puddles.visible) this.puddles.userData.update(this.time, this.weather.wet);
    this.waterfall?.userData.update(this.time);
    this.seabirds.update(dt, this.time, racing ? player : null, player.speed);
  }

  syncWheels() {
    this.factory.syncWheels();
    for (const f of this.rivalFactoryList) f.syncWheels();
    this.contactShadows.sync(this.racers);
  }

  toPhase(p) {
    this.phase = p;
    this.stateTime = 0;
  }

  simStep(h, playerInput, first) {
    const active = this.active;
    const ctx = (this._ctx ??= { time: 0, cars: null, props: null, racing: true, playerGap: 0, rival: null });
    ctx.time = this.time;
    ctx.cars = active;
    ctx.props = this.props;
    ctx.playerGap = 0;
    ctx.rival = this.player.out ? null : this.player.vehicle;
    const playerProgress = this.player.progress;
    for (const r of active) {
      let input;
      if (r.ai) {
        ctx.playerGap = r.isPlayer ? 0 : playerProgress - r.progress;
        input = r.ai.update(h, ctx);
      } else {
        input = playerInput;
        if (!first) {
          // Edge events only once per frame.
          input = this._sub || (this._sub = { steer: 0, throttle: 1, brake: false, brakePressed: false, nitroTaps: [] });
          input.steer = playerInput.steer;
          input.throttle = playerInput.throttle;
          input.brake = playerInput.brake;
        }
      }
      r.vehicle.step(h, input, r.ai ? this.time : now());
    }
    // A knocked-out player coasts to a stop under the camera.
    if (this.player.out) this.player.vehicle.step(h, COAST_INPUT, this.time);
    this.applyDraft(active, h);
    // Car-to-car contact.
    const n = active.length;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) this.collideCars(active[i].vehicle, active[j].vehicle);
    // Props scatter without slowing anyone down; the player earns a little nitro for each.
    for (const r of active) {
      const hits = this.props.collide(r.vehicle, this.hits);
      for (const p of hits) {
        const big = p.type !== 'cone';
        if (p.type === 'neon' && p.first) this.sparkBurst(p.pos, p.glow);
        if (r.isPlayer) {
          if (p.type === 'stall' || p.type === 'neon') raceSfx.shatter(p.type);
          else raceSfx.smash(big);
          this.chase.bump(big ? 0.35 : 0.1);
          if (p.first) {
            this.smashes += 1;
            r.vehicle.addNitro(big ? 5 : 2);
            this.hud.callout(`SMASH +${SMASH_COINS}`, 'smash');
          }
        }
      }
    }
  }

  // Cars still in the race (Elimination knocks them out one by one).
  // (One array, refilled: read it before the next call.)
  get active() {
    const list = (this._active ??= []);
    list.length = 0;
    for (const r of this.racers) if (!r.out) list.push(r);
    return list;
  }

  // Slipstream: a car tucked in behind another gets extra pull along its heading.
  applyDraft(active, h) {
    const strength = this.mode.draft;
    for (const r of active) {
      r.draft = 0;
      if (!strength || r.vehicle.airborne) continue;
      const v = r.vehicle;
      let best = 0;
      for (const o of active) {
        if (o === r) continue;
        const ahead = this.track.delta(v.proj.s, o.vehicle.proj.s);
        best = Math.max(best, draftFactor(ahead, o.vehicle.proj.d - v.proj.d, v.speed));
      }
      if (!best) continue;
      r.draft = best;
      const a = DRAFT.accel * strength * best * h;
      v.vel.x += Math.cos(v.heading) * a;
      v.vel.y -= Math.sin(v.heading) * a;
    }
  }

  // Car-to-car contact between the two bodies as boxes of their real length and width
  // (race/contact.js): pushed fully apart along the axis that separates them least, a bounce
  // along that normal (restitution 0.3, equal masses, as before), and a spin from where on
  // the body the hit lands (a nudge on the rear quarter turns the car; a straight push does
  // not), so no random jolt.
  collideCars(a, b) {
    collideCars(a, b);
  }

  // Distance along the course for every car, laps, the finish line and the running order.
  updateProgress() {
    const L = this.track.length;
    const course = this.course;
    for (const r of this.racers) {
      const s = r.vehicle.proj.s;
      if (r.out) {
        r.lastS = s;
        continue;
      }
      let ds = s - r.lastS;
      if (ds < -L / 2) ds += L;
      else if (ds > L / 2) ds -= L;
      r.lastS = s;
      r.dist += ds;
      if (!r.finished) {
        const lap = Math.floor(r.dist / L);
        if (lap > r.lapsDone) {
          if (lap >= 1 && course.layout === 'circuit') r.lapTimes.push(this.raceTime - r.lapStart);
          r.lapsDone = lap;
          r.lapStart = this.raceTime;
          if (r.isPlayer && course.layout === 'circuit' && !course.endless && lap === course.laps - 1 && course.laps > 1) {
            raceSfx.lap();
            this.hud.callout('FINAL LAP', 'lap');
          }
        }
        if (r.dist >= course.distance) this.finishRacer(r);
      }
      r.progress = r.finished ? course.distance + 1e6 - r.finishTime : r.dist;
    }
    if (this.phase === 'racing') this.topSpeed = Math.max(this.topSpeed, Math.abs(this.player.vehicle.forward) * 3.6);
    const order = this.positions;
    order.length = 0;
    for (const r of this.racers) order.push(r);
    order.sort(byPosition);
  }

  finishRacer(r) {
    r.finished = true;
    r.finishTime = this.raceTime;
    r.place = this.racers.filter((x) => x.finished).length;
    if (r.lapTimes.length === 0 || this.course.layout !== 'circuit') r.lapTimes.push(this.raceTime - r.lapStart);
    if (r.isPlayer) this.endRun({ finished: true, reason: 'finish', position: r.place });
  }

  // Knocks a car out of the race (Elimination): a fireball, then it is gone.
  eliminate(r) {
    if (r.out) return;
    let alive = 0;
    for (const x of this.racers) if (!x.out) alive++;
    r.out = true;
    r.place = alive;
    const v = r.vehicle;
    this.explode(v.pos, r.isPlayer);
    raceSfx.eliminated(r.isPlayer);
    const near = v.pos.distanceTo(this.player.vehicle.pos);
    this.chase.bump(Math.max(0.1, 0.8 - near / 120));
    this.hud.flash('elim');
    if (r.isPlayer) {
      this.endRun({ finished: true, reason: 'eliminated', position: alive });
      return;
    }
    r.visual.root.scale.setScalar(1e-4);
    this.hud.callout(`${r.name.toUpperCase()} ELIMINATED`, 'elim');
    if (alive - 1 === 1 && !this.player.out && this.phase === 'racing') this.endRun({ finished: true, reason: 'champion', position: 1 });
  }

  explode(pos, big) {
    for (let k = 0; k < (big ? 70 : 50); k++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 4 + Math.random() * 12;
      this.sparks.emit(pos.x, pos.y + 0.8, pos.z, Math.cos(a) * sp, 3 + Math.random() * 10, Math.sin(a) * sp, puff(Math.random() < 0.5 ? FIRE : EMBER, 0.35 + Math.random() * 0.3, 0.5 + Math.random() * 0.6, -0.2, 1));
    }
    for (let k = 0; k < 26; k++) {
      this.smoke.emit(pos.x + (Math.random() - 0.5) * 2, pos.y + 0.6, pos.z + (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 4, 2 + Math.random() * 3, (Math.random() - 0.5) * 4, puff(k < 8 ? FIRE : SOOT, 1.4, 1.2 + Math.random() * 0.8, 3.2, k < 8 ? 0.7 : 0.5));
    }
  }

  // Sparks for mode pickups (Time Trial pylons).
  burst(pos, color, n = 20) {
    for (let k = 0; k < n; k++) {
      this.sparks.emit(pos.x, pos.y + 1 + Math.random(), pos.z, (Math.random() - 0.5) * 8, 2 + Math.random() * 5, (Math.random() - 0.5) * 8, puff(color, 0.22, 0.4 + Math.random() * 0.35, -0.3, 1));
    }
  }

  // The player's run is over: they crossed the line, ran out of time, or were knocked out.
  endRun({ finished = true, reason = 'finish', position = null }) {
    if (this.result) return;
    const r = this.player;
    if (!r.finished) {
      r.finished = finished;
      r.finishTime = this.raceTime;
    }
    r.done = true;
    // Autopilot takes over while the camera orbits (a knocked-out car just coasts).
    if (!r.out) r.ai = new AIDriver(r.vehicle, this.track, { aggression: 0.2, skill: 0.8 });
    // Bank a drift or chain still running as the run ends.
    if (r.vehicle.drifting) r.vehicle.endDrift();
    this.processEvents();
    this.onChain(this.chain.finish());
    this.input.setEnabled(false);
    this.toPhase('finished');
    this.resultShown = false;
    this.chase.orbit(r.vehicle);
    if (reason === 'finish' || reason === 'champion') raceSfx.finish();
    else if (reason === 'timeout') raceSfx.empty();
    const place = position ?? this.positions.indexOf(r) + 1;
    const laps = r.lapTimes.filter((t) => t > 0);
    // Raw run metrics; coins and stars are worked out by the career (core/career.js) when
    // main.js banks the result.
    this.result = {
      stageId: this.stage.stageId,
      mode: this.mode.id,
      reason,
      trackId: this.def.id,
      trackName: this.course.name,
      finished,
      position: place,
      total: this.racers.length,
      time: Math.round(this.raceTime * 1000) / 1000,
      bestLap: laps.length ? Math.min(...laps) : null,
      driftScore: Math.round(this.driftTotal),
      driftDistance: Math.round(r.vehicle.driftDistance),
      airTime: Math.round(this.airTotal * 10) / 10,
      pulses: this.pulses,
      smashes: this.smashes,
      perfectExits: this.perfects,
      bestCombo: this.bestCombo,
      topSpeed: Math.round(this.topSpeed),
    };
    this.mode.finalize(this.result);
    this.result.view = this.mode.view(this.result);
    this.hud.callout(this.mode.finishCallout(this.result), reason === 'finish' || reason === 'champion' ? 'finish' : 'over');
    this.onFinish?.(this.result);
  }

  processEvents() {
    const v = this.player.vehicle;
    for (const e of v.events) {
      switch (e.type) {
        case 'blue':
          raceSfx.nitro();
          this.hud.callout('NITRO', 'blue');
          break;
        case 'pulse':
          this.pulses += 1;
          raceSfx.pulse();
          this.chase.bump(0.4);
          this.hud.callout('PULSE NITRO!', 'pulse');
          this.hud.flash('pulse');
          break;
        case 'pulseExtend':
          raceSfx.nitro();
          break;
        case 'nitroEmpty':
          raceSfx.empty();
          this.hud.callout('NITRO LOW', 'warn');
          break;
        case 'driftStart':
          raceSfx.chirp();
          this.hud.flash('drift');
          this.onChain(this.chain.start());
          break;
        case 'driftEnd':
          this.onChain(this.chain.end(e.value));
          break;
        case 'perfectExit':
          this.perfects += 1;
          raceSfx.perfect();
          this.chase.bump(0.3);
          this.hud.callout('PERFECT!', 'perfect');
          this.hud.flash('perfect');
          this.perfectBurst(v);
          break;
        case 'wall':
          if (e.value > 3) {
            raceSfx.wall(e.value);
            this.chase.bump(Math.min(0.6, e.value * 0.03));
          }
          // A hard hit ends the drift chain early: what is banked pays out, no more links.
          if (e.value > 9) this.onChain(this.chain.finish());
          break;
        case 'bump':
          if (e.value > 2) {
            raceSfx.bump();
            this.chase.bump(Math.min(0.5, e.value * 0.04));
          }
          break;
        case 'land':
          if (e.value > 4) {
            raceSfx.land(e.value);
            this.chase.bump(Math.min(0.7, e.value * 0.05));
          }
          break;
        case 'air':
          this.airTotal += e.value;
          if (e.value > 0.6) {
            v.addNitro(e.value * 14);
            this.bigAirs += 1;
            this.hud.callout(`AIR ${e.value.toFixed(1)}s`, 'air');
          }
          break;
      }
    }
    v.events.length = 0;
    for (const r of this.racers) if (!r.isPlayer) r.vehicle.events.length = 0;
  }

  // Drift chain events (core/driftChain.js) -> nitro, score, HUD and sound.
  onChain(e) {
    if (!e) return;
    const v = this.player.vehicle;
    if (e.type === 'level') {
      v.addNitro(e.nitro);
      this.bestCombo = Math.max(this.bestCombo, e.multiplier);
      raceSfx.combo(e.level);
      this.hud.comboUp(e.multiplier, e.nitro);
    } else if (e.type === 'bank') {
      raceSfx.driftBank();
    } else if (e.type === 'chain') {
      this.driftTotal += e.total;
      this.hud.driftBank(e.total, e.links > 1 ? e.multiplier : 0);
    }
  }

  perfectBurst(v) {
    const fx = Math.cos(v.heading);
    const fz = -Math.sin(v.heading);
    for (let k = 0; k < 26; k++) {
      const side = (Math.random() - 0.5) * 2;
      this.sparks.emit(v.pos.x - fx * 2.2 - fz * side, v.pos.y + 0.4, v.pos.z - fz * 2.2 + fx * side, v.vel.x * 0.5 - fx * 6 + (Math.random() - 0.5) * 8, 1 + Math.random() * 3, v.vel.y * 0.5 - fz * 6 + (Math.random() - 0.5) * 8, puff(Math.random() < 0.6 ? PERFECT_SPARK : SPARK, 0.24, 0.45 + Math.random() * 0.3, -0.3, 1));
    }
  }

  // Neon tube glass: a shower of coloured sparks.
  sparkBurst(pos, color) {
    for (let k = 0; k < 30; k++) {
      this.sparks.emit(pos.x, pos.y + 2 + Math.random() * 1.2, pos.z, (Math.random() - 0.5) * 9, 1 + Math.random() * 5, (Math.random() - 0.5) * 9, puff(Math.random() < 0.7 ? color : SPARK, 0.2, 0.4 + Math.random() * 0.4, -0.3, 1));
    }
  }

  emitEffects(r, dt) {
    const v = r.vehicle;
    const near = v.pos.distanceToSquared(this.player.vehicle.pos) < 120 * 120;
    if (!near || v.airborne) {
      r.skidTrails[0] = r.skidTrails[1] = null;
      return;
    }
    const fx = Math.cos(v.heading);
    const fz = -Math.sin(v.heading);
    const slip = Math.abs(v.slip);
    const smoking = (v.drifting && slip > 0.15) || (v.braking && v.brake > 0.6 && v.speed > 15);
    // Rubber on the road from both rear tyres while sliding or braking hard on the asphalt.
    const onRoad = v.mix.asphalt > 0.5;
    const marking = onRoad && ((v.drifting && slip > 0.08) || (v.braking && v.brake > 0.5 && v.speed > 10));
    const strength = v.drifting ? Math.min(1, 0.45 + slip * 1.2) : 0.5;
    for (let k = 0; k < 2; k++) {
      if (!marking) {
        r.skidTrails[k] = null;
        continue;
      }
      const side = k ? 1 : -1;
      const x = v.pos.x - fx * 1.3 + -fz * side * 0.82;
      const z = v.pos.z - fz * 1.3 + fx * side * 0.82;
      r.skidTrails[k] = this.skids.add(r.skidTrails[k], x, v.pos.y + 0.02, z, -fz, fx, strength);
    }
    if (smoking) {
      const rate = v.drifting ? 34 : 14;
      r.smokeAcc = (r.smokeAcc ?? 0) + rate * dt;
      while (r.smokeAcc >= 1) {
        r.smokeAcc -= 1;
        for (let side = -1; side <= 1; side += 2) {
          const x = v.pos.x - fx * 1.3 + -fz * side * 0.86;
          const z = v.pos.z - fz * 1.3 + fx * side * 0.86;
          this.smoke.emit(x, v.pos.y + 0.25, z, v.vel.x * 0.15 + (Math.random() - 0.5) * 2, 0.8 + Math.random(), v.vel.y * 0.15 + (Math.random() - 0.5) * 2, puff(r.isPlayer ? this.playerSmoke ?? SMOKE : SMOKE, 0.7, 1.1 + Math.random() * 0.5, 2.2, v.drifting ? 0.32 : 0.18));
        }
      }
    }
    if (v.wallScrape > 0 && v.speed > 8) {
      for (let k = 0; k < 3; k++) {
        const side = Math.sign(v.proj.d);
        const x = v.pos.x + v.proj.rx * side * 0.9 + (Math.random() - 0.5) * 2;
        const z = v.pos.z + v.proj.rz * side * 0.9 + (Math.random() - 0.5) * 2;
        this.sparks.emit(x, v.pos.y + 0.4, z, v.vel.x * 0.6 + (Math.random() - 0.5) * 6, 2 + Math.random() * 4, v.vel.y * 0.6 + (Math.random() - 0.5) * 6, puff(SPARK, 0.16, 0.35 + Math.random() * 0.25, -0.2, 1));
      }
    }
    if (v.tier === 2 && r.isPlayer && Math.random() < 0.7) {
      const x = v.pos.x - fx * 2.5;
      const z = v.pos.z - fz * 2.5;
      this.sparks.emit(x, v.pos.y + 0.35, z, v.vel.x * 0.7 + (Math.random() - 0.5) * 3, Math.random() * 2, v.vel.y * 0.7 + (Math.random() - 0.5) * 3, puff(Math.random() < 0.5 ? PULSE_SPARK : SPARK, 0.22, 0.3, -0.3, 0.9));
    }
    // Red dirt kicked up off the redwood trails (mud, in the rain, stays low and heavy).
    const dirt = v.mix.dirt ?? 0;
    if (dirt > 0.2 && v.speed > 6 && Math.random() < Math.min(1, dirt * (v.drifting ? 2.2 : 1.3))) {
      const mud = this.track.wet > 0.5;
      for (let side = -1; side <= 1; side += 2) {
        const x = v.pos.x - fx * 1.4 + -fz * side * 0.8;
        const z = v.pos.z - fz * 1.4 + fx * side * 0.8;
        this.smoke.emit(x, v.pos.y + 0.2, z, v.vel.x * 0.15 + (Math.random() - 0.5) * 2, mud ? 0.4 : 1 + Math.random(), v.vel.y * 0.15 + (Math.random() - 0.5) * 2, puff(RED_DIRT, mud ? 0.5 : 0.85, mud ? 0.5 : 1.1, mud ? 0.6 : 2.6, mud ? 0.55 : v.drifting ? 0.5 : 0.36));
      }
    }
    // Spray off a wet road: a fine mist behind the rear tyres, a burst through a puddle.
    const wet = this.track.wet;
    if (wet > 0.3 && v.speed > 14 && v.mix.asphalt > 0.4 && Math.random() < wet * (v.puddle ? 1 : 0.55)) {
      const k = v.puddle ? 1.6 : 1;
      for (let side = -1; side <= 1; side += 2) {
        const x = v.pos.x - fx * 1.6 + -fz * side * 0.85;
        const z = v.pos.z - fz * 1.6 + fx * side * 0.85;
        this.smoke.emit(x, v.pos.y + 0.2, z, v.vel.x * 0.6 + -fz * side * 1.5 * k, 0.6 * k + Math.random() * 0.6, v.vel.y * 0.6 + fx * side * 1.5 * k, puff(SPRAY, 0.4 * k, 0.4, 1.4, (v.puddle ? 0.28 : 0.12) * wet));
      }
    }
    // Loose surfaces: a gravel dust plume, or torn-up turf off the grass.
    const loose = v.mix.gravel + v.mix.grass;
    if (loose > 0.1 && v.speed > 8 && Math.random() < Math.min(1, loose * (v.drifting ? 1.6 : 0.9))) {
      const grass = v.mix.grass > v.mix.gravel;
      const x = v.pos.x - fx * 1.4;
      const z = v.pos.z - fz * 1.4;
      if (grass) this.smoke.emit(x, v.pos.y + 0.2, z, v.vel.x * 0.2, 1.2, v.vel.y * 0.2, puff(GRASS_BITS, 0.45, 0.6, 0.6, 0.5));
      else this.smoke.emit(x, v.pos.y + 0.2, z, v.vel.x * 0.1, 0.6, v.vel.y * 0.1, puff(DUST, 0.9, 1.0, 2.4, v.drifting ? 0.4 : 0.28));
    }
  }

  // The throttle the engine hears (and the cockpit's rev counter shows).
  engineThrottle(input) {
    const v = this.player.vehicle;
    if (this.phase === 'intro' || this.phase === 'countdown') {
      // Blipping the throttle on the grid during the countdown.
      return this.phase === 'countdown' && Math.sin(this.time * 7.3) > 0.4 ? 0.62 : this.phase === 'countdown' ? 0.16 : 0;
    }
    const drv = this.player.ai ? this.player.ai.input : input;
    return drv.brake && !v.drifting ? 0 : drv.throttle ?? 1;
  }

  // Driver view: show the cabin (and hide the player's own car round it) only while the
  // camera sits at the driver's eye; turn its wheel with the steering and its needles with
  // the real speed and the gearbox's RPM.
  updateCockpit(dt, input) {
    const chase = this.chase;
    const shown = chase.view === 'cockpit' && chase.mode !== 'orbit' && this.camera.position.distanceToSquared(chase.pos) < 0.36;
    if (shown !== this.cockpitShown) {
      this.cockpitShown = shown;
      this.cockpit.setVisible(shown);
      // The car's own cabin sits inside the car: only its interior, driver, glass and
      // steering wheel hide. The shared cabin hides the whole car round it.
      const own = Boolean(this.cockpitFx);
      this.player.visual.root.visible = own || !shown;
      this.player.visual.setCabinShown(!shown);
      this.player.visual.setCockpitLook(shown && own);
      PLAYER_FRONT.value = shown && own ? 1 : 0;
      for (const m of this.factory.sharedMeshes) m.visible = own || !shown;
      const fade = shown && own ? this.cockpitFx.particleNearFade ?? 0 : 0;
      for (const p of [this.smoke, this.sparks]) p.setNearFade(fade);
      // Rain: drops run on the windscreen, and no falling streaks inside the cabin.
      this.lens.setGlass(shown);
      this.rain.setCabin(shown);
      // Speed lines stay outside the cabin (they draw over everything in the follow views).
      this.speedLines.material.depthTest = shown;
    }
    if (!shown) return;
    const v = this.player.vehicle;
    const g = this.gearIn;
    g.dt = dt;
    g.speedNorm = Math.max(0, v.forward) / v.params.topSpeed;
    g.throttle = this.engineThrottle(input);
    g.neutral = this.phase === 'intro' || this.phase === 'countdown';
    g.airborne = v.airborne;
    this.gearbox.run(g);
    const gear = gearGlyph(this.gearbox.gear, g.neutral, v.forward < -0.5);
    const glow = Math.max(this.nightGlow, tunnelShade(this.track, this.camera.position, this.cockpitProj));
    this.cockpit.update(v, chase, dt, this.player.visual.steerInput ?? 0, Math.abs(v.forward) * 3.6, this.gearbox.rpm, gear, glow);
  }

  updateEngine(input, dt) {
    if (!this.engine) return;
    const v = this.player.vehicle;
    const grid = this.phase === 'intro' || this.phase === 'countdown';
    const throttle = this.engineThrottle(input);
    const c = (this.engineCtl ??= {});
    c.dt = dt;
    c.speedNorm = Math.max(0, v.forward) / v.params.topSpeed;
    c.throttle = throttle;
    c.neutral = grid;
    c.airborne = v.airborne;
    c.speed = Math.min(1, v.speed / 70);
    c.boost = v.tier;
    // Tyres squeal on the asphalt only; off it they crunch and swish instead.
    c.skid = (v.drifting ? Math.min(1, Math.abs(v.slip) * 2) : v.braking && v.speed > 12 ? 0.5 * Math.min(1, Math.max(0, (v.brake - 0.35) / 0.5)) : 0) * v.mix.asphalt;
    c.slip = v.slip ?? 0;
    c.gravel = v.airborne ? 0 : v.mix.gravel;
    c.grass = v.airborne ? 0 : v.mix.grass;
    // Hollow tyre roll over the bridge planks.
    c.wood = !v.airborne && v.onWood ? 1 : 0;
    c.mps = v.speed;
    this.engine.update(c);
  }

  // One state object and one racer list, refilled every frame (the HUD only reads them).
  updateHud() {
    const v = this.player.vehicle;
    const p = this.player;
    const L = this.track.length;
    const course = this.course;
    // The lap line only becomes a new string when its number changes.
    const lapKey = course.endless || course.layout === 'circuit' ? p.lapsDone : Math.round(raceFraction(p.dist, course, L) * 100);
    if (lapKey !== this.lapKey || !this.lapText) {
      this.lapKey = lapKey;
      if (course.endless) this.lapText = `LAP ${Math.max(1, p.lapsDone + 1)}`;
      else if (course.layout === 'circuit') this.lapText = `LAP ${Math.min(course.laps, Math.max(1, p.lapsDone + 1))}/${course.laps}`;
      else this.lapText = `SPRINT ${lapKey}%`;
    }
    if (!this.hudRacers || this.hudRacers.length !== this.racers.length) this.hudRacers = this.racers.map(() => ({ frac: 0, color: null, isPlayer: false, out: false }));
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      const h = this.hudRacers[i];
      h.frac = r.finished ? 1 : raceFraction(r.dist, course, L);
      h.color = r.color;
      h.isPlayer = r.isPlayer;
      h.out = r.out;
    }
    const s = (this.hudState ??= {});
    s.phase = this.phase;
    s.speed = Math.round(Math.abs(v.forward) * 3.6);
    s.position = this.positions.indexOf(p) + 1;
    s.total = this.racers.length;
    s.solo = course.solo;
    s.lapText = this.lapText;
    s.time = p.finished || p.done ? p.finishTime : this.raceTime;
    s.nitro = v.nitro / NITRO.max;
    s.tier = v.tier;
    s.sinceTap = v.canPulse ? now() - v.lastTap : -1;
    s.drifting = v.drifting;
    s.driftScore = Math.round(v.driftScore * this.chain.multiplier);
    s.combo = this.chain.multiplier;
    s.chainTotal = this.chain.total;
    s.linkLeft = this.chain.linkLeft;
    s.apexReady = v.apexReady;
    s.surface = v.surface;
    s.wrongWay = v.wrongWay > 1.2;
    s.draft = this.phase === 'racing' && p.draft > 0.2;
    s.panel = this.mode.panel();
    s.racers = this.hudRacers;
    this.hud.update(s);
  }
}

export function ordinal(n) {
  const s = ['TH', 'ST', 'ND', 'RD'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

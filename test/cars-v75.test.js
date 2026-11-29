// versionCode 75: the eight Blender cars in the game. The model loader's wheel rig (pivots on
// the axle, per-axle rolling radius, uprights that steer but never spin, the steering wheel),
// the lamp patterns, factory colours, glass; the race bake (rival batching, the player's cabin
// parts, the moving steering wheel); v76: no window button (windows always closed) and no live
// mirror; v78: no cockpit files; and that every save keeps what it owns.
import './dom-stub.js';

globalThis.self ??= globalThis; // GLTFLoader looks for self.URL
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as THREE from 'three';
import { CARS } from '../src/data/cars.js';
import { PAINTS, RIMS } from '../src/data/catalog.js';
import { loadCar, HEAD_PATTERN, TAIL_PATTERN, readMeta, factoryColorOf } from '../src/assets/modelLoader.js';
import { CarFactory, DEFAULT_HIDE_IN_COCKPIT } from '../src/race/raceCars.js';
import { createCarPaint, shownPaintColor, applyFinish } from '../src/garage/carPaint.js';
import { migrate, normalize, SAVE_VERSION } from '../src/core/saveSchema.js';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const PUBLIC = new URL('../public/', import.meta.url);

// The loader fetches './assets/models/…' (Vite's base); here that is the public folder.
globalThis.fetch = async (url) => {
  const buf = await readFile(new URL(String(url).replace(/^\.\//, ''), PUBLIC));
  return {
    ok: true,
    headers: { get: () => 'model/gltf-binary' },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
};

// Textures cannot decode in node ("Couldn't load texture"): geometry, names, transforms,
// materials and extras are real.
async function quiet(fn) {
  const [err, warn] = [console.error, console.warn];
  console.error = console.warn = () => {};
  try {
    return await fn();
  } finally {
    [console.error, console.warn] = [err, warn];
  }
}

const rigs = {};
for (const car of CARS) {
  rigs[car.id] = {};
  for (const lod of ['garage', 'drive', 'race']) rigs[car.id][lod] = await quiet(() => loadCar(car, { paintColor: '#c8102e', finish: 'metallic', lod }));
}
const DRIVE = (id) => rigs[id].drive;
const box = (o) => new THREE.Box3().setFromObject(o, true);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);

test('every car loads all three LODs with the design data, and no cockpit file (v78)', async () => {
  for (const car of CARS) {
    for (const lod of ['garage', 'drive', 'race']) {
      const rig = rigs[car.id][lod];
      assert.equal(rig.source, 'gltf', `${car.id} ${lod}`);
      assert.equal(rig.meta?.id, car.id, `${car.id} ${lod} carries extras.apex`);
      assert.equal(rig.wheels.length, 4);
    }
    assert.deepEqual(Object.keys(car.model).sort(), ['driveUrl', 'length', 'raceUrl', 'url'], car.id);
  }
  const files = await readdir(new URL('assets/models/', PUBLIC));
  assert.deepEqual(files.filter((f) => /cockpit/i.test(f)), [], 'no cockpit files in the app');
  for (const dir of ['assets/']) {
    const all = await readdir(new URL(dir, PUBLIC));
    assert.ok(!all.includes('cockpit'), 'no shared cockpit folder');
  }
});

test('the car list is the v74 list: ids, names, tiers, stats, prices and unlocks unchanged', async () => {
  const v74 = JSON.parse(await read('./fixtures/cars-v74.json'));
  const now = JSON.parse(JSON.stringify(CARS.map(({ model, ...c }) => ({ ...c, model: { url: model.url, driveUrl: model.driveUrl, raceUrl: model.raceUrl, length: model.length } }))));
  assert.deepEqual(now, v74);
});

test('wheels pivot on the axle: a spinning tyre stays where it is, at its own radius above the road', () => {
  for (const car of CARS) {
    for (const lod of ['garage', 'drive', 'race']) {
      const rig = rigs[car.id][lod];
      rig.group.updateMatrixWorld(true);
      for (const [i, w] of rig.wheels.entries()) {
        const tyre = box(w.stock);
        const before = tyre.getCenter(new THREE.Vector3());
        w.spin.rotation.z = Math.PI / 2;
        rig.group.updateMatrixWorld(true);
        const after = box(w.stock).getCenter(new THREE.Vector3());
        w.spin.rotation.z = 0;
        rig.group.updateMatrixWorld(true);
        // A rim offset or lettering puts the bounds' centre a little off the axle; a pivot off
        // the axle swings the whole wheel by that offset times 1.4.
        assert.ok(before.distanceTo(after) < 0.012, `${car.id} ${lod} wheel ${i}: ${before.distanceTo(after).toFixed(4)} m`);
        // The pivot is at axle height: the tyre's radius above the ground (y = 0).
        near(w.wheel.position.y, w.radius, 0.025, `${car.id} ${lod} wheel ${i} axle height`);
      }
      // Front pair ahead of the rear pair by the wheelbase.
      const scale = rig.modelMatrix.getMaxScaleOnAxis();
      near(rig.wheels[0].wheel.position.x - rig.wheels[2].wheel.position.x, rig.meta.wheelbase * scale, 0.02, `${car.id} ${lod} wheelbase`);
    }
  }
});

test('per-axle rolling radius from extras.apex.wheelRadius: each axle spins at its own rate', () => {
  for (const car of CARS) {
    const rig = rigs[car.id].garage;
    const scale = rig.modelMatrix.getMaxScaleOnAxis();
    const { front, rear } = rig.meta.wheelRadius;
    near(rig.wheels[0].radius, front * scale, 1e-6, `${car.id} front radius`);
    near(rig.wheels[2].radius, rear * scale, 1e-6, `${car.id} rear radius`);
    // Garage turntable roll.
    const z0 = rig.wheels.map((w) => w.spin.rotation.z);
    rig.spinWheels(10);
    rig.update(0.05);
    const d = rig.wheels.map((w, i) => w.spin.rotation.z - z0[i]);
    near(d[2] / d[0], front / rear, 1e-6, `${car.id} rear/front spin`);
    // On track (CarVisual): the ground speed over each wheel's own radius.
    const f = new CarFactory(DRIVE(car.id));
    const v = f.build({ player: true });
    const vz0 = v.wheels.map((w) => w.spin.rotation.z);
    v.update({ pos: new THREE.Vector3(), heading: 0, pitch: 0, forward: 20, yawRate: 0, airborne: false, drifting: false }, 0.1, 0);
    const dv = v.wheels.map((w, i) => w.spin.rotation.z - vz0[i]);
    near(dv[0], (-20 * 0.1) / v.wheels[0].radius, 1e-9, `${car.id} track front spin`);
    near(dv[2], (-20 * 0.1) / v.wheels[2].radius, 1e-9, `${car.id} track rear spin`);
    v.dispose();
    f.dispose();
  }
});

test('calipers, discs and uprights steer with the wheel and never spin', () => {
  for (const car of CARS) {
    const rig = rigs[car.id].garage;
    for (const [i, w] of rig.wheels.entries()) {
      assert.ok(w.still, `${car.id} wheel ${i} has its upright`);
      assert.equal(w.still.parent, w.wheel, 'on the steering pivot');
      let inSpin = false;
      w.spin.traverse((o) => o.userData.still && (inSpin = true));
      assert.ok(!inSpin, 'not in the spinning group');
      rig.group.updateMatrixWorld(true);
      const at = w.still.children[0].getWorldPosition(new THREE.Vector3());
      w.spin.rotation.z += 1.3;
      rig.group.updateMatrixWorld(true);
      assert.ok(w.still.children[0].getWorldPosition(new THREE.Vector3()).distanceTo(at) < 1e-9, 'spinning leaves it');
      w.spin.rotation.z -= 1.3;
    }
    // Player on track: the upright is baked onto the wheel pivot (steers), not its spin group.
    const f = new CarFactory(DRIVE(car.id));
    const p = f.build({ player: true });
    // (Medium/high: merged into the car's one atlas draw, following the wheel pivot as a part.)
    const merged = p.root.children.find((c) => c.name === 'parts-atlas');
    assert.ok(merged, `${car.id}: player's atlas parts merged into one draw`);
    for (const w of p.wheels) {
      assert.ok(merged.userData.partGroups.includes(w.wheel), `${car.id}: still parts follow the steering pivot`);
      // (Node decodes no textures, so its wheels are flat and batch instead.)
      if (!f.wheelBatches.length) assert.ok(merged.userData.partGroups.includes(w.spin), `${car.id}: rim and tyre follow the spin group`);
    }
    const idx = merged.geometry.attributes.part;
    assert.ok(idx && new Set(idx.array).size === merged.userData.partGroups.length, 'every part has triangles');
    p.dispose();
    f.dispose();
  }
});

test('aftermarket rims take the upright out and put it back with the stock wheel', () => {
  const rim = RIMS.find((r) => r.id !== 'stock').id;
  for (const car of CARS) {
    const rig = rigs[car.id].drive;
    rig.setRim(rim);
    for (const w of rig.wheels) {
      assert.equal(w.still.parent, null);
      assert.equal(w.stock.parent, null);
      assert.ok(w.swap, `${car.id}: swap wheel fitted`);
    }
    rig.setRim('stock');
    for (const w of rig.wheels) {
      assert.equal(w.still.parent, w.wheel);
      assert.equal(w.stock.parent, w.spin);
      assert.equal(w.swap, null);
    }
  }
});

test('lamp lenses: headlight_lens and taillight_lens glow with the lights and brakes', () => {
  for (const name of ['headlight_lens', 'Headlight Lens', 'headlight', 'head_lamp']) assert.match(name, HEAD_PATTERN);
  for (const name of ['taillight_lens', 'tail_light', 'brake_light', 'rain_light']) assert.match(name, TAIL_PATTERN);
  assert.doesNotMatch('window_L', HEAD_PATTERN);
  assert.doesNotMatch('glass', TAIL_PATTERN);
  for (const car of CARS) {
    for (const lod of ['garage', 'drive', 'race']) {
      const kinds = { head: 0, tail: 0 };
      rigs[car.id][lod].group.traverse((o) => {
        if (!o.isMesh) return;
        if (o.material.userData.headLight) kinds.head++;
        if (o.material.userData.tailLight) kinds.tail++;
      });
      assert.ok(kinds.head > 0 && kinds.tail > 0, `${car.id} ${lod} lamps: ${JSON.stringify(kinds)}`);
    }
    // On track each car's head and tail lenses are one mesh with its own glow levels (brake
    // lights per car).
    const f = new CarFactory(DRIVE(car.id));
    const a = f.build({ color: '#ff0000' });
    const b = f.build({ color: '#00ff00' });
    assert.ok(a.lamps && b.lamps && a.lamps !== b.lamps, car.id);
    let lampMeshes = 0;
    a.root.traverse((o) => o.isMesh && o.material.name === 'Lamps' && lampMeshes++);
    assert.equal(lampMeshes, 1, `${car.id}: one lamp mesh`);
    const drive = (braking) => ({ pos: new THREE.Vector3(), heading: 0, pitch: 0, forward: 20, yawRate: 0, airborne: false, drifting: false, braking });
    a.update(drive(true), 1 / 30, 0);
    b.update(drive(false), 1 / 30, 0);
    assert.ok(a.lamps.uTail.value > b.lamps.uTail.value, `${car.id}: brake lights`);
    for (const v of [a, b]) v.dispose();
    f.dispose();
  }
});

test('the Factory Livery shows each car in its own colour (never the grey swatch)', () => {
  const swatch = PAINTS.find((p) => p.id === 'factory');
  for (const car of CARS) {
    const rig = rigs[car.id].garage;
    const own = factoryColorOf(rig.meta);
    assert.ok(own, `${car.id} has extras.apex.factoryPaint`);
    assert.notEqual(own.getHexString(), swatch.color.slice(1));
    assert.ok(rig.factoryColor.equals(own));
    assert.ok(rig.paintMaterial.userData.factoryColor.equals(own));
    assert.equal(shownPaintColor(rig.paintMaterial, swatch.color, 'factory'), `#${own.getHexString()}`);
    applyFinish(rig.paintMaterial, swatch.color, 'factory');
    assert.equal(rig.paintMaterial.color.getHexString(), own.getHexString());
    // Any other paint shows as bought.
    applyFinish(rig.paintMaterial, '#123456', 'metallic');
    assert.equal(rig.paintMaterial.color.getHexString(), '123456');
    assert.equal(shownPaintColor(rig.paintMaterial, '#123456', 'metallic'), '#123456');
  }
  // A model without design data keeps the catalog colour.
  const plain = createCarPaint(swatch.color, 'factory');
  assert.equal(plain.color.getHexString(), swatch.color.slice(1));
  assert.equal(readMeta(new THREE.Group()), null);
});

test('glass keeps its alpha so the interior shows through', () => {
  for (const car of CARS) {
    let glass = 0;
    rigs[car.id].garage.group.traverse((o) => {
      if (o.isMesh && /glass/i.test(o.material.name) && !/mirror/i.test(o.material.name)) {
        glass++;
        assert.ok(o.material.transparent && o.material.opacity < 1, `${car.id} ${o.material.name} see-through`);
      }
    });
    assert.ok(glass > 0, `${car.id} has glass`);
  }
});

test('rival race LODs bake into the shared atlas with batched wheels; rivals have no cabin parts', () => {
  for (const car of CARS) {
    const f = new CarFactory(rigs[car.id].race);
    assert.equal(f.wheelBatches.length, 2, `${car.id}: both wheel sides instanced`);
    const v = f.build({ color: '#3366ff' });
    assert.equal(v.cabin.children.length, 0);
    assert.equal(v.steerPart, null);
    let draws = 0;
    v.root.traverse((o) => o.isMesh && o.visible && draws++);
    assert.ok(draws <= 8, `${car.id} rival draws ${draws}`);
    v.dispose();
    f.dispose();
  }
});

test("the player's car: cabin parts baked apart, the steering wheel moves, windows stay closed", () => {
  for (const car of CARS) {
    const rig = DRIVE(car.id);
    const f = new CarFactory(rig);
    const v = f.build({ player: true });
    const hide = rig.meta.hideInCockpit ?? DEFAULT_HIDE_IN_COCKPIT;
    const present = hide.filter((n) => rig.group.getObjectByName(n));
    // The steering wheel is a group of its own; every other cabin part (the closed door windows
    // too, v76) bakes into one group ('parts').
    const moving = present.filter((n) => n === 'steering_wheel');
    const expected = [...moving, ...(present.length > moving.length ? ['parts'] : [])];
    assert.deepEqual(v.cabin.children.map((g) => g.name.replace(/^cabin-/, '')).sort(), expected.sort(), car.id);
    // The steering wheel turns about its column with the steering input.
    if (rig.group.getObjectByName('steering_wheel')) {
      assert.ok(v.steerPart, `${car.id} steering wheel part`);
      v.steerInput = 1;
      const m0 = v.steerPart.group.matrix.clone();
      for (let i = 0; i < 30; i++) v.update({ pos: new THREE.Vector3(), heading: 0, pitch: 0, forward: 5, yawRate: 0, airborne: false, drifting: false }, 1 / 30, 0);
      assert.ok(!v.steerPart.group.matrix.equals(m0), `${car.id} steering wheel turns`);
    }
    v.dispose();
    f.dispose();
  }
});

test('v76: no window button; the door windows are always closed and their glass stays clear', async () => {
  const [html, css, hud, main, race] = await Promise.all(['../index.html', '../src/ui/style.css', '../src/ui/raceHud.js', '../src/main.js', '../src/race/Race.js'].map(read));
  for (const src of [html, css, hud, main]) assert.doesNotMatch(src, /rh-win|setWindows|toggleWindows|onWindows/);
  assert.doesNotMatch(race, /setWindows|DoorWindows|toggleWindows|windowsAvailable/);
});

test('old saves load unchanged: owned cars, paints, rims and the selected car', () => {
  const rims = RIMS.map((r) => r.id);
  const paints = PAINTS.map((p) => p.id);
  const save = migrate(null);
  save.coins = 123456;
  save.ownedPaints = paints.slice(0, 6);
  for (const [i, car] of CARS.entries()) {
    save.cars[car.id] = {
      unlockedBy: i ? 'coins' : 'starter',
      upgrades: { topSpeed: 3, acceleration: 2, handling: 1, nitro: 4 },
      paint: paints[i % paints.length],
      rim: rims[i % rims.length],
      rims: [...new Set(['stock', rims[i % rims.length]])],
      spoiler: 'factory',
      spoilers: ['factory'],
      smoke: save.cars['rp1-vanta']?.smoke ?? 'white',
      nitroFx: save.cars['rp1-vanta']?.nitroFx ?? 'blue',
    };
  }
  save.ownedCars = CARS.map((c) => c.id);
  save.car = 'tm-tempesta';
  const stored = JSON.parse(JSON.stringify(save));
  const loaded = migrate(JSON.parse(JSON.stringify(stored)));
  assert.equal(loaded.v, SAVE_VERSION);
  assert.equal(loaded.car, 'tm-tempesta');
  assert.equal(loaded.coins, 123456);
  assert.deepEqual(loaded.ownedPaints, stored.ownedPaints);
  assert.deepEqual(Object.keys(loaded.cars).sort(), CARS.map((c) => c.id).sort());
  assert.deepEqual([...loaded.ownedCars].sort(), CARS.map((c) => c.id).sort());
  for (const car of CARS) {
    const [a, b] = [loaded.cars[car.id], stored.cars[car.id]];
    assert.equal(a.paint, b.paint, car.id);
    assert.equal(a.rim, b.rim, car.id);
    assert.deepEqual(a.rims, b.rims, car.id);
    assert.deepEqual(a.upgrades, b.upgrades, car.id);
    assert.equal(a.unlockedBy, b.unlockedBy, car.id);
  }
  assert.deepEqual(normalize(loaded), loaded, 'stable on the next load');
});

test("the player's own wing mirrors keep their own glass in the atlas (v76: no live rear view)", () => {
  const f = new CarFactory(DRIVE('sv-stallion'));
  const v = f.build({ player: true });
  assert.equal(v.mirrorGlass, undefined);
  assert.equal(v.setMirror, undefined);
  v.dispose();
  f.dispose();
});


test('lite cars (low tier): rivals one opaque draw, the player at 512 px with its cabin, rims and tyres in the atlas', () => {
  for (const car of CARS) {
    const rival = new CarFactory(rigs[car.id].race, { lite: true });
    const r = rival.build({ color: '#3366ff' });
    const mats = new Set();
    r.root.traverse((o) => o.isMesh && mats.add(o.material.name || o.material.type));
    // Atlas (paint included), glass and lamps; the wheels are the factory's shared batches.
    let draws = 0;
    r.root.traverse((o) => o.isMesh && o.visible && draws++);
    assert.ok(draws <= 3, `${car.id} lite rival draws ${draws}: ${[...mats]}`);
    let physical = 0;
    r.root.traverse((o) => o.isMesh && o.material.isMeshPhysicalMaterial && physical++);
    assert.equal(physical, 0, `${car.id}: lite rival paint in the atlas`);
    r.dispose();
    rival.dispose();

    const f = new CarFactory(DRIVE(car.id), { lite: true });
    const p = f.build({ player: true });
    let pDraws = 0;
    let tris = 0;
    p.root.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      pDraws++;
      tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
      assert.ok(!o.material.normalMap, `${car.id} ${o.material.name || o.material.type}: no normal map on the low tier`);
    });
    assert.ok(pDraws <= 11, `${car.id} lite player draws ${pDraws}`);
    assert.ok(tris <= 40000, `${car.id} lite player triangles ${tris}`);
    // One cabin group (the driver view still hides it), no moving parts, no live-mirror glass.
    assert.deepEqual(p.cabin.children.map((g) => g.name), ['cabin-parts']);
    assert.equal(p.steerPart, null);
    // A wheel is at most one draw (rim and tyre in the atlas; none of its own when the factory
    // batches flat wheels) and the uprights ride in the body.
    for (const w of p.wheels) {
      let n = 0;
      w.spin.traverse((o) => o.isMesh && n++);
      assert.ok(n <= 1, `${car.id} lite wheel draws ${n}`);
      assert.equal(w.wheel.children.filter((c) => c.isMesh).length, 0);
    }
    p.dispose();
    f.dispose();
  }
});

test('every tier: one glass mesh and one lamp mesh per car; the cabin and dash in the atlas', () => {
  for (const car of CARS) {
    const f = new CarFactory(rigs[car.id].race);
    const r = f.build({ color: '#ffffff' });
    const count = (root, name) => {
      let n = 0;
      root.traverse((o) => o.isMesh && o.material.name === name && n++);
      return n;
    };
    assert.ok(count(r.root, 'Glass') <= 1 && count(r.root, 'Lamps') === 1, car.id);
    // Glass keeps its alpha (per vertex) and draws in one pass, both faces.
    r.root.traverse((o) => {
      if (!o.isMesh || o.material.name !== 'Glass') return;
      assert.ok(o.material.transparent && o.material.forceSinglePass && o.material.side === THREE.FrontSide);
      const a = o.geometry.attributes.color;
      assert.equal(a.itemSize, 4);
      let clear = false;
      for (let i = 0; i < a.count; i++) if (a.getW(i) < 1) clear = true;
      assert.ok(clear, `${car.id} glass alpha`);
    });
    r.dispose();
    f.dispose();
    // The player's cabin (interior, driver) has no textured material left: baked colours.
    const pf = new CarFactory(DRIVE(car.id));
    const p = pf.build({ player: true });
    const parts = p.cabin.getObjectByName('cabin-parts');
    parts?.traverse((o) => o.isMesh && assert.ok(!o.material.map, `${car.id} cabin ${o.material.name} uses the atlas`));
    p.dispose();
    pf.dispose();
  }
});

test('medium/high player car: atlas and glass parts in one draw each, moving parts follow their groups', () => {
  const f = new CarFactory(DRIVE('sv-stallion'));
  const p = f.build({ player: true });
  const atlas = p.root.children.find((c) => c.name === 'parts-atlas');
  // v76: the closed door windows bake with the cabin, so the glass may already be one mesh.
  const glass = p.root.children.find((c) => c.name === 'parts-Glass');
  assert.ok(atlas, 'one atlas mesh');
  let separate = 0;
  let glassMeshes = 0;
  p.root.traverse((o) => o.isMesh && o !== atlas && o.material === atlas.material && separate++);
  p.root.traverse((o) => o.isMesh && o.material === f.glass && glassMeshes++);
  assert.equal(separate, 0, 'no atlas part left on its own');
  assert.ok(glass ? glassMeshes === 1 : glassMeshes <= 1, `glass in one draw (${glassMeshes})`);
  const parts = atlas.material.userData.uParts.value;
  const steer = p.steerPart.group;
  assert.ok(atlas.userData.partGroups.includes(steer), 'the steering wheel turns inside the merged mesh');
  // At rest every part matrix is the identity; turning the front wheel moves only its parts.
  p.root.updateMatrixWorld(true);
  atlas.onBeforeRender();
  for (let i = 0; i < atlas.userData.partGroups.length; i++) assert.ok(parts[i].equals(new THREE.Matrix4()) || parts[i].elements.every((v, k) => Math.abs(v - new THREE.Matrix4().elements[k]) < 1e-6));
  const front = p.wheels[0].wheel;
  front.rotation.y = 0.4;
  p.root.updateMatrixWorld(true);
  atlas.onBeforeRender();
  const i = atlas.userData.partGroups.indexOf(front);
  assert.ok(Math.abs(parts[i].elements[0] - Math.cos(0.4)) < 1e-6, 'its matrix turns with the pivot');
  p.dispose();
  f.dispose();
});

test('car parts draw front faces only on every tier (no second raster of the bodywork)', () => {
  for (const lite of [false, true]) {
    const f = new CarFactory(DRIVE('sv-stallion'), { lite });
    for (const v of [f.build({ player: true }), f.build({ color: '#ff0000' })]) {
      v.root.traverse((o) => {
        if (!o.isMesh || o.material.blending === THREE.AdditiveBlending) return; // nitro flames
        assert.equal(o.material.side, THREE.FrontSide, `${lite ? 'lite' : 'full'} ${o.name || o.material.name}`);
      });
      v.dispose();
    }
    f.dispose();
  }
});

// versionCode 77: a real driver's view in every car. The seat comes first (the eye 0.50-0.60 m
// behind the wheel's rim, the headliner just over the head, looking a little down and in), the
// greenhouse is built round it (race/cabinKit.js): slim pillars from the windscreen's real base,
// glass with a frit band, tint and wipers, door frames and window line, a small mirror, clean
// wing mirrors where the body's are cut away, and per-car pieces (screens, paddle wheel, cage).
import './dom-stub.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { CARS } from '../src/data/cars.js';
import { loadCar, loadCarCockpit } from '../src/assets/modelLoader.js';
import { CarCockpit } from '../src/race/carCockpit.js';
import { CABIN_STYLES, cabinStyle, seatEye, buildCabinKit, GLASS_FRAGMENT } from '../src/race/cabinKit.js';
import { COCKPIT } from '../src/race/chaseCamera.js';
import { PLAYER_MIRRORS, clearCabinClip, cabinClip } from '../src/race/raceCars.js';

globalThis.self ??= globalThis;
const PUBLIC = new URL('../public/', import.meta.url);
globalThis.fetch = async (url) => {
  const buf = await readFile(new URL(String(url).replace(/^\.\//, ''), PUBLIC));
  return { ok: true, headers: { get: () => 'model/gltf-binary' }, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};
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
const files = {};
for (const car of CARS) {
  rigs[car.id] = await quiet(() => loadCar(car, { paintColor: '#c8102e', lod: 'drive' }));
  files[car.id] = await quiet(() => loadCarCockpit(car));
}
const cockpit = (id, tier = 'mid') => new CarCockpit({ source: files[id].scene, meta: files[id].meta, modelMatrix: rigs[id].modelMatrix, tier });

test('every car has a cabin style; the field of view is a real seat\'s', () => {
  for (const car of CARS) assert.ok(CABIN_STYLES[car.id], car.id);
  assert.equal(64 + COCKPIT.fov, 57);
  assert.ok(64 + COCKPIT.fov + COCKPIT.speedFov + COCKPIT.nitroFov[1] <= 60);
  const s = seatEye({ rimX: 0.1, top: 1.0, cz: -0.4 }, cabinStyle('x'));
  assert.ok(Math.abs(s.eye[0] - (0.1 - 0.55)) < 1e-9);
  assert.ok(s.eye[1] > 1.0 && s.eye[2] > -0.4, 'above the wheel, a little in toward the centre');
  assert.ok(s.view.pitch > 0 && s.view.yaw > 0, 'looking a little down and toward the centre');
});

test('driver view of every car: seat, greenhouse, glass, mirrors', () => {
  for (const car of CARS) {
    for (const tier of ['low', 'mid', 'high']) {
      const c = cockpit(car.id, tier);
      const st = cabinStyle(car.id);
      const w = c.wheelBounds;
      assert.ok(w, `${car.id} has a steering wheel`);
      const behind = w.rimX - c.eye[0];
      assert.ok(behind >= 0.5 && behind <= 0.6, `${car.id} eye ${behind.toFixed(3)} m behind the rim`);
      // the formula car sits lowest: its eye just clears the small wheel and the cockpit rim
      assert.ok(c.eye[1] > w.top + (st.open ? 0.02 : 0.1), `${car.id} eye over the wheel`);
      assert.ok(st.open ? Math.abs(c.eye[2]) < 0.01 : c.eye[2] < 0, `${car.id} left-hand drive (the formula car: centre seat)`);
      assert.ok(c.view && c.view.pitch > (st.open ? 0.02 : 0.05) && c.view.pitch < 0.25, car.id);
      // The file's own glass and mirror glass are replaced by the kit (open car: nothing to replace).
      const left = [];
      c.group.traverse((o) => o.isMesh && /ClearGlass|MirrorGlass/.test(o.material.name) && left.push(o.name));
      if (st.open) {
        assert.equal(c.glass, undefined);
        continue;
      }
      assert.deepEqual(left, [], `${car.id} no file glass left`);
      assert.ok(c.glass && c.frame, car.id);
      // The headliner is just over the head; the windscreen's top is ahead and above the eye.
      const P = c.kitPoints;
      assert.ok(P.yh > c.eye[1] + 0.05 && P.yh < c.eye[1] + 0.2, `${car.id} header height`);
      assert.ok(P.xh > c.eye[0] + 0.25 && P.xh < c.eye[0] + 0.6, `${car.id} header ahead`);
      if (st.wing) assert.equal(c.mirrorBoxes.length, 2);
      // Nothing of the cabin file is drawn over the greenhouse (the cut), and it is bright enough to read.
      assert.ok(c.cut.uCabinCut.value.x > w.top);
      const { draws, triangles } = c.stats();
      assert.ok(draws <= 12 && triangles <= 45000, `${car.id} ${tier} ${draws} draws ${triangles} tris`);
      c.dispose();
    }
  }
});

test('per-car pieces: screens, flat-bottom paddle wheel, rally cage', () => {
  const vanta = cockpit('rp1-vanta');
  const ridge = cockpit('rb-ridgeback');
  // no canvas in node: the screens' bezels still go in; the screens need a document
  assert.ok(vanta.frame && ridge.frame);
  const monza = cockpit('mz-monza');
  assert.ok(monza.ownWheel, 'Monza: its own flat-bottomed wheel with paddles');
  assert.equal(monza.ownWheel.parent, monza.wheel, 'it turns with the steering');
  const kest = cabinStyle('kz-kestrel');
  assert.equal(kest.cage, true);
  assert.equal(cabinStyle('tm-tempesta').open, true);
});

test('glass shader: frit band with dots, tint, the dash reflection low in the windscreen', () => {
  assert.match(GLASS_FRAGMENT.body, /frit/);
  assert.match(GLASS_FRAGMENT.body, /low/);
  const fit = { xb: 1, yb: 0.95, zb: 0.7, xt: 0.3, yt: 1.3, zt: 0.6, xr: -1, zr: 0.65, zMax: 0.8, xMin: -1.4, belt: 0.88, xB: -0.5 };
  const kit = buildCabinKit(fit, [-0.4, 1.15, -0.38], cabinStyle('default'));
  const e = kit.glass.attributes.edge;
  const f = kit.glass.attributes.frit;
  assert.equal(e.count, kit.glass.attributes.position.count);
  assert.equal(f.count, e.count);
  for (const v of kit.trim.attributes.position.array) assert.ok(Number.isFinite(v));
});

test('the body\'s wing mirrors are cut in the driver view, nothing at rest', () => {
  const m = new THREE.MeshLambertMaterial();
  cabinClip(m);
  const shader = { uniforms: {}, vertexShader: 'void main() {\n#include <project_vertex>\n}', fragmentShader: 'void main() {\n}' };
  m.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uMirrorCut, PLAYER_MIRRORS);
  assert.match(shader.fragmentShader, /vMirrorL/);
  clearCabinClip();
  for (const M of PLAYER_MIRRORS.value) {
    const p = new THREE.Vector3(0.1, 0.2, -3).applyMatrix4(M);
    assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) > 1);
  }
});

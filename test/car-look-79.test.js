// versionCode 79: the cars belong to each track's world (race/carLook.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { Track } from '../src/race/track.js';
import { NEON_CITY } from '../src/data/neonCity.js';
import { ALPINE_SUMMIT } from '../src/data/alpineSummit.js';
import { WEATHER } from '../src/data/weather.js';
import { LocalLights, PAINT, sunShadowLevel, tamePaintColor, dustWheelPart, worldLightTint } from '../src/race/carLook.js';
import { paintVertices } from '../src/render/vertexPbr.js';

const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

test('paint: dark and mid colours pass, very light paint rolls off under the knee', () => {
  const mid = tamePaintColor(new THREE.Color(0.3, 0.05, 0.02));
  assert.ok(Math.abs(lum(mid) - lum(new THREE.Color(0.3, 0.05, 0.02))) < 1e-6);
  const white = tamePaintColor(new THREE.Color(0.9, 0.9, 0.9));
  assert.ok(lum(white) < 0.55 && lum(white) > PAINT.knee, `white ${lum(white)}`);
  // Monotonic: lighter paint stays lighter.
  assert.ok(lum(tamePaintColor(new THREE.Color(1, 1, 1))) > lum(white));
});

test('sun shadows: none at night and in storms, full in clear midday sun', () => {
  assert.equal(sunShadowLevel(WEATHER.NeonNight), 0);
  assert.equal(sunShadowLevel(WEATHER.NeonStorm), 0);
  assert.equal(sunShadowLevel(WEATHER.Storm), 0);
  assert.equal(sunShadowLevel(WEATHER.Midday), 1);
  assert.ok(sunShadowLevel(WEATHER.GoldenHour) > 0.3);
});

test('local light: Neon City pools light the road, a tunnel lights and covers the Alpine road', () => {
  const neon = new Track(NEON_CITY);
  const pools = [{ s: 200, d: 0, r: 10, color: 0xff00ff, k: 1 }];
  const ll = new LocalLights(neon, pools);
  const out = new THREE.Color();
  const p = neon.frame(200, {});
  ll.at(p.x, p.z, { i: -1 }, out);
  assert.ok(out.r > 1 && out.g < 0.01, 'magenta under the pool');
  const q = neon.frame(400, {});
  ll.at(q.x, q.z, { i: -1 }, out);
  assert.equal(out.r + out.g + out.b, 0, 'dark away from it');
  const alpine = new Track(ALPINE_SUMMIT);
  const tl = new LocalLights(alpine, [], { tunnels: ALPINE_SUMMIT.tunnels });
  const t = ALPINE_SUMMIT.tunnels[0];
  const mid = alpine.frame(((t.from + t.to) / 2) * alpine.length, {});
  const hint = { i: -1 };
  tl.at(mid.x, mid.z, hint, out);
  assert.ok(hint.cover > 0.9 && out.r > out.b, 'sodium-lit and covered inside the tunnel');
  assert.ok(new LocalLights(alpine, []).empty);
});

test('tyres are dusty dark grey (never pure black), rims get brake dust, trim is untouched', () => {
  const tyre = paintVertices(new THREE.BoxGeometry(1, 1, 1), { color: 0x000000, roughness: 0.5 });
  dustWheelPart(tyre, { name: 'Tyre' });
  assert.ok(tyre.attributes.color.getX(0) > 0.03 && tyre.attributes.pbr.getX(0) >= 0.9);
  const trim = paintVertices(new THREE.BoxGeometry(1, 1, 1), { color: 0xffffff, roughness: 0.1 });
  dustWheelPart(trim, { name: 'Trim' });
  assert.ok(Math.abs(trim.attributes.pbr.getX(0) - 0.1) < 1e-6);
  const rim = paintVertices(new THREE.BoxGeometry(1, 1, 1), { color: 0xffffff, roughness: 0.1 });
  dustWheelPart(rim, { name: 'Rim' });
  assert.ok(rim.attributes.color.getX(0) < 1 && rim.attributes.pbr.getX(0) >= 0.3);
});

test('env bake tint has luminance near 1 and follows the light colour', () => {
  const hemi = { color: new THREE.Color(0xffd9b0), intensity: 0.85 };
  const sun = { color: new THREE.Color(0xffb46a), intensity: 3.1 };
  const t = worldLightTint(sun, hemi, new THREE.Vector3(0, 0.13, 1).normalize());
  assert.ok(Math.abs(lum(t) - 1) < 0.05 && t.r > t.b, 'golden');
});

test('v79 keeps the rules: sun shadow strength by uniform, shadows only from the player, no runtime targets', () => {
  const race = readFileSync(new URL('../src/race/Race.js', import.meta.url), 'utf8');
  assert.match(race, /shadow\.intensity = /);
  assert.match(race, /castShadow: false/);
  const look = readFileSync(new URL('../src/race/carLook.js', import.meta.url), 'utf8');
  assert.doesNotMatch(look, /WebGLRenderTarget|CanvasTexture|PMREMGenerator/);
});

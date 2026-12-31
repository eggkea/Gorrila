import test from 'node:test';
import assert from 'node:assert/strict';
import { SphereGeometry, TorusKnotGeometry } from 'three';
import { solidOf } from '../client/src/player/solid.js';

const sample = ({ texture: { image: { data, width, height } }, min, size }, p) => {
  const [x, y, z] = p.map((v, i) => Math.floor(((v - min.getComponent(i)) / size.getComponent(i)) * [width, height, data.length / width / height][i]));
  return data[x + width * (y + height * z)] > 127;
};

test('knows where a body is solid', () => {
  const ball = solidOf([new SphereGeometry(0.25, 24, 16)]);
  for (const [r, inside] of [[0, true], [0.2, true], [0.235, true], [0.265, false], [0.27, false]]) {
    for (let a = 0; a < 6.28; a += 0.4) assert.equal(sample(ball, [Math.cos(a) * r, Math.sin(a) * r * 0.8, Math.sin(a) * r * 0.6]), inside, `at ${r}`);
  }
  // The share of solid cells is the volume, also for a shape with holes.
  const knot = solidOf([new TorusKnotGeometry(0.3, 0.06, 160, 16)]);
  const { data, width, height } = knot.texture.image, cell = knot.size.x / width;
  const volume = data.filter((v) => v > 127).length * cell ** 3;
  assert.ok(Math.abs(volume / 0.0485 - 1) < 0.25, `volume ${volume} in ${width}x${height}`);
});

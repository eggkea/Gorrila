import { BufferAttribute, CapsuleGeometry, Color, CylinderGeometry, Matrix4, Quaternion, SphereGeometry, TorusGeometry, TorusKnotGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const MUSCLE = 0x8f1d1a, BONE = 0xe9dcbc, HEART = 0x7a0d12, LUNG = 0xc4666a, GUT = 0xc9746a, LIVER = 0x5a1512, BRAIN = 0xd79a98;
const MUSCLE_DEPTH = 0.009;

/** What is under the skin, in the resting pose: a muscle layer that follows the skin, then bones and organs. */
export function buildInsides(skins, boneNames) {
  const sample = skins[0].getAttribute('skinIndex'), weightSample = skins[0].getAttribute('skinWeight');
  const full = weightSample.normalized ? 255 : 1;

  const finish = (g, layer, color) => {
    const n = g.getAttribute('position').count, colors = new Float32Array(n * 3), c = new Color(color);
    const p = g.getAttribute('position');
    for (let i = 0; i < n; i++) {
      // Fibers run along the limbs, so muscle varies around them.
      const shade = layer ? 1 : 0.8 + 0.3 * Math.sin(p.getY(i) * 190 + p.getZ(i) * 170);
      colors.set([c.r * shade, c.g * shade, c.b * shade], i * 3);
    }
    g.setAttribute('color', new BufferAttribute(colors, 3));
    g.setAttribute('layer', new BufferAttribute(new Float32Array(n).fill(layer), 1));
    return g;
  };

  const muscles = skins.map((skin) => {
    const g = skin.clone();
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'skinIndex', 'skinWeight'].includes(name)) g.deleteAttribute(name);
    const p = g.getAttribute('position'), n = g.getAttribute('normal');
    const position = new Float32Array(p.count * 3), normal = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      normal.set([n.getX(i), n.getY(i), n.getZ(i)], i * 3);
      position.set([p.getX(i) - n.getX(i) * MUSCLE_DEPTH, p.getY(i) - n.getY(i) * MUSCLE_DEPTH, p.getZ(i) - n.getZ(i) * MUSCLE_DEPTH], i * 3);
    }
    g.setAttribute('position', new BufferAttribute(position, 3));
    g.setAttribute('normal', new BufferAttribute(normal, 3));
    return finish(g, 0, MUSCLE);
  });

  const solid = [];
  const add = (geometry, bone, color, at = [0, 0, 0], scale = [1, 1, 1], turn = new Quaternion()) => {
    geometry.applyMatrix4(new Matrix4().compose(new Vector3(...at), turn, new Vector3(...scale)));
    geometry.deleteAttribute('uv');
    const n = geometry.getAttribute('position').count;
    const index = new sample.array.constructor(n * 4), weight = new weightSample.array.constructor(n * 4);
    for (let i = 0; i < n; i++) {
      index[i * 4] = boneNames.indexOf(bone);
      weight[i * 4] = full;
    }
    geometry.setAttribute('skinIndex', new BufferAttribute(index, 4, sample.normalized));
    geometry.setAttribute('skinWeight', new BufferAttribute(weight, 4, weightSample.normalized));
    solid.push(finish(geometry, 1, color));
  };
  const rod = (a, b, radius, bone, color = BONE) => {
    const from = new Vector3(...a), to = new Vector3(...b), along = to.clone().sub(from);
    const turn = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), along.clone().normalize());
    add(new CapsuleGeometry(radius, along.length(), 2, 6), bone, color, from.add(to).divideScalar(2).toArray(), [1, 1, 1], turn);
  };

  add(new SphereGeometry(0.092, 12, 9), 'head', BONE, [0, 0.42, 0.012], [1, 1.02, 1.12]); // skull
  add(new SphereGeometry(0.07, 9, 7), 'head', BRAIN, [0, 0.455, 0.03], [1.12, 1, 1.25]);
  rod([-0.045, 0.325, -0.06], [0.045, 0.325, -0.06], 0.02, 'head'); // jaw
  for (const x of [-0.035, 0.035]) add(new SphereGeometry(0.019, 8, 6), 'head', 0xf4f0ea, [x, 0.415, -0.095]);
  for (let i = 0; i < 9; i++) add(new CylinderGeometry(0.017, 0.017, 0.028, 6), i > 7 ? 'head' : 'torso', BONE, [0, -0.04 + i * 0.041, 0.055]); // spine
  for (let i = 0; i < 5; i++) {
    const wide = 0.098 - Math.abs(i - 1.5) * 0.008;
    add(new TorusGeometry(wide, 0.0075, 4, 14), 'torso', BONE, [0, 0.075 + i * 0.032, 0], [1, 0.95, 1], new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2 - 0.25));
  }
  rod([0, 0.08, -0.095], [0, 0.2, -0.085], 0.011, 'torso');
  add(new SphereGeometry(0.036, 8, 6), 'torso', HEART, [-0.018, 0.14, -0.035], [1, 1.25, 1]);
  for (const x of [-1, 1]) add(new SphereGeometry(0.045, 8, 6), 'torso', LUNG, [x * 0.055, 0.145, 0.005], [0.8, 1.35, 1]);
  add(new SphereGeometry(0.05, 8, 6), 'torso', LIVER, [0.035, 0.05, -0.02], [1.2, 0.7, 1]);
  add(new TorusKnotGeometry(0.045, 0.017, 60, 6, 3, 5), 'torso', GUT, [0, -0.02, -0.03], [1.15, 0.9, 0.9]);

  for (const [s, x] of [['L', -1], ['R', 1]]) {
    rod([x * 0.09, 0.218, 0.01], [x * 0.395, 0.22, 0.05], 0.0145, 'upper' + s);
    rod([x * 0.415, 0.229, 0.052], [x * 0.71, 0.23, 0.045], 0.009, 'fore' + s);
    rod([x * 0.415, 0.209, 0.052], [x * 0.71, 0.214, 0.045], 0.009, 'fore' + s);
    for (let f = 0; f < 3; f++) rod([x * 0.725, 0.222, 0.036 + f * 0.007], [x * 0.79, 0.215 + f * 0.008, 0.032 + f * 0.012], 0.0045, 'hand' + s);
  }
  return mergeGeometries([...muscles, ...solid]);
}

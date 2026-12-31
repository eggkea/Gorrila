import {
  BoxGeometry, BufferAttribute, CanvasTexture, Color, CylinderGeometry, InstancedMesh, LatheGeometry, Matrix4, MeshLambertMaterial, Quaternion,
  SphereGeometry, Sprite, SpriteMaterial, SRGBColorSpace, Vector2, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { headingOf } from './Player.js';

// One torso, one head, two arms, nothing else. Every player is drawn from the same six instanced meshes, so the
// whole room costs six draw calls.
const UP = new Vector3(0, 1, 0);
const ONE = new Vector3(1, 1, 1);
const HIDDEN = new Matrix4().makeScale(0, 0, 0);
const TORSO_DROP = 0.3;
const SEGMENT = 0.33; // upper arm and forearm; both stretch if the reach is longer

const m = new Matrix4();
const q = new Quaternion();
const scale = new Vector3();
const torso = new Vector3();
const shoulder = new Vector3();
const elbow = new Vector3();
const pole = new Vector3();
const along = new Vector3();
const color = new Color();

const paint = (geometry, value) => {
  const n = geometry.getAttribute('position').count, colors = new Float32Array(n * 3), c = new Color(value);
  for (let i = 0; i < n; i++) c.toArray(colors, i * 3);
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
};
const ball = (r, at, stretch = [1, 1, 1], value = 0xffffff) => paint(new SphereGeometry(r, r > 0.1 ? 14 : 8, r > 0.1 ? 10 : 6).scale(...stretch).translate(...at), value);
const limb = (from, to) => mergeGeometries([
  paint(new CylinderGeometry(to, from, 1, 10, 1, true).translate(0, 0.5, 0), 0xffffff),
  ball(from, [0, 0, 0], [1, 1 / SEGMENT, 1]), // round once squashed to segment length
]);

function geometries() {
  const profile = [[0, -0.21], [0.1, -0.2], [0.15, -0.14], [0.175, -0.04], [0.19, 0.06], [0.17, 0.14], [0.09, 0.2], [0, 0.21]];
  return {
    torso: mergeGeometries([
      paint(new LatheGeometry(profile.map(([x, y]) => new Vector2(x, y)), 18).scale(1, 1, 0.85), 0xffffff),
      ball(0.13, [0, 0.03, -0.075], [1, 1.05, 0.72], 0x8c8c8c),
    ]),
    head: mergeGeometries([
      ball(0.145, [0, 0.02, 0.01], [1, 1.08, 1.02]),
      ball(0.05, [-0.142, 0.0, 0.01], [0.6, 1, 1]),
      ball(0.05, [0.142, 0.0, 0.01], [0.6, 1, 1]),
    ]),
    face: mergeGeometries([
      ball(0.105, [0, 0.03, -0.068], [1, 0.72, 0.85], 0x3a3230),
      ball(0.085, [0, -0.06, -0.09], [1.05, 0.7, 0.9], 0x4b403c),
      ...[-0.042, 0.042].flatMap((x) => [ball(0.026, [x, 0.045, -0.142], [1, 1.15, 0.6], 0xffffff), ball(0.013, [x, 0.045, -0.157], [1, 1.1, 0.5], 0x101010)]),
      paint(new BoxGeometry(0.075, 0.008, 0.01).translate(0, -0.075, -0.166), 0x1b1614),
    ]),
    upper: limb(0.068, 0.058),
    fore: limb(0.066, 0.05),
    hand: mergeGeometries([
      ball(0.056, [0, 0, 0], [0.8, 0.95, 1.05]),
      ...[-0.03, 0, 0.03].map((y) => ball(0.024, [0, y, -0.05], [0.95, 0.85, 1.5], 0x8c8c8c)),
    ]),
  };
}

export class Gorillas {
  constructor(scene, capacity) {
    const material = new MeshLambertMaterial({ vertexColors: true });
    this.parts = Object.fromEntries(Object.entries(geometries()).map(([name, geometry]) => {
      const perPlayer = ['upper', 'fore', 'hand'].includes(name) ? 2 : 1;
      const mesh = new InstancedMesh(geometry, material, capacity * perPlayer);
      mesh.frustumCulled = false;
      for (let i = 0; i < mesh.count; i++) {
        mesh.setMatrixAt(i, HIDDEN);
        if (name !== 'face') mesh.setColorAt(i, color.set(0xffffff));
      }
      scene.add(mesh);
      return [name, mesh];
    }));
    this.free = Array.from({ length: capacity }, (_, i) => capacity - 1 - i);
  }

  /** Reserve a body. Returns its slot, or undefined when full. */
  acquire(hex) {
    const slot = this.free.pop();
    if (slot !== undefined) this.setColor(slot, hex);
    return slot;
  }

  release(slot) {
    this.hide(slot);
    this.free.push(slot);
  }

  hide(slot) {
    for (const name in this.parts) this.#each(name, slot, (mesh, i) => mesh.setMatrixAt(i, HIDDEN));
  }

  setColor(slot, hex) {
    color.set(hex);
    for (const name in this.parts) {
      if (name === 'face') continue;
      this.#each(name, slot, (mesh, i) => mesh.setColorAt(i, color));
      this.parts[name].instanceColor.needsUpdate = true;
    }
  }

  #each(name, slot, fn) {
    const mesh = this.parts[name], per = mesh.count / this.parts.torso.count;
    for (let i = 0; i < per; i++) fn(mesh, slot * per + i);
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** @param showHead false for the local player, whose camera is inside it */
  setPose(slot, pose, showHead = true) {
    const [head, ...hands] = pose.parts;
    const { parts } = this;
    const headMatrix = showHead ? m.compose(head.p, head.q, ONE) : HIDDEN;
    parts.head.setMatrixAt(slot, headMatrix);
    parts.face.setMatrixAt(slot, headMatrix);

    const heading = headingOf(head.q), sin = Math.sin(heading), cos = Math.cos(heading);
    torso.set(head.p.x + sin * 0.06, head.p.y - TORSO_DROP, head.p.z + cos * 0.06);
    parts.torso.setMatrixAt(slot, m.compose(torso, q.setFromAxisAngle(UP, heading), ONE));

    hands.forEach((hand, side) => {
      const out = side ? 1 : -1, i = slot * 2 + side;
      shoulder.set(torso.x + cos * out * 0.17, torso.y + 0.11, torso.z - sin * out * 0.17);
      along.subVectors(hand.p, shoulder);
      const reach = Math.max(0.01, along.length());
      const length = Math.max(SEGMENT, reach / 1.96);
      along.divideScalar(reach);
      // Elbow bends out, down and back, whatever part of that is perpendicular to the arm.
      pole.set(cos * out * 0.6 + sin * 0.5, -0.6, -sin * out * 0.6 + cos * 0.5);
      pole.addScaledVector(along, -pole.dot(along)).normalize();
      elbow.copy(shoulder).addScaledVector(along, reach / 2).addScaledVector(pole, Math.sqrt(Math.max(0, length * length - (reach * reach) / 4)));
      parts.upper.setMatrixAt(i, segment(shoulder, elbow));
      parts.fore.setMatrixAt(i, segment(elbow, hand.p));
      parts.hand.setMatrixAt(i, m.compose(hand.p, hand.q, ONE));
    });
    for (const name in parts) parts[name].instanceMatrix.needsUpdate = true;
  }
}

function segment(from, to) {
  along.subVectors(to, from);
  const length = Math.max(0.01, along.length());
  q.setFromUnitVectors(UP, along.divideScalar(length));
  return m.compose(from, q, scale.set(1, length, 1));
}

export function nameTag(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const g = canvas.getContext('2d');
  g.font = '600 34px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 8;
  g.lineJoin = 'round';
  g.strokeStyle = 'rgba(20, 30, 24, 0.85)';
  g.strokeText(name, 128, 34, 244);
  g.fillStyle = '#fff';
  g.fillText(name, 128, 34, 244);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  const tag = new Sprite(new SpriteMaterial({ map, depthWrite: false }));
  tag.scale.set(0.6, 0.15, 1);
  return tag;
}

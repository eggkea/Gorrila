import { Bone, CanvasTexture, DoubleSide, Matrix4, MeshLambertMaterial, MeshPhongMaterial, Quaternion, Skeleton, SkinnedMesh, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, Vector4 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import modelUrl from '../assets/player.glb?url';
import { PART } from '../../../shared/weapons.js';
import { buildInsides } from './Insides.js';
import { headingOf } from './Player.js';
import { MAX_WOUNDS, NO_CUT, damageable } from './damageShader.js';

// One torso, one head, two arms, no legs. The arms are solved from the tracked hands every frame, so there are no
// animations: each bone gets its world matrix directly.
const UP = new Vector3(0, 1, 0);
const ONE = new Vector3(1, 1, 1);
const PALM = 0.05; // wrist to the middle of the palm, which is where the tracked hand is
const BACK = 0.04; // the neck sits a little behind the eyes

// The model rests in a T-pose with thumbs up and palms forward. A WebXR grip has its thumb along -Z, the arm along
// +Y and the back of the hand outward, for both hands.
const REST_TO_GRIP = [-1, 1].map((out) => {
  const rest = new Matrix4().makeBasis(new Vector3(out, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, out));
  const fingers = new Vector3(0, -1, 0), thumb = new Vector3(0, 0, -1);
  const grip = new Matrix4().makeBasis(fingers, thumb, fingers.clone().cross(thumb));
  return new Quaternion().setFromRotationMatrix(grip.multiply(rest.transpose()));
});

const q = new Quaternion();
const shoulder = new Vector3();
const elbow = new Vector3();
const wrist = new Vector3();
const pole = new Vector3();
const along = new Vector3();
const side3 = new Vector3();
const position = new Vector3();
const stretch = new Vector3();
const basis = new Matrix4();
const restBasis = new Matrix4();

let asset = null;

/** Load the model once; every player shares its geometry and textures. */
export async function loadPlayerModel() {
  const { scene } = await new GLTFLoader().loadAsync(modelUrl);
  const meshes = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => o.isSkinnedMesh && meshes.push(o));
  const { bones } = meshes[0].skeleton;
  const pivots = Object.fromEntries(bones.map((b) => [b.name, new Vector3().setFromMatrixPosition(b.matrixWorld)]));
  const skin = meshes.flatMap((m) => [...m.geometry.getAttribute('position').array]);
  asset = {
    /** The point of the resting body's surface closest to `at`. */
    nearestSkin(at) {
      let best = 0, distance = Infinity;
      for (let i = 0; i < skin.length; i += 3) {
        const d = (skin[i] - at.x) ** 2 + (skin[i + 1] - at.y) ** 2 + (skin[i + 2] - at.z) ** 2;
        if (d < distance) [best, distance] = [i, d];
      }
      return at.fromArray(skin, best);
    },
    names: bones.map((b) => b.name),
    pivots,
    insides: buildInsides(meshes.map((m) => m.geometry), bones.map((b) => b.name)),
    inverses: bones.map((b) => new Matrix4().makeTranslation(pivots[b.name].clone().negate())),
    parts: meshes.map((m) => ({ geometry: m.geometry, tinted: m.material.name === 'fur', map: m.material.map })),
    arms: ['L', 'R'].map((s) => {
      const [upper, fore, hand] = ['upper', 'fore', 'hand'].map((n) => pivots[n + s]);
      return { upper, fore, hand, upperLength: upper.distanceTo(fore), foreLength: fore.distanceTo(hand) };
    }),
  };
}

export class PlayerModel {
  #bones = {};

  /** @param local the player's own body: head and torso stay hidden, because the camera is inside them */
  constructor(scene, color, local = false) {
    this.scene = scene;
    this.color = color;
    this.damage = {
      uWound: { value: Array.from({ length: MAX_WOUNDS }, () => new Vector4()) },
      uWounds: { value: 0 },
      uCut: { value: new Vector3(NO_CUT, NO_CUT, 0) }, // left arm, right arm, head (0 or 1)
      uPart: { value: -1 }, // which severed piece this is, -1 for a whole body
      uHide: { value: local ? 1 : 0 },
    };
    const bones = asset.names.map((name) => {
      const bone = new Bone();
      bone.matrixAutoUpdate = bone.matrixWorldAutoUpdate = false;
      return (this.#bones[name] = bone);
    });
    const skeleton = (this.skeleton = new Skeleton(bones, asset.inverses));
    const parts = asset.parts.map(({ geometry, map, tinted }) => ({ geometry, tinted, material: new MeshLambertMaterial({ map, side: DoubleSide }), layer: 'skin' }));
    parts.push({ geometry: asset.insides, material: new MeshPhongMaterial({ vertexColors: true, side: DoubleSide, shininess: 70, specular: 0x664444 }), layer: 'insides' });
    this.meshes = parts.map(({ geometry, material, tinted, layer }) => {
      const mesh = new SkinnedMesh(geometry, damageable(material, this.damage, layer));
      mesh.bind(skeleton, new Matrix4());
      mesh.frustumCulled = false;
      mesh.visible = false; // until the first pose
      if (tinted) this.fur = mesh.material;
      if (layer === 'insides') this.insides = mesh;
      scene.add(mesh);
      return mesh;
    });
    this.setColor(color);
  }

  setColor(hex) {
    this.color = hex;
    this.fur.color.set(hex);
  }

  get bones() {
    return this.#bones;
  }

  set visible(on) {
    for (const mesh of this.meshes) mesh.visible = on;
    if (on) this.insides.visible = this.damage.uWounds.value > 0 || this.damage.uCut.value.z > 0 || Math.min(this.damage.uCut.value.x, this.damage.uCut.value.y) < NO_CUT;
  }

  /** Open (or, blunt, dent and bruise) the body at a rest-pose point. The oldest wound makes room for the ninth. */
  wound(at, radius, blunt = false) {
    const { uWound, uWounds } = this.damage;
    const slot = uWounds.value < MAX_WOUNDS ? uWounds.value++ : (this.nextWound = ((this.nextWound ?? -1) + 1) % MAX_WOUNDS);
    uWound.value[slot].set(...at, blunt ? -radius : radius);
  }

  cut(part, at) {
    const { value } = this.damage.uCut;
    if (part === PART.head) value.z = 1;
    else value.setComponent(part === PART.armL ? 0 : 1, at);
  }

  /** Whole again. */
  heal() {
    this.damage.uWounds.value = 0;
    this.damage.uCut.value.set(NO_CUT, NO_CUT, 0);
  }

  /** A second model in the same pose with the same damage: the corpse, or with `part` just that severed piece. */
  copy(part = -1) {
    const twin = new PlayerModel(this.scene, this.color), { damage } = this;
    damage.uWound.value.forEach((w, i) => twin.damage.uWound.value[i].copy(w));
    twin.damage.uWounds.value = damage.uWounds.value;
    twin.damage.uCut.value.copy(damage.uCut.value);
    twin.damage.uPart.value = part;
    for (const name of asset.names) twin.#bones[name].matrixWorld.copy(this.#bones[name].matrixWorld);
    twin.visible = true;
    return twin;
  }

  dispose() {
    this.scene.remove(...this.meshes);
    this.skeleton.dispose();
    for (const mesh of this.meshes) mesh.material.dispose();
  }

  setPose({ parts: [head, ...hands] }) {
    const bones = this.#bones, { pivots, arms } = asset;
    this.visible = true;

    const heading = headingOf(head.q), sin = Math.sin(heading), cos = Math.cos(heading);
    position.set(sin * BACK, 0, cos * BACK).add(head.p);
    const torso = bones.torso.matrixWorld.compose(position, q.setFromAxisAngle(UP, heading), ONE);
    bones.head.matrixWorld.compose(position, head.q, ONE);

    hands.forEach((hand, side) => {
      const out = side ? 1 : -1, s = side ? 'R' : 'L', arm = arms[side];
      q.multiplyQuaternions(hand.q, REST_TO_GRIP[side]);
      wrist.set(-out * PALM, 0, 0).applyQuaternion(q).add(hand.p);
      bones['hand' + s].matrixWorld.compose(wrist, q, ONE);

      shoulder.subVectors(arm.upper, pivots.torso).applyMatrix4(torso);
      along.subVectors(wrist, shoulder);
      const reach = Math.max(0.01, along.length());
      along.divideScalar(reach);
      // Both segments grow together when the hand is out of reach.
      const k = Math.max(1, reach / ((arm.upperLength + arm.foreLength) * 0.99));
      const a = arm.upperLength * k, c = arm.foreLength * k;
      // Elbow bends out, down and back, whatever part of that is perpendicular to the arm.
      pole.set(cos * out * 0.6 + sin * 0.5, -0.6, -sin * out * 0.6 + cos * 0.5);
      pole.addScaledVector(along, -pole.dot(along)).normalize();
      const x = (a * a - c * c + reach * reach) / (2 * reach);
      elbow.copy(shoulder).addScaledVector(along, x).addScaledVector(pole, Math.sqrt(Math.max(0, a * a - x * x)));
      segment(bones['upper' + s].matrixWorld, arm.upper, arm.fore, shoulder, elbow, pole);
      segment(bones['fore' + s].matrixWorld, arm.fore, arm.hand, elbow, wrist, pole);
    });
  }
}

/** Orthonormal frame with X along `direction` and Z as close to `toward` as possible. */
function frame(out, direction, toward) {
  side3.copy(toward).addScaledVector(direction, -toward.dot(direction)).normalize();
  return out.makeBasis(direction, position.crossVectors(side3, direction), side3);
}

const REST_POLE = new Vector3(0, 0, 1); // resting elbows point backward

export const pivotOf = (bone) => asset.pivots[bone];
export const nearestSkin = (at) => asset.nearestSkin(at);

/** Take a limb from its rest line restFrom-restTo to from-to, stretching it along its length only. */
export function segment(matrix, restFrom, restTo, from, to, pole) {
  along.subVectors(restTo, restFrom);
  const restLength = along.length();
  frame(restBasis, along.divideScalar(restLength), REST_POLE).transpose();
  along.subVectors(to, from);
  const length = Math.max(0.01, along.length());
  frame(basis, along.divideScalar(length), pole).scale(stretch.set(length / restLength, 1, 1));
  matrix.multiplyMatrices(basis, restBasis).setPosition(from);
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

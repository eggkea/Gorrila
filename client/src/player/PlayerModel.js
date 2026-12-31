import { Bone, CanvasTexture, Matrix4, Quaternion, Skeleton, SkinnedMesh, Sprite, SpriteMaterial, SRGBColorSpace, MeshLambertMaterial, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import modelUrl from '../assets/player.glb?url';
import { headingOf } from './Player.js';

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
  asset = {
    names: bones.map((b) => b.name),
    pivots,
    inverses: bones.map((b) => new Matrix4().makeTranslation(pivots[b.name].clone().negate())),
    parts: meshes.map((m) => ({ geometry: m.geometry, tinted: m.material.name === 'fur', material: new MeshLambertMaterial({ map: m.material.map }) })),
    arms: ['L', 'R'].map((s) => {
      const [upper, fore, hand] = ['upper', 'fore', 'hand'].map((n) => pivots[n + s]);
      return { upper, fore, hand, upperLength: upper.distanceTo(fore), foreLength: fore.distanceTo(hand) };
    }),
  };
}

export class PlayerModel {
  #bones = {};

  /** @param showHead false for the local player, whose camera is inside it */
  constructor(scene, color, showHead = true) {
    this.scene = scene;
    this.showHead = showHead;
    const bones = asset.names.map((name) => {
      const bone = new Bone();
      bone.matrixAutoUpdate = bone.matrixWorldAutoUpdate = false;
      return (this.#bones[name] = bone);
    });
    const skeleton = (this.skeleton = new Skeleton(bones, asset.inverses));
    this.meshes = asset.parts.map(({ geometry, material, tinted }) => {
      const mesh = new SkinnedMesh(geometry, tinted ? material.clone() : material);
      mesh.bind(skeleton, new Matrix4());
      mesh.frustumCulled = false;
      mesh.visible = false; // until the first pose
      if (tinted) this.fur = mesh.material;
      scene.add(mesh);
      return mesh;
    });
    this.setColor(color);
  }

  setColor(hex) {
    this.fur.color.set(hex);
  }

  dispose() {
    this.scene.remove(...this.meshes);
    this.skeleton.dispose();
    this.fur.dispose();
  }

  setPose({ parts: [head, ...hands] }) {
    const bones = this.#bones, { pivots, arms } = asset;
    for (const mesh of this.meshes) mesh.visible = true;

    const heading = headingOf(head.q), sin = Math.sin(heading), cos = Math.cos(heading);
    position.set(sin * BACK, 0, cos * BACK).add(head.p);
    const torso = bones.torso.matrixWorld.compose(position, q.setFromAxisAngle(UP, heading), ONE);
    bones.head.matrixWorld.compose(position, head.q, ONE);
    if (!this.showHead) bones.head.matrixWorld.scale(stretch.setScalar(1e-4));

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
      segment(bones['upper' + s].matrixWorld, arm.upper, arm.fore, shoulder, elbow);
      segment(bones['fore' + s].matrixWorld, arm.fore, arm.hand, elbow, wrist);
    });
  }
}

/** Orthonormal frame with X along `direction` and Z as close to `toward` as possible. */
function frame(out, direction, toward) {
  side3.copy(toward).addScaledVector(direction, -toward.dot(direction)).normalize();
  return out.makeBasis(direction, position.crossVectors(side3, direction), side3);
}

const REST_POLE = new Vector3(0, 0, 1); // resting elbows point backward

/** Take a limb from its rest line restFrom-restTo to from-to, stretching it along its length only. */
function segment(matrix, restFrom, restTo, from, to) {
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

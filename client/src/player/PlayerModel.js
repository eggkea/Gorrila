import { Bone, Box3, BufferGeometry, CanvasTexture, DoubleSide, EquirectangularReflectionMapping, Group, Matrix4, Mesh, MeshPhongMaterial, MixOperation, Quaternion, Skeleton, SkinnedMesh, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, Vector4 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import accessoriesUrl from '../assets/accessories.glb?url';
import playerUrl from '../assets/player.glb?url';
import crystalUrl from '../assets/crystal.glb?url';
import grinnerUrl from '../assets/grinner.glb?url';
import bossUrl from '../assets/boss.glb?url';
import capuchinUrl from '../assets/capuchin.glb?url';

import { comesOff, partAt, takes } from '../../../shared/cuts.js';
import { ACCESSORIES, CRYSTAL, GOLDEN, plainColor } from '../../../shared/protocol.js';
import { MAX_WOUNDS, PART } from '../../../shared/weapons.js';
import { crownFor } from './crown.js';
import { extras } from './extras.js';
import { headingOf } from './Player.js';
import { MAX_CUTS, damageable } from './damageShader.js';
import { solidOf } from './solid.js';

// One torso, one head, two arms, no legs: players and monsters alike. The arms are solved from the tracked hands every
// frame, so there are no animations: each bone gets its world matrix directly.
const UP = new Vector3(0, 1, 0);
const ONE = new Vector3(1, 1, 1);
const v = (x, y, z) => new Vector3(x, y, z);

// How each model's resting hands are held: where the fingers and thumb point. A WebXR grip has its thumb along -Z, the
// arm along +Y and the back of the hand outward, for both hands. palm: wrist to the middle of the palm, which is where
// the tracked hand is. back: how far the neck sits behind the eyes. tint: a fur color of its own.
const THUMBS_UP = [[v(-1, 0, 0), v(0, 1, 0)], [v(1, 0, 0), v(0, 1, 0)]], THUMBS_AHEAD = [[v(-1, 0, 0), v(0, 0, -1)], [v(1, 0, 0), v(0, 0, -1)]];
const KINDS = {
  gorilla: { url: playerUrl, palm: 0.05, back: 0.04, hands: THUMBS_UP },
  golden: { url: capuchinUrl, palm: 0.05, back: 0.04, hands: THUMBS_AHEAD, tint: plainColor(GOLDEN) },
  glass: { url: capuchinUrl, palm: 0.05, back: 0.04, hands: THUMBS_AHEAD, tint: plainColor(CRYSTAL) },

  boss: { monster: true, url: bossUrl, palm: 0.13, back: 0.06, hands: THUMBS_UP },
  crystal: { monster: true, url: crystalUrl, palm: 0.13, back: 0.06, hands: [[v(-0.385, -0.92, -0.077), v(-0.122, -0.653, -0.747)], [v(0.385, -0.92, -0.077), v(0.122, -0.653, -0.747)]] },
  grinner: { monster: true, url: grinnerUrl, palm: 0.13, back: 0.1, hands: [[v(0.253, -0.029, -0.967), v(0.779, -0.293, -0.555)], [v(-0.067, -0.029, -0.997), v(-0.661, -0.293, -0.691)]] },
};

/** Something to reflect: sky, a bright horizon and the ground, in a skin's own colors. */
function surroundings(sky, horizon, ground) {
  const canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 64 }), g = canvas.getContext('2d'), fade = g.createLinearGradient(0, 0, 0, 64);
  [[0, sky], [0.42, sky], [0.5, horizon], [0.56, ground], [1, ground]].forEach((stop) => fade.addColorStop(...stop));
  g.fillStyle = fade;
  g.fillRect(0, 0, 128, 64);
  g.fillStyle = horizon;
  for (const [x, w] of [[12, 7], [50, 4], [88, 10]]) g.fillRect(x, 8, w, 16); // windows
  const map = new CanvasTexture(canvas);
  return Object.assign(map, { colorSpace: SRGBColorSpace, mapping: EquirectangularReflectionMapping });
}

/** What makes fur into metal or crystal. */
const FINISHES = {
  golden: () => ({ shine: 1, look: { specular: 0xffdf8a, shininess: 130, envMap: surroundings('#b9790c', '#fff3c4', '#4a2800'), combine: MixOperation, reflectivity: 0.5 } }),
  glass: () => ({ shine: 1, clear: { transparent: true, opacity: 0.82 }, look: { specular: 0xffffff, shininess: 160, emissive: 0x0b2c44, flatShading: true, envMap: surroundings('#4fb4f0', '#ffffff', '#3b2f8f'), combine: MixOperation, reflectivity: 0.55 } }),

};

const handBasis = (fingers, thumb) => {
  const x = fingers.clone().normalize(), y = thumb.clone().addScaledVector(x, -thumb.dot(x)).normalize();
  return new Matrix4().makeBasis(x, y, x.clone().cross(y));
};
const GRIP = handBasis(v(0, -1, 0), v(0, 0, -1));

const q = new Quaternion();
const turn = new Quaternion();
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
const inverse = new Matrix4();

const assets = {};
const SCALP = v(0, 0.45, 0); // the part of the head that hats and glasses sit on

/** name -> { geometry, material, middle, bottom }, modelled on the resting gorilla's head, with the head's joint as origin. */
export const accessories = {};

/** Load every body once; players share geometry and textures. */
export async function loadPlayerModels() {
  const worn = new GLTFLoader().loadAsync(accessoriesUrl);
  const files = {}; // two skins share one
  await Promise.all(Object.entries(KINDS).map(async ([kind, spec]) => (assets[kind] = prepare(kind, spec, (await (files[spec.url] ??= new GLTFLoader().loadAsync(spec.url))).scene))));
  const { scene } = await worn, material = new MeshPhongMaterial({ vertexColors: true, shininess: 90, specular: 0x777777, side: DoubleSide });
  const made = { crown: crownFor(1), ...extras };
  for (const name of ACCESSORIES) {
    if (made[name]) {
      accessories[name] = { ...made[name], material };
      continue;
    }
    const { x, y, z } = assets.gorilla.pivots.head, geometry = scene.getObjectByName(name).geometry.translate(-x, -y, -z);
    const box = new Box3().setFromBufferAttribute(geometry.getAttribute('position'));
    accessories[name] = { geometry, material, middle: box.getCenter(new Vector3()), bottom: box.min.y };
  }
}

function prepare(kind, { palm, back, hands, tint, monster = false }, scene) {
  const meshes = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => o.isSkinnedMesh && meshes.push(o));
  const { bones } = meshes[0].skeleton, names = bones.map((b) => b.name);
  const pivots = Object.fromEntries(bones.map((b) => [b.name, new Vector3().setFromMatrixPosition(b.matrixWorld)]));
  const skin = meshes.flatMap((m) => [...m.geometry.getAttribute('position').array]);
  const finish = { shine: 0.12, look: {}, clear: {}, ...FINISHES[kind]?.() };
  const capsules = monster ? capsulesOf(meshes[0].geometry, names, pivots) : GORILLA_CAPSULES;
  return {
    kind, names, pivots, monster, back, capsules, tint, finish,
    legs: names.filter((n) => n.startsWith('leg')),
    solid: (scene.userData.solid ??= solidOf(meshes.map((m) => m.geometry))),
    /** The point of the resting body's surface closest to `at`. */
    nearestSkin(at) {
      let best = 0, distance = Infinity;
      for (let i = 0; i < skin.length; i += 3) {
        const d = (skin[i] - at.x) ** 2 + (skin[i + 1] - at.y) ** 2 + (skin[i + 2] - at.z) ** 2;
        if (d < distance) [best, distance] = [i, d];
      }
      return at.fromArray(skin, best);
    },
    inverses: bones.map((b) => new Matrix4().makeTranslation(pivots[b.name].clone().negate())),
    parts: meshes.map((m) => ({ geometry: m.geometry, own: monster ? armsOnly(m.geometry, names) : m.geometry, tinted: m.material.name === 'fur', map: m.material.map })),
    arms: ['L', 'R'].map((s, side) => {
      const [upper, fore, hand] = ['upper', 'fore', 'hand'].map((n) => pivots[n + s]);
      const [fingers, thumb] = hands[side], restToGrip = new Quaternion().setFromRotationMatrix(GRIP.clone().multiply(handBasis(fingers, thumb).transpose()));
      return { upper, fore, hand, restToGrip, palm: fingers.clone().normalize().multiplyScalar(palm), upperLength: upper.distanceTo(fore), foreLength: fore.distanceTo(hand) };
    }),
    doll: monster ? monsterDoll(pivots, capsules) : GORILLA_DOLL,
  };
}

/** The bone each vertex moves with most. */
function dominant(geometry) {
  const index = geometry.getAttribute('skinIndex'), weight = geometry.getAttribute('skinWeight');
  return Array.from({ length: index.count }, (_, i) => {
    let best = 0;
    for (let k = 1; k < 4; k++) if (weight.getComponent(i, k) > weight.getComponent(i, best)) best = k;
    return index.getComponent(i, best);
  });
}

/** What a monster's own player sees of it: the camera is inside the rest. */
function armsOnly(geometry, names) {
  const bone = dominant(geometry), g = new BufferGeometry(), keep = [], { array } = geometry.index;
  const arm = (i) => /^(upper|fore|hand)/.test(names[bone[i]]);
  for (let i = 0; i < array.length; i += 3) if (arm(array[i]) && arm(array[i + 1]) && arm(array[i + 2])) keep.push(array[i], array[i + 1], array[i + 2]);
  for (const [name, attribute] of Object.entries(geometry.attributes)) g.setAttribute(name, attribute);
  return g.setIndex(keep);
}

// Capsules around the resting body, one per bone, for hits and grabbing.
const limb = (x, s, part) => [
  { bone: 'upper' + s, part, a: v(x * 0.15, 0.218, 0.01), b: v(x * 0.4, 0.22, 0.05), r: 0.068 },
  { bone: 'fore' + s, part, a: v(x * 0.4, 0.22, 0.05), b: v(x * 0.71, 0.223, 0.045), r: 0.058 },
  { bone: 'hand' + s, part, a: v(x * 0.73, 0.23, 0.043), b: v(x * 0.83, 0.23, 0.043), r: 0.04 },
];
const GORILLA_CAPSULES = [
  { bone: 'head', part: PART.head, a: v(0, 0.385, 0), b: v(0, 0.415, 0), r: 0.135 },
  { bone: 'torso', part: PART.torso, a: v(0, 0.03, 0), b: v(0, 0.14, 0), r: 0.135 },
  ...limb(-1, 'L', PART.armL), ...limb(1, 'R', PART.armR),
];

function capsulesOf(geometry, names, pivots) {
  const bone = dominant(geometry), at = geometry.getAttribute('position'), points = Object.fromEntries(names.map((n) => [n, []]));
  bone.forEach((b, i) => points[names[b]].push(v(at.getX(i), at.getY(i), at.getZ(i))));
  points.head.push(...(points.jaw ?? []));
  const middle = (list, key) => list.map((p) => p[key]).sort((a, b) => a - b);
  return ['head', 'torso', 'upperL', 'foreL', 'handL', 'upperR', 'foreR', 'handR'].map((name) => {
    const list = points[name], s = name.at(-1), part = PART[name] ?? (s === 'L' ? PART.armL : PART.armR);
    const box = ['x', 'y', 'z'].map((k) => {
      const sorted = middle(list, k); // spikes do not count
      return [sorted[Math.floor(sorted.length * 0.06)], sorted[Math.floor(sorted.length * 0.94)]];
    });
    const center = v(...box.map(([lo, hi]) => (lo + hi) / 2)), half = v(...box.map(([lo, hi]) => (hi - lo) / 2));
    if (part <= PART.torso) {
      const r = (half.x + half.z) / 2, up = Math.max(0.01, half.y - r);
      return { bone: name, part, a: center.clone().setY(center.y - up), b: center.clone().setY(center.y + up), r };
    }
    const a = pivots[name].clone(), b = name.startsWith('hand') ? center.multiplyScalar(2).sub(a) : pivots[(name.startsWith('upper') ? 'fore' : 'hand') + s].clone();
    const line = b.clone().sub(a), length = line.length();
    line.divideScalar(length);
    const spread = list.map((p) => p.clone().sub(a).cross(line).length()).sort((x, y) => x - y);
    return { bone: name, part, a, b, r: Math.min(0.2, Math.max(0.07, spread[Math.floor(spread.length * 0.7)])) };
  });
}

// Mass points of a limp body: [name, resting place, bone it starts on, radius].
const GORILLA_DOLL = {
  size: 1,
  head: [['top', v(0, 0.47, 0), 'head', 0.07], ['front', v(0, 0.38, -0.08), 'head', 0.055], ['side', v(0.07, 0.38, 0.01), 'head', 0.055]],
  torso: [['neck', v(0, 0.262, 0), 'torso', 0.07], ['base', v(0, -0.01, 0), 'torso', 0.1], ['shoulderL', v(-0.122, 0.218, 0), 'torso', 0.06], ['shoulderR', v(0.122, 0.218, 0), 'torso', 0.06]],
  arms: ['L', 'R'].map((s, i) => [
    ['elbow' + s, v((i ? 1 : -1) * 0.408, 0.22, 0.053), 'fore' + s, 0.05], ['wrist' + s, v((i ? 1 : -1) * 0.72, 0.224, 0.045), 'hand' + s, 0.04], ['tip' + s, v((i ? 1 : -1) * 0.83, 0.225, 0.04), 'hand' + s, 0.028],
  ]),
};

function monsterDoll(pivots, capsules) {
  const of = (bone) => capsules.find((c) => c.bone === bone), head = of('head'), torso = of('torso');
  const c = head.a.clone().add(head.b).multiplyScalar(0.5), r = head.r;
  return {
    size: 2,
    head: [['top', c.clone().add(v(0, r * 0.6, 0)), 'head', r * 0.6], ['front', c.clone().add(v(0, -r * 0.2, -r * 0.6)), 'head', r * 0.5], ['side', c.clone().add(v(r * 0.6, -r * 0.2, 0)), 'head', r * 0.5]],
    torso: [['neck', torso.b.clone().add(v(0, torso.r * 0.6, 0)), 'torso', r * 0.6], ['base', torso.a.clone(), 'torso', torso.r * 0.7], ['shoulderL', pivots.upperL.clone(), 'torso', 0.12], ['shoulderR', pivots.upperR.clone(), 'torso', 0.12]],
    arms: ['L', 'R'].map((s) => [['elbow' + s, pivots['fore' + s].clone(), 'fore' + s, 0.11], ['wrist' + s, pivots['hand' + s].clone(), 'hand' + s, 0.09], ['tip' + s, of('hand' + s).b.clone(), 'hand' + s, 0.06]]),
  };
}

export class PlayerModel {
  #bones = {};
  wounds = []; // { id, at, patched }, one per slot in use
  cuts = []; // { part, plane, rough, far, patched }; far: this model is the piece that came off

  jaw = 0; // how far a monster's mouth is open
  #walk = { at: new Vector3(), time: 0, pace: 0, stride: 0 }; // for its tentacles
  wear = 0; // accessories, one bit each
  wins = 0; // in the arena, which the crown shows
  fillings = []; // what closes a piece that is open at both ends
  #on = false;

  /** @param local the player's own body: head and torso stay hidden, because the camera is inside them */
  constructor(scene, color, { local = false, kind = 'gorilla' } = {}) {
    this.scene = scene;
    this.color = color;
    this.kind = kind;
    const asset = (this.asset = assets[kind]), many = (n, T) => Array.from({ length: n }, () => new T());
    this.damage = {
      uWound: { value: many(MAX_WOUNDS, Vector4) }, uAxis: { value: many(MAX_WOUNDS, Vector4) }, uWounds: { value: 0 }, uPatched: { value: 0 },
      uCut: { value: many(MAX_CUTS, Vector4) }, uCutInfo: { value: many(MAX_CUTS, Vector4) }, uTakes: { value: many(MAX_CUTS, Vector3) }, uCuts: { value: 0 },
      uSolid: { value: asset.solid.texture }, uSolidMin: { value: asset.solid.min }, uSolidSize: { value: asset.solid.size },
      uHide: { value: local && !asset.monster ? 1 : 0 },
    };
    const bones = asset.names.map((name) => {
      const bone = new Bone();
      bone.matrixAutoUpdate = bone.matrixWorldAutoUpdate = false;
      return (this.#bones[name] = bone);
    });
    // Players do not see what is on their own head, and monsters wear nothing.
    this.worn = local || asset.monster ? [] : ACCESSORIES.map((name) => {
      const mesh = new Mesh(accessories[name].geometry, accessories[name].material);
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.matrixWorld = this.#bones.head.matrixWorld; // it moves with the head, dead or alive
      mesh.visible = false;
      scene.add(mesh);
      return mesh;
    });
    const skeleton = (this.skeleton = new Skeleton(bones, asset.inverses));
    this.meshes = asset.parts.map(({ geometry, own, map, tinted }) => {
      const { monster, finish } = asset, { shine } = tinted ? finish : {};
      const look = { map, shininess: 55, specular: 0x8a7a7a, ...(tinted && finish.look) };
      const whole = damageable(new MeshPhongMaterial({ ...look, ...(tinted && finish.clear) }), this.damage, { monster, whole: true, shine });
      const damaged = damageable(new MeshPhongMaterial({ ...look, side: DoubleSide }), this.damage, { monster, shine });
      const mesh = new SkinnedMesh(local ? own : geometry, whole);
      mesh.userData = { whole, damaged };
      mesh.bind(skeleton, new Matrix4());
      mesh.frustumCulled = false;
      mesh.visible = false; // until the first pose
      if (tinted) this.fur = [whole, damaged];
      scene.add(mesh);
      return mesh;
    });
    this.setColor(color);
  }

  setColor(hex) {
    this.color = hex;
    this.fur?.forEach((material) => material.color.set(this.asset.tint ?? plainColor(hex)));
  }

  get bones() {
    return this.#bones;
  }

  set visible(on) {
    this.#on = on;
    for (const mesh of this.meshes) mesh.visible = on;
    this.setWear(this.wear);
  }

  get everything() {
    return [...this.meshes, ...this.worn, ...this.fillings];
  }

  setWear(wear, wins = this.wins) {
    Object.assign(this, { wear, wins });
    const bare = !this.#on || !this.worn.length || this.hidden(SCALP);
    this.worn.forEach((mesh, i) => {
      mesh.visible = !bare && Boolean(wear & (1 << i));
      if (mesh.visible && ACCESSORIES[i] === 'crown') mesh.geometry = crownFor(wins).geometry;
    });
  }

  /** Is this resting point gone from this model? */
  hidden(at) {
    const p = at.toArray();
    return this.cuts.some((cut) => comesOff(cut, p) !== Boolean(cut.far));
  }

  /**
   * Open the body at a resting point, or with `blunt` dent and bruise it. axis and stretch make it a gash or a channel.
   * The oldest wound makes room for the ninth.
   */
  wound(at, radius, { blunt = false, axis = UP, stretch = 1, id = null } = {}) {
    const slot = this.wounds.length < MAX_WOUNDS ? this.wounds.length : (this.nextWound = ((this.nextWound ?? -1) + 1) % MAX_WOUNDS);
    this.wounds[slot] = { id, at: at.clone(), blunt, patched: false };
    this.damage.uWound.value[slot].set(at.x, at.y, at.z, blunt ? -radius : radius);
    this.damage.uAxis.value[slot].set(axis.x, axis.y, axis.z, stretch);
    this.#flags();
  }

  cut({ part, plane, rough }, { far = false, id = null } = {}) {
    if (this.cuts.length === MAX_CUTS) return;
    this.cuts.push({ part, plane, rough, far, id, patched: false });
    this.#flags();
  }

  /** Cover the wound or stump with this id. */
  patch(id) {
    const hurt = [...this.wounds, ...this.cuts].find((w) => w.id === id);
    if (hurt) hurt.patched = true;
    this.#flags();
  }


  /** Flesh is only drawn on bodies that are damaged. */
  show(damaged) {
    for (const mesh of this.meshes) mesh.material = damaged ? mesh.userData.damaged : mesh.userData.whole;
  }

  #flags() {
    const { uWounds, uPatched, uCuts, uCut, uCutInfo, uTakes } = this.damage;
    uWounds.value = this.wounds.length;
    uPatched.value = this.wounds.reduce((bits, w, i) => bits | (w.patched ? 1 << i : 0), 0);
    uCuts.value = this.cuts.length;
    this.show(this.wounds.length + this.cuts.length > 0);
    this.setWear(this.wear); // it goes where the head goes
    this.cuts.forEach((cut, i) => {
      uCut.value[i].fromArray(cut.plane);
      uCutInfo.value[i].set(cut.part, cut.rough, cut.far ? 1 : 0, cut.patched ? 1 : 0);
      uTakes.value[i].set(...[PART.head, PART.armL, PART.armR].map((p) => Number(takes(cut, p))));
    });
  }

  /** Whole again. */
  heal() {
    this.wounds.length = this.cuts.length = 0;

    this.#flags();
  }

  /** Take over what happened to another model of the same person. */
  inherit(from, piece = null) {
    for (const key of ['uWound', 'uAxis']) from.damage[key].value.forEach((w, i) => this.damage[key].value[i].copy(w));
    this.wounds = from.wounds.map((w) => ({ ...w }));
    this.cuts = from.cuts.map((c) => ({ ...c }));
    if (piece) this.cuts.push({ ...piece, far: true });

    this.#flags();
  }

  /** A second model in the same pose with the same damage: the corpse, or with `piece` (a cut) what that cut took off. */
  copy(piece = null) {
    const twin = new PlayerModel(this.scene, this.color, { kind: this.kind });
    twin.inherit(this, piece);
    twin.jaw = this.jaw;
    twin.wear = this.wear;
    twin.wins = this.wins;
    for (const name of this.asset.names) twin.#bones[name].matrixWorld.copy(this.#bones[name].matrixWorld);
    twin.visible = true;
    return twin;
  }

  dispose() {
    this.scene.remove(...this.everything);
    this.skeleton.dispose();
    for (const mesh of this.meshes) {
      mesh.userData.whole.dispose();
      mesh.userData.damaged.dispose();
    }
  }

  /** Put something inside, around a resting point. */
  fill(part, at, size, geometry, material) {
    const bone = this.boneAt(part, at), mesh = new Mesh(geometry, material), holder = new Group();
    mesh.position.subVectors(at, this.asset.pivots[bone]);
    mesh.scale.copy(size);
    holder.matrixAutoUpdate = holder.matrixWorldAutoUpdate = false;
    holder.matrixWorld = this.#bones[bone].matrixWorld;
    holder.add(mesh);
    this.scene.add(holder);
    this.fillings.push(holder);
  }

  /** The bone a resting point moves with. */
  boneAt(part, at) {
    let best = null, distance = Infinity;
    for (const c of this.asset.capsules) {
      if (c.part !== part) continue;
      const d = along.subVectors(c.b, c.a), k = Math.min(1, Math.max(0, side3.subVectors(at, c.a).dot(d) / d.lengthSq()));
      const far = side3.copy(c.a).addScaledVector(d, k).distanceTo(at) - c.r;
      if (far < distance) [best, distance] = [c.bone, far];
    }
    return best;
  }

  /** Where a resting point is in the world now. */
  toWorld(part, at, out = new Vector3()) {
    const bone = this.boneAt(part, at);
    return out.subVectors(at, this.asset.pivots[bone]).applyMatrix4(this.#bones[bone].matrixWorld);
  }

  /** Where a wound or a stump of this model is in the world. */
  woundAt(hurt, out) {
    if (!hurt.plane) return this.toWorld(partAt([hurt.at.x, hurt.at.y]), hurt.at, out);
    const [x, y, z, d] = hurt.plane, side = hurt.part === PART.armL ? -1 : 1, k = Math.abs(x) > 0.2 ? (d - y * 0.22 - z * 0.04) / x : side * 0.3;
    return this.toWorld(hurt.part, side3.set(side * Math.min(0.7, Math.max(0.16, Math.abs(k))), 0.22, 0.04).clone(), out);
  }

  /** A world direction in the resting space of the bone at that point. */
  toRest(part, at, direction) {
    return direction.transformDirection(inverse.copy(this.#bones[this.boneAt(part, at)].matrixWorld).invert());
  }

  #step(at) {
    const walk = this.#walk, now = performance.now(), dt = Math.min(0.1, (now - walk.time) / 1000), far = Math.hypot(at.x - walk.at.x, at.z - walk.at.z);
    if (dt > 0 && far < 2) {
      walk.stride += far * 2.6;
      walk.pace += (Math.min(1, far / dt / 4) - walk.pace) * Math.min(1, dt * 6);
    }
    walk.at.copy(at);
    walk.time = now;
  }

  setPose({ parts: [head, ...hands] }) {
    const bones = this.#bones, { pivots, arms, back, legs } = this.asset;
    this.visible = true;

    const heading = headingOf(head.q), sin = Math.sin(heading), cos = Math.cos(heading);
    position.set(sin * back, 0, cos * back).add(head.p);
    const torso = bones.torso.matrixWorld.compose(position, q.setFromAxisAngle(UP, heading), ONE);
    bones.head.matrixWorld.compose(position, head.q, ONE);
    if (bones.jaw) {
      along.subVectors(pivots.jaw, pivots.head).applyMatrix4(bones.head.matrixWorld);
      bones.jaw.matrixWorld.compose(along, q.setFromAxisAngle(side3.set(1, 0, 0), -this.jaw * 0.7).premultiply(head.q), ONE);
    }

    // Tentacles sway from the hips, step out while walking, and lash about during a roar.
    if (legs.length) this.#step(head.p);
    legs.forEach((name, i) => {
      along.subVectors(pivots[name], pivots.torso);
      side3.set(along.z, 0, -along.x).normalize();
      const wave = Math.sin(performance.now() * (this.roaring > 0 ? 0.013 : 0.002) + i * 1.7) * (this.roaring > 0 ? 0.55 : 0.13) + Math.sin(this.#walk.stride + i * 2.4) * 0.45 * this.#walk.pace;
      bones[name].matrixWorld.compose(along.applyMatrix4(torso), q.setFromAxisAngle(side3, wave).premultiply(turn.setFromAxisAngle(UP, heading)), ONE);
    });

    hands.forEach((hand, side) => {
      const out = side ? 1 : -1, s = side ? 'R' : 'L', arm = arms[side];
      q.multiplyQuaternions(hand.q, arm.restToGrip);
      wrist.copy(arm.palm).negate().applyQuaternion(q).add(hand.p);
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

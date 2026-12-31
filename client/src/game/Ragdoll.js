import { Matrix4, Vector3 } from 'three';
import { PART } from '../../../shared/weapons.js';
import { NECK } from '../player/damageShader.js';
import { pivotOf, segment } from '../player/PlayerModel.js';
import { Hit } from './Collision.js';
import { GRAVITY } from './Physics.js';

// Bodies come apart into point masses held together by distances (Verlet). The bones follow the points, so a whole
// body, a head and an arm are the same thing with different points.
const STEP = 1 / 90;
const ITERATIONS = 7;
const BOUNCE = 0.18;
const GRIP = 0.55; // sideways speed lost per contact
const LONG = Infinity;
const SETTLE_BY = 9; // seconds; whatever still twitches then is stopped

const v = (x, y, z) => new Vector3(x, y, z);
const hit = new Hit();
const d = new Vector3();
const x = new Vector3();
const y = new Vector3();
const z = new Vector3();
const basis = new Matrix4();
const rest = new Matrix4();

const HEAD = [['neck', v(0, NECK, 0), 'torso', 0.07], ['top', v(0, 0.47, 0), 'head', 0.07], ['front', v(0, 0.38, -0.08), 'head', 0.055], ['side', v(0.07, 0.38, 0.01), 'head', 0.055]];
const HEAD_LINKS = [['neck', 'top'], ['neck', 'front'], ['neck', 'side'], ['top', 'front'], ['top', 'side'], ['front', 'side']];
const armPoints = (s, out) => [
  ['shoulder' + s, v(out * 0.122, 0.218, 0), 'torso', 0.06], ['elbow' + s, v(out * 0.408, 0.22, 0.053), 'fore' + s, 0.05],
  ['wrist' + s, v(out * 0.72, 0.224, 0.045), 'hand' + s, 0.04], ['tip' + s, v(out * 0.83, 0.225, 0.04), 'hand' + s, 0.028],
];
const armLinks = (s) => [['shoulder' + s, 'elbow' + s], ['elbow' + s, 'wrist' + s], ['wrist' + s, 'tip' + s], ['shoulder' + s, 'wrist' + s, 0.14, LONG], ['elbow' + s, 'tip' + s, 0.3, LONG]];

export class Ragdoll {
  points = new Map();
  links = [];
  age = 0;
  still = 0;
  #owed = 0;

  /**
   * @param model  posed PlayerModel that this now drives
   * @param part   the severed piece it shows, or -1 for the body with its `cuts` missing
   */
  constructor(world, model, { velocity = v(0, 0, 0), kick = v(0, 0, 0), kicked = PART.torso } = {}) {
    this.world = world;
    this.model = model;
    const { uPart, uCut } = model.damage, part = uPart.value, cuts = [uCut.value.x, uCut.value.y];
    const head = part < 0 || part === PART.head;
    if (head) this.#add(HEAD, HEAD_LINKS);
    if (part < 0) this.#add([['base', v(0, -0.01, 0), 'torso', 0.1]], []);
    this.arms = [];
    for (const [i, s] of ['L', 'R'].entries()) {
      if (part >= 0 && part !== PART.armL + i) continue;
      const points = armPoints(s, i ? 1 : -1);
      this.#add(points, armLinks(s));
      const pole = v(0, 0, 0).setFromMatrixColumn(model.bones['fore' + s].matrixWorld, 2).normalize();
      this.arms.push({ s, pole });
      // What was cut away is still simulated, which keeps the elbow joint, but touches nothing.
      for (const [name, at] of points) if (part < 0 ? Math.abs(at.x) > cuts[i] : Math.abs(at.x) < cuts[i]) this.points.get(name).r = part < 0 || name.startsWith('elbow') ? 0 : 0.045;
    }
    if (part < 0) {
      if (uCut.value.z) for (const name of ['top', 'front', 'side']) this.points.get(name).r = 0;
      const torso = ['neck', 'base', 'shoulderL', 'shoulderR'];
      torso.forEach((a, i) => torso.slice(i + 1).forEach((b) => this.#link(a, b)));
      this.#link('front', 'base', 0.3, LONG);
      for (const s of 'LR') {
        this.#link('top', 'shoulder' + s, 0.2, LONG);
        this.#link('elbow' + s, 'base', 0.17, LONG);
        this.#link('wrist' + s, 'neck', 0.13, LONG);
        this.#link('wrist' + s, 'base', 0.13, LONG);
      }
    }
    // Skin near a cut is shared with bones on the other side; those must come along or it stretches.
    this.followers = part < 0 ? (uCut.value.z ? [['head', 'torso']] : []) : part === PART.head ? ['torso', 'upperL', 'upperR'].map((b) => [b, 'head']) : [['torso', 'upper' + 'LR'[part - PART.armL]]];
    const near = { [PART.head]: 'top', [PART.torso]: 'base', [PART.armL]: 'elbowL', [PART.armR]: 'elbowR' }[kicked];
    for (const [name, p] of this.points) p.was.copy(p.at).addScaledVector(velocity, -STEP).addScaledVector(kick, -STEP * (name === near ? 1.6 : 0.5));
  }

  #add(points, links) {
    for (const [name, at, bone, r] of points) {
      const p = at.clone().sub(pivotOf(bone)).applyMatrix4(this.model.bones[bone].matrixWorld);
      this.points.set(name, { rest: at, at: p, was: p.clone(), r });
    }
    for (const link of links) this.#link(...link);
  }

  #link(a, b, min, max) {
    const p = this.points.get(a), q = this.points.get(b), length = p.rest.distanceTo(q.rest);
    this.links.push({ p, q, min: min ?? length, max: max ?? length });
  }

  get center() {
    return this.points.values().next().value.at;
  }

  update(dt) {
    this.age += dt;
    if (this.still > 0.7 || this.age > SETTLE_BY) return;
    this.#owed = Math.min(0.1, this.#owed + dt);
    for (; this.#owed >= STEP; this.#owed -= STEP) this.#step();
    this.#pose();
  }

  #step() {
    let moved = 0;
    for (const p of this.points.values()) {
      d.subVectors(p.at, p.was).multiplyScalar(0.997);
      moved = Math.max(moved, d.length());
      p.was.copy(p.at);
      p.at.add(d.clampLength(0, 0.2)).y -= GRAVITY * STEP * STEP;
    }
    for (let i = 0; i < ITERATIONS; i++) {
      for (const { p, q, min, max } of this.links) {
        const length = d.subVectors(q.at, p.at).length() || 1e-6, want = Math.min(max, Math.max(min, length));
        if (want === length) continue;
        d.multiplyScalar(((length - want) / length) * 0.5);
        p.at.add(d);
        q.at.sub(d);
      }
      if (i % 3 === 0) for (const p of this.points.values()) this.#collide(p);
    }
    this.still = moved < 0.0011 ? this.still + STEP : 0;
  }

  #collide(p) {
    if (!p.r) return;
    // Sweep fast points so nothing falls through; then push out whatever still overlaps.
    const travel = d.subVectors(p.at, p.was).length();
    if (travel > p.r && this.world.sphereCast(p.was, 0, d, travel, hit)) p.at.copy(hit.point).addScaledVector(hit.normal, p.r);
    const depth = this.world.contact(p.at, p.r, hit);
    if (depth <= 0) return;
    p.at.addScaledVector(hit.normal, depth);
    d.subVectors(p.at, p.was);
    const into = d.dot(hit.normal);
    d.addScaledVector(hit.normal, -into).multiplyScalar(1 - GRIP).addScaledVector(hit.normal, into < 0 ? -into * BOUNCE : into * 0.4);
    p.was.subVectors(p.at, d);
  }

  /** Bone matrices from the points: a frame per rigid part, a line per limb segment. */
  #pose() {
    const at = (name) => this.points.get(name), { bones } = this.model;
    if (this.points.has('base')) this.#rigid(bones.torso.matrixWorld, 'torso', at('neck'), at('base'), at('shoulderL'), at('shoulderR'));
    if (this.points.has('top')) this.#rigid(bones.head.matrixWorld, 'head', at('neck'), at('top'), at('front'), at('neck'));
    for (const { s, pole } of this.arms) {
      const [a, b, c, e] = ['shoulder', 'elbow', 'wrist', 'tip'].map((n) => at(n + s));
      for (const [bone, from, to] of [['upper', a, b], ['fore', b, c], ['hand', c, e]]) {
        pole.addScaledVector(d.subVectors(to.at, from.at).normalize(), -pole.dot(d)).normalize();
        segment(bones[bone + s].matrixWorld, from.rest, to.rest, from.at, to.at, pole);
      }
    }
    for (const [bone, leader] of this.followers) {
      const lead = bones[leader].matrixWorld;
      d.subVectors(pivotOf(bone), pivotOf(leader)).applyMatrix4(lead);
      bones[bone].matrixWorld.copy(lead).setPosition(d);
    }
  }

  #rigid(matrix, bone, origin, a, b, c) {
    const frame = (out, key) => {
      x.subVectors(a[key], origin[key]).normalize();
      y.subVectors(b[key], c[key]);
      y.addScaledVector(x, -x.dot(y)).normalize();
      return out.makeBasis(x, y, z.crossVectors(x, y));
    };
    frame(rest, 'rest').transpose();
    matrix.multiplyMatrices(frame(basis, 'at'), rest);
    d.subVectors(pivotOf(bone), origin.rest).applyMatrix4(matrix).add(origin.at);
    matrix.setPosition(d);
  }
}

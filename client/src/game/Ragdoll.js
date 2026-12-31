import { Matrix4, Vector3 } from 'three';
import { PART } from '../../../shared/weapons.js';
import { segment } from '../player/PlayerModel.js';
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

export class Ragdoll {
  points = new Map();
  links = [];
  age = 0;
  still = 0;
  #owed = 0;

  /** @param model posed PlayerModel that this now drives, whole or a severed piece */
  constructor(world, model, { velocity = v(0, 0, 0), kick = v(0, 0, 0), kicked = PART.torso } = {}) {
    this.world = world;
    this.model = model;
    const { head, torso, arms, size } = model.asset.doll;
    // Only parts with something left to see are simulated. What was cut away from those stays as weight that keeps the
    // joints right, but touches nothing.
    const left = (points) => points.some(([, at]) => !model.hidden(at));
    this.arms = [];
    if (left(torso)) this.#add(torso);
    else if (left(head)) this.#add([torso[0]]);
    if (left(head)) this.#add(head);
    for (const [i, s] of ['L', 'R'].entries()) {
      if (!left(arms[i])) continue;
      if (!this.points.has('shoulder' + s)) this.#add([torso[2 + i]]);
      this.#add(arms[i]);
      this.arms.push({ s, pole: v(0, 0, 0).setFromMatrixColumn(model.bones['fore' + s].matrixWorld, 2).normalize() });
      for (const [a, b] of [['shoulder', 'elbow'], ['elbow', 'wrist'], ['wrist', 'tip']]) this.#link(a + s, b + s);
      this.#link('shoulder' + s, 'wrist' + s, 0.14 * size, LONG);
      this.#link('elbow' + s, 'tip' + s, 0.3 * size, LONG);
    }
    const rigid = (names) => names.forEach((a, i) => names.slice(i + 1).forEach((b) => this.#link(a, b)));
    if (this.points.has('top')) rigid(['neck', 'top', 'front', 'side']);
    if (this.points.has('base')) {
      rigid(['neck', 'base', 'shoulderL', 'shoulderR']);
      this.#link('front', 'base', 0.3 * size, LONG);
      for (const s of 'LR') {
        this.#link('top', 'shoulder' + s, 0.2 * size, LONG);
        this.#link('elbow' + s, 'base', 0.17 * size, LONG);
        this.#link('wrist' + s, 'neck', 0.13 * size, LONG);
        this.#link('wrist' + s, 'base', 0.13 * size, LONG);
      }
    }
    // Skin near a cut is shared with bones on the other side; those must come along or it stretches.
    const driven = [...(this.points.has('base') ? ['torso'] : []), ...(this.points.has('top') ? ['head'] : []), ...this.arms.map(({ s }) => 'upper' + s)];
    this.followers = model.asset.names.filter((n) => !driven.includes(n) && !this.arms.some(({ s }) => n === 'fore' + s || n === 'hand' + s)).map((n) => [n, n === 'jaw' && driven.includes('head') ? 'head' : driven[0]]);
    const near = { [PART.head]: 'top', [PART.torso]: 'base', [PART.armL]: 'elbowL', [PART.armR]: 'elbowR' }[kicked];
    for (const [name, p] of this.points) p.was.copy(p.at).addScaledVector(velocity, -STEP).addScaledVector(kick, -STEP * (name === near ? 1.6 : 0.5));
  }

  #add(points) {
    for (const [name, at, bone, r] of points) {
      const p = at.clone().sub(this.model.asset.pivots[bone]).applyMatrix4(this.model.bones[bone].matrixWorld);
      this.points.set(name, { rest: at, at: p, was: p.clone(), r: this.model.hidden(at) ? 0 : r });
    }
  }

  #link(a, b, min, max) {
    const p = this.points.get(a), q = this.points.get(b);
    if (!p || !q) return;
    const length = p.rest.distanceTo(q.rest);
    this.links.push({ p, q, min: min ?? length, max: max ?? length });
  }

  get center() {
    return [...this.points.values()].find((p) => p.r)?.at ?? this.points.values().next().value.at;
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
    const { pivots } = this.model.asset;
    for (const [bone, leader] of this.followers) {
      const lead = bones[leader].matrixWorld;
      d.subVectors(pivots[bone], pivots[leader]).applyMatrix4(lead);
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
    d.subVectors(this.model.asset.pivots[bone], origin.rest).applyMatrix4(matrix).add(origin.at);
    matrix.setPosition(d);
  }
}

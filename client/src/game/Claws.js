import { ConeGeometry, DynamicDrawUsage, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshPhongMaterial, Quaternion, Vector3 } from 'three';
import { MONSTERS, SEIZE_REACH } from '../../../shared/modes.js';
import { plainColor } from '../../../shared/protocol.js';
import { PART } from '../../../shared/weapons.js';
import { groundHeight } from './World.js';
import { nearestPart } from './hitTest.js';

const PULL = 0.5; // meters the hands must move apart to tear something off
const SPIKES = 44, SPIKE_LIFE = 1.7;
const ARM_TIME = 0.8;
const HANG = new Vector3(0, 0.16, 0); // a caught body's head above the fist

const UP = new Vector3(0, 1, 0);
const m = new Matrix4();
const q = new Quaternion();
const p = new Vector3();
const s = new Vector3();

/** What monsters do: catch, tear and throw players, and their abilities. Also shows it for everyone else. */
export class Claws {
  held = new Map(); // victim id -> { by, hand }
  mine = [null, null]; // what this player's own hands hold as a monster: { to, part }
  readyAt = 0;
  #was = [0, 1].map(() => ({ grab: false, trigger: false, trail: [] }));
  #apart = 0;
  #asked = 0;
  #spikes = [];
  #arms = []; // tentacles that pull someone in: { by, to, age }
  #ring = 0;

  constructor(scene, game) {
    this.game = game;
    this.spikes = new InstancedMesh(new ConeGeometry(0.2, 1, 5).translate(0, 0.5, 0), new MeshPhongMaterial({ color: 0xc02bd0, emissive: 0x4a0d58, shininess: 90, flatShading: true }), SPIKES);
    this.spikes.instanceMatrix.setUsage(DynamicDrawUsage);
    this.spikes.frustumCulled = this.spikes.visible = false;
    this.wave = new Mesh(new IcosahedronGeometry(1, 3), new MeshBasicMaterial({ color: 0x9c1d1d, wireframe: true, transparent: true, depthWrite: false }));
    this.wave.visible = false;
    scene.add(this.spikes, this.wave);
  }

  clear() {
    this.held.clear();
    this.mine.fill(null);
    this.readyAt = 0;
  }

  onSeize({ id, to, hand, part }) {
    if (!this.held.has(to) || part === null) this.held.set(to, this.held.get(to) ?? { by: id, hand });
    if (part === null) this.held.get(to).hand = hand; // passed to the other hand
    if (id !== this.game.network.id) return;
    if (part !== null) this.mine[hand] = { to, part };
    this.#apart = this.#distance();
    this.game.pulse(hand, 0.9, 90);
  }

  onThrow({ id }) {
    this.held.delete(id);
    this.mine = this.mine.map((h) => (h?.to === id ? null : h));
  }

  /** Something was torn off: only the hand that carries the body still holds. */
  onTorn(id) {
    const hold = this.held.get(id);
    this.mine = this.mine.map((h, i) => (h?.to === id && i !== hold?.hand ? null : h));
  }

  /** Where a caught player's head belongs, or null. */
  grip(id, out) {
    const hold = this.held.get(id);
    const pose = hold && this.game.poseOf(hold.by);
    return pose ? out.copy(pose.parts[1 + hold.hand].p).add(HANG) : null;
  }

  onAbility({ id, kind, at, hit }) {
    const { game } = this, center = new Vector3(...at);
    game.sound.roar(center, kind === 'grinner');
    if (id === game.network.id) this.readyAt = performance.now() + MONSTERS[kind].cooldown;
    const model = game.modelOf(id);
    if (model) model.roaring = 1.4;
    if (kind === 'grinner') {
      this.#ring = 0.01;
      this.wave.position.copy(center);
      return;
    }
    this.spikes.material.color.set(kind === 'boss' ? plainColor(this.game.modelOf(id)?.color ?? 0x77706c) : 0xc02bd0);
    this.spikes.material.emissive.set(kind === 'boss' ? 0x1a0808 : 0x4a0d58);
    if (kind === 'boss') return void (this.#arms = hit.map((to) => ({ by: id, to, age: 0 })));
    this.#spikes = Array.from({ length: SPIKES }, (_, i) => {
      const a = i * 2.39996, r = 1.2 + (MONSTERS.crystal.radius - 1.2) * Math.sqrt(i / SPIKES), x = center.x + Math.cos(a) * r, z = center.z + Math.sin(a) * r;
      return { at: new Vector3(x, groundHeight(x, z) - 0.1, z), turn: new Quaternion().setFromUnitVectors(UP, new Vector3(Math.cos(a) * 0.45, 1, Math.sin(a) * 0.45).normalize()), size: 0.8 + ((i * 7) % 5) * 0.28, age: -r * 0.05 };
    });
    this.spikes.visible = true;
  }

  #distance() {
    const [, a, b] = this.game.player.pose.parts;
    return a.p.distanceTo(b.p);
  }

  update(dt, hands) {
    this.#effects(dt);
    const { game } = this;
    if (game.role !== 'monster' || game.dead || !dt) return;
    hands.forEach((hand, i) => this.#control(i, hand, dt));
    const [a, b] = this.mine;
    if (!a || !b || a.to !== b.to) return;
    // One hand has the body; the part in the other hand comes off.
    const part = this.mine[1 - (this.held.get(a.to)?.hand ?? 0)].part, now = performance.now();
    if ((this.#distance() > this.#apart + PULL || hands[1].trigger) && now > this.#asked) {
      this.#asked = now + 500;
      game.network.send({ t: 'rip', to: a.to, part });
    }
  }

  #control(i, hand, dt) {
    const { game } = this, was = this.#was[i], at = game.player.pose.parts[1 + i].p, grab = Boolean(hand.grab), trigger = Boolean(hand.trigger);
    was.trail.push({ p: at.clone(), dt });
    if (was.trail.length > 6) was.trail.shift();
    if (this.mine[i]) {
      // Desktop has one grabbing hand: a click brings the other one over to tear.
      if (hand.reach && trigger && !this.mine[1 - i] && performance.now() > this.#asked) {
        this.#asked = performance.now() + 150;
        this.#second(1 - i, this.mine[i].to);
      }
      if (!grab) {
        const first = was.trail[0], time = was.trail.slice(1).reduce((t, x) => t + x.dt, 0);
        const v = p.subVectors(at, first.p).divideScalar(time || 1).multiplyScalar(1.25);
        if (hand.reach) v.set(0, 5, -17).applyQuaternion(game.player.pose.parts[0].q); // thrown where you look
        game.network.send({ t: 'letgo', hand: i, v: v.toArray().map((n) => Math.round(n * 100) / 100) });
        this.mine[i] = null;
      }
    } else if (grab && !was.grab && (i || !hand.reach)) this.#seize(i, at, hand.reach ? 2.6 : SEIZE_REACH);
    else if (trigger && !was.trigger && !hand.reach) this.ability();
    was.grab = grab;
    was.trigger = trigger;
  }

  #seize(i, at, reach) {
    let best = null;
    for (const [id, remote] of this.game.remotes) {
      if (!remote.pose || remote.dead) continue;
      const near = nearestPart(remote.model, at);
      if (near.distance < reach) [best, reach] = [{ to: id, part: near.part }, near.distance];
    }
    if (best) this.game.network.send({ t: 'seize', hand: i, ...best });
  }

  #second(i, to) {
    const { model } = this.game.remotes.get(to) ?? {};
    if (!model) return;
    const part = [PART.armL, PART.armR, PART.head].find((x) => !model.cuts.some((c) => c.part === x));
    this.game.network.send({ t: 'seize', hand: i, to, part });
  }

  ability() {
    if (this.game.role === 'monster' && !this.game.dead && performance.now() > this.readyAt) this.game.network.send({ t: 'ability' });
  }

  /** From the boss to everyone it drags in: out in a moment, then back with them. */
  #reach(dt) {
    this.#arms = this.#arms.filter((arm) => (arm.age += dt) < ARM_TIME);
    this.#arms.forEach((arm, i) => {
      const a = this.game.poseOf(arm.by), b = this.game.poseOf(arm.to);
      if (a && b) {
        const from = p.copy(a.parts[0].p).setY(a.parts[0].p.y - 1.2), way = s.copy(b.parts[0].p).setY(b.parts[0].p.y - 0.35).sub(from), length = way.length();
        m.compose(from, q.setFromUnitVectors(UP, way.divideScalar(length || 1)), s.set(1.1, length * Math.min(1, arm.age / 0.15), 1.1));
      } else m.makeScale(0, 0, 0);
      this.spikes.setMatrixAt(i, m);
    });
    for (let i = this.#arms.length; i < SPIKES; i++) this.spikes.setMatrixAt(i, m.makeScale(0, 0, 0));
    this.spikes.instanceMatrix.needsUpdate = true;
    this.spikes.visible = this.#arms.length > 0;
  }

  #effects(dt) {
    if (this.#arms.length) this.#reach(dt);
    if (this.#spikes.length) {
      let alive = false;
      this.#spikes.forEach((k, i) => {
        k.age += dt;
        const up = k.age < 0 ? 0 : k.age < 0.12 ? k.age / 0.12 : Math.max(0, Math.min(1, (SPIKE_LIFE - k.age) / 0.5));
        alive ||= k.age < SPIKE_LIFE;
        this.spikes.setMatrixAt(i, m.compose(k.at, q.copy(k.turn), s.set(k.size, Math.max(0.001, up * 1.7 * k.size), k.size)));
      });
      this.spikes.instanceMatrix.needsUpdate = true;
      this.spikes.visible = alive;
      if (!alive) this.#spikes = [];
    }
    if (this.#ring) {
      this.#ring += dt * 1.6;
      this.wave.visible = this.#ring < 1;
      this.wave.scale.setScalar(this.#ring * MONSTERS.grinner.radius);
      this.wave.material.opacity = 0.5 * (1 - this.#ring);
      if (this.#ring >= 1) this.#ring = 0;
    }
  }
}

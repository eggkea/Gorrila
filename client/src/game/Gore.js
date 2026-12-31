import { CanvasTexture, Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshBasicMaterial, MeshPhongMaterial, PlaneGeometry, Quaternion, SphereGeometry, Vector3 } from 'three';
import { PART, WEAPONS } from '../../../shared/weapons.js';
import { pivotOf } from '../player/PlayerModel.js';
import { NECK } from '../player/damageShader.js';
import { Hit } from './Collision.js';
import { GRAVITY } from './Physics.js';
import { Ragdoll } from './Ragdoll.js';

const DROPS = 180, SPLATS = 140;
const MAX_BODIES = 9; // corpses and loose parts together
const BODY_LIFE = 25; // seconds
const BLEED_TIME = 9;
const BLOOD = [0x7a0306, 0x5c0204, 0x930509], MEAT = 0x8a1f1c, SOOT = 0x15110e;
const FACE_Z = new Vector3(0, 0, 1), UNIT = new Vector3(1, 1, 1);

const hit = new Hit();
const m = new Matrix4();
const q = new Quaternion();
const twist = new Quaternion();
const p = new Vector3();
const u = new Vector3();
const scale = new Vector3();
const color = new Color();
const rand = (a, b) => a + Math.random() * (b - a);

/** Blood, wounds on models, corpses and severed parts. Purely visual: every client works out its own. */
export class Gore {
  drops = Array.from({ length: DROPS }, () => ({ at: new Vector3(), v: new Vector3(), size: 0, life: 0 }));
  splats = Array.from({ length: SPLATS }, () => ({ at: new Vector3(), turn: new Quaternion(), size: 0, goal: 0 }));
  bodies = []; // { doll, model, bleeds: [{ bone, at, out, left }] }
  wounded = new Map(); // living models that lost an arm -> bleeds
  #drop = 0;
  #splat = 0;
  #drip = 0;

  constructor(scene, world) {
    this.world = world.fork();
    this.dropMesh = new InstancedMesh(new SphereGeometry(1, 6, 4), new MeshPhongMaterial({ shininess: 90, specular: 0x553333 }), DROPS);
    this.splatMesh = new InstancedMesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: splatTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), SPLATS);
    this.splatMesh.renderOrder = 2;
    m.makeScale(0, 0, 0);
    for (const mesh of [this.dropMesh, this.splatMesh]) {
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      for (let i = 0; i < mesh.count; i++) {
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, color.set(0xffffff));
      }
      scene.add(mesh);
    }
  }

  /** Throw `count` drops from a point, mostly along `dir`. */
  spray(at, dir, count, speed, { size = 0.007, spread = 0.5, meat = 0 } = {}) {
    for (let i = 0; i < count; i++) {
      const chunk = i < meat, drop = this.drops[this.#drop];
      drop.at.copy(at);
      drop.v.copy(dir).multiplyScalar(speed * rand(0.25, 1.1));
      drop.v.x += rand(-1, 1) * speed * spread;
      drop.v.y += rand(-0.6, 1) * speed * spread;
      drop.v.z += rand(-1, 1) * speed * spread;
      drop.size = chunk ? rand(0.009, 0.02) : size * rand(0.5, 1.4);
      drop.life = 3;
      drop.chunk = chunk;
      this.dropMesh.setColorAt(this.#drop, color.set(chunk ? MEAT : BLOOD[i % 3]));
      this.#drop = (this.#drop + 1) % DROPS;
    }
    this.dropMesh.instanceColor.needsUpdate = true;
  }

  /** A flat mark on a surface; `goal` larger than `size` makes it spread like a pool. */
  mark(at, normal, size, { tint = BLOOD[Math.floor(Math.random() * 3)], goal = size } = {}) {
    const i = this.#splat, s = this.splats[i];
    this.#splat = (i + 1) % SPLATS;
    s.at.copy(at).addScaledVector(normal, 0.004 + i * 0.00004);
    s.turn.setFromUnitVectors(FACE_Z, normal).multiply(twist.setFromAxisAngle(FACE_Z, Math.random() * 6.3));
    s.size = size;
    s.goal = goal;
    this.splatMesh.setColorAt(i, color.set(tint));
    this.splatMesh.instanceColor.needsUpdate = true;
    this.splatMesh.setMatrixAt(i, m.compose(s.at, s.turn, scale.setScalar(size)));
    this.splatMesh.instanceMatrix.needsUpdate = true;
  }

  bulletHole(at, normal) {
    this.mark(at, normal, 0.05, { tint: SOOT });
  }

  /** Apply a server-confirmed hit to a posed model. */
  hit(model, msg) {
    const weapon = WEAPONS[msg.w], bone = boneAt(msg.part, msg.at), power = weapon.damage * msg.n;
    const at = p.fromArray(msg.at).sub(pivotOf(bone)).applyMatrix4(model.bones[bone].matrixWorld).clone();
    const dir = u.fromArray(msg.d).clone();
    const size = msg.blunt ? 0.05 : weapon.kind === 'melee' ? 0.034 : 0.017 + Math.min(0.02, weapon.damage * 0.00017);
    for (let i = 0; i < Math.min(5, msg.n); i++) model.wound(msg.at.map((x) => x + (i ? rand(-0.05, 0.05) : 0)), size, msg.blunt);
    model.visible = true;
    // Out of the wound toward the shooter, and out of the back with the bullet.
    this.spray(at, dir.clone().negate(), 6 + power / 12, 1.6);
    if (!msg.blunt) this.spray(at, dir, 6 + power / 8, 3.4, { spread: 0.3, meat: power > 60 ? 4 : 1 });
    if (this.world.sphereCast(at, 0, dir, 2.5, hit)) this.mark(hit.point, hit.normal, rand(0.15, 0.4));
  }

  /** Take a part off a living or dying model. Returns nothing; the piece lives here from now on. */
  sever(model, { part, at }, dir, velocity) {
    model.cut(part, at);
    model.visible = true;
    const kick = dir.clone().multiplyScalar(2.6);
    kick.y += 1.6;
    const piece = model.copy(part);
    const bleed = stump(part, at);
    this.#body(piece, { velocity, kick, kicked: part }, [{ ...bleed, out: bleed.out.clone().negate(), left: 4 }]);
    this.wounded.set(model, [...(this.wounded.get(model) ?? []), { ...bleed, left: BLEED_TIME }]);
    p.copy(bleed.at).sub(pivotOf(bleed.bone)).applyMatrix4(model.bones[bleed.bone].matrixWorld);
    this.spray(p, dir, 34, 2.8, { meat: 7, size: 0.009 });
  }

  /** The model's body goes limp where it is. The model itself is free to be healed and respawned. */
  die(model, { dir, part, velocity }) {
    const bleeds = this.wounded.get(model) ?? [];
    this.wounded.delete(model);
    const corpse = model.copy();
    this.#body(corpse, { velocity, kick: dir.clone().multiplyScalar(3.2), kicked: part }, bleeds, true);
  }

  #body(model, options, bleeds, pool = false) {
    this.bodies.push({ doll: new Ragdoll(this.world, model, options), model, bleeds, pool });
    if (this.bodies.length > MAX_BODIES) this.bodies.shift().model.dispose();
  }

  /** Forget a model that is leaving or healed. */
  forget(model) {
    this.wounded.delete(model);
  }

  update(dt) {
    if (!dt) return;
    this.#updateDrops(dt);
    this.#updatePools(dt);
    this.#drip += dt;
    const drip = this.#drip > 0.05;
    if (drip) this.#drip = 0;
    for (const [model, bleeds] of this.wounded) if (drip) this.#bleed(model, bleeds, 0.05);
    for (const body of this.bodies) {
      body.doll.update(dt);
      if (drip) this.#bleed(body.model, body.bleeds, 0.05);
      if (body.pool && body.doll.still > 0.3) {
        body.pool = false;
        const at = body.doll.center;
        if (this.world.sphereCast(p.copy(at).setY(at.y + 0.1), 0, u.set(0, -1, 0), 1, hit)) this.mark(hit.point, hit.normal, 0.2, { goal: 1.1, tint: BLOOD[1] });
      }
    }
    if (this.bodies[0]?.doll.age > BODY_LIFE) this.bodies.shift().model.dispose();
  }

  /** Blood pumps out of a stump, weaker as time passes. */
  #bleed(model, bleeds, dt) {
    for (const b of bleeds) {
      b.left -= dt;
      const beat = Math.sin(b.left * 9);
      if (b.left <= 0 || beat < 0.1) continue;
      const { matrixWorld } = model.bones[b.bone];
      p.copy(b.at).sub(pivotOf(b.bone)).applyMatrix4(matrixWorld);
      this.spray(p, u.copy(b.out).transformDirection(matrixWorld), 2, (0.4 + 1.9 * beat) * Math.min(1, b.left / 5 + 0.15), { spread: 0.12 });
    }
  }

  #updateDrops(dt) {
    let changed = false;
    this.drops.forEach((d, i) => {
      if (d.life <= 0) return;
      changed = true;
      d.life -= dt;
      d.v.y -= GRAVITY * dt;
      const speed = d.v.length();
      if (this.world.sphereCast(d.at, 0, d.v, speed * dt, hit)) {
        d.life = 0;
        this.mark(hit.point, hit.normal, d.size * (d.chunk ? 5 : rand(5, 11)));
      } else d.at.addScaledVector(d.v, dt);
      // Fast drops are streaks.
      if (d.life > 0) m.compose(d.at, q.setFromUnitVectors(FACE_Z, u.copy(d.v).divideScalar(speed || 1)), scale.set(d.size, d.size, d.size * (d.chunk ? 1.3 : 1 + speed * 0.5)));
      else m.makeScale(0, 0, 0);
      this.dropMesh.setMatrixAt(i, m);
    });
    if (changed) this.dropMesh.instanceMatrix.needsUpdate = true;
  }

  #updatePools(dt) {
    this.splats.forEach((s, i) => {
      if (s.size >= s.goal) return;
      s.size = Math.min(s.goal, s.size + dt * 0.14);
      this.splatMesh.setMatrixAt(i, m.compose(s.at, s.turn, scale.copy(UNIT).multiplyScalar(s.size)));
      this.splatMesh.instanceMatrix.needsUpdate = true;
    });
  }
}

/** The bone a rest-pose point on a part moves with. */
export function boneAt(part, [x]) {
  if (part === PART.head) return 'head';
  if (part === PART.torso) return 'torso';
  const s = part === PART.armL ? 'L' : 'R', along = Math.abs(x);
  return (along > 0.72 ? 'hand' : along > 0.408 ? 'fore' : 'upper') + s;
}

/** Where a cut bleeds from: rest-pose point and the direction out of the body. */
function stump(part, cut) {
  if (part === PART.head) return { bone: 'torso', at: new Vector3(0, NECK, 0.02), out: new Vector3(0, 1, 0) };
  const x = part === PART.armL ? -1 : 1;
  return { bone: boneAt(part, [cut]), at: new Vector3(x * cut, 0.22, Math.min(0.05, (cut - 0.12) * 0.18)), out: new Vector3(x, 0, 0) };
}

function splatTexture() {
  const size = 128, canvas = Object.assign(document.createElement('canvas'), { width: size, height: size }), g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  const blob = (x, y, r) => {
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fill();
  };
  blob(64, 64, 26);
  for (let i = 0; i < 26; i++) {
    const a = i * 2.4, far = 20 + ((i * 37) % 34), r = Math.max(1.5, 11 - far * 0.17 + ((i * 13) % 4));
    blob(64 + Math.cos(a) * far, 64 + Math.sin(a) * far, r);
  }
  return new CanvasTexture(canvas);
}

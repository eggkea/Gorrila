import { CanvasTexture, Color, DynamicDrawUsage, IcosahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, MeshPhongMaterial, PlaneGeometry, Quaternion, SphereGeometry, Vector3 } from 'three';
import { straightCut } from '../../../shared/cuts.js';
import { PART, WEAPONS } from '../../../shared/weapons.js';
import { Hit } from './Collision.js';
import { GRAVITY } from './Physics.js';
import { Ragdoll } from './Ragdoll.js';

const DROPS = 220, SPLATS = 190, CHUNKS = 130;
const MAX_BODIES = 14; // corpses and loose parts together
const BODY_LIFE = 25; // seconds
const BLEED_TIME = 9;
const BLOOD = [0x5e0205, 0x430103, 0x740307], MEAT = [0x6d1311, 0x7d1c18, 0x8f3a2c], FAT = 0xc99a5c, BONE = 0xd8c7a0, GUT = 0xb8685a, SOOT = 0x15110e;
const CHUNK_LIFE = 40;
// Where a body that is blown apart comes apart, from the outside in: [part, a point of the cut, a point of what it takes
// off, and for pieces that are open at both ends how much flesh fills them].
const SEAMS = [-1, 1].flatMap((x) => [[0.44, 0.06], [0.17, 0.13, new Vector3(0.12, 0.04, 0.04)]].map(([far, more, flesh]) => [x < 0 ? PART.armL : PART.armR, [x * far, 0.22, 0.04], [x * (far + more), 0.22, 0.045], flesh]))
  .concat([[PART.head, [0, 0.262, 0], [0, 0.4, 0]], [PART.torso, [0, 0.1, 0], [0, 0.18, 0], new Vector3(0.105, 0.07, 0.085)]]);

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
  chunks = Array.from({ length: CHUNKS }, () => ({ at: new Vector3(), v: new Vector3(), turn: new Quaternion(), spin: new Vector3(), size: new Vector3(), life: 0, lying: true }));
  #chunk = 0;

  constructor(scene, world, flames) {
    this.flames = flames;
    this.world = world.fork();
    this.dropMesh = new InstancedMesh(new SphereGeometry(1, 6, 4), new MeshPhongMaterial({ shininess: 90, specular: 0x553333 }), DROPS);
    this.splatMesh = new InstancedMesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ map: splatTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), SPLATS);
    this.splatMesh.renderOrder = 2;
    const lump = new IcosahedronGeometry(1, 1), at = lump.getAttribute('position');
    for (let i = 0; i < at.count; i++) {
      const k = 0.8 + 0.3 * Math.sin(at.getX(i) * 5 + 2 * at.getY(i)) * Math.cos(at.getZ(i) * 6);
      at.setXYZ(i, at.getX(i) * k, at.getY(i) * k, at.getZ(i) * k);
    }
    lump.computeVertexNormals();
    this.lump = lump;
    this.flesh = new MeshPhongMaterial({ color: MEAT[0], shininess: 70, specular: 0x775555, flatShading: true });
    this.chunkMesh = new InstancedMesh(lump, new MeshPhongMaterial({ shininess: 70, specular: 0x775555, flatShading: true }), CHUNKS);
    m.makeScale(0, 0, 0);
    for (const mesh of [this.dropMesh, this.splatMesh, this.chunkMesh]) {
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
    this.scatter(at, dir, meat, speed * 0.8);
    for (let i = 0; i < count; i++) {
      const drop = this.drops[this.#drop];
      drop.at.copy(at);
      drop.v.copy(dir).multiplyScalar(speed * rand(0.25, 1.1));
      drop.v.x += rand(-1, 1) * speed * spread;
      drop.v.y += rand(-0.6, 1) * speed * spread;
      drop.v.z += rand(-1, 1) * speed * spread;
      drop.size = size * rand(0.5, 1.4);
      drop.life = 3;
      this.dropMesh.setColorAt(this.#drop, color.set(BLOOD[i % 3]));
      this.#drop = (this.#drop + 1) % DROPS;
    }
    this.dropMesh.instanceColor.needsUpdate = true;
  }

  /** Pieces of a body that fall, tumble and stay. */
  scatter(at, dir, count, speed, { size = 0.013, tints = [...MEAT, FAT, MEAT[0]], long = 1 } = {}) {
    for (let i = 0; i < count; i++) {
      const c = this.chunks[this.#chunk], s = size * rand(0.6, 1.6);
      c.at.copy(at).add(u.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).multiplyScalar(size));
      c.v.copy(dir).multiplyScalar(speed * rand(0.2, 1)).add(u.set(rand(-1, 1), rand(-0.2, 1.2), rand(-1, 1)).multiplyScalar(speed * 0.45));
      c.turn.random();
      c.spin.set(rand(-9, 9), rand(-9, 9), rand(-9, 9));
      c.size.set(s * rand(0.7, 1.2), s * rand(0.5, 0.9), s * long * rand(0.8, 1.4));
      Object.assign(c, { life: CHUNK_LIFE, lying: false });
      this.chunkMesh.setColorAt(this.#chunk, color.set(tints[i % tints.length]));
      this.#chunk = (this.#chunk + 1) % CHUNKS;
    }
    if (count) this.chunkMesh.instanceColor.needsUpdate = true;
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
    const weapon = WEAPONS[msg.w] ?? { damage: 45, kind: 'melee' }, power = weapon.damage * msg.n, big = model.asset.monster ? 1.9 : 1;
    const rest = new Vector3(...msg.at), dir = new Vector3(...msg.d), at = model.toWorld(msg.part, rest);

    if (msg.wound !== null || model.asset.monster) {
      if (!msg.cut) this.#open(model, msg, rest, dir, weapon, big);
    }
    // Out of the wound toward the attacker, and out of the back with the bullet.
    this.spray(at, u.copy(dir).negate().clone(), 7 + power / 10, 1.6);
    if (!msg.blunt) this.spray(at, dir, 8 + power / 7, 3.4, { spread: 0.3, meat: power > 60 ? 5 : power > 24 ? 2 : 1 });
    for (let i = 0; i < 3; i++) if (this.world.sphereCast(at, 0, u.set(rand(-0.35, 0.35), rand(-0.35, 0.35), rand(-0.35, 0.35)).add(dir), 2.8, hit)) this.mark(hit.point, hit.normal, rand(0.1, 0.4));
  }

  #open(model, msg, rest, dir, weapon, big) {
    if (msg.blunt) return model.wound(rest, 0.055 * big, { blunt: true, id: msg.wound });
    if (msg.plane) {
      // A gash that follows the blade: along its plane, across the skin.
      const out = new Vector3(rest.x, rest.y, rest.z).sub(msg.part >= PART.armL ? u.set(rest.x, 0.22, 0.045) : u.set(0, rest.y, 0)).normalize();
      const axis = new Vector3(...msg.plane).cross(out);
      if (axis.lengthSq() > 0.05) return model.wound(rest, 0.017 * big, { axis: axis.normalize(), stretch: msg.part >= PART.armL ? 3 : 4.6, id: msg.wound });
    }
    // Bullets bore a channel the way they flew.
    const axis = model.toRest(msg.part, rest, dir.clone()), size = weapon.kind === 'melee' ? 0.026 : 0.012 + Math.min(0.02, weapon.damage * 0.00018);
    for (let i = 0; i < Math.min(5, msg.n); i++) {
      const at = rest.clone().add(i ? u.set(rand(-0.06, 0.06), rand(-0.06, 0.06), 0) : u.set(0, 0, 0));
      model.wound(i ? model.asset.nearestSkin(at) : at, size * big, { axis, stretch: 2.4, id: i ? null : msg.wound });
    }
  }

  /** Take a piece off a living or dying model. The piece lives here from now on. */
  sever(model, cut, dir, velocity, wound = null) {
    const piece = model.copy(cut);
    model.cut(cut, { id: wound });
    const kick = dir.clone().multiplyScalar(cut.part === PART.torso ? 1.2 : 2.6);
    kick.y += 1.6;
    const stump = stumpOf(cut), center = model.toWorld(cut.part, stump.at);
    this.#body(piece, { velocity, kick, kicked: cut.part }, [{ ...stump, out: stump.out.clone().negate(), left: 4 }]);
    if (cut.part !== PART.torso) this.wounded.set(model, [...(this.wounded.get(model) ?? []), { ...stump, id: wound, left: BLEED_TIME }]);
    this.spray(center, dir, 40, 2.8, { meat: cut.rough ? 9 : 4, size: 0.009 });
    if (cut.rough) this.scatter(center, dir, 4, 2.2, { size: 0.01, tints: [BONE], long: 1.8 });
    if (cut.part !== PART.torso) return;
    this.scatter(center, dir, 14, 1.1, { size: 0.021, tints: [GUT, 0xa95a50, 0xc47a63], long: 2.6 });
    this.scatter(center, dir, 3, 1.3, { size: 0.03, tints: [0x4a0c0e, 0x3d0a0b, 0x9b4a48] });
  }

  /** The model's body goes limp where it is. The model itself is free to be healed and respawned. */
  die(model, { dir, part, velocity }) {
    const bleeds = this.wounded.get(model) ?? [];
    this.wounded.delete(model);
    const corpse = model.copy();
    this.#body(corpse, { velocity, kick: dir.clone().multiplyScalar(3.2), kicked: part }, bleeds, true);
  }

  /**
   * Nothing left in one piece: head, arms and both halves of the body fly in all directions, and so does what was inside.
   * With `arms` only those fly, and the rest drops.
   */
  burst(model, { dir, velocity, fire = false, arms = false }) {
    const bleeds = this.wounded.get(model) ?? [];
    this.wounded.delete(model);
    const rump = model.copy(), chest = model.toWorld(PART.torso, new Vector3(0, 0.12, 0)), way = new Vector3();
    const fling = (piece, from, bleeds) => {
      way.subVectors(from, chest).normalize().addScaledVector(dir, 0.6).add(u.randomDirection().multiplyScalar(0.7));
      way.y = Math.abs(way.y) + 0.35;
      way.setLength(rand(4, 9));
      this.#body(piece, { velocity: way.clone().add(velocity), kick: u.randomDirection().multiplyScalar(4).clone() }, bleeds, true);
      if (fire) this.bodies.at(-1).burning = rand(3, 5);
    };
    for (const [part, at, beyond, flesh] of SEAMS) {
      if ((arms && part < PART.armL) || rump.hidden(u.fromArray(beyond))) continue; // lost before
      const cut = straightCut(part, at), stump = stumpOf(cut), piece = rump.copy(cut);
      rump.cut(cut);
      if (flesh) piece.fill(part, new Vector3(...beyond), flesh, this.lump, this.flesh);
      fling(piece, model.toWorld(part, new Vector3(...beyond)), [{ ...stump, out: stump.out.clone().negate(), left: 3 }]);
      if (!arms) continue;
      this.spray(model.toWorld(part, new Vector3(...at)), way, 22, 4, { size: 0.01, meat: 6 });
      if (Math.abs(at[0]) < 0.3) bleeds.push({ ...stump, left: BLEED_TIME }); // the shoulder
    }
    if (arms) return this.#body(rump, { velocity, kick: new Vector3(0, 1.5, 0), kicked: PART.torso }, bleeds, true);
    fling(rump, chest, []);
    for (let i = 0; i < 8; i++) {
      way.randomDirection().setY(Math.abs(way.y)).addScaledVector(dir, 0.4);
      this.spray(chest, way, 14, 5.5, { size: 0.011, meat: 5 });
      this.scatter(chest, way, 2, 5, { size: 0.021, tints: [GUT, 0xa95a50, 0xc47a63], long: 2.6 });
      this.scatter(chest, way, 1, 5, { size: 0.012, tints: [BONE], long: 2.4 });
      this.scatter(chest, way, 1, 4, { size: 0.03, tints: [0x4a0c0e, 0x3d0a0b, 0x9b4a48] });
    }
    for (let i = 0; i < 16; i++) if (this.world.sphereCast(chest, 0, way.randomDirection(), 4, hit)) this.mark(hit.point, hit.normal, rand(0.25, 0.8));
  }

  /** The same person in another body. */
  replace(model, fresh) {
    fresh.inherit(model);

    if (this.wounded.has(model)) this.wounded.set(fresh, this.wounded.get(model));
    this.wounded.delete(model);
  }

  /** A bandaged stump stops spurting. */
  patch(model, id) {
    model.patch(id);
    const bleeds = this.wounded.get(model);
    if (bleeds) this.wounded.set(model, bleeds.filter((b) => b.id !== id));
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
    this.#updateChunks(dt);
    this.#updatePools(dt);
    this.#drip += dt;
    const drip = this.#drip > 0.05;
    if (drip) this.#drip = 0;
    for (const [model, bleeds] of this.wounded) if (drip) this.#bleed(model, bleeds, 0.05);
    for (const body of this.bodies) {
      body.doll.update(dt);
      if (drip && body.burning > 0) {
        body.burning -= 0.05;
        this.flames.lick(p.copy(body.doll.center).add(u.randomDirection().multiplyScalar(0.07)), 0.12, { life: 0.6 });
      }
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
      model.toWorld(b.part, b.at, p);
      this.spray(p, u.copy(b.out).transformDirection(model.bones[model.boneAt(b.part, b.at)].matrixWorld).clone(), 2, (0.4 + 1.9 * beat) * Math.min(1, b.left / 5 + 0.15), { spread: 0.12 });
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
        this.mark(hit.point, hit.normal, d.size * rand(5, 12));
      } else d.at.addScaledVector(d.v, dt);
      // Fast drops are streaks.
      if (d.life > 0) m.compose(d.at, q.setFromUnitVectors(FACE_Z, u.copy(d.v).divideScalar(speed || 1)), scale.set(d.size, d.size, d.size * (1 + speed * 0.5)));
      else m.makeScale(0, 0, 0);
      this.dropMesh.setMatrixAt(i, m);
    });
    if (changed) this.dropMesh.instanceMatrix.needsUpdate = true;
  }

  #updateChunks(dt) {
    let changed = false;
    this.chunks.forEach((c, i) => {
      if (c.life <= 0) return;
      c.life -= dt;
      if (c.lying && c.life > 0) return;
      changed = true;
      if (!c.lying) {
        c.v.y -= GRAVITY * dt;
        const travel = c.v.length() * dt;
        if (travel > 0 && this.world.sphereCast(c.at, 0, c.v, travel, hit)) {
          c.at.copy(hit.point).addScaledVector(hit.normal, c.size.y * 0.5);
          if (c.v.length() > 1) this.mark(hit.point, hit.normal, c.size.x * rand(3, 6));
          c.lying = c.v.length() < 1.2 && hit.normal.y > 0.4;
          c.v.addScaledVector(hit.normal, -1.3 * c.v.dot(hit.normal)).multiplyScalar(0.35);
        } else c.at.addScaledVector(c.v, dt);
        c.turn.multiply(q.set(c.spin.x * dt * 0.5, c.spin.y * dt * 0.5, c.spin.z * dt * 0.5, 1)).normalize();
      }
      if (c.life > 0) m.compose(c.at, c.turn, c.size);
      else m.makeScale(0, 0, 0);
      this.chunkMesh.setMatrixAt(i, m);
    });
    if (changed) this.chunkMesh.instanceMatrix.needsUpdate = true;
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

/** Where a cut bleeds from: the middle of its face, and the direction out of the body. */
function stumpOf({ part, plane }) {
  const n = new Vector3(...plane), x = part === PART.armL ? -1 : 1;
  const from = part === PART.head ? new Vector3(0, 0.3, 0.02) : part === PART.torso ? new Vector3(0, 0.1, 0) : new Vector3(x * 0.4, 0.22, 0.04);
  // Along the limb to the plane, so a slanted cut still bleeds from inside the arm.
  const way = part >= PART.armL ? new Vector3(x, 0, 0) : new Vector3(0, 1, 0), slope = n.dot(way);
  if (Math.abs(slope) > 0.15) from.addScaledVector(way, Math.max(-0.25, Math.min(0.25, (plane[3] - n.dot(from)) / slope)));
  return { part, at: from, out: n };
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

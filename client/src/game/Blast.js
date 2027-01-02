import { AdditiveBlending, Color, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { BLAST } from '../../../shared/weapons.js';
import { Hit } from './Collision.js';
import { FLY_STEP, flyStep } from './flight.js';

const FIRES = 5, PUFFS = 18, FIRE_LIFE = 0.16, SMOKE_LIFE = 2.4;
const GLOW = [new Color(0xffd98a), new Color(0xff7a1e), new Color(0x4d4742)]; // of a puff as it cools
const SOOT = 0x0d0b09, DIRT = [0x3d3426, 0x2b2620, 0x4a4030];
const DOWN = new Vector3(0, -1, 0), UPWARD = new Vector3(0, 1, 0);

const hit = new Hit();
const m = new Matrix4();
const q = new Quaternion();
const color = new Color();
const s = new Vector3();

/** Rounds from the launcher on their way, and explosions. Only for the eye and ear: the server decides whom they hit. */
export class Blast {
  #shells = [];
  #next = 0;

  constructor(scene, world, { gore, sound }) {
    Object.assign(this, { scene, gore, sound, world: world.fork() });
    const ball = new IcosahedronGeometry(1, 2);
    this.shell = new Mesh(new IcosahedronGeometry(0.06, 1), new MeshBasicMaterial({ color: 0xffb050 }));
    this.smoke = new InstancedMesh(new IcosahedronGeometry(1, 1), new MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false }), FIRES * PUFFS);
    this.smoke.frustumCulled = this.smoke.visible = false;
    for (let i = 0; i < FIRES * PUFFS; i++) {
      this.smoke.setMatrixAt(i, m.makeScale(0, 0, 0));
      this.smoke.setColorAt(i, GLOW[2]);
    }
    scene.add(this.smoke);
    this.fires = Array.from({ length: FIRES }, () => {
      const mesh = new Mesh(ball, new MeshBasicMaterial({ color: 0xffa53a, transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false }));
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, age: Infinity, big: 1, puffs: Array.from({ length: PUFFS }, () => ({ at: new Vector3(), v: new Vector3(), size: 1 })) };
    });
  }

  launch(from, d, speed) {
    const mesh = this.shell.clone();
    mesh.position.fromArray(from);
    mesh.visible = false; // it starts right at the eye on desktop
    this.scene.add(mesh);
    this.#shells.push({ mesh, v: new Vector3(...d).setLength(speed), owed: 0, age: 0 });
  }

  /** @param big 1 is a grenade */
  boom(at, big = 1) {
    const center = new Vector3(...at), near = this.#shells.filter((x) => x.mesh.position.distanceTo(center) < 6);
    if (near.length) this.#remove(near[0]);
    const fire = this.fires[this.#next];
    this.#next = (this.#next + 1) % FIRES;
    Object.assign(fire, { age: 0, big });
    fire.mesh.position.copy(center);
    for (const p of fire.puffs) {
      p.v.randomDirection().multiplyScalar((2 + Math.random() * 8) * big);
      p.v.y = Math.abs(p.v.y);
      p.at.copy(center);
      p.size = (0.3 + Math.random() * 0.6) * big;
    }
    this.sound.boom(center);
    if (big === 1) this.gore.scatter(center, UPWARD, 10, 7, { size: 0.03, tints: DIRT });
    if (this.world.sphereCast(center.setY(center.y + 0.1), 0, DOWN, 1.5, hit)) this.gore.mark(hit.point, hit.normal, BLAST.radius * 0.7 * big, { tint: SOOT });
  }

  #remove(shell) {
    this.#shells.splice(this.#shells.indexOf(shell), 1);
    this.scene.remove(shell.mesh);
  }

  update(dt) {
    for (const shell of [...this.#shells]) {
      shell.age += dt;
      let landed = shell.age > 5;
      for (shell.owed += dt; shell.owed >= FLY_STEP && !landed; shell.owed -= FLY_STEP) landed = flyStep(this.world, shell.mesh.position, shell.v, true);
      shell.mesh.visible = shell.age > 0.04;
      if (landed) this.#remove(shell); // the server's explosion follows
    }
    let smoking = false;
    this.fires.forEach((fire, i) => {
      if (fire.age > SMOKE_LIFE) return;
      fire.age += dt;
      const t = fire.age / FIRE_LIFE, life = Math.max(0, 1 - fire.age / SMOKE_LIFE);
      fire.mesh.visible = t < 1;
      fire.mesh.scale.setScalar(BLAST.radius * 0.4 * fire.big * Math.sqrt(Math.min(1, t)) + 0.01);
      fire.mesh.material.opacity = Math.max(0, 1 - t);
      smoking = true;
      const cool = fire.age * 5;
      color.lerpColors(GLOW[0], GLOW[1], Math.min(1, cool)).lerp(GLOW[2], Math.min(1, Math.max(0, cool - 1) / 1.6));
      fire.puffs.forEach((p, k) => {
        p.v.multiplyScalar(Math.exp(-3 * dt));
        this.smoke.setColorAt(i * PUFFS + k, color);
        p.at.addScaledVector(p.v, dt).y += dt * 0.7;
        this.smoke.setMatrixAt(i * PUFFS + k, m.compose(p.at, q.identity(), s.setScalar(p.size * (0.4 + Math.min(1, fire.age * 3)) * Math.min(1, life * 2))));
      });
    });
    this.smoke.visible = smoking;
    if (smoking) this.smoke.instanceMatrix.needsUpdate = this.smoke.instanceColor.needsUpdate = true;
  }
}

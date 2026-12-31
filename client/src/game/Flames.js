import { AdditiveBlending, Color, InstancedMesh, Matrix4, MeshBasicMaterial, OctahedronGeometry, Quaternion, Vector3 } from 'three';

const COUNT = 260;
const HEAT = [new Color(0xffe6a0), new Color(0xff8a1c), new Color(0xc42a06), new Color(0x000000)]; // black adds nothing

const m = new Matrix4();
const q = new Quaternion();
const s = new Vector3();
const color = new Color();
const UP = new Vector3(0, 1, 0);

/** Tongues of fire: on swords, and on whatever they touched. */
export class Flames {
  #next = 0;
  #burning = false;
  tongues = Array.from({ length: COUNT }, () => ({ at: new Vector3(), v: new Vector3(), size: 0, age: 1, life: 1, spin: 0 }));

  constructor(scene) {
    this.mesh = new InstancedMesh(new OctahedronGeometry(1), new MeshBasicMaterial({ transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false }), COUNT);
    this.mesh.frustumCulled = this.mesh.visible = false;
    for (let i = 0; i < COUNT; i++) {
      this.mesh.setMatrixAt(i, m.makeScale(0, 0, 0));
      this.mesh.setColorAt(i, HEAT[3]);
    }
    scene.add(this.mesh);
  }

  /** One tongue from a point, moving away at up to `speed`. */
  lick(at, size, { speed = 0.25, life = 0.45 } = {}) {
    const t = this.tongues[this.#next];
    this.#next = (this.#next + 1) % COUNT;
    t.at.copy(at);
    t.v.randomDirection().multiplyScalar(speed * Math.random());
    Object.assign(t, { size: size * (0.6 + Math.random() * 0.8), life: life * (0.7 + Math.random() * 0.6), age: 0, spin: Math.random() * 6 });
    this.#burning = true;
  }

  burst(at) {
    for (let i = 0; i < 70; i++) this.lick(at, 0.2, { speed: 7, life: 0.8 });
  }

  update(dt) {
    if (!this.#burning) return;
    this.#burning = false;
    this.tongues.forEach((t, i) => {
      if (t.age >= t.life) return;
      t.age += dt;
      const k = Math.min(1, t.age / t.life), size = k < 1 ? t.size * Math.sin(Math.PI * Math.min(1, 0.25 + k * 0.75)) : 0;
      this.#burning ||= k < 1;
      t.v.multiplyScalar(Math.exp(-4 * dt)).y += dt * 5;
      t.at.addScaledVector(t.v, dt);
      const step = k * 2.999, from = Math.floor(step);
      this.mesh.setColorAt(i, color.lerpColors(HEAT[from], HEAT[from + 1], step - from));
      this.mesh.setMatrixAt(i, m.compose(t.at, q.setFromAxisAngle(UP, t.spin + t.age * 5), s.set(size * 0.5, size * 1.25, size * 0.5)));
    });
    this.mesh.visible = this.#burning;
    this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor.needsUpdate = true;
  }
}

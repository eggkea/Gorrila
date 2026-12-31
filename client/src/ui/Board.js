import { CanvasTexture, CircleGeometry, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Raycaster, SRGBColorSpace, Vector3 } from 'three';
import { headingOf } from '../player/Player.js';

const AHEAD = 1.15; // meters

/** A canvas standing in the world that hands, or the desktop view, point at and press. */
export class Board {
  hover = -1;
  #pressed = [true, true];
  #at = new Vector3();
  #raycaster = new Raycaster();

  constructor(scene, w, h, width) {
    Object.assign(this, { w, h });
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    this.g = canvas.getContext('2d');
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    const ui = { depthTest: false, fog: false, transparent: true };
    this.panel = new Mesh(new PlaneGeometry(width, (width * h) / w), new MeshBasicMaterial({ map: this.texture, ...ui }));
    this.dot = new Mesh(new CircleGeometry(0.009, 12), new MeshBasicMaterial({ color: 0xffc53d, ...ui }));
    this.panel.renderOrder = 10;
    this.dot.renderOrder = 11;
    this.group = new Group();
    this.group.add(this.panel, this.dot);
    this.group.visible = false;
    scene.add(this.group);
  }

  get visible() {
    return this.group.visible;
  }

  set visible(on) {
    this.group.visible = on;
  }

  /** Go along with a head that moves. */
  follow(p) {
    this.group.position.add(p).sub(this.#at);
    this.#at.copy(p);
  }

  /** Stand in front of a head pose. */
  open({ p, q }) {
    const yaw = headingOf(q);
    this.#at.copy(p);
    this.group.position.set(p.x - Math.sin(yaw) * AHEAD, p.y, p.z - Math.cos(yaw) * AHEAD);
    this.group.rotation.y = yaw;
    this.#pressed.fill(true);
    this.visible = true;
  }

  /**
   * @param pointers [{ p, q, trigger }] in world space
   * @param areas [{ x, y, w, h }] in pixels
   * @returns the area pressed just now, or -1. `hover` is the one pointed at.
   */
  point(pointers, areas) {
    this.group.updateMatrixWorld();
    this.dot.visible = false;
    let hover = -1, press = -1;
    pointers.forEach((pointer, i) => {
      if (!pointer) return;
      const { ray } = this.#raycaster;
      ray.origin.copy(pointer.p);
      ray.direction.set(0, 0, -1).applyQuaternion(pointer.q);
      const [hit] = this.#raycaster.intersectObject(this.panel);
      let at = -1;
      if (hit) {
        const x = hit.uv.x * this.w, y = (1 - hit.uv.y) * this.h;
        at = areas.findIndex((b) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h);
        this.dot.visible = true;
        this.group.worldToLocal(this.dot.position.copy(hit.point));
      }
      if (at >= 0) hover = at;
      if (at >= 0 && pointer.trigger && !this.#pressed[i]) press = at;
      this.#pressed[i] = pointer.trigger;
    });
    this.hover = hover;
    return press;
  }
}

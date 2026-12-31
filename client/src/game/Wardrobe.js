import { CanvasTexture, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, Quaternion, SphereGeometry, SRGBColorSpace, Vector3 } from 'three';
import { ACCESSORIES, ACID, bodyOf } from '../../../shared/protocol.js';
import { FIGURE, MIRROR, STANDS, WARDROBE } from '../../../shared/wardrobe.js';
import { weaponIndex } from '../../../shared/weapons.js';
import { newPose } from '../player/Player.js';
import { PlayerModel, accessories } from '../player/PlayerModel.js';
import { settings } from '../settings.js';
import { LAMPS, groundHeight } from './World.js';

const TOUCH = 0.3, LEAVE = 0.42; // meters from a palm to an accessory; a hand resting on the edge of the stand is enough
const FLOAT = 0.08; // above the stand
const REACH = 3.6; // for the desktop's crosshair
const HALF_TURN = new Quaternion(0, 1, 0, 0);

const UPWARD = new Vector3(0, 1, 0);
const at = new Vector3();

/** Accessories to take from their stands, a figure of the acid capuchin to become, and a mirror to look at it all in. */
export class Wardrobe {
  #near = [...STANDS, FIGURE].map(() => [false, false]);
  #pose = newPose();

  /** @param onTake called with the hand that took or put back something (-1 on desktop) and where */
  constructor(scene, onTake, { geometries, map }) {
    this.scene = scene;
    this.onTake = onTake;
    this.items = STANDS.map(({ x, z, top }, i) => {
      const { geometry, material, middle, bottom } = accessories[ACCESSORIES[i]], item = new Mesh(geometry, material);
      item.position.set(x - middle.x, top + FLOAT - bottom, z - middle.z);
      const center = new Vector3(x, top + FLOAT + middle.y - bottom, z);
      scene.add(item);
      return { shown: [item], center, bit: 1 << i, reach: 1 };
    });
    this.items.push(this.#figure(geometries[weaponIndex('AcidBlaster')], new MeshLambertMaterial({ map })));

    const lamp = new SphereGeometry(0.13, 8, 6), glow = new MeshBasicMaterial({ color: 0xffd99a, fog: false });
    for (const place of LAMPS) scene.add(Object.assign(new Mesh(lamp, glow), { name: 'lamp' }).translateX(place.x).translateY(place.y + 0.2).translateZ(place.z));
    const { hole } = WARDROBE, high = groundHeight(0, hole.from) + 3.12;
    scene.add(this.#sign('WARDROBE', 2.6, 0.5, [0, high, hole.from - 0.38]));
    STANDS.forEach(({ x, z, top }, i) => scene.add(this.#sign(['SUNGLASSES', 'TOP HAT'][i], 0.42, 0.081, [x, top - 0.1, z - 0.15])));
    scene.add(this.#sign('ACID CAPUCHIN', 0.9, 0.13, [FIGURE.x, FIGURE.top - 0.12, FIGURE.z - FIGURE.r - 0.01]));

    // The mirror is a window onto a copy of the player behind the wall. Drawn first: its backdrop, the copy, and then the
    // depth of the glass alone, which keeps the wall behind it from covering the copy.
    const glass = new PlaneGeometry(MIRROR.w, MIRROR.h), pane = (material, order) => {
      const mesh = new Mesh(glass, material);
      mesh.position.set(0, MIRROR.y, MIRROR.z);
      mesh.rotation.y = Math.PI;
      mesh.renderOrder = order;
      mesh.visible = false;
      scene.add(mesh);
      return mesh;
    };
    this.panes = [pane(new MeshBasicMaterial({ color: 0x2a3133, fog: false, depthWrite: false }), -3), pane(new MeshBasicMaterial({ colorWrite: false }), -1)];
    this.show();
  }

  /** It stands on its block with the blaster in its hand. */
  #figure(geometry, material) {
    const model = new PlayerModel(this.scene, 0, { kind: 'acid' }), pose = newPose(), [head, left, right] = pose.parts, blaster = new Mesh(geometry, material);
    head.q.setFromAxisAngle(UPWARD, 0.45); // looks at whoever comes in
    head.p.set(FIGURE.x, FIGURE.top + 0.5, FIGURE.z);
    right.p.set(0.22, -0.24, -0.34).applyQuaternion(head.q).add(head.p);
    left.p.set(-0.33, -0.42, -0.12).applyQuaternion(head.q).add(head.p);
    right.q.copy(head.q);
    left.q.copy(head.q);
    model.setPose(pose);
    blaster.position.copy(right.p);
    blaster.quaternion.copy(head.q);
    this.scene.add(blaster);
    return { shown: [...model.meshes, blaster], center: head.p.clone().setY(head.p.y - 0.2), bit: ACID, reach: 1.7 };
  }

  #sign(text, w, h, position) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 512, height: Math.round((512 * h) / w) }), g = canvas.getContext('2d');
    g.fillStyle = '#3b2c1e';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#e3cf9d';
    g.font = `800 ${Math.round(canvas.height * 0.72)}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 256, canvas.height * 0.54, 480);
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map }));
    mesh.position.fromArray(position);
    mesh.rotation.y = Math.PI;
    return mesh;
  }

  /** What is worn is not on its stand. */
  show() {
    const { wear, color } = settings.get(), kind = bodyOf({ role: null, color, wear });
    for (const { shown, bit } of this.items) for (const mesh of shown) mesh.visible = !(wear & bit);
    if (this.twin?.kind !== kind) {
      this.twin?.dispose();
      this.twin = new PlayerModel(this.scene, color, { kind });
      for (const mesh of this.twin.everything) mesh.renderOrder = -2;
    }
    this.twin.setWear(wear);
  }

  #take(i, hand) {
    settings.set({ wear: settings.get().wear ^ this.items[i].bit });
    this.onTake(hand, this.items[i].center);
  }

  /** Desktop: take or put back what is under the crosshair. */
  click(origin, direction) {
    const i = this.items.findIndex(({ center, reach }) => {
      const along = at.subVectors(center, origin).dot(direction);
      return along > 0 && along < REACH && at.addScaledVector(direction, -along).length() < 0.22 * reach;
    });
    if (i >= 0) this.#take(i, -1);
    return i >= 0;
  }

  /** @param model the player's own model @param touching whether hands take things (not on desktop) */
  update(pose, model, touching) {
    const [head, ...hands] = pose.parts, inside = head.p.y < -1 && head.p.z > WARDROBE.hole.from;
    for (const pane of this.panes) pane.visible = inside;
    this.twin.visible = false;
    if (!inside) return;
    if (touching) this.items.forEach(({ center, reach }, i) => hands.forEach((hand, side) => {
      const d = hand.p.distanceTo(center), near = this.#near[i];
      if (d < TOUCH * reach && !near[side]) this.#take(i, side);
      near[side] = d < (near[side] ? LEAVE : TOUCH) * reach;
    }));
    if (model.asset.monster || !model.meshes[0].visible) return; // the dead have no reflection
    // Mirrored in z. A reflection turned inside out in x is a rotation again, and bodies are the same on both sides.
    [head, hands[1], hands[0]].forEach(({ p, q }, i) => {
      const to = this.#pose.parts[i];
      to.p.set(p.x, p.y, 2 * MIRROR.z - p.z);
      to.q.set(-q.x, -q.y, q.z, q.w).multiply(HALF_TURN);
    });
    if (this.twin.color !== model.color) this.twin.setColor(model.color);
    this.twin.setPose(this.#pose);
  }
}

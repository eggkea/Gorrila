import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, SphereGeometry, SRGBColorSpace, Vector3 } from 'three';
import { ACCESSORIES, CROWN, HATS, bodyOf } from '../../../shared/protocol.js';
import { MIRROR, STANDS, WARDROBE } from '../../../shared/wardrobe.js';
import { crownFor } from '../player/crown.js';
import { newPose } from '../player/Player.js';
import { PlayerModel, accessories } from '../player/PlayerModel.js';
import { settings } from '../settings.js';
import { LAMPS, groundHeight } from './World.js';

const TOUCH = 0.3, LEAVE = 0.42; // meters from a palm to an accessory; a hand resting on the edge of the stand is enough
const FLOAT = 0.08; // above the stand
const REACH = 3.6; // for the desktop's crosshair
const HALF_TURN = new Quaternion(0, 1, 0, 0);

const at = new Vector3();

/** Accessories to take from their stands, and a mirror to look at them in. */
export class Wardrobe {
  #near = STANDS.map(() => [false, false]);
  #pose = newPose();

  /** @param onTake called with the hand that took or put back something (-1 on desktop) and where */
  constructor(scene, onTake) {
    this.scene = scene;
    this.onTake = onTake;
    this.items = STANDS.map(({ x, z, top, turn }, i) => {
      const { geometry, material, middle, bottom } = accessories[ACCESSORIES[i]], item = new Mesh(geometry, material);
      item.rotation.y = turn;
      item.position.set(-middle.x, 0, -middle.z).applyEuler(item.rotation).add(at.set(x, top + FLOAT - bottom, z));
      const center = new Vector3(x, top + FLOAT + middle.y - bottom, z);
      scene.add(item);
      return { item, center };
    });

    const lamp = new SphereGeometry(0.13, 8, 6), glow = new MeshBasicMaterial({ color: 0xffd99a, fog: false });
    for (const place of LAMPS) scene.add(Object.assign(new Mesh(lamp, glow), { name: 'lamp' }).translateX(place.x).translateY(place.y + 0.2).translateZ(place.z));
    const { hole } = WARDROBE, high = groundHeight(0, hole.from) + 3.12;
    scene.add(this.#sign('WARDROBE', 2.6, 0.5, [0, high, hole.from - 0.38]));
    const label = (text, { x, z, top, turn }) => {
      const sign = this.#sign(text, 0.42, 0.081, [x - 0.15 * Math.sin(turn), top - 0.1, z - 0.15 * Math.cos(turn)]);
      sign.rotation.y += turn;
      scene.add(sign);
      return sign;
    };
    const crown = ACCESSORIES.indexOf('crown');
    ['SUNGLASSES', 'TOP HAT', '', 'HALO', 'VIKING HELMET', 'HEADPHONES', 'MUSTACHE'].forEach((text, i) => i !== crown && label(text, STANDS[i]));
    this.crownSigns = ['WIN THE ARENA', 'CROWN'].map((text) => label(text, STANDS[crown]));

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
    const { wear, color, wins } = settings.get(), kind = bodyOf({ color });
    this.items.forEach(({ item }, i) => (item.visible = !(wear & (1 << i)) && (wins > 0 || 1 << i !== CROWN)));
    this.items[ACCESSORIES.indexOf('crown')].item.geometry = crownFor(wins).geometry;
    this.crownSigns.forEach((sign, won) => (sign.visible = won === Number(wins > 0)));
    if (this.twin?.kind !== kind) {
      this.twin?.dispose();
      this.twin = new PlayerModel(this.scene, color, { kind });
      for (const mesh of this.twin.everything) mesh.renderOrder = -2;
    }
    this.twin.setWear(wins ? wear : wear & ~CROWN, wins);
  }

  #take(i, hand) {
    const bit = 1 << i, { wear, wins } = settings.get(), other = bit & HATS ? HATS & ~bit : 0;
    if (bit === CROWN && !wins) return;
    settings.set({ wear: (wear ^ bit) & ~(wear & bit ? 0 : other) });
    this.onTake(hand, this.items[i].center);
  }

  /** Desktop: take or put back what is under the crosshair. */
  click(origin, direction) {
    const i = this.items.findIndex(({ center }) => {
      const along = at.subVectors(center, origin).dot(direction);
      return along > 0 && along < REACH && at.addScaledVector(direction, -along).length() < 0.22;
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
    if (touching) this.items.forEach(({ center }, i) => hands.forEach((hand, side) => {
      const d = hand.p.distanceTo(center), near = this.#near[i];
      if (d < TOUCH && !near[side]) this.#take(i, side);
      near[side] = d < (near[side] ? LEAVE : TOUCH);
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

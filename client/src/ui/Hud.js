import { CanvasTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';

const W = 896, H = 320;

/** Messages, health and the red edge, fixed to the view so they work the same in VR and on a page. */
export class Hud {
  hp = 100;
  max = 100;
  bleeding = 0; // open wounds
  status = ''; // what the round is doing
  #lines = [];
  #pain = 0;
  #drawn = '';

  constructor(camera) {
    const ui = { transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false };
    const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
    this.g = canvas.getContext('2d');
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.text = new Mesh(new PlaneGeometry(0.875, 0.3125), new MeshBasicMaterial({ map: this.texture, ...ui }));
    this.text.position.set(0, 0.3, -1.1);
    this.edge = new Mesh(new PlaneGeometry(1.7, 1.7), new MeshBasicMaterial({ map: edgeTexture(), color: 0x8a0508, ...ui, opacity: 0 }));
    this.edge.position.set(0, 0, -0.3);
    this.text.renderOrder = 9;
    this.edge.renderOrder = 8;
    this.text.visible = this.edge.visible = false;
    this.group = new Group();
    this.group.add(this.edge, this.text);
    camera.add(this.group);
  }

  say(text, seconds = 4) {
    this.#lines.push({ text, until: performance.now() + seconds * 1000 });
    if (this.#lines.length > 3) this.#lines.shift();
  }

  hurt(hp) {
    if (hp < this.hp) this.#pain = 1;
    this.hp = hp;
  }

  /** @param respawnAt when the dead player comes back, or 0 */
  update(dt, respawnAt) {
    const now = performance.now();
    this.#lines = this.#lines.filter((l) => l.until > now);
    this.#pain = Math.max(0, this.#pain - dt * 1.6);
    const opacity = respawnAt ? 0.85 : Math.min(1, this.#pain * 0.7 + Math.max(0, 0.6 - this.hp / this.max) * 0.9);
    this.edge.visible = opacity > 0.01;
    this.edge.material.opacity = opacity;

    const lines = [...(this.status ? [this.status] : []), ...this.#lines.map((l) => l.text)];
    if (respawnAt) lines.push(`Back in ${Math.max(1, Math.ceil((respawnAt - now) / 1000))}`);
    else if (this.hp < this.max) lines.push(`Health ${Math.max(0, this.hp)}${this.bleeding ? '  Bleeding: use a band-aid' : ''}`);
    const wanted = lines.join('\n');
    this.text.visible = Boolean(wanted);
    if (wanted === this.#drawn) return;
    this.#drawn = wanted;
    const { g } = this;
    g.clearRect(0, 0, W, H);
    g.font = '700 44px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 10;
    g.lineJoin = 'round';
    lines.forEach((line, i) => {
      g.font = `700 ${this.status && !i ? 34 : 42}px system-ui, sans-serif`;
      g.strokeStyle = 'rgba(15, 10, 10, 0.85)';
      g.strokeText(line, W / 2, 34 + i * 60, W - 20);
      g.fillStyle = i === lines.length - 1 && (respawnAt || this.hp < this.max) ? '#ff8d80' : this.status && !i ? '#ffd277' : '#fff';
      g.fillText(line, W / 2, 34 + i * 60, W - 20);
    });
    this.texture.needsUpdate = true;
  }
}

function edgeTexture() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 128 }), g = canvas.getContext('2d');
  const fade = g.createRadialGradient(64, 64, 14, 64, 64, 64);
  fade.addColorStop(0, 'rgba(255,255,255,0)');
  fade.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(canvas);
}

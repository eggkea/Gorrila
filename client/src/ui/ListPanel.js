import { Board } from './Board.js';

const W = 1024, H = 800, ROW = 84, TOP = 120, PAGE = 7, FAR = 4;

/** A list the server sends, with a button on some rows. What it says and does is up to the server. */
export class ListPanel {
  #title = '';
  #rows = [];
  #page = 0;
  #shown = -1;

  constructor(scene, game) {
    this.game = game;
    this.board = new Board(scene, W, H, 1.2);
  }

  get visible() {
    return this.board.visible;
  }

  onMessage({ title, rows, open }) {
    if (!this.visible && !open) return; // an update that was on its way when it was closed
    this.#title = title;
    this.#rows = rows;
    if (open) this.board.open(this.game.player.pose.parts[0]);
    this.#draw();
  }

  close() {
    if (this.visible) this.game.network.send({ t: 'act', id: 'close' });
    this.board.visible = false;
  }

  get #pages() {
    return Math.max(1, Math.ceil(this.#rows.length / PAGE));
  }

  get #buttons() {
    this.#page = Math.min(this.#page, this.#pages - 1);
    const rows = this.#rows.slice(this.#page * PAGE, (this.#page + 1) * PAGE);
    const button = (x, w, label, act) => ({ x, y: H - 84, w, h: 64, label, act });
    return [
      ...rows.flatMap((row, i) => (row.act ? [{ x: W - 230, y: TOP + i * ROW, w: 190, h: ROW - 14, label: row.act, act: () => this.game.network.send({ t: 'act', id: row.id }) }] : [])),
      ...(this.#pages > 1 ? [button(40, 200, 'Back', () => (this.#page = Math.max(0, this.#page - 1))), button(260, 200, 'More', () => this.#page++)] : []),
      button(W - 230, 190, 'Close', () => this.close()),
    ];
  }

  update(pointers) {
    if (!this.visible) return;
    if (this.game.player.pose.parts[0].p.distanceTo(this.board.group.position) > FAR) return this.close();
    const buttons = this.#buttons, press = this.board.point(pointers, buttons);
    if (press >= 0) buttons[press].act();
    if (press >= 0 || this.board.hover !== this.#shown) this.#draw();
  }

  #draw() {
    const { g, hover } = this.board, buttons = this.#buttons;
    this.#shown = hover;
    const text = (t, x, y, font, color, max, align = 'left') => {
      g.font = `${font} system-ui, sans-serif`;
      g.fillStyle = color;
      g.textAlign = align;
      g.fillText(t, x, y, max);
    };
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(18, 24, 21, 0.96)';
    g.beginPath();
    g.roundRect(0, 0, W, H, 36);
    g.fill();
    text(this.#title, 40, 76, '800 44px', '#f3f7ee', W - 80);
    this.#rows.slice(this.#page * PAGE, (this.#page + 1) * PAGE).forEach((row, i) => {
      const y = TOP + i * ROW;
      text(row.text, 40, y + 34, '700 34px', '#fff', 700);
      text(row.note, 40, y + 64, '24px', '#a9b8aa', 700);
    });
    if (this.#pages > 1) text(`${this.#page + 1} / ${this.#pages}`, 500, H - 42, '600 28px', '#a9b8aa', 200);
    buttons.forEach((b, i) => {
      g.fillStyle = i === hover ? '#ffc53d' : '#34463b';
      g.beginPath();
      g.roundRect(b.x, b.y, b.w, b.h, 16);
      g.fill();
      text(b.label, b.x + b.w / 2, b.y + b.h / 2 + 11, '700 32px', i === hover ? '#221a00' : '#fff', b.w - 20, 'center');
    });
    this.board.texture.needsUpdate = true;
  }
}

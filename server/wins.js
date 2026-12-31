import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SWORD_WINS } from '../shared/modes.js';

const MAX_KNOWN = 10_000;

/** What one player won in the arena. run: wins on the way to a fire sword. n: how often this changed. */
export class Save {
  wins = 0;
  run = 0;
  sword = false;
  n = 0;
  #sign;

  constructor(key = null, sign = null) {
    this.key = key;
    this.#sign = sign;
  }

  won() {
    this.wins++;
    this.n++;
    if (!this.sword && ++this.run >= SWORD_WINS) Object.assign(this, { sword: true, run: 0 });
  }

  /** Died with the sword: it takes as many wins again. */
  burnOut() {
    Object.assign(this, { sword: false, run: 0 });
    this.n++;
  }

  get message() {
    const { key, wins, run, sword, n } = this, text = `${wins}.${run}.${Number(sword)}.${n}`;
    return { t: 'save', wins, run, sword, save: key ? `${text}.${this.#sign(`${key}.${text}`)}` : '' };
  }
}

/**
 * Hosts like Render wipe their disk whenever they sleep, so every browser keeps its own record, signed so that nobody
 * can write themselves a better one.
 * shortcut: after a restart an older record of one's own is believed again; keep them in a database if that gets abused.
 */
export class Wins {
  #known = new Map(); // key -> Save, since this server started

  constructor(secret) {
    this.secret = secret || randomBytes(32); // without one, records only last until the server restarts
  }

  #sign = (text) => createHmac('sha256', this.secret).update(text).digest('base64url');

  /** @param key the browser's own, or null @param told the record it brought along */
  load(key, told) {
    if (!key) return new Save();
    const save = this.#known.get(key) ?? new Save(key, this.#sign);
    const [, text, wins, run, sword, n, proof] = /^((\d{1,6})\.(\d)\.([01])\.(\d{1,7}))\.([\w-]{43})$/.exec(told) ?? [];
    if (text && Number(n) > save.n && timingSafeEqual(Buffer.from(proof), Buffer.from(this.#sign(`${key}.${text}`)))) {
      Object.assign(save, { wins: Number(wins), run: Number(run), sword: sword === '1', n: Number(n) });
    }
    this.#known.set(key, save);
    if (this.#known.size > MAX_KNOWN) this.#known.delete(this.#known.keys().next().value);
    return save;
  }
}

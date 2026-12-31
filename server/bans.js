import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_BANS = 1000;

/** The same person's connections share an address: one IPv4 address, or one IPv6 household (its first 64 bits). */
export function addressOf(req) {
  // Behind Render everything comes through Cloudflare, which overwrites this header. Anywhere else a client could forge it.
  const ip = String((process.env.RENDER && req.headers['cf-connecting-ip']) || req.socket.remoteAddress || '').replace(/^::ffff:(?=\d+\.)/, '');
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}

/** Who may not play with others, kept in a file. Somebody is recognised by their browser's key or by their address. */
export class Bans {
  list = []; // { id, name, key, ip, at }
  #file;
  #next = 1;

  constructor(file = null) {
    this.#file = file;
    if (!file) return;
    try {
      this.list = JSON.parse(readFileSync(file, 'utf8'));
      this.#next = Math.max(0, ...this.list.map((b) => b.id)) + 1;
    } catch (error) {
      if (error.code === 'ENOENT') return;
      console.error(`Could not read ${file}, so bans are not saved this time: ${error.message}`);
      this.list = [];
      this.#file = null; // leave the damaged file for a person to look at
    }
  }

  find({ key, ip }) {
    return this.list.find((b) => (key && b.key === key) || (ip && b.ip === ip)) ?? null;
  }

  add({ name, key, ip }) {
    this.list.push({ id: this.#next++, name, key, ip, at: Date.now() });
    if (this.list.length > MAX_BANS) this.list.shift();
    this.#save();
  }

  remove(id) {
    this.list = this.list.filter((b) => b.id !== id);
    this.#save();
  }

  #save() {
    if (!this.#file) return;
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      writeFileSync(`${this.#file}.new`, JSON.stringify(this.list, null, 1));
      renameSync(`${this.#file}.new`, this.#file); // never half a file
    } catch (error) {
      console.error(`Could not save bans: ${error.message}`);
    }
  }
}

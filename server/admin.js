import { cleanRoom } from '../shared/protocol.js';
import { PART } from '../shared/weapons.js';
import { send } from './rooms.js';

const MOVED = 4005; // the client connects again and lands where it belongs now

const SWITCHES = { fly: 'Fly', god: 'Invincible', might: 'One-hit kills' };

/** Lets whoever knows the code ban, unban and cheat. Clients only ever get told what to draw. */
export class Admin {
  #code;
  #known = new Set(); // browsers that typed the code since the server started

  /** @param people everyone connected: { n, ws, key, ip, seat, admin, watching } */
  constructor(people, bans, code) {
    this.people = people;
    this.bans = bans;
    this.#code = code ? cleanRoom(code) : null; // off unless the host sets one
  }

  /** Is that not a room, but the way in here? */
  is(room) {
    return this.#code !== null && cleanRoom(room) === this.#code;
  }

  open(who) {
    who.admin = true;
    if (who.key) this.#known.add(who.key);
    this.call(who);
  }

  /** Someone came back, or changed rooms. */
  recognize(who) {
    who.admin = this.#known.has(who.key);
  }

  /** The button was pressed: for everyone else nothing happens. */
  call(who) {
    if (!who.admin || !who.seat) return;
    who.watching = true;
    this.show(who, true);
  }

  show(who, open = false) {
    const rows = [...this.people].filter((p) => p.seat).map((p) => {
      const { name, offences, offence } = p.seat.player, banned = this.bans.find(p);
      const note = `${p.seat.room.name}${offences ? `  ·  ${offences}× ${offence}` : ''}`;
      return { text: name, note: p === who ? `${note}  ·  you` : note, ...(p !== who && !banned && { id: `ban ${p.n}`, act: 'Ban' }) };
    });
    const banned = this.bans.list.map((b) => ({ text: b.name, note: `since ${new Date(b.at).toISOString().slice(0, 10)}`, id: `unban ${b.id}`, act: 'Unban' })).reverse();
    const { powers } = who.seat.player;
    const tools = [{ id: 'killall', label: 'Kill all' }, ...Object.entries(SWITCHES).map(([id, label]) => ({ id, label, on: powers[id] })), { id: 'disarm', label: 'Disarm all' }, { id: 'stop', label: 'End round' }];
    send(who.ws, { t: 'panel', open, title: `${rows.length} playing, ${banned.length} banned`, tools, rows: [...rows, ...banned] });
  }

  /** What the buttons above the list do, in the room of whoever presses them. */
  #cheat({ ws, seat: { room, player } }, what, now) {
    const others = [...room.players.values()].filter((p) => p !== player);
    if (what === 'killall') {
      for (const p of others) if (!p.body.dead && p.lastHead) room.combat.damage(p, { by: player, part: PART.torso, amount: 1e6, at: [0, 0.08, -0.11], dir: [0, 1, 0], blunt: true }, now);
    } else if (what === 'disarm') for (const p of others) room.combat.release(p);
    else if (what === 'stop') room.round.stop(now);
    else if (Object.hasOwn(SWITCHES, what)) {
      player.powers[what] = !player.powers[what];
      room.combat.protect(player);
      send(ws, { t: 'powers', ...player.powers });
    }
  }

  act(who, id, now = performance.now()) {
    if (!who.admin || !who.seat) return;
    const [what, n] = String(id).split(' ');
    if (what === 'close') who.watching = false;
    else if (!n) this.#cheat(who, what, now);
    else if (what === 'ban') {
      const target = [...this.people].find((p) => p.n === Number(n));
      if (!target?.seat || target === who || this.bans.find(target)) return;
      // Someone in the same house as the admin is only known by their browser, or the admin would be banned too.
      const ban = { name: target.seat.player.name, key: target.key, ip: target.ip === who.ip ? null : target.ip };
      if (!ban.key && !ban.ip) return send(who.ws, { t: 'say', text: 'They look the same as you: same address, no key' });
      this.bans.add(ban);
      this.#known.delete(target.key);
      this.#move((p) => this.bans.find(p) && p !== who);
    } else if (what === 'unban') {
      const before = [...this.people].filter((p) => this.bans.find(p));
      this.bans.remove(Number(n));
      this.#move((p) => before.includes(p) && !this.bans.find(p));
    }
    if (who.watching) this.show(who);
  }

  #move(which) {
    for (const p of this.people) if (which(p)) p.ws.close(MOVED, 'moved');
  }

  refresh() {
    for (const who of this.people) if (who.watching && who.seat) this.show(who);
  }
}

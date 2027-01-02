import { MAX_PLAYERS, SNAPSHOT_ENTRY, SNAPSHOT_HEADER, VOICE_RANGE, cleanRoom } from '../shared/protocol.js';
import { Combat, distance } from './combat.js';
import { Crowd } from './crowd.js';
import { Round } from './modes.js';
import { Player } from './players.js';

const MAX_ROOMS = 200;
const MAX_BUFFERED = 64 * 1024; // skip snapshots for sockets that cannot keep up

export class Rooms {
  rooms = new Map();
  #alone = 0;

  /** @param referee checks moves and shots against the map; without one, only against each other */
  constructor(referee = null) {
    this.referee = referee;
  }

  /** A room of one's own that no code leads to. */
  isolate(socket, profile) {
    const room = new Room('BANNED', this.referee, `-${++this.#alone}`);
    this.rooms.set(room.key, room);
    return { room, player: room.add(socket, profile) };
  }

  /** Join `name`, overflowing PUBLIC to PUBLIC2, PUBLIC3, ... when full. Returns null if a private room is full. */
  join(name, socket, profile) {
    const base = cleanRoom(name);
    let key = base;
    for (let n = 2; this.rooms.get(key)?.humans >= MAX_PLAYERS; n++) {
      if (base !== 'PUBLIC') return null;
      key = base + n;
    }
    let room = this.rooms.get(key);
    if (!room) {
      if (this.rooms.size >= MAX_ROOMS) return null;
      room = new Room(key, this.referee);
      this.rooms.set(key, room);
    }
    return { room, player: room.add(socket, profile) };
  }

  leave(room, player) {
    room.remove(player);
    if (room.humans === 0) this.rooms.delete(room.key);
  }

  tick(now) {
    for (const room of this.rooms.values()) {
      room.combat.tick(now);
      room.round.tick(now);
      room.crowd.tick(now);
      room.sendSnapshot(now);
    }
  }

  get playerCount() {
    let n = 0;
    for (const r of this.rooms.values()) n += r.humans;
    return n;
  }
}

class Room {
  players = new Map();
  combat = new Combat(this);
  round = new Round(this);
  crowd = new Crowd(this);

  constructor(name, referee, key = name) {
    this.name = name;
    this.referee = referee;
    this.key = key;
  }

  get humans() {
    let n = 0;
    for (const p of this.players.values()) if (!p.npc) n++;
    return n;
  }

  get #freeId() {
    let id = 0;
    while (this.players.has(id)) id++;
    return id;
  }

  /** A player without a person behind it. */
  addNpc(name, role, looks) {
    const npc = new Player(this.#freeId, { readyState: 0 }, { name, ...looks });
    Object.assign(npc, { npc: true, role });
    this.broadcast({ t: 'join', player: npc.info });
    this.players.set(npc.id, npc);
    return npc;
  }

  add(socket, profile) {
    const id = this.#freeId, player = new Player(id, socket, profile);
    send(socket, { t: 'welcome', id, room: this.name, players: [...this.players.values()].map((p) => p.info), weapons: this.combat.state, round: this.round.state() });
    this.broadcast({ t: 'join', player: player.info });
    this.players.set(id, player);
    this.round.onJoin(player, performance.now());
    return player;
  }

  remove(player) {
    this.combat.release(player);
    this.players.delete(player.id);
    this.broadcast({ t: 'leave', id: player.id });
    if (!player.npc) this.round.onLeave(player, performance.now());
  }

  broadcast(message, except) {
    for (const p of this.players.values()) if (p !== except) send(p.socket, message);
  }

  /** Pass a voice message on to everyone near, as [id, 0, 0, 0, VOICE, sound]: a snapshot has its count there. Nothing is kept. */
  hear(speaker, data) {
    if (!speaker.lastHead) return;
    const packet = Buffer.alloc(4 + data.length);
    packet.writeUInt8(speaker.id, 0);
    data.copy(packet, 4);
    for (const p of this.players.values()) {
      if (p === speaker || !p.hears || !p.lastHead || distance(p.lastHead, speaker.lastHead) > VOICE_RANGE) continue;
      if (p.socket.readyState === 1 && p.socket.bufferedAmount < MAX_BUFFERED) p.socket.send(packet);
    }
  }

  /** One binary message with every pose that arrived since the last tick; receivers skip their own id. */
  sendSnapshot(now) {
    const fresh = [...this.players.values()].filter((p) => p.fresh);
    if (!fresh.length) return;
    const buffer = Buffer.allocUnsafe(SNAPSHOT_HEADER + fresh.length * SNAPSHOT_ENTRY);
    buffer.writeUInt32LE(Math.floor(now) >>> 0, 0);
    buffer.writeUInt8(fresh.length, 4);
    let at = SNAPSHOT_HEADER;
    for (const p of fresh) {
      buffer.writeUInt8(p.id, at);
      buffer.writeUInt8(Math.min(255, Math.floor(now - p.poseTime)), at + 1);
      p.pose.copy(buffer, at + 2);
      p.fresh = false;
      at += SNAPSHOT_ENTRY;
    }
    for (const p of this.players.values()) {
      if (fresh.length === 1 && fresh[0] === p) continue;
      if (p.socket.readyState === 1 && p.socket.bufferedAmount < MAX_BUFFERED) p.socket.send(buffer);
    }
  }
}

export function send(socket, message) {
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
}

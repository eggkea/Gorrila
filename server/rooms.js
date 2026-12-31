import { MAX_PLAYERS, SNAPSHOT_ENTRY, SNAPSHOT_HEADER, cleanRoom } from '../shared/protocol.js';
import { Combat } from './combat.js';
import { Player } from './players.js';

const MAX_ROOMS = 200;
const MAX_BUFFERED = 64 * 1024; // skip snapshots for sockets that cannot keep up

export class Rooms {
  rooms = new Map();

  /** Join `name`, overflowing PUBLIC to PUBLIC2, PUBLIC3, ... when full. Returns null if a private room is full. */
  join(name, socket, profile) {
    const base = cleanRoom(name);
    let key = base;
    for (let n = 2; this.rooms.get(key)?.players.size >= MAX_PLAYERS; n++) {
      if (base !== 'PUBLIC') return null;
      key = base + n;
    }
    let room = this.rooms.get(key);
    if (!room) {
      if (this.rooms.size >= MAX_ROOMS) return null;
      room = new Room(key);
      this.rooms.set(key, room);
    }
    return { room, player: room.add(socket, profile) };
  }

  leave(room, player) {
    room.remove(player);
    if (room.players.size === 0) this.rooms.delete(room.name);
  }

  tick(now) {
    for (const room of this.rooms.values()) {
      room.combat.tick(now);
      room.sendSnapshot(now);
    }
  }

  get playerCount() {
    let n = 0;
    for (const r of this.rooms.values()) n += r.players.size;
    return n;
  }
}

class Room {
  players = new Map();
  combat = new Combat(this);

  constructor(name) {
    this.name = name;
  }

  add(socket, profile) {
    let id = 0;
    while (this.players.has(id)) id++;
    const player = new Player(id, socket, profile);
    send(socket, { t: 'welcome', id, room: this.name, players: [...this.players.values()].map((p) => p.info), weapons: this.combat.state });
    this.broadcast({ t: 'join', player: player.info });
    this.players.set(id, player);
    return player;
  }

  remove(player) {
    this.combat.release(player);
    this.players.delete(player.id);
    this.broadcast({ t: 'leave', id: player.id });
  }

  broadcast(message, except) {
    for (const p of this.players.values()) if (p !== except) send(p.socket, message);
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

import { POSE_BYTES, POSE_RATE, SNAPSHOT_ENTRY, SNAPSHOT_HEADER, VOICE, readPose, writePose } from '../../../shared/protocol.js';
import { newPose } from '../player/Player.js';

const DELAY = 110; // ms behind the server: two snapshots, so one late packet is invisible
const BUFFER = 12;
const TELEPORT = 4; // meters between two poses that must be a respawn, not motion

/** A remote player's recent poses, sampled slightly in the past. */
export class PoseBuffer {
  pose = newPose();
  #ring = Array.from({ length: BUFFER }, () => ({ time: -1, pose: newPose() }));
  #count = 0;

  push(time, view, at) {
    const last = this.#count && this.#ring[(this.#count - 1) % BUFFER];
    if (last && time <= last.time) return;
    const slot = this.#ring[this.#count++ % BUFFER];
    slot.time = time;
    readPose(view, at, slot.pose);
  }

  /** Interpolated pose at `time`, or null before the first one arrives. */
  sample(time) {
    if (!this.#count) return null;
    const oldest = Math.max(0, this.#count - BUFFER);
    let i = this.#count - 1;
    while (i > oldest && this.#ring[i % BUFFER].time > time) i--;
    const a = this.#ring[i % BUFFER], b = this.#ring[Math.min(i + 1, this.#count - 1) % BUFFER];
    let t = b.time > a.time ? Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time))) : 0;
    if (a.pose.parts[0].p.distanceTo(b.pose.parts[0].p) > TELEPORT) t = Math.round(t);
    this.pose.flags = (t < 0.5 ? a : b).pose.flags;
    this.pose.parts.forEach((part, k) => {
      part.p.lerpVectors(a.pose.parts[k].p, b.pose.parts[k].p, t);
      part.q.slerpQuaternions(a.pose.parts[k].q, b.pose.parts[k].q, t).normalize();
    });
    return this.pose;
  }
}

function serverUrl() {
  const configured = import.meta.env.VITE_SERVER_URL;
  if (configured) return configured;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

/**
 * Connection to a room. Reconnects by itself. Local play never waits for it.
 * handlers: onStatus(status), onJoin(player), onProfile(player), onLeave(id), onRespawn(),
 * onWelcome(message), onCombat(message), onVoice(id, bytes)
 */
export class Network {
  status = 'offline';
  room = '';
  id = -1;
  players = new Map(); // id -> { id, name, color, buffer }
  #socket = null;
  #retry = 0;
  #timer = 0;
  #offset = null; // local clock minus server clock, at the fastest packet seen
  #lastSend = 0;
  #out = new DataView(new ArrayBuffer(POSE_BYTES));

  constructor(handlers) {
    this.handlers = handlers;
    // Do not wait out the backoff when the connection obviously just came back.
    addEventListener('online', () => this.#socket || (this.#timer && this.connect(this.profile)));
  }

  /** (Re)join with { name, color, room }. */
  connect(profile) {
    this.profile = { ...profile };
    clearTimeout(this.#timer);
    this.#timer = 0;
    this.#drop();
    this.#set('connecting');
    let socket;
    try {
      socket = new WebSocket(serverUrl());
    } catch {
      return this.#set('offline'); // malformed VITE_SERVER_URL: retrying cannot help
    }
    socket.binaryType = 'arraybuffer';
    this.#socket = socket;
    socket.onopen = () => this.#send({ t: 'join', ...this.profile });
    socket.onmessage = ({ data }) => (typeof data === 'string' ? this.#control(JSON.parse(data)) : this.#binary(data));
    socket.onclose = ({ code }) => {
      this.#drop();
      if (code === 4002) return this.#set('full');
      if (code === 4003) {
        this.#set('removed');
        return void (this.#timer = setTimeout(() => this.connect(this.profile), 62_000));
      }
      this.#set('reconnecting');
      this.#timer = setTimeout(() => this.connect(this.profile), Math.min(15000, 1000 * 2 ** this.#retry++) * (0.75 + Math.random() / 2));
    };
  }

  setProfile({ name, color, wear }) {
    Object.assign(this.profile, { name, color, wear });
    if (this.#socket?.readyState === 1) this.#send({ t: 'profile', name, color, wear });
  }

  /** Called every frame; sends at POSE_RATE. */
  sendPose(pose, now) {
    if (this.status !== 'online' || now - this.#lastSend < 1000 / POSE_RATE - 2) return;
    this.#lastSend = now;
    writePose(this.#out, 0, pose);
    this.#socket.send(this.#out);
  }

  sendVoice(bytes) {
    if (this.status !== 'online' || this.#socket.bufferedAmount > 8000) return; // a slow line: better a gap than a delay
    const message = new Uint8Array(1 + bytes.length);
    message[0] = VOICE;
    message.set(bytes, 1);
    this.#socket.send(message);
  }

  /** The moment remote players are shown at. */
  renderTime(now) {
    return now - (this.#offset ?? 0) - DELAY;
  }

  /** Send a game message. Returns false when there is no room to send it to. */
  send(message) {
    if (this.status !== 'online') return false;
    this.#send(message);
    return true;
  }

  #send(message) {
    this.#socket.send(JSON.stringify(message));
  }

  #set(status) {
    this.status = status;
    this.handlers.onStatus(status);
  }

  #drop() {
    if (this.#socket) {
      this.#socket.onopen = this.#socket.onmessage = this.#socket.onclose = null;
      this.#socket.close();
      this.#socket = null;
    }
    for (const id of [...this.players.keys()]) this.#remove(id);
    this.#offset = null;
  }

  #add(info) {
    const player = { ...info, buffer: new PoseBuffer() };
    this.players.set(info.id, player);
    this.handlers.onJoin(player);
  }

  #remove(id) {
    if (this.players.delete(id)) this.handlers.onLeave(id);
  }

  #control(msg) {
    if (msg.t === 'welcome') {
      this.#retry = 0;
      this.room = msg.room;
      this.id = msg.id;
      msg.players.forEach((p) => this.#add(p));
      this.handlers.onWelcome(msg);
      this.#set('online');
    } else if (msg.t === 'join') this.#add(msg.player);
    else if (msg.t === 'leave') this.#remove(msg.id);
    else if (msg.t === 'respawn') this.handlers.onRespawn();
    else if (msg.t === 'profile') {
      const player = this.players.get(msg.player.id);
      if (player) this.handlers.onProfile(Object.assign(player, msg.player));
    } else this.handlers.onCombat(msg);
  }

  #binary(data) {
    const view = new DataView(data);
    if (view.getUint8(4) === VOICE) this.handlers.onVoice(view.getUint8(0), new Uint8Array(data, 5));
    else this.#snapshot(view);
  }

  #snapshot(view) {
    const serverTime = view.getUint32(0, true), offset = performance.now() - serverTime;
    // Follow the fastest packets at once, drift slowly toward slower ones.
    this.#offset = this.#offset === null || offset < this.#offset ? offset : this.#offset + (offset - this.#offset) * 0.01;
    const count = view.getUint8(4);
    for (let i = 0, at = SNAPSHOT_HEADER; i < count; i++, at += SNAPSHOT_ENTRY) {
      this.players.get(view.getUint8(at))?.buffer.push(serverTime - view.getUint8(at + 1), view, at + 2);
    }
  }
}

import { freshBody } from './combat.js';
import { BOUNDS, POSE_BYTES, SPAWN, cleanColor, cleanName, readPose } from '../shared/protocol.js';

const MAX_REACH = 1.7; // arm clamp 1.5 m plus slack
const MAX_SPEED = 30; // m/s; terminal fall is 25
const SLACK = 1; // meters of jitter allowance per message

const newPose = () => ({ flags: 0, parts: Array.from({ length: 3 }, () => ({ p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } })) });
const scratch = newPose();

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Can a player whose head was at `last` (null = unknown) `dt` seconds ago now be in `pose`? */
export function validPose(pose, last, dt) {
  const [head, ...hands] = pose.parts;
  const { p } = head;
  if (Math.hypot(p.x, p.z) > BOUNDS.radius + 3 || p.y < BOUNDS.minY - 3 || p.y > BOUNDS.maxY) return false;
  if (hands.some((h) => distance(h.p, p) > MAX_REACH)) return false;
  for (const { q } of pose.parts) {
    if (Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 0.05) return false;
  }
  const atSpawn = Math.hypot(p.x - SPAWN.x, p.z - SPAWN.z) < SPAWN.radius + 2;
  // No history (first pose, or a reconnect halfway up a tree): any place on the map will do.
  return atSpawn || last === null || distance(p, last) <= MAX_SPEED * Math.min(dt, 2) + SLACK;
}

export class Player {
  constructor(id, socket, { name, color }) {
    this.id = id;
    this.socket = socket;
    this.lastHead = null;
    this.lastHands = null;
    this.body = freshBody(performance.now());
    this.kills = 0;
    this.poseTime = 0;
    this.pose = Buffer.alloc(POSE_BYTES);
    this.fresh = false; // has a pose not yet sent to the room
    this.setProfile(name, color);
  }

  setProfile(name, color) {
    this.name = cleanName(name);
    this.color = cleanColor(color);
  }

  get info() {
    return { id: this.id, name: this.name, color: this.color, kills: this.kills, cuts: this.body.cuts, dead: this.body.dead };
  }

  /** Store a binary pose if it is plausible. */
  acceptPose(data, now) {
    if (this.body.dead) return true; // a corpse stays put, whatever its player's hands do
    const pose = readPose(new DataView(data.buffer, data.byteOffset, data.byteLength), 0, scratch);
    if (!validPose(pose, this.lastHead, (now - this.poseTime) / 1000)) return false;
    this.lastHead = { ...pose.parts[0].p };
    this.lastHands = [{ ...pose.parts[1].p }, { ...pose.parts[2].p }];
    this.poseTime = now;
    data.copy(this.pose);
    this.fresh = true;
    return true;
  }
}

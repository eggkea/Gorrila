import { freshBody } from './combat.js';
import { Save } from './wins.js';
import { ROLE_COLORS } from '../shared/modes.js';
import { CROWN, POSE_BYTES, POSE_RATE, SPAWN, cleanColor, cleanName, cleanWear, inBounds, readPose } from '../shared/protocol.js';

const MAX_REACH = 1.7; // arm clamp 1.5 m plus slack
const MAX_SPEED = 30; // m/s; terminal fall is 25
const SLACK = 1; // meters of jitter allowance per message

export const newPose = () => ({ flags: 0, parts: Array.from({ length: 3 }, () => ({ p: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } })) });
const scratch = newPose();

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

const standsAt = (spawn, p) => Math.hypot(p.x - spawn.x, p.z - spawn.z) < spawn.radius + 2;

/** Can a player whose head was at `last` (null = unknown) `dt` seconds ago now be in `pose`? */
export function validPose(pose, last, dt, { zone = 'forest', spawn = SPAWN, scale = 1 } = {}) {
  const [head, ...hands] = pose.parts;
  const { p } = head;
  if (!inBounds(zone, p.x, p.y, p.z, 3)) return false;
  if (hands.some((h) => distance(h.p, p) > MAX_REACH * scale)) return false;
  for (const { q } of pose.parts) {
    if (Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 0.05) return false;
  }
  // No history (first pose, or a reconnect halfway up a tree): any place on the map will do.
  return standsAt(spawn, p) || last === null || distance(p, last) <= MAX_SPEED * Math.min(Math.max(dt, 1 / POSE_RATE), 2) + SLACK; // poses held up on the way arrive all at once
}

export class Player {
  role = null; // null, 'monster', 'prisoner', 'escaped' or 'cop'
  kind = null; // which monster
  npc = false;
  place = { zone: 'forest', spawn: SPAWN, scale: 1 };
  powers = { fly: false, god: false, might: false }; // only for whoever knows the code
  hears = false; // wants to be sent voices
  headYaw = 0;
  movedAt = 0; // when the server put this player somewhere; 0 once they got there
  // For the referee.
  trail = []; // where the head was, newest first
  clock = 0;
  carried = false;
  suspicion = 0;
  suspectAt = 0;
  refusedAt = -Infinity;
  offences = 0;
  offence = '';

  /** @param profile what the client says about itself; `save`, its wins, comes from the server */
  constructor(id, socket, { name, color, wear, save = new Save() }) {
    this.id = id;
    this.save = save;
    this.socket = socket;
    this.lastHead = null;
    this.lastHands = null;
    this.body = freshBody(performance.now());
    this.kills = 0;
    this.poseTime = 0;
    this.pose = Buffer.alloc(POSE_BYTES);
    this.fresh = false; // has a pose not yet sent to the room
    this.setProfile(name, color, wear);
  }

  setProfile(name, color, wear) {
    this.name = cleanName(name);
    this.ownColor = cleanColor(color);
    this.wear = cleanWear(wear) & (this.save.wins ? ~0 : ~CROWN);
  }

  /** Prisoners are orange and cops are blue, whatever they picked. */
  get color() {
    return ROLE_COLORS[this.role] ?? this.ownColor;
  }


  get info() {
    const { id, name, color, wear, kills, role, kind, npc, save: { wins } } = this;
    return { id, name, color, wear, wins, kills, role, kind, cuts: this.body.cuts, dead: this.body.dead, ...(npc && { npc }) };
  }

  /** The server moves this player: nothing else counts until they are there. */
  moveTo(place, now) {
    this.place = place;
    this.lastHead = null;
    this.trail.length = 0;
    this.movedAt = now;
  }

  /** Store a binary pose if it is plausible. */
  acceptPose(data, now, referee = null) {
    if (this.body.dead) return true; // a corpse stays put, whatever its player's hands do
    const pose = readPose(new DataView(data.buffer, data.byteOffset, data.byteLength), 0, scratch);
    const [head, ...hands] = pose.parts.map((part) => ({ ...part.p })), atSpawn = standsAt(this.place.spawn, head);
    if (this.movedAt && !atSpawn) return now - this.movedAt < 2500; // still on the way there
    this.movedAt = 0;
    if (!validPose(pose, this.lastHead, (now - this.poseTime) / 1000, this.place)) return referee?.refuse(this, 'jumps across the map', now) ?? false;
    if (referee && !referee.move(this, head, hands, atSpawn, now)) return false;
    this.lastHead = head;
    this.lastHands = hands;
    const { x, y, z, w } = pose.parts[0].q;
    this.headYaw = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
    this.poseTime = now;
    data.copy(this.pose);
    this.fresh = true;
    return true;
  }
}

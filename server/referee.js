import { FrontSide, Ray, Vector3 } from 'three';
import { Hit } from '../client/src/game/Collision.js';
import { FLY_STEP, flyStep } from '../client/src/game/flight.js';
import { buildWorld } from '../client/src/game/World.js';
import { WEAPONS } from '../shared/weapons.js';

export const KICK_AT = 10; // suspicion; it fades by one every ten seconds
const FADE = 10_000;
const POSE_EVERY = 45; // ms: a little under the 50 between two poses
const MAX_LAG = 1500; // poses held up by the network this long still count as sent in time
const SAMPLE = 200, KEEP = 6; // where a player was: every 200 ms, for a bit over a second
const TOP_SPEED = 14; // m/s over a second; the hardest push gives 12
const MIN_FALL = 4; // m/s2; the game pulls with 12
const TERMINAL = 18; // m/s; close to the fastest fall, where speed no longer grows
const NEAR_HAND = 2.5; // meters between a hand and the shot it fires, poses being a little old

const ray = new Ray(), a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Hit();
const apart = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);

/**
 * Judges what clients claim against the real map. Impossible things do not happen, and add suspicion. Lag can make an
 * honest player look odd once in a while, so only a series of them gets anyone removed.
 */
export class Referee {
  constructor({ collision } = buildWorld()) {
    this.world = collision;
  }

  suspect(player, weight, why, now) {
    player.suspicion = Math.max(0, player.suspicion - (now - player.suspectAt) / FADE) + weight;
    player.suspectAt = now;
    player.offences++;
    player.offence = why;
  }

  /** A move that did not happen. The poses still on their way when it is refused are part of the same offence. */
  refuse(player, why, now) {
    if (now - player.refusedAt > 2000) {
      player.refusedAt = now;
      this.suspect(player, 2.5, why, now);
    }
    return false;
  }

  clear(from, to) {
    a.copy(from);
    ray.direction.subVectors(b.copy(to), a);
    const length = ray.direction.length();
    if (length < 1e-3) return true;
    ray.direction.divideScalar(length);
    ray.origin.copy(a);
    return !this.world.bvh.raycastFirst(ray, FrontSide, 0, length);
  }

  #supported(head, hands, scale) {
    return this.world.contact(a.copy(head), 0.9 * scale, hit) > 0 || hands.some((h) => this.world.contact(a.copy(h), 0.3 * scale, hit) > 0);
  }

  /** May this player's head go from where it was to `head`? Falling, speed and flying are judged over the last second. */
  move(player, head, hands, atSpawn, now) {
    const { lastHead, trail, body, place } = player;
    // When the pose was probably sent: a burst after a hiccup is spread out over the hiccup.
    player.clock = Math.min(now, Math.max((player.clock || now) + POSE_EVERY, now - MAX_LAG));
    const carried = Boolean(body.held), free = carried || now < body.shovedUntil || (body.thrown && now < body.thrown.until);
    if (!lastHead || (atSpawn && apart(lastHead, head) > 2)) trail.length = 0;
    else if (!carried && !player.carried && !this.clear(lastHead, head)) return this.refuse(player, 'went through a wall', now);
    player.carried = carried;
    if (player.powers.fly) {
      trail.length = 0;
      return true;
    }

    const { clock } = player;
    if (trail.length && clock - trail[0].t < SAMPLE) return true;
    trail.unshift({ ...head, t: clock, free, air: !free && !this.#supported(head, hands, place.scale) });
    trail.length = Math.min(trail.length, KEEP);
    if (trail.some((s) => s.free)) return true;
    const [now0, , mid, , old, oldest] = trail;
    if (old && trail.slice(0, 5).every((s) => s.air)) {
      const later = (now0.y - mid.y) / (now0.t - mid.t), earlier = (mid.y - old.y) / (mid.t - old.t); // meters per ms
      const fall = ((earlier - later) * 2e6) / (now0.t - old.t);
      if (fall < MIN_FALL && later * 1000 > -TERMINAL) this.suspect(player, 0.7, 'floats in the air', now);
    }
    if (oldest) {
      const speed = (Math.hypot(now0.x - oldest.x, now0.z - oldest.z) * 1000) / (now0.t - oldest.t);
      if (speed > TOP_SPEED * (place.scale > 1 ? 1.6 : 1)) this.suspect(player, 1, 'moves too fast', now);
    }
    return true;
  }

  /** Where something thrown is after `seconds`, or where it came down before that. */
  lands(from, v, seconds) {
    const at = new Vector3(...from), going = new Vector3(...v);
    for (let left = seconds; left > 0 && !flyStep(this.world, at, going); left -= FLY_STEP);
    return at.toArray().map((n) => Math.round(n * 1000) / 1000);
  }

  /** Does the shot start at the shooter? */
  shot(player, from, now) {
    if ([player.lastHead, ...(player.lastHands ?? [])].some((p) => p && apart(p, from) < NEAR_HAND)) return true;
    this.suspect(player, 1, 'shoots from somewhere else', now);
    return false;
  }

  /** Places where a target may be from the shooter's point of view, which is a bit in the past. */
  #places(target) {
    const { lastHead: { x, y, z }, lastHands, trail, place } = target;
    return [{ x, y, z }, { x, y: y - 0.35 * place.scale, z }, ...(lastHands ?? []), ...trail.slice(0, 4)];
  }

  /** Could this hit have landed: toward the target, and with no wall in between? */
  hits(player, target, weapon, now) {
    const places = this.#places(target), { shot } = player.body;
    let from = player.lastHead;
    if (WEAPONS[weapon].kind !== 'melee') {
      if (!shot) return false; // refused when it was fired
      ({ from } = shot);
      a.copy(from);
      c.fromArray(shot.d).normalize();
      const aimed = places.some((p) => {
        const along = Math.max(0, b.copy(p).sub(a).dot(c));
        return b.addScaledVector(c, -along).length() < 1.8 * target.place.scale + along * (WEAPONS[weapon].spread + 0.02);
      });
      if (!aimed) {
        this.suspect(player, 1, 'hits without aiming', now);
        return false;
      }
    }
    if (places.some((p) => this.clear(from, p))) return true;
    this.suspect(player, 0.5, 'hits through a wall', now);
    return false;
  }

  /** Can a hand get there without going through a wall? */
  reaches(player, target) {
    return this.#places(target).some((p) => this.clear(player.lastHead, p));
  }
}

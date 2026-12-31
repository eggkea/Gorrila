import { Quaternion, Vector3 } from 'three';
import { FIST, flat } from './hands.js';

export const newTracked = () => ({
  head: { p: new Vector3(0, 1.6, 0), q: new Quaternion() },
  hands: [-0.3, 0.3].map((x) => ({ p: new Vector3(x, 1.2, -0.2), q: new Quaternion(), grip: new Quaternion(), fist: new Quaternion(), full: false, active: false, trigger: false, grab: false, menu: false, stick: 0, push: 0, press: false, ray: null })),
});

const SIDES = { left: 0, right: 1 };

/** Reads the headset and controllers in rig space (the XR floor space). */
export class VRInput {
  #sources = [null, null];
  #rays = [0, 1].map(() => ({ p: new Vector3(), q: new Quaternion() }));

  /** Returns whether the headset itself is tracked; it often is not for the first frames of a session. */
  read(frame, space, tracked) {
    const viewer = frame.getViewerPose(space);
    if (viewer) copyPose(viewer.transform, tracked.head);

    const seen = [null, null];
    for (const source of frame.session.inputSources) {
      const side = SIDES[source.handedness];
      // Quest reports controllers and bare hands alike with a grip space; anything without one cannot be a hand here.
      if (side !== undefined && source.gripSpace && !seen[side]) seen[side] = source;
    }
    this.#sources = seen;

    tracked.hands.forEach((hand, side) => {
      const source = seen[side];
      const pose = source && frame.getPose(source.gripSpace, space);
      hand.reach = undefined; // only desktop hands reach further than they are
      hand.active = Boolean(source && (pose || hand.active)); // hold the last pose through brief tracking loss
      const ray = source && frame.getPose(source.targetRaySpace, space);
      hand.ray = ray ? copyPose(ray.transform, this.#rays[side]) : null;
      if (pose) {
        // Hands point exactly where the controller points. Its grip leans 45 degrees away from that, which is outward
        // once the palm is down. `full` hands (the game says which) are fists around a weapon.
        copyPose(pose.transform, hand);
        hand.grip.copy(hand.q);
        // Bare hands really are where they are. `source.hand` cannot tell: headsets may track the hand on a controller too.
        const straight = hand.ray && !source.profiles.some((name) => name.includes('hand'));
        if (straight) hand.fist.multiplyQuaternions(hand.ray.q, FIST);
        else hand.fist.copy(hand.grip);
        if (straight && !hand.full) flat(hand.q, hand.ray.q, side, tracked.head.q);
        else hand.q.copy(hand.fist);
      }

      // xr-standard mapping: 0 trigger, 1 grip, 4 A/X, 5 B/Y, axes 2-3 thumbstick, 3 pressing it. Any of it may be missing.
      const pad = source?.gamepad;
      hand.trigger = Boolean(pad?.buttons[0]?.pressed);
      hand.grab = Boolean(pad?.buttons[1]?.pressed);
      hand.menu = Boolean(pad?.buttons[4]?.pressed || pad?.buttons[5]?.pressed);
      hand.stick = pad?.axes[2] ?? pad?.axes[0] ?? 0;
      hand.push = pad?.axes[3] ?? pad?.axes[1] ?? 0; // toward the player is positive
      hand.press = Boolean(pad?.buttons[3]?.pressed); // the thumbstick itself
    });
    return Boolean(viewer);
  }

  pulse(side, strength, ms) {
    this.#sources[side]?.gamepad?.hapticActuators?.[0]?.pulse?.(Math.min(1, strength), ms);
  }
}

function copyPose({ position, orientation }, out) {
  out.p.set(position.x, position.y, position.z);
  out.q.set(orientation.x, orientation.y, orientation.z, orientation.w);
  return out;
}

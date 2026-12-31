import { Matrix4, Quaternion, Vector3 } from 'three';

// How a hand is held compared with where it points (-Z), in the axes of a WebXR grip: fingers -Y, thumb -Z.
/** Empty: palm down, fingers straight ahead, thumb inward. By side. */
export const FLAT = [-1, 1].map((up) => new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(new Vector3(0, up, 0), new Vector3(0, 0, 1), new Vector3(up, 0, 0))));
/** Around a weapon: thumb up, fingers straight ahead. */
export const FIST = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);

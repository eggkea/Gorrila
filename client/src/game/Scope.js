import { CanvasTexture, CircleGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Vector3, WebGLRenderTarget } from 'three';

const SIZE = 512, LENS = 0.034; // meters: larger than life, or nobody could aim with it
const EYE = 0.42; // how close the eye must be
const VIEW = 26; // degrees the lens seems to cover, divided by the magnification

const eye = new Vector3();
const back = new Vector3();

/** Looking through a scope. In VR the eyepiece shows a second, magnified view; on desktop the whole view zooms in. */
export class Scope {
  zoomed = false;

  constructor(scene, camera) {
    this.camera = camera;
    this.fov = camera.fov;
    this.target = new WebGLRenderTarget(SIZE, SIZE, { samples: 2 });
    this.view = new PerspectiveCamera(10, 1, 0.3, 400);
    scene.add(this.view);
    this.lens = new Mesh(new CircleGeometry(LENS, 28), new MeshBasicMaterial({ map: this.target.texture, fog: false, toneMapped: false }));
    const lines = new Mesh(new PlaneGeometry(LENS * 2, LENS * 2), new MeshBasicMaterial({ map: reticle(false), transparent: true, fog: false }));
    lines.position.z = 0.0008;
    this.lens.add(lines);
    this.lens.visible = false;
    scene.add(this.lens);
    const tube = reticle(true);
    tube.repeat.x = 2; // its black edge goes on, for very wide windows
    tube.offset.x = -0.5;
    this.overlay = new Mesh(new PlaneGeometry(4.8, 1.2), new MeshBasicMaterial({ map: tube, transparent: true, depthTest: false, fog: false }));
    this.overlay.renderOrder = 7;
    this.overlay.visible = false;
    camera.add(this.overlay);
  }

  /**
   * @param held   { w, scope, item } or null
   * @param aiming desktop: the right button; VR ignores it
   */
  update({ renderer, scene, weapons, hud, player }, held, inVR, aiming) {
    const zoomed = !inVR && Boolean(held) && aiming;
    if (zoomed !== this.zoomed) {
      this.zoomed = zoomed;
      this.camera.fov = zoomed ? (2 * Math.atan(Math.tan((this.fov * Math.PI) / 360) / held.scope.zoom) * 180) / Math.PI : this.fov;
      this.camera.updateProjectionMatrix();
      this.overlay.visible = zoomed;
      if (zoomed) {
        const h = 0.4 * Math.tan((this.camera.fov * Math.PI) / 360);
        this.overlay.position.z = -0.2;
        this.overlay.scale.setScalar(h / 1.2);
      }
    }
    if (held && !inVR) weapons.mesh.setVisibleAt(held.w, !zoomed);
    this.lens.visible = false;
    if (!inVR || !held) return;
    const { item, scope } = held, { lens, view, target } = this;
    lens.position.set(0, scope.y, scope.z).applyQuaternion(item.q).add(item.p);
    lens.quaternion.copy(item.q);
    eye.copy(player.pose.parts[0].p).sub(lens.position);
    back.set(0, 0, 1).applyQuaternion(item.q);
    if (eye.length() > EYE || eye.dot(back) < 0.75 * eye.length()) return;
    // Straight along the barrel, so the cross is where bullets go.
    view.position.set(0, weapons.muzzles[held.w].y, weapons.muzzles[held.w].z).applyQuaternion(item.q).add(item.p);
    view.quaternion.copy(item.q);
    view.fov = VIEW / scope.zoom;
    view.updateProjectionMatrix();
    view.updateMatrixWorld();
    const screen = renderer.getRenderTarget(), hudShown = hud.group.visible;
    hud.group.visible = false;
    renderer.xr.enabled = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, view);
    renderer.setRenderTarget(screen);
    renderer.xr.enabled = true;
    hud.group.visible = hudShown;
    lens.visible = true;
  }
}

/** Crosshair, and for the desktop overlay also the black tube around it. */
function reticle(tube) {
  const w = tube ? 2048 : 512, h = tube ? 1024 : 512, canvas = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = canvas.getContext('2d');
  const x = w / 2, y = h / 2, r = tube ? h * 0.42 : h * 0.49;
  if (tube) {
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'destination-out';
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fill();
    g.globalCompositeOperation = 'source-over';
  }
  g.strokeStyle = '#050505';
  g.lineWidth = tube ? 14 : 12;
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  g.stroke();
  for (const [ax, ay] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(x + ax * 8, y + ay * 8);
    g.lineTo(x + ax * r, y + ay * r);
    g.stroke();
    g.lineWidth = 10;
    g.beginPath();
    g.moveTo(x + ax * r * 0.45, y + ay * r * 0.45);
    g.lineTo(x + ax * r, y + ay * r);
    g.stroke();
  }
  g.fillStyle = '#e02020';
  g.beginPath();
  g.arc(x, y, 3.5, 0, 7);
  g.fill();
  return new CanvasTexture(canvas);
}

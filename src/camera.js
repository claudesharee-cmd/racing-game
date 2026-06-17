import * as THREE from 'three';

// camera.js — smooth third-person chase camera with ONE consistent yaw
// convention shared with movement (see player.js / main.js):
//
//   forward direction the camera looks toward = D = (sin(camYaw), 0, cos(camYaw))
//   the camera sits BEHIND the target along -D and looks toward +D.
//
// On foot, camYaw is a free orbit angle the player controls (mouse drag / Q-E),
// so the camera does NOT auto-swing behind the character — that decoupling is
// what prevents the heading/camera feedback loop. When driving, camYaw tracks
// the vehicle heading (+ orbit) so the camera naturally trails the bike.

export class ChaseCamera {
  constructor(camera) {
    this.camera = camera;
    this._pos = new THREE.Vector3();
    this._look = new THREE.Vector3();
    this._initialized = false;
  }

  // targetPos: Vector3 to follow. opts: { camYaw, distance, height, pitch,
  // lookHeight, responsiveness }.
  update(dt, targetPos, opts) {
    const {
      camYaw = 0, distance = 9, height = 4.5, pitch = 0.18,
      lookHeight = 1.5, responsiveness = 12,
    } = opts;

    const sin = Math.sin(camYaw), cos = Math.cos(camYaw);
    const horiz = Math.cos(pitch);

    // Sit behind the target along -D, raised by height + pitch.
    const desired = new THREE.Vector3(
      targetPos.x - sin * distance * horiz,
      targetPos.y + height + Math.sin(pitch) * distance,
      targetPos.z - cos * distance * horiz
    );

    const lookTarget = new THREE.Vector3(targetPos.x, targetPos.y + lookHeight, targetPos.z);

    if (!this._initialized) {
      this._pos.copy(desired);
      this._look.copy(lookTarget);
      this._initialized = true;
    }

    // Exponential smoothing with a time constant (frame-rate independent).
    const k = 1 - Math.exp(-dt * responsiveness);
    this._pos.lerp(desired, k);
    this._look.lerp(lookTarget, k);
    this.camera.position.copy(this._pos);
    this.camera.lookAt(this._look);
  }

  // Snap instantly on the next update (used when switching foot <-> vehicle).
  reset() { this._initialized = false; }
}

// controls.js centralizes keyboard + mouse input into a simple polled state
// object so gameplay code never touches DOM events directly. It also exposes
// edge-triggered "pressed this frame" actions (mount/dismount) via consume().

export class Controls {
  constructor(domElement) {
    this.keys = new Set();
    this._pressedQueue = []; // edge events to be consumed once
    this.orbit = 0; // camera yaw offset from Q/E or mouse drag (radians)
    this.pitch = 0; // camera pitch offset
    this._dragging = false;
    this._enabled = false;

    this._onKeyDown = (e) => {
      if (!this._enabled) return;
      const k = e.key.toLowerCase();
      if (!this.keys.has(k)) this._pressedQueue.push(k);
      this.keys.add(k);
      // prevent page scroll on arrows/space
      if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
    };
    this._onKeyUp = (e) => this.keys.delete(e.key.toLowerCase());

    // Mouse drag to orbit the camera.
    this._onDown = () => (this._dragging = true);
    this._onUp = () => (this._dragging = false);
    this._onMove = (e) => {
      if (this._dragging && this._enabled) {
        this.orbit -= e.movementX * 0.005;
        this.pitch = clamp(this.pitch - e.movementY * 0.004, -0.5, 0.7);
      }
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    domElement.addEventListener('mousedown', this._onDown);
    window.addEventListener('mouseup', this._onUp);
    window.addEventListener('mousemove', this._onMove);
  }

  enable() { this._enabled = true; }
  disable() { this._enabled = false; this.keys.clear(); }

  has(...ks) { return ks.some((k) => this.keys.has(k)); }

  // On-foot, turn-to-steer inputs (auto-trail chase cam): W/S move forward/back
  // along facing, A/D turn the character. Mirrors the driving controls so the
  // camera trails your heading the same way on foot and on a vehicle.
  footDrive() {
    return {
      forward: (this.has('w', 'arrowup') ? 1 : 0) - (this.has('s', 'arrowdown') ? 1 : 0),
      turn: (this.has('a', 'arrowleft') ? 1 : 0) - (this.has('d', 'arrowright') ? 1 : 0),
    };
  }

  // Driving inputs.
  driveInput() {
    return {
      throttle: (this.has('w', 'arrowup') ? 1 : 0) - (this.has('s', 'arrowdown') ? 1 : 0),
      steer: (this.has('a', 'arrowleft') ? 1 : 0) - (this.has('d', 'arrowright') ? 1 : 0),
      handbrake: this.has(' '),
    };
  }

  // Q/E orbit the camera while on foot (mouse drag also works).
  applyOrbitKeys(dt) {
    if (this.has('q')) this.orbit += dt * 1.8;
    if (this.has('e')) this.orbit -= dt * 1.8;
  }

  // Returns true once per key press. Used for mount/dismount (M/F) and UI.
  consume(key) {
    const i = this._pressedQueue.indexOf(key);
    if (i >= 0) {
      this._pressedQueue.splice(i, 1);
      return true;
    }
    return false;
  }

  endFrame() {
    this._pressedQueue.length = 0;
  }
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

import * as THREE from 'three';

// effects.js — lightweight particle juice: dust trails behind moving vehicles
// and a "found!" sparkle burst. Uses a single pooled Points cloud for dust to
// keep draw calls/allocations near zero.

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this._initDust();
    this._sparkles = [];
  }

  _initDust() {
    this.MAX = 300;
    const geo = new THREE.BufferGeometry();
    this._positions = new Float32Array(this.MAX * 3);
    this._life = new Float32Array(this.MAX); // remaining seconds; 0 = dead
    this._vel = new Float32Array(this.MAX * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this._positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xd9c9a6,
      size: 0.9,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this._dust = new THREE.Points(geo, mat);
    this._dust.frustumCulled = false;
    this.scene.add(this._dust);
    this._cursor = 0;
  }

  // Spawn a puff of dust at a world position (call while a vehicle is moving).
  emitDust(pos, intensity = 1) {
    const count = Math.ceil(2 * intensity);
    for (let n = 0; n < count; n++) {
      const i = this._cursor;
      this._cursor = (this._cursor + 1) % this.MAX;
      this._positions[i * 3] = pos.x + (Math.random() - 0.5) * 0.6;
      this._positions[i * 3 + 1] = pos.y + Math.random() * 0.3;
      this._positions[i * 3 + 2] = pos.z + (Math.random() - 0.5) * 0.6;
      this._vel[i * 3] = (Math.random() - 0.5) * 1.5;
      this._vel[i * 3 + 1] = 0.5 + Math.random();
      this._vel[i * 3 + 2] = (Math.random() - 0.5) * 1.5;
      this._life[i] = 0.7 + Math.random() * 0.4;
    }
  }

  // Sparkle burst when a vehicle is found.
  emitSparkle(pos) {
    const N = 24;
    const geo = new THREE.BufferGeometry();
    const arr = new Float32Array(N * 3);
    const vel = [];
    for (let i = 0; i < N; i++) {
      arr[i * 3] = pos.x; arr[i * 3 + 1] = pos.y + 1; arr[i * 3 + 2] = pos.z;
      const a = Math.random() * Math.PI * 2;
      const up = 2 + Math.random() * 3;
      vel.push(new THREE.Vector3(Math.cos(a) * 2, up, Math.sin(a) * 2));
    }
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const pts = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color: 0xffe27a, size: 0.5, transparent: true, opacity: 1, depthWrite: false })
    );
    this.scene.add(pts);
    this._sparkles.push({ pts, vel, life: 1.0, arr });
  }

  update(dt) {
    // Dust integrate + fade (move points up, kill expired by sinking far away).
    const pos = this._positions;
    for (let i = 0; i < this.MAX; i++) {
      if (this._life[i] > 0) {
        this._life[i] -= dt;
        pos[i * 3] += this._vel[i * 3] * dt;
        pos[i * 3 + 1] += this._vel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += this._vel[i * 3 + 2] * dt;
        this._vel[i * 3 + 1] -= dt * 1.5; // gentle gravity
        if (this._life[i] <= 0) pos[i * 3 + 1] = -999; // hide
      }
    }
    this._dust.geometry.attributes.position.needsUpdate = true;

    // Sparkles
    for (let s = this._sparkles.length - 1; s >= 0; s--) {
      const sp = this._sparkles[s];
      sp.life -= dt;
      for (let i = 0; i < sp.vel.length; i++) {
        sp.vel[i].y -= dt * 4;
        sp.arr[i * 3] += sp.vel[i].x * dt;
        sp.arr[i * 3 + 1] += sp.vel[i].y * dt;
        sp.arr[i * 3 + 2] += sp.vel[i].z * dt;
      }
      sp.pts.geometry.attributes.position.needsUpdate = true;
      sp.pts.material.opacity = Math.max(0, sp.life);
      if (sp.life <= 0) {
        this.scene.remove(sp.pts);
        sp.pts.geometry.dispose();
        sp.pts.material.dispose();
        this._sparkles.splice(s, 1);
      }
    }
  }
}

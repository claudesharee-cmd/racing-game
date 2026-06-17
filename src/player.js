import * as THREE from 'three';
import { CONFIG, ANIMALS } from './config.js';

// player.js builds the low-poly animal avatar and drives the LOCAL player's
// on-foot movement. Remote players reuse buildAvatar() but are positioned by
// the interpolation buffer in net/main rather than by input.
//
// To swap in a real CC0 GLTF model later, replace buildAvatar()'s procedural
// mesh with a GLTFLoader load (see assets/README.md) — keep the returned
// group's API (a Group you can position/rotate) the same.

export function buildAvatar(animalIndex = 0, name = 'Player') {
  const animal = ANIMALS[animalIndex % ANIMALS.length];
  const group = new THREE.Group();
  group.userData.animal = animal;

  const bodyMat = new THREE.MeshStandardMaterial({ color: animal.color, roughness: 0.8 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.8 });

  // Body
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 0.7, 4, 8), bodyMat);
  body.position.y = 1.0;
  body.castShadow = true;
  group.add(body);

  // Head
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 10), bodyMat);
  head.position.set(0, 1.9, 0.05);
  head.castShadow = true;
  group.add(head);

  // Ears (two cones) — gives each animal a silhouette.
  const earGeo = new THREE.ConeGeometry(0.18, 0.5, 6);
  for (const sx of [-1, 1]) {
    const ear = new THREE.Mesh(earGeo, bodyMat);
    ear.position.set(0.22 * sx, 2.35, 0.05);
    ear.castShadow = true;
    group.add(ear);
  }

  // Snout + eyes for a friendly face.
  const snout = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), bodyMat);
  snout.position.set(0, 1.82, 0.45);
  group.add(snout);
  const eyeGeo = new THREE.SphereGeometry(0.08, 8, 8);
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, darkMat);
    eye.position.set(0.18 * sx, 2.0, 0.42);
    group.add(eye);
  }

  // Legs (used for a little walking bounce).
  const legGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.6, 6);
  const legs = [];
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, bodyMat);
      leg.position.set(0.3 * sx, 0.3, 0.3 * sz);
      leg.castShadow = true;
      group.add(leg);
      legs.push(leg);
    }
  group.userData.legs = legs;
  group.userData.body = body;

  // Nametag billboard.
  const tag = makeNametag(name, animal.color);
  tag.position.set(0, 2.9, 0);
  group.add(tag);
  group.userData.tag = tag;

  return group;
}

// A canvas-textured sprite that always faces the camera (billboard).
export function makeNametag(text, color = 0xffffff) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const ctx = c.getContext('2d');
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // rounded background
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  roundRect(ctx, 6, 10, c.width - 12, c.height - 20, 14);
  ctx.fill();
  // colored underline accent
  ctx.fillStyle = '#' + new THREE.Color(color).getHexString();
  ctx.fillRect(20, c.height - 16, c.width - 40, 4);
  ctx.fillStyle = '#fff';
  ctx.fillText(text.slice(0, 14), c.width / 2, c.height / 2 - 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(3, 0.75, 1);
  sprite.renderOrder = 999;
  return sprite;
}

// Draw a rounded rectangle path on a 2D canvas context.
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// LocalPlayer: handles camera-relative on-foot movement + walk animation.
export class LocalPlayer {
  constructor(scene, world, animalIndex, name) {
    this.world = world;
    this.mesh = buildAvatar(animalIndex, name);
    this.name = name;
    this.animalIndex = animalIndex;
    scene.add(this.mesh);

    this.velocity = new THREE.Vector3();
    this.heading = 0; // facing angle (radians)
    this.speed = 0;
    this.mounted = null; // vehicle id when driving (visibility handled in main)
    this._walkPhase = 0;

    this.reset();
  }

  reset(pos) {
    const p = pos ?? new THREE.Vector3(0, 0, 0);
    this.mesh.position.set(p.x, this.world.groundHeight(p.x, p.z), p.z);
    this.velocity.set(0, 0, 0);
    this.speed = 0;
  }

  setVisible(v) {
    this.mesh.visible = v;
  }

  // dt seconds, input = { forward, turn } in [-1,1] (turn-to-steer). A/D rotate
  // the character's heading; W/S move forward/back along it. The chase camera
  // auto-trails this heading (see main.js), so turning swings the view behind
  // you — the same model the vehicle uses.
  update(dt, input) {
    if (!this.mesh.visible) return;

    // Turn (A = +1 = left, matching the heading convention forward=(sin,cos)).
    if (input.turn) this.heading += input.turn * CONFIG.foot.turnSpeed * dt;

    const moving = Math.abs(input.forward) > 0.001;
    if (moving) {
      const dir = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
      this.mesh.position.addScaledVector(dir, input.forward * CONFIG.foot.moveSpeed * dt);
      this.speed = CONFIG.foot.moveSpeed * Math.abs(input.forward);
      this._walkPhase += dt * 12;
    } else {
      this.speed = 0;
    }

    // Heading drives facing directly (no separate "face movement dir" smoothing).
    this.mesh.rotation.y = this.heading;

    this.world.clampToBounds(this.mesh.position, 11);
    this.world.collide(this.mesh.position, CONFIG.foot.radius + 0.3); // don't walk through obstacles
    // Stick to the ground (terrain / road deck).
    this.mesh.position.y = this.world.groundHeight(this.mesh.position.x, this.mesh.position.z);

    this._animate(dt, moving);
  }

  _animate(dt, walking) {
    const legs = this.mesh.userData.legs;
    const body = this.mesh.userData.body;
    if (walking) {
      // alternating leg swing + squash/bounce
      legs.forEach((leg, i) => {
        leg.rotation.x = Math.sin(this._walkPhase + (i % 2) * Math.PI) * 0.6;
      });
      body.position.y = 1.0 + Math.abs(Math.sin(this._walkPhase * 2)) * 0.08;
    } else {
      legs.forEach((leg) => (leg.rotation.x *= 0.8));
      // idle breathing
      body.position.y = 1.0 + Math.sin(performance.now() * 0.003) * 0.02;
    }
  }

  get position() {
    return this.mesh.position;
  }
}

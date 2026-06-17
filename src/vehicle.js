import * as THREE from 'three';
import { CONFIG } from './config.js';
import { makeNametag } from './player.js';

// vehicle.js builds procedural low-poly TWO-WHEELERS (bike / scooter / trike)
// and implements the arcade driving model for the one the local player mounts.
// Remote vehicles are just visual meshes positioned via interpolation.
//
// Swap-in note: replace buildVehicleMesh() with a GLTF load to use real CC0
// two-wheeler models; keep the returned Group + the dust emitter anchor.

const TYPES = ['bike', 'scooter', 'trike'];
const VEH_COLORS = [0xff4d4d, 0x4d7bff, 0xffc14d, 0x9b4dff, 0x4dffce, 0xff7ad1, 0x7CFC00, 0xffffff];

export function buildVehicleMesh(typeIndex = 0, colorIndex = 0) {
  const type = TYPES[typeIndex % TYPES.length];
  const color = VEH_COLORS[colorIndex % VEH_COLORS.length];
  const g = new THREE.Group();
  g.userData.type = type;

  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.3 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.7 });

  const wheelGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.28, 16);
  wheelGeo.rotateZ(Math.PI / 2);
  const makeWheel = (x, z) => {
    const w = new THREE.Mesh(wheelGeo, darkMat);
    w.position.set(x, 0.55, z);
    w.castShadow = true;
    return w;
  };

  // Frame
  const frame = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 2), bodyMat);
  frame.position.set(0, 0.85, 0);
  frame.castShadow = true;
  g.add(frame);

  // Seat
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.25, 0.8), darkMat);
  seat.position.set(0, 1.15, -0.4);
  g.add(seat);

  // Handlebars
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.12, 0.12), darkMat);
  bar.position.set(0, 1.3, 0.9);
  g.add(bar);

  // Wheels depend on type.
  if (type === 'trike') {
    g.add(makeWheel(0, 0.95));      // front
    g.add(makeWheel(-0.45, -0.95)); // rear left
    g.add(makeWheel(0.45, -0.95));  // rear right
  } else {
    g.add(makeWheel(0, 0.95));   // front
    g.add(makeWheel(0, -0.95));  // rear
    // scooter gets a wider deck
    if (type === 'scooter') {
      const deck = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 1.2), bodyMat);
      deck.position.set(0, 0.55, -0.1);
      g.add(deck);
    }
  }

  // Dust emitter anchor (rear).
  const anchor = new THREE.Object3D();
  anchor.position.set(0, 0.3, -1.1);
  g.add(anchor);
  g.userData.dustAnchor = anchor;

  return g;
}

// A hidden vehicle in the world: its mesh + claim state. The host is
// authoritative over `claimedBy`; clients render based on it.
export class HiddenVehicle {
  constructor(scene, id, typeIndex, colorIndex, position, heading = 0) {
    this.id = id;
    this.typeIndex = typeIndex;
    this.colorIndex = colorIndex;
    this.claimedBy = null; // peerId of rider, or null
    this.mesh = buildVehicleMesh(typeIndex, colorIndex);
    this.mesh.position.copy(position);
    this.mesh.rotation.y = heading;
    scene.add(this.mesh);

    // "Found!" sparkle anchor + a soft glow ring shown when nearby.
    this.glow = new THREE.Mesh(
      new THREE.RingGeometry(1.4, 2.0, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffe27a, transparent: true, opacity: 0, side: THREE.DoubleSide })
    );
    this.glow.position.y = 0.05;
    this.mesh.add(this.glow);

    // A soft waypoint BEACON (light beam + floating diamond) so an undiscovered
    // bike can be spotted from a distance — tones the hunt down from "needle in
    // a haystack" to "head toward the marker, then poke through the cover".
    const beaconColor = VEH_COLORS[colorIndex % VEH_COLORS.length];
    this.beacon = new THREE.Group();
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.6, 1.2, 26, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: beaconColor, transparent: true, opacity: 0.34,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    beam.position.y = 13;
    this._beaconDiamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(1.6, 0),
      new THREE.MeshBasicMaterial({ color: beaconColor })
    );
    this._beaconDiamond.position.y = 28;
    this.beacon.add(beam, this._beaconDiamond);
    this.mesh.add(this.beacon);
  }

  setNearbyHint(on) {
    // Pulse the glow ring when a player is within hint range and it's unclaimed.
    const target = on && !this.claimedBy ? 0.55 : 0;
    this.glow.material.opacity += (target - this.glow.material.opacity) * 0.15;
    if (on && !this.claimedBy) {
      this.glow.scale.setScalar(1 + Math.sin(performance.now() * 0.006) * 0.12);
    }
  }

  // Show the beacon only while the bike is still hidden (not yet discovered and
  // not claimed). `dist` lets callers fade it out beyond beaconRange.
  updateBeacon(visible, dist = 0) {
    const show = visible && !this.discovered && !this.claimedBy;
    this.beacon.visible = show;
    if (show) {
      const t = performance.now() * 0.001;
      this._beaconDiamond.position.y = 28 + Math.sin(t * 2) * 1.2; // bob
      this._beaconDiamond.rotation.y = t;
      // fade with distance so far beacons are faint, near ones obvious
      const a = THREE.MathUtils.clamp(1 - dist / CONFIG.proximity.beaconRange, 0.15, 1);
      this._beaconDiamond.material.opacity = a;
      this._beaconDiamond.material.transparent = a < 1;
    }
  }

  setVisible(v) { this.mesh.visible = v; }
}

// The locally-driven vehicle controller (arcade model). Wraps a HiddenVehicle's
// mesh once mounted and integrates throttle/steer/handbrake.
export class VehicleController {
  constructor(mesh, world) {
    this.mesh = mesh;
    this.world = world;
    this.speed = 0;        // signed scalar along heading
    this.heading = mesh.rotation.y;
    this.velocity = new THREE.Vector3();
  }

  syncFromMesh() {
    this.heading = this.mesh.rotation.y;
    this.speed = 0;
  }

  update(dt, input, controlsEnabled) {
    const c = CONFIG.vehicle;
    if (controlsEnabled) {
      // Accelerate / brake / reverse.
      if (input.throttle > 0) {
        this.speed += c.accel * dt;
      } else if (input.throttle < 0) {
        if (this.speed > 0) this.speed -= c.brakeForce * dt; // braking
        else this.speed -= c.accel * 0.6 * dt;               // reversing
      } else {
        // passive drag toward 0
        this.speed -= Math.sign(this.speed) * c.drag * dt * 6;
        if (Math.abs(this.speed) < 0.05) this.speed = 0;
      }
      if (input.handbrake) this.speed *= 1 - Math.min(1, dt * 4);

      this.speed = THREE.MathUtils.clamp(this.speed, -c.reverseSpeed, c.maxSpeed);

      // Steering scales with speed (can't turn in place), reverses in reverse.
      const speedFactor = THREE.MathUtils.clamp(Math.abs(this.speed) / 8, 0, 1);
      const steerDir = this.speed >= 0 ? 1 : -1;
      this.heading += input.steer * c.steerSpeed * dt * speedFactor * steerDir;
    } else {
      this.speed *= 1 - Math.min(1, dt * 4); // locked during countdown
    }

    // Integrate position along heading.
    const dir = new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
    this.mesh.position.addScaledVector(dir, this.speed * dt);
    this.mesh.rotation.y = this.heading;

    // Solid obstacles: push out and scrub speed on impact (so you don't tunnel
    // through trees/rocks and don't stick to them either).
    const beforeX = this.mesh.position.x, beforeZ = this.mesh.position.z;
    this.world.collide(this.mesh.position, 1.3);
    const pushed = Math.hypot(this.mesh.position.x - beforeX, this.mesh.position.z - beforeZ);
    if (pushed > 0.02) this.speed *= 1 - Math.min(0.6, pushed * 0.5);

    // Follow the ground (terrain / raised road deck), smoothed so hills/bridge
    // don't snap the bike. Pitch slightly to match the slope for feel.
    const gh = this.world.groundHeight(this.mesh.position.x, this.mesh.position.z);
    this.mesh.position.y += (gh - this.mesh.position.y) * Math.min(1, dt * 10);
    const ahead = this.world.groundHeight(this.mesh.position.x + dir.x * 2, this.mesh.position.z + dir.z * 2);
    const slope = Math.atan2(ahead - gh, 2);
    this.mesh.rotation.x = THREE.MathUtils.lerp(this.mesh.rotation.x, -slope, Math.min(1, dt * 6));

    // Lean into turns for juice.
    this.mesh.rotation.z = THREE.MathUtils.lerp(
      this.mesh.rotation.z,
      -input.steer * 0.25 * THREE.MathUtils.clamp(this.speed / 20, 0, 1),
      Math.min(1, dt * 8)
    );

    // Spin wheels visually based on speed.
    this._spinWheels(dt);

    this.world.clampToBounds(this.mesh.position, 11);
  }

  _spinWheels() {
    // wheels are the dark cylinders; rotate them around X via their own matrix.
    // (Cheap approximation: rotate whole-mesh children tagged as wheels would be
    // ideal, but a subtle body bob reads fine for arcade.)
  }

  get position() { return this.mesh.position; }
  get speedKmh() { return Math.abs(this.speed) * 3.6 * 0.7; } // arcade-y display
}

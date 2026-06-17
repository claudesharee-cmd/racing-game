import * as THREE from 'three';
import { CONFIG } from './config.js';

// track.js builds the racetrack from host-authoritative layout DATA so every
// client renders an identical course (the CRITICAL SYNC RULE). The host calls
// generateTrackData() once, puts the result in the broadcast layout, and every
// client (host included) builds the Track from that same data.
//
// A Track is a Catmull-Rom spline through control points. From it we build:
//   - a visible road ribbon that hugs the terrain,
//   - edge barrier posts,
//   - START / FINISH gates and N ORDERED checkpoint gates,
// and we expose the trigger-volume data the race state machine validates against.

// ── Host-only: generate the deterministic course layout from a seeded RNG. ──
// Returns { points:[[x,z]...], width, start:[x,y,z], finish:[x,y,z],
//           checkpoints:[{p:[x,y,z], dir:[dx,dz]}...] }.
// heightAt(x,z) lets checkpoints/start/finish sit on the ground.
export function generateTrackData(controlPointsXZ, heightAt = () => 0, bridge = null) {
  const width = CONFIG.track.width;
  const pts3 = controlPointsXZ.map(([x, z]) => new THREE.Vector3(x, 0, z));
  const curve = new THREE.CatmullRomCurve3(pts3, false, 'catmullrom', 0.5);

  // y = terrain height + bridge lift (so the deck rises over the bridge span).
  const liftY = (x, z, u, extra = 0) => heightAt(x, z) + bridgeLift(u, bridge) + extra;

  const startP = curve.getPointAt(0);
  const finishP = curve.getPointAt(1);

  const n = CONFIG.race.checkpointCount;
  const checkpoints = [];
  for (let i = 0; i < n; i++) {
    // Evenly spaced strictly between START (u=0) and FINISH (u=1).
    const u = (i + 1) / (n + 1);
    const p = curve.getPointAt(u);
    const t = curve.getTangentAt(u).setY(0).normalize();
    checkpoints.push({ p: [p.x, liftY(p.x, p.z, u), p.z], dir: [t.x, t.z], u });
  }

  return {
    points: controlPointsXZ.map(([x, z]) => [x, z]),
    width,
    bridge,
    start: [startP.x, liftY(startP.x, startP.z, 0), startP.z],
    finish: [finishP.x, liftY(finishP.x, finishP.z, 1), finishP.z],
    checkpoints,
  };
}

// Smooth hump that raises the road over the bridge's u-range (0 elsewhere).
export function bridgeLift(u, bridge) {
  if (!bridge || u < bridge.u0 || u > bridge.u1) return 0;
  const t = (u - bridge.u0) / (bridge.u1 - bridge.u0); // 0..1 across the span
  return bridge.height * Math.sin(Math.PI * t); // smooth rise + fall
}

export class Track {
  // layout: the broadcast world layout (uses layout.track + layout.checkpoints +
  // layout.start + layout.finish). heightAt: terrain sampler (flat => 0).
  constructor(scene, layout, heightAt = () => 0) {
    this.scene = scene;
    this.heightAt = heightAt;
    this.group = new THREE.Group();
    scene.add(this.group);

    this.width = layout.track.width;
    this.bridge = layout.bridge || null;
    this.points = layout.track.points.map(([x, z]) => new THREE.Vector3(x, 0, z));
    this.curve = new THREE.CatmullRomCurve3(this.points, false, 'catmullrom', 0.5);
    this.length = this.curve.getLength();
    // Cached polyline for cheap distance queries (scatter corridor, minimap).
    this._poly = this.curve.getSpacedPoints(Math.max(120, Math.floor(this.length / 5)));

    this.start = arr2vec(layout.start);
    this.finish = arr2vec(layout.finish);
    // Ordered checkpoint trigger volumes.
    this.checkpoints = layout.checkpoints.map((c, i) => ({
      index: i,
      pos: arr2vec(c.p),
      dir: new THREE.Vector3(c.dir[0], 0, c.dir[1]).normalize(),
    }));

    this._buildRoad();
    this._buildBarriers();
    if (this.bridge) this._buildBridge();
    this._buildStartFinish();
    this._buildCheckpointGates();
  }

  // Elevation added on top of terrain (the bridge deck rises here).
  elevation(u) { return bridgeLift(u, this.bridge); }

  // ── Visible road ribbon following the spline + terrain. ──
  _buildRoad() {
    const samples = Math.max(200, Math.floor(this.length / 2));
    const half = this.width / 2;
    const positions = [];
    const indices = [];
    const uvs = [];
    let runLen = 0;
    let prev = null;

    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const p = this.curve.getPointAt(u);
      const t = this.curve.getTangentAt(u).setY(0).normalize();
      const side = new THREE.Vector3(-t.z, 0, t.x); // left perpendicular
      const lx = p.x + side.x * half, lz = p.z + side.z * half;
      const rx = p.x - side.x * half, rz = p.z - side.z * half;
      const lift = this.elevation(u);
      positions.push(lx, this.heightAt(lx, lz) + 0.08 + lift, lz);
      positions.push(rx, this.heightAt(rx, rz) + 0.08 + lift, rz);
      if (prev) runLen += p.distanceTo(prev);
      prev = p.clone();
      uvs.push(0, runLen / 6, 1, runLen / 6);
      if (i < samples) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const road = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ map: makeRoadTexture(), roughness: 0.95, color: 0xffffff })
    );
    road.receiveShadow = true;
    this.group.add(road);
    this.roadMesh = road;
  }

  // ── Edge barrier posts (instanced, cheap). ──
  _buildBarriers() {
    const half = this.width / 2 + 0.4;
    const spacing = 9; // units between posts
    const count = Math.max(2, Math.floor(this.length / spacing));
    const total = count * 2;
    const geo = new THREE.BoxGeometry(0.4, 1.1, 0.4);
    const mat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.7 });
    const posts = new THREE.InstancedMesh(geo, mat, total);
    posts.castShadow = true;
    const m = new THREE.Matrix4();
    const up = new THREE.Quaternion();
    let idx = 0;
    for (let i = 0; i < count; i++) {
      const u = i / count;
      const p = this.curve.getPointAt(u);
      const t = this.curve.getTangentAt(u).setY(0).normalize();
      const side = new THREE.Vector3(-t.z, 0, t.x);
      const lift = this.elevation(u);
      for (const s of [1, -1]) {
        const x = p.x + side.x * half * s;
        const z = p.z + side.z * half * s;
        m.compose(new THREE.Vector3(x, this.heightAt(x, z) + 0.55 + lift, z), up, new THREE.Vector3(1, 1, 1));
        posts.setMatrixAt(idx++, m);
      }
    }
    posts.count = idx;
    this.group.add(posts);
  }

  // Signature feature: a raised bridge deck (the road already rises here) with
  // support pylons down to the ground and side trusses.
  _buildBridge() {
    const b = this.bridge;
    const half = this.width / 2;
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x8a6b4a, roughness: 0.9 });
    const pylonMat = new THREE.MeshStandardMaterial({ color: 0x6f5740, roughness: 0.95 });
    const grp = new THREE.Group();

    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const u = b.u0 + (b.u1 - b.u0) * (i / steps);
      const p = this.curve.getPointAt(u);
      const lift = this.elevation(u);
      const groundY = this.heightAt(p.x, p.z);
      const deckY = groundY + lift;
      if (lift < 1.5) continue; // only build supports where it's actually raised
      const t = this.curve.getTangentAt(u).setY(0).normalize();
      const side = new THREE.Vector3(-t.z, 0, t.x);
      // two pylons (left/right) from ground up to the deck
      for (const s of [1, -1]) {
        const x = p.x + side.x * half * s;
        const z = p.z + side.z * half * s;
        const colH = deckY - groundY + 1;
        const col = new THREE.Mesh(new THREE.BoxGeometry(1.1, colH, 1.1), pylonMat);
        col.position.set(x, groundY + colH / 2, z);
        col.castShadow = true;
        grp.add(col);
      }
      // deck underside slab
      const slab = new THREE.Mesh(new THREE.BoxGeometry(this.width + 1, 0.6, 5), deckMat);
      slab.position.set(p.x, deckY - 0.4, p.z);
      slab.rotation.y = Math.atan2(t.x, t.z);
      slab.castShadow = slab.receiveShadow = true;
      grp.add(slab);
    }
    this.group.add(grp);
  }

  _buildStartFinish() {
    const startDir = this.curve.getTangentAt(0).setY(0).normalize();
    const finishDir = this.curve.getTangentAt(1).setY(0).normalize();
    this.group.add(this._gate(this.start, startDir, 0x3bd16f, null));
    const fg = this._gate(this.finish, finishDir, 0xff5d5d, null);
    this.group.add(fg);
    this._addFinishFlag(fg, this.finish);
  }

  _buildCheckpointGates() {
    this._cpGates = [];
    for (const cp of this.checkpoints) {
      const gate = this._gate(cp.pos, cp.dir, 0x4dd0ff, String(cp.index + 1));
      this.group.add(gate);
      // Ground ring used as a passed/next indicator.
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(this.width * 0.5, this.width * 0.5 + 1.2, 28).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0x4dd0ff, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
      );
      ring.position.set(cp.pos.x, cp.pos.y + 0.05, cp.pos.z);
      this.group.add(ring);
      this._cpGates.push({ gate, ring });
    }
  }

  // A gate (two posts + beam) oriented perpendicular to travel `dir`. If
  // `label` is set, a number panel hangs on the beam (checkpoints).
  _gate(pos, dir, color, label) {
    const g = new THREE.Group();
    const yaw = Math.atan2(dir.x, dir.z);
    g.position.set(pos.x, pos.y, pos.z); // pos.y already includes terrain + bridge lift
    g.rotation.y = yaw;

    const span = this.width + 2;
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5 });
    const postGeo = new THREE.BoxGeometry(0.9, 7, 0.9);
    for (const sx of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, mat);
      post.position.set((span / 2) * sx, 3.5, 0);
      post.castShadow = true;
      g.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span + 0.9, 1, 0.9), mat);
    beam.position.set(0, 7, 0);
    g.add(beam);

    if (label) {
      const panel = makeLabelSprite(label);
      panel.position.set(0, 7, 0);
      g.add(panel);
    }
    return g;
  }

  _addFinishFlag(gate, pos) {
    const w = 4, h = 2.4;
    const geo = new THREE.PlaneGeometry(w, h, 10, 6);
    const flag = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ map: makeCheckerTexture(), side: THREE.DoubleSide, roughness: 0.9 })
    );
    flag.position.set(0, 6, 0);
    gate.add(flag);
    this._flag = flag;
    this._flagBase = geo.attributes.position.array.slice();
  }

  // Visual state: dim passed checkpoints, pulse the next one.
  setCheckpointVisualState(nextIndex) {
    if (!this._cpGates) return;
    for (let i = 0; i < this._cpGates.length; i++) {
      const { ring } = this._cpGates[i];
      if (i < nextIndex) { ring.material.color.set(0x3bd16f); ring.material.opacity = 0.18; }      // passed
      else if (i === nextIndex) { ring.material.color.set(0xffd24d); ring.material.opacity = 0.85; } // next
      else { ring.material.color.set(0x4dd0ff); ring.material.opacity = 0.4; }                       // upcoming
    }
  }

  update(_dt, elapsed) {
    if (this._flag) {
      const pos = this._flag.geometry.attributes.position;
      const base = this._flagBase;
      for (let i = 0; i < pos.count; i++) {
        const x = base[i * 3];
        pos.array[i * 3 + 2] = Math.sin(x * 1.5 + elapsed * 6) * 0.35 * ((x + 2) / 4);
      }
      pos.needsUpdate = true;
    }
    // Pulse the "next checkpoint" ring.
    if (this._cpGates && this._nextRing != null) {
      const r = this._cpGates[this._nextRing]?.ring;
      if (r) r.scale.setScalar(1 + Math.sin(elapsed * 5) * 0.06);
    }
  }

  setNextRing(i) { this._nextRing = i; }

  // Min XZ distance from a point to the track polyline (approximate, cheap).
  distanceToTrack(x, z) {
    let best = Infinity;
    for (const p of this._poly) {
      const dx = p.x - x, dz = p.z - z;
      const d = dx * dx + dz * dz;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  // 2D polyline of the track for the minimap.
  minimapPoints() { return this._poly.map((p) => ({ x: p.x, z: p.z })); }

  // Ground height of the road SURFACE at (x,z): terrain + bridge lift when over
  // the road, else plain terrain. Lets vehicles ride the raised bridge deck.
  surfaceHeightAt(x, z) {
    let best = Infinity, bi = 0;
    for (let i = 0; i < this._poly.length; i++) {
      const p = this._poly[i];
      const dx = p.x - x, dz = p.z - z, d = dx * dx + dz * dz;
      if (d < best) { best = d; bi = i; }
    }
    const terr = this.heightAt(x, z);
    if (Math.sqrt(best) > this.width / 2 + 1.5) return terr; // off the road
    const u = bi / (this._poly.length - 1);
    return terr + this.elevation(u);
  }

  // Spawn players just BEHIND the start gate (opposite the first travel dir) so
  // crossing START at GO arms the timer.
  spawnPoint(index, total) {
    const dir = this.curve.getTangentAt(0).setY(0).normalize();
    const back = dir.clone().multiplyScalar(-9); // 9 units behind start
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const offset = ((index - (total - 1) / 2) * 3); // spread across the road
    const x = this.start.x + back.x + side.x * offset;
    const z = this.start.z + back.z + side.z * offset;
    return new THREE.Vector3(x, this.heightAt(x, z), z);
  }

  dispose() {
    this.scene.remove(this.group);
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((mm) => mm.dispose());
    });
  }
}

// ── helpers ──
function arr2vec(a) { return new THREE.Vector3(a[0], a[1], a[2]); }

function makeRoadTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3a3a42'; ctx.fillRect(0, 0, 64, 128);
  // dashed centre line
  ctx.fillStyle = '#e8d36b';
  for (let y = 8; y < 128; y += 32) ctx.fillRect(30, y, 4, 16);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeCheckerTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const n = 8;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      ctx.fillStyle = (x + y) % 2 ? '#111' : '#fff';
      ctx.fillRect((x * 64) / n, (y * 64) / n, 64 / n, 64 / n);
    }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeLabelSprite(text) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(13,23,38,0.9)';
  ctx.beginPath(); ctx.arc(64, 64, 56, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#4dd0ff'; ctx.lineWidth = 6; ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 64px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 64, 70);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true, transparent: true }));
  sprite.scale.set(3, 3, 1);
  return sprite;
}

import * as THREE from 'three';
import { CONFIG } from './config.js';

// world.js builds the environment that is derived from the host-authoritative
// SEED (so every client is identical): heightmap terrain with hills + a lake,
// 2-3 colour-coded biomes, biome-aware foliage, landmark props, and the world
// boundary. Everything sits on heightAt(x,z) — the single ground-height source.
//
// groundHeight(x,z) additionally returns the ROAD deck height when over the
// track (so vehicles ride the bridge instead of the terrain beneath it).

const BIOMES = {
  MEADOW:   { ground: 0xa6cf63, tree: 0x7fbf4a, density: 0.25, rocks: 0.1 },
  FOREST:   { ground: 0x5d8f3e, tree: 0x3f8f4f, density: 1.0,  rocks: 0.2 },
  HIGHLAND: { ground: 0x9a8d6f, tree: 0x6f8a52, density: 0.18, rocks: 1.0 },
};
const WATER_LEVEL = -3;

export class World {
  constructor(sceneManager) {
    this.sm = sceneManager;
    this.scene = sceneManager.scene;
    this.size = CONFIG.worldSize;
    this.half = this.size / 2;

    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.scatter = new THREE.Group();
    this.props = new THREE.Group();
    this.group.add(this.scatter, this.props);

    this._track = null;
    this._lake = { x: -330, z: 250, r: 130, depth: 16 };

    // Solid obstacles (trees/rocks/landmarks) as XZ cylinder colliders, indexed
    // into a uniform spatial grid for cheap per-frame resolution.
    this.colliders = [];
    this._grid = null;
    this._cellSize = 12;

    this._buildBoundary();
    this.buildTerrain(20240617); // default seed so the menu backdrop has terrain
  }

  // ── Deterministic heightmap ───────────────────────────────────────────────
  buildTerrain(seed) {
    this._seed = seed >>> 0;
    this._noise = makeValueNoise(this._seed);

    // (Re)build the displaced, vertex-coloured ground mesh.
    if (this.ground) { this.group.remove(this.ground); this.ground.geometry.dispose(); }
    const segs = 200;
    const geo = new THREE.PlaneGeometry(this.size, this.size, segs, segs);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = [];
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const h = this.heightAt(x, z);
      pos.setY(i, h);
      const b = this.biomeAt(x, z);
      c.set(b.ground);
      if (h < WATER_LEVEL + 1) c.lerp(new THREE.Color(0x6b5b3f), 0.5); // muddy lakebed
      else if (h > 24) c.lerp(new THREE.Color(0xffffff), Math.min(0.4, (h - 24) / 40)); // snowy peaks
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: false });
    this.ground = new THREE.Mesh(geo, mat);
    this.ground.receiveShadow = true;
    this.group.add(this.ground);

    // Water plane (only visible where terrain dips below it, i.e. the lake).
    if (!this.water) {
      const wgeo = new THREE.PlaneGeometry(this.size, this.size).rotateX(-Math.PI / 2);
      const wmat = new THREE.MeshStandardMaterial({
        color: 0x3f7fa6, transparent: true, opacity: 0.78, roughness: 0.25, metalness: 0.1,
      });
      this.water = new THREE.Mesh(wgeo, wmat);
      this.group.add(this.water);
    }
    this.water.position.y = WATER_LEVEL;
  }

  heightAt(x, z) {
    const n = this._noise;
    if (!n) return 0;
    const big = n(x / 240 + 100, z / 240 + 100);   // broad rolling hills
    const med = n(x / 95 + 50, z / 95 + 50);        // medium bumps
    let h = (big * big) * 30 + med * 6;             // gentle, with occasional highland peaks
    // Carve the lake basin.
    const lk = this._lake;
    const d = Math.hypot(x - lk.x, z - lk.z);
    if (d < lk.r) { const f = 1 - d / lk.r; h -= f * f * (lk.depth + 8); }
    return h;
  }

  biomeAt(x, z) {
    const n = this._noise;
    if (!n) return BIOMES.FOREST;
    const b = n(x / 540 + 5, z / 540 + 5); // organic large-scale blobs
    if (b < 0.42) return BIOMES.MEADOW;
    if (b < 0.72) return BIOMES.FOREST;
    return BIOMES.HIGHLAND;
  }

  // Ground height for entities: the ROAD deck when over the track (so vehicles
  // ride the raised bridge), otherwise raw terrain.
  setTrack(track) { this._track = track; }
  groundHeight(x, z) {
    return this._track ? this._track.surfaceHeightAt(x, z) : this.heightAt(x, z);
  }

  // ── Boundary cliffs ───────────────────────────────────────────────────────
  _buildBoundary() {
    const h = 44, t = 16;
    const mat = new THREE.MeshStandardMaterial({ color: 0x6f5b46, roughness: 1, flatShading: true });
    const make = (w, d, x, z) => {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      wall.position.set(x, h / 2 - 4, z);
      wall.receiveShadow = wall.castShadow = true;
      this.group.add(wall);
    };
    const s = this.size;
    make(s + t, t, 0, -this.half);
    make(s + t, t, 0, this.half);
    make(t, s + t, -this.half, 0);
    make(t, s + t, this.half, 0);
  }

  // ── Biome-aware scatter (foliage + rocks), following terrain ──────────────
  buildScatter(track, seed = 1337) {
    while (this.scatter.children.length) {
      const c = this.scatter.children.pop();
      c.geometry?.dispose?.();
    }
    // buildScatter runs first per layout, so reset the collider list here. The
    // grid is rebuilt by finalizeColliders() after landmarks are placed too.
    this.colliders.length = 0;
    this._grid = null;
    const rng = mulberry32(seed ^ 0x5eed);
    const corridor = track.width / 2 + 6;

    const trunkGeo = new THREE.CylinderGeometry(0.4, 0.55, 3, 6);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 1 });
    const canopyGeo = new THREE.ConeGeometry(2.6, 5, 7);
    // Per-instance colour lets one InstancedMesh hold all biome tree colours.
    const canopyMat = new THREE.MeshStandardMaterial({ roughness: 1, vertexColors: false });

    const treeMax = Math.floor((this.size * this.size) / 520);
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeMax);
    const canopies = new THREE.InstancedMesh(canopyGeo, canopyMat, treeMax);
    canopies.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(treeMax * 3), 3);
    trunks.castShadow = canopies.castShadow = true;

    const m = new THREE.Matrix4(); const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0); const col = new THREE.Color();
    let placed = 0, guard = 0;
    while (placed < treeMax && guard++ < treeMax * 10) {
      const x = (rng() - 0.5) * this.size * 0.95;
      const z = (rng() - 0.5) * this.size * 0.95;
      const y = this.heightAt(x, z);
      if (y < WATER_LEVEL + 1) continue;              // not in the lake
      if (track.distanceToTrack(x, z) < corridor) continue;
      const biome = this.biomeAt(x, z);
      if (rng() > biome.density) continue;            // biome controls density
      const scale = 0.7 + rng() * 1.0;
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      m.compose(new THREE.Vector3(x, y + 1.5 * scale, z), q, new THREE.Vector3(scale, scale, scale));
      trunks.setMatrixAt(placed, m);
      m.compose(new THREE.Vector3(x, y + 5.5 * scale, z), q, new THREE.Vector3(scale, scale, scale));
      canopies.setMatrixAt(placed, m);
      col.set(biome.tree).offsetHSL(0, 0, (rng() - 0.5) * 0.08);
      canopies.setColorAt(placed, col);
      this.colliders.push({ x, z, r: 0.7 * scale }); // solid trunk
      placed++;
    }
    trunks.count = canopies.count = placed;
    canopies.instanceColor.needsUpdate = true;
    this.scatter.add(trunks, canopies);

    // Rocks (denser in highland).
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x8a8d92, roughness: 1, flatShading: true });
    const rockMax = Math.floor(treeMax * 0.5);
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockMax);
    rocks.castShadow = true;
    let rp = 0, rg = 0;
    while (rp < rockMax && rg++ < rockMax * 10) {
      const x = (rng() - 0.5) * this.size * 0.95;
      const z = (rng() - 0.5) * this.size * 0.95;
      const y = this.heightAt(x, z);
      if (y < WATER_LEVEL + 1) continue;
      if (track.distanceToTrack(x, z) < corridor) continue;
      if (rng() > this.biomeAt(x, z).rocks) continue;
      const scale = 0.5 + rng() * 1.8;
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      m.compose(new THREE.Vector3(x, y + scale * 0.4, z), q, new THREE.Vector3(scale, scale * 0.7, scale));
      rocks.setMatrixAt(rp++, m);
      this.colliders.push({ x, z, r: scale * 0.85 }); // solid rock
    }
    rocks.count = rp;
    this.scatter.add(rocks);
  }

  // ── Landmark props: rock formations, a ruin/shed cluster, fences, signposts,
  // ramps. Small counts (not instanced) but visually distinct. Deterministic.
  buildLandmarks(track, seed = 1337) {
    while (this.props.children.length) {
      const c = this.props.children.pop();
      c.traverse?.((o) => o.geometry?.dispose?.());
    }
    const rng = mulberry32(seed ^ 0x1abe11);
    const onLand = (x, z) => this.heightAt(x, z) > WATER_LEVEL + 1 && track.distanceToTrack(x, z) > track.width / 2 + 8;
    const place = (x, z) => new THREE.Vector3(x, this.heightAt(x, z), z);

    // 2 big rock formations.
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x80838a, roughness: 1, flatShading: true });
    for (let f = 0; f < 2; f++) {
      let cx, cz, ok = false, guard = 0;
      while (!ok && guard++ < 40) { cx = (rng() - 0.5) * this.size * 0.8; cz = (rng() - 0.5) * this.size * 0.8; ok = onLand(cx, cz); }
      const g = new THREE.Group();
      for (let i = 0; i < 6; i++) {
        const s = 4 + rng() * 8;
        const r = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), rockMat);
        const p = place(cx + (rng() - 0.5) * 22, cz + (rng() - 0.5) * 22);
        r.position.set(p.x, p.y + s * 0.3, p.z);
        r.rotation.set(rng(), rng(), rng());
        r.castShadow = r.receiveShadow = true;
        g.add(r);
        this.colliders.push({ x: p.x, z: p.z, r: s * 0.8 });
      }
      this.props.add(g);
    }

    // A small ruin / shed cluster.
    {
      let cx, cz, ok = false, guard = 0;
      while (!ok && guard++ < 40) { cx = (rng() - 0.5) * this.size * 0.7; cz = (rng() - 0.5) * this.size * 0.7; ok = onLand(cx, cz); }
      const wallMat = new THREE.MeshStandardMaterial({ color: 0xb9a07a, roughness: 1 });
      const roofMat = new THREE.MeshStandardMaterial({ color: 0x8a4b32, roughness: 1 });
      for (let i = 0; i < 4; i++) {
        const p = place(cx + (rng() - 0.5) * 30, cz + (rng() - 0.5) * 30);
        const w = 5 + rng() * 3, h = 4 + rng() * 2;
        const hut = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), wallMat);
        body.position.y = h / 2; body.castShadow = body.receiveShadow = true;
        const roof = new THREE.Mesh(new THREE.ConeGeometry(w * 0.85, 3, 4), roofMat);
        roof.position.y = h + 1.5; roof.rotation.y = Math.PI / 4; roof.castShadow = true;
        hut.add(body, roof);
        hut.position.set(p.x, p.y, p.z);
        hut.rotation.y = rng() * Math.PI;
        this.props.add(hut);
        this.colliders.push({ x: p.x, z: p.z, r: w * 0.6 });
      }
    }

    // A few fences + signposts near the action.
    const postMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 1 });
    for (let f = 0; f < 3; f++) {
      let cx, cz, ok = false, guard = 0;
      while (!ok && guard++ < 40) { cx = (rng() - 0.5) * this.size * 0.8; cz = (rng() - 0.5) * this.size * 0.8; ok = onLand(cx, cz); }
      const dir = rng() * Math.PI;
      const fence = new THREE.Group();
      for (let i = 0; i < 6; i++) {
        const x = cx + Math.cos(dir) * i * 3, z = cz + Math.sin(dir) * i * 3;
        const p = place(x, z);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2, 0.3), postMat);
        post.position.set(p.x, p.y + 1, p.z); post.castShadow = true;
        fence.add(post);
        this.colliders.push({ x: p.x, z: p.z, r: 0.5 });
      }
      this.props.add(fence);
    }
  }

  // Build occluding cover around each hidden vehicle so it can't be seen from
  // spawn or a distance — players must explore and home in via the radar. Each
  // `vehicles[i].hide` type gets a deliberate hiding-spot prop. Deterministic.
  buildVehicleCover(vehicles, seed = 1337) {
    if (!this.hideProps) { this.hideProps = new THREE.Group(); this.group.add(this.hideProps); }
    while (this.hideProps.children.length) {
      const c = this.hideProps.children.pop();
      c.traverse?.((o) => o.geometry?.dispose?.());
    }
    const rng = mulberry32(seed ^ 0xc0ffee);
    for (const v of vehicles) {
      const [x, , z] = v.pos;
      const y = this.heightAt(x, z);
      this.hideProps.add(this._coverProp(v.hide || 'rocks', x, y, z, rng));
    }
  }

  // A single cover prop centred on (x,y,z) that surrounds/encloses the bike.
  _coverProp(type, x, y, z, rng) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const add = (mesh) => { mesh.castShadow = true; mesh.receiveShadow = true; g.add(mesh); };

    if (type === 'shed') {
      const wallMat = new THREE.MeshStandardMaterial({ color: 0xb39a72, roughness: 1 });
      const roofMat = new THREE.MeshStandardMaterial({ color: 0x7d4a30, roughness: 1 });
      const W = 6.5, H = 4.5, T = 0.4;
      // back + two sides + a front with a doorway gap (so the bike is inside).
      add(box(W, H, T, 0, H / 2, -W / 2, wallMat));
      add(box(T, H, W, -W / 2, H / 2, 0, wallMat));
      add(box(T, H, W, W / 2, H / 2, 0, wallMat));
      add(box(W * 0.32, H, T, -W * 0.34, H / 2, W / 2, wallMat)); // front-left
      add(box(W * 0.32, H, T, W * 0.34, H / 2, W / 2, wallMat));  // front-right
      const roof = new THREE.Mesh(new THREE.ConeGeometry(W * 0.85, 2.6, 4), roofMat);
      roof.position.y = H + 1.1; roof.rotation.y = Math.PI / 4; add(roof);
    } else if (type === 'tent') {
      const mat = new THREE.MeshStandardMaterial({ color: 0x4f7d57, roughness: 1, side: THREE.DoubleSide });
      const tent = new THREE.Mesh(new THREE.ConeGeometry(5, 6, 5), mat);
      tent.position.y = 3; add(tent);
    } else if (type === 'trees') {
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 1 });
      const canopyMat = new THREE.MeshStandardMaterial({ color: 0x2f6f3a, roughness: 1 });
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + rng();
        const r = 3 + rng() * 1.2;
        const tx = Math.cos(a) * r, tz = Math.sin(a) * r;
        const sc = 1.1 + rng() * 0.5;
        add(cyl(0.4 * sc, 3 * sc, tx, 1.5 * sc, tz, trunkMat));
        const can = new THREE.Mesh(new THREE.ConeGeometry(2.8 * sc, 5.5 * sc, 7), canopyMat);
        can.position.set(tx, 5.5 * sc, tz); add(can);
      }
    } else if (type === 'cave') {
      // a chunky rock overhang/dome over the bike
      const mat = new THREE.MeshStandardMaterial({ color: 0x7c7f86, roughness: 1, flatShading: true });
      const dome = new THREE.Mesh(new THREE.DodecahedronGeometry(5.5, 0), mat);
      dome.position.y = 3.2; dome.scale.set(1.3, 0.9, 1.3); add(dome);
      add(box(2, 5, 2, -3.5, 2.5, 2, mat));
      add(box(2, 5, 2, 3.5, 2.5, -2, mat));
    } else { // 'rocks' — a tight ring of boulders taller than the bike
      const mat = new THREE.MeshStandardMaterial({ color: 0x83868d, roughness: 1, flatShading: true });
      const n = 6;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rng() * 0.3;
        if (i === 0) continue; // small gap to walk in
        const r = 3.4;
        const s = 3 + rng() * 1.8;
        const rk = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), mat);
        rk.position.set(Math.cos(a) * r, s * 0.5, Math.sin(a) * r);
        rk.rotation.set(rng(), rng(), rng()); add(rk);
      }
    }
    return g;
  }

  clampToBounds(vec, margin = 8) {
    const lim = this.half - margin;
    vec.x = THREE.MathUtils.clamp(vec.x, -lim, lim);
    vec.z = THREE.MathUtils.clamp(vec.z, -lim, lim);
    return vec;
  }

  // ── Obstacle collision ────────────────────────────────────────────────────
  // Bucket every collider into the grid cells its footprint overlaps so a query
  // only needs to look at the entity's own cell + neighbours. Call once after
  // all builders (scatter + landmarks) have populated this.colliders.
  finalizeColliders() {
    const cell = this._cellSize;
    const grid = new Map();
    for (const c of this.colliders) {
      const x0 = Math.floor((c.x - c.r) / cell), x1 = Math.floor((c.x + c.r) / cell);
      const z0 = Math.floor((c.z - c.r) / cell), z1 = Math.floor((c.z + c.r) / cell);
      for (let gx = x0; gx <= x1; gx++)
        for (let gz = z0; gz <= z1; gz++) {
          const key = gx + ',' + gz;
          let arr = grid.get(key);
          if (!arr) grid.set(key, (arr = []));
          arr.push(c);
        }
    }
    this._grid = grid;
  }

  // Push `pos` (Vector3, modified in place) out of any overlapping obstacle on
  // the XZ plane. `radius` is the entity's own radius. Cheap: only nearby cells.
  collide(pos, radius) {
    const grid = this._grid;
    if (!grid) return pos;
    const cell = this._cellSize;
    for (let iter = 0; iter < 2; iter++) { // a couple passes for corners
      const cx = Math.floor(pos.x / cell), cz = Math.floor(pos.z / cell);
      for (let gx = cx - 1; gx <= cx + 1; gx++)
        for (let gz = cz - 1; gz <= cz + 1; gz++) {
          const arr = grid.get(gx + ',' + gz);
          if (!arr) continue;
          for (const c of arr) {
            const dx = pos.x - c.x, dz = pos.z - c.z;
            const min = radius + c.r;
            const d2 = dx * dx + dz * dz;
            if (d2 >= min * min) continue;
            if (d2 > 1e-6) {
              const d = Math.sqrt(d2), push = min - d;
              pos.x += (dx / d) * push;
              pos.z += (dz / d) * push;
            } else {
              pos.x += min; // exactly centred: shove out along +x
            }
          }
        }
    }
    return pos;
  }
}

// --- small mesh helpers for cover props ---
function box(w, h, d, x, y, z, mat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}
function cyl(r, h, x, y, z, mat) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.2, h, 6), mat);
  m.position.set(x, y, z);
  return m;
}

// --- deterministic PRNG (sequence) ---
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- deterministic 2D value noise (pure fn of integer lattice + seed) ---
// Identical across machines, so all clients build the same terrain.
function makeValueNoise(seed) {
  const hash = (ix, iz) => {
    let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 975313);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  return (x, z) => {
    const x0 = Math.floor(x), z0 = Math.floor(z);
    const fx = x - x0, fz = z - z0;
    const v00 = hash(x0, z0), v10 = hash(x0 + 1, z0), v01 = hash(x0, z0 + 1), v11 = hash(x0 + 1, z0 + 1);
    const sx = smooth(fx), sz = smooth(fz);
    const a = v00 + (v10 - v00) * sx;
    const b = v01 + (v11 - v01) * sx;
    return a + (b - a) * sz; // 0..1
  };
}

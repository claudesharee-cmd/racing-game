import * as THREE from 'three';
import { CONFIG } from './config.js';
import { SceneManager } from './scene.js';
import { World } from './world.js';
import { LocalPlayer, buildAvatar, makeNametag } from './player.js';
import { Controls } from './controls.js';
import { ChaseCamera } from './camera.js';
import { Effects } from './effects.js';
import { Audio } from './audio.js';
import { Minimap } from './minimap.js';
import { HiddenVehicle, VehicleController } from './vehicle.js';
import { Track, generateTrackData } from './track.js';
import { NetManager } from './net.js';
import { Menu } from './ui/menu.js';
import { Lobby } from './ui/lobby.js';
import { HUD } from './ui/hud.js';
import { Results } from './ui/results.js';
import { mulberry32 } from './world.js';

// main.js is the conductor: it owns the application phase machine
//   menu → lobby → (search → countdown → racing → finished) → results
// and routes everything between input, the 3D systems, and the network layer.
//
// Authority model (see CLAUDE spec): each client simulates ONLY its own avatar/
// vehicle and broadcasts its transform; the HOST is authoritative for shared
// state (vehicle layout, claims, race phase, standings). Remote entities are
// interpolated for smoothness — we never run shared deterministic physics.

const INTERP_DELAY = 0.1; // seconds of buffering for smooth remote motion
const SEARCH_GRACE = 20;  // host auto-starts countdown this long after 1st mount

class Game {
  constructor() {
    // --- Core 3D systems ---
    this.sm = new SceneManager();
    this.world = new World(this.sm);
    this.effects = new Effects(this.sm.scene);
    this.audio = new Audio();
    this.minimap = new Minimap();
    this.controls = new Controls(this.sm.renderer.domElement);
    this.chase = new ChaseCamera(this.sm.camera);

    // --- Network ---
    this.net = new NetManager();

    // --- Runtime state ---
    this.phase = 'menu';
    this.local = null;            // LocalPlayer
    this.remotes = new Map();     // peerId -> remote entity record
    this.vehicles = new Map();    // vehId -> HiddenVehicle
    this.mountedId = null;        // vehId the local player rides, or null
    this.vehCtrl = null;          // VehicleController when mounted
    this.track = null;            // Track built from the broadcast layout
    this.race = this._freshRaceProgress(); // per-player race state machine
    this.raceGoTime = 0;          // local performance.now at GO
    this.myFinishTime = null;
    this.standings = [];
    this._racers = new Set();     // peerIds that were mounted at GO (host)
    this._finishes = new Map();   // host: peerId -> time
    this._searchTimer = 0;
    this._countdownStarted = false;
    this._lastTxSend = 0;

    this._buildUI();
    this._wireNet();

    // Per-frame loop.
    this.sm.onFrame((dt, t) => this._frame(dt, t));
    this.sm.start();
  }

  // ───────────────────────── UI ─────────────────────────
  _buildUI() {
    this.menu = new Menu({
      onHost: (name, idx) => this._startSession(true, null, name, idx),
      onJoin: (code, name, idx) => this._startSession(false, code, name, idx),
    });
    this.lobby = new Lobby({
      onStart: () => this._hostStartGame(),
      onLeave: () => this._leaveToMenu(),
    });
    this.hud = new HUD({ onToggleMute: (m) => this.audio.setMuted(m) });
    this.results = new Results({
      onPlayAgain: () => this._hostStartGame(),
      onLeave: () => this._leaveToMenu(),
    });
  }

  // ─────────────────────── Session / lobby ───────────────────────
  _startSession(asHost, code, name, animalIndex) {
    this.audio.ensure(); // first user gesture -> allowed to create AudioContext
    this._identity = { name, animalIndex };

    if (asHost) {
      const roomCode = this.net.host(name, animalIndex);
      this.lobby.setHost(true, roomCode);
    } else {
      this.net.join(code, name, animalIndex);
      this.lobby.setHost(false, code);
    }

    this.menu.hide();
    this.lobby.show();
    this.lobby.setStatus('connecting');
    this._refreshLobby();
  }

  _refreshLobby() {
    this.lobby.setRoster(
      [...this.net.roster.values()],
      this.net.selfId,
      this.net.hostId,
      this.net.isHost
    );
    this.lobby.setHost(this.net.isHost, this.net.code);
  }

  _leaveToMenu() {
    this.net.leave();
    this._teardownRound();
    this.lobby.hide();
    this.results.hide();
    this.hud.hide();
    this.minimap.setVisible(false);
    this.controls.disable();
    this.menu.show();
    this.phase = 'menu';
  }

  // ─────────────────────── Network wiring ───────────────────────
  _wireNet() {
    const net = this.net;

    net.on('status', (s) => this.lobby.setStatus(s));
    net.on('roster', () => this._refreshLobby());
    net.on('rejected', (reason) => {
      this.lobby.hide();
      this.menu.show();
      this.menu.setError(reason || 'Could not join the room.');
    });

    net.on('peerjoin', () => this._refreshLobby());
    net.on('peerleave', (peerId) => this._removeRemote(peerId));

    net.on('becameHost', () => {
      // We were promoted. Take over authoritative duties for the current round.
      this._refreshLobby();
    });
    net.on('hostChanged', () => this._refreshLobby());

    // Late-joiner / new-peer sync: host pushes current layout + race state.
    net.on('hostSyncTo', (peerId) => {
      if (!this.net.isHost) return;
      if (this._layout) this.net.sendLayout(this._layout, peerId);
      if (this.phase !== 'menu' && this.phase !== 'lobby') {
        this.net.sendRace({ phase: this.phase, claims: this._claimSnapshot() }, peerId);
      }
    });

    // Remote transforms -> interpolation buffer.
    net.on('xform', (peerId, data) => this._onRemoteXform(peerId, data));

    // Vehicle layout (host-authoritative) -> build hidden vehicles.
    net.on('layout', (layout) => this._applyLayout(layout));

    // Claims.
    net.on('claimRequest', (peerId, vehId) => this._hostArbitrateClaim(peerId, vehId));
    net.on('claimResult', (res) => this._applyClaimResult(res));

    // Race state transitions broadcast by host.
    net.on('race', (data) => this._onRaceState(data));

    // Finishes (payload carries checkpoint progress for host validation).
    net.on('finishReport', (peerId, payload) => this._hostRecordFinish(peerId, payload));
    net.on('standings', (list) => this._onStandings(list));
  }

  // ─────────────────────── Game start (host) ───────────────────────
  _hostStartGame() {
    if (!this.net.isHost) return;
    if (this.net.playerCount < CONFIG.minPlayers) return;

    // Host generates the authoritative hidden-vehicle layout and shares it.
    this._layout = this._generateLayout();
    this.net.sendLayout(this._layout);
    this._applyLayout(this._layout);

    // Tell everyone to enter the SEARCH phase.
    this.net.sendRace({ phase: 'search', claims: [] });
    this._enterPhase('search');
  }

  // HOST ONLY: build the entire deterministic world layout (track + checkpoints
  // + hidden vehicles) and broadcast it so every client renders an IDENTICAL
  // world. Nothing here is randomized per-client — only the host runs this and
  // the resulting DATA travels over the wire.
  _generateLayout() {
    const seed = (Math.random() * 1e9) | 0;
    const rng = mulberry32(seed);

    // Build terrain FIRST so heightAt() reflects the seed for everything below.
    this.world.buildTerrain(seed);

    // --- Track control points + signature bridge (spans the bigger map). ---
    const controlPoints = this._trackControlPoints(rng);
    const bridge = { u0: 0.45, u1: 0.59, height: 15 }; // mid-course elevation feature
    const td = generateTrackData(controlPoints, (x, z) => this.world.heightAt(x, z), bridge);

    // --- Hidden vehicles: away from the track corridor, start, and finish. ---
    const half = this.world.half;
    const start = new THREE.Vector3(...td.start);
    const finish = new THREE.Vector3(...td.finish);
    const vehicles = [];
    // Build a temporary track just for distance queries during placement.
    const tmpTrack = new THREE.CatmullRomCurve3(
      controlPoints.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'catmullrom', 0.5);
    const poly = tmpTrack.getSpacedPoints(160);
    const distToTrack = (x, z) => {
      let b = Infinity;
      for (const p of poly) { const dx = p.x - x, dz = p.z - z, d = dx * dx + dz * dz; if (d < b) b = d; }
      return Math.sqrt(b);
    };
    const hideTypes = ['rocks', 'shed', 'trees', 'tent', 'cave'];
    const placedXZ = [];
    // 3 bikes per player so there are always plenty to find (floor for solo).
    const players = Math.max(1, this.net?.roster?.size || 1);
    const vehicleCount = Math.max(CONFIG.vehicleCountMin, players * CONFIG.vehiclesPerPlayer);
    for (let i = 0; i < vehicleCount; i++) {
      let x = 0, z = 0, ok = false, guard = 0;
      while (!ok && guard++ < 200) {
        x = (rng() - 0.5) * this.world.size * 0.86;
        z = (rng() - 0.5) * this.world.size * 0.86;
        const farFromHub = Math.hypot(x - start.x, z - start.z) > CONFIG.hiding.minFromHub;
        const farFromFinish = Math.hypot(x - finish.x, z - finish.z) > 60;
        const onLand = this.world.heightAt(x, z) > -1;          // not in the lake
        const offRoad = distToTrack(x, z) > CONFIG.track.width + 8;
        const spread = placedXZ.every((p) => Math.hypot(p[0] - x, p[1] - z) > CONFIG.hiding.minSeparation);
        ok = farFromHub && farFromFinish && onLand && offRoad && spread;
      }
      placedXZ.push([x, z]);
      vehicles.push({
        id: 'v' + i,
        typeIndex: (rng() * 3) | 0,
        colorIndex: i,
        pos: [x, this.world.heightAt(x, z), z],
        heading: rng() * Math.PI * 2,
        hide: hideTypes[(rng() * hideTypes.length) | 0], // occluding cover built around it
      });
    }

    return {
      seed,
      worldSize: this.world.size,
      start: td.start, finish: td.finish,
      track: { points: td.points, width: td.width },
      bridge: td.bridge,
      checkpoints: td.checkpoints,
      vehicles,
    };
  }

  // Long, winding point-to-point course: a serpentine that advances in Z (so it
  // never crosses itself) while swinging fully across the map in X. START is the
  // central hub (bottom-centre); FINISH is far across the map (top-centre). The
  // amplitude/lobes are tuned for a ~60-120s drive on the big map.
  _trackControlPoints(_rng) {
    const h = this.world.half;          // 550
    const A = h * 0.82;                 // X swing amplitude (~450)
    const lobes = 3;                    // number of half-swings across the map
    const zMin = -h * 0.88, zMax = h * 0.88;
    const M = 13;                       // control points
    const pts = [];
    for (let i = 0; i < M; i++) {
      const tprog = i / (M - 1);
      const z = zMin + (zMax - zMin) * tprog;
      const x = A * Math.sin(tprog * Math.PI * lobes);
      pts.push([x, z]);
    }
    return pts; // START = (0, zMin), FINISH = (0, zMax)
  }

  _applyLayout(layout) {
    this._layout = layout;
    this.minimap.setWorldSize(layout.worldSize || CONFIG.worldSize);

    // Rebuild terrain from the broadcast seed so every client is identical.
    this.world.buildTerrain(layout.seed);

    // Build the track from the broadcast data (dispose any previous one).
    if (this.track) this.track.dispose();
    this.track = new Track(this.sm.scene, layout, (x, z) => this.world.heightAt(x, z));
    this.world.setTrack(this.track); // road-aware ground height (bridge deck)
    // Scatter foliage + landmark props (off the track), deterministic from seed.
    this.world.buildScatter(this.track, layout.seed);
    this.world.buildLandmarks(this.track, layout.seed);
    this.world.buildVehicleCover(layout.vehicles, layout.seed); // occluding cover
    this.world.finalizeColliders(); // index trees/rocks/landmarks for collision

    // Clear any previous vehicles, then build from layout.
    for (const v of this.vehicles.values()) this.sm.scene.remove(v.mesh);
    this.vehicles.clear();
    for (const d of layout.vehicles) {
      const v = new HiddenVehicle(
        this.sm.scene, d.id, d.typeIndex, d.colorIndex,
        new THREE.Vector3(d.pos[0], d.pos[1], d.pos[2]), d.heading
      );
      v.discovered = false; // becomes true once the local player gets close
      this.vehicles.set(d.id, v);
    }
  }

  _claimSnapshot() {
    return [...this.vehicles.values()]
      .filter((v) => v.claimedBy)
      .map((v) => ({ vehId: v.id, by: v.claimedBy }));
  }

  // ─────────────────────── Phase machine ───────────────────────
  _enterPhase(phase) {
    this.phase = phase;
    this.hud.setPhase(phase);

    if (phase === 'search') {
      this._beginSearch();
    } else if (phase === 'countdown') {
      this._beginCountdown();
    } else if (phase === 'racing') {
      this._beginRace();
    } else if (phase === 'finished') {
      // results screen is shown when standings arrive
    }
  }

  _beginSearch() {
    // Hide lobby/results, show HUD + minimap.
    this.lobby.hide();
    this.results.hide();
    this.hud.show();
    this.minimap.setVisible(true);
    this.controls.enable();

    this._teardownRound(false); // keep vehicles (already applied)
    this._countdownStarted = false;
    this._searchTimer = 0;
    this.myFinishTime = null;
    this._finishes.clear();
    this._racers.clear();
    this.race = this._freshRaceProgress();

    // Spawn local avatar just behind the START gate (so crossing it arms the
    // timer at GO). spawnPoint spreads players across the road.
    const idx = [...this.net.roster.keys()].indexOf(this.net.selfId);
    const spawn = this.track.spawnPoint(Math.max(idx, 0), this.net.playerCount);
    if (!this.local) {
      this.local = new LocalPlayer(this.sm.scene, this.world, this._identity.animalIndex, this._identity.name);
    }
    this.local.reset(spawn);
    this.local.setVisible(true);
    this.mountedId = null;
    this.vehCtrl = null;
  }

  _beginCountdown() {
    this.controls.disable(); // lock movement during 3-2-1
    let n = CONFIG.countdownSeconds;
    this.hud.showCountdown(n);
    this.audio.countdownBeep(false);
    const tick = () => {
      n--;
      if (n > 0) {
        this.hud.showCountdown(n);
        this.audio.countdownBeep(false);
        this._cdTimer = setTimeout(tick, 1000);
      } else {
        this.hud.showCountdown(0); // GO!
        this.audio.countdownBeep(true);
        setTimeout(() => this.hud.hideCountdown(), 700);
        // Host drives the authoritative transition to racing.
        if (this.net.isHost) {
          this.net.sendRace({ phase: 'racing', claims: this._claimSnapshot() });
          this._enterPhase('racing');
        }
      }
    };
    this._cdTimer = setTimeout(tick, 1000);
  }

  _beginRace() {
    this.raceGoTime = performance.now();
    this.myFinishTime = null;
    this.race = this._freshRaceProgress(); // timer arms only on crossing START
    if (this.track) this.track.setNextRing(0);
    // Only mounted players can drive; others remain on foot (slow) but the race
    // is on. Re-enable controls.
    this.controls.enable();
    if (this.mountedId) this.audio.startEngine();
  }

  _freshRaceProgress() {
    // notStarted → started → checkpoints 0..N-1 (in order) → finished
    return { started: false, startTime: 0, nextCp: 0, passed: [], finished: false, finishTime: null };
  }

  // Drive the per-player race state machine from the player's ground position
  // and facing. Returns HUD info for the checkpoint arrow / counter / wrong-way.
  _updateRaceProgress(myPos, facing) {
    const R = this.race;
    const T = this.track;
    if (this.phase !== 'racing' || !T || R.finished) return null;
    const cfg = CONFIG.race;
    const N = T.checkpoints.length;

    // 1) Arm the timer by crossing START (only valid after GO, i.e. in racing).
    if (!R.started) {
      if (dist2(myPos, T.start) < cfg.startRadius) {
        R.started = true;
        R.startTime = performance.now();
      }
    }

    // 2) Pass checkpoints strictly IN ORDER; only then is FINISH valid.
    let target = T.start;          // before starting, head to START
    let counterText = 'START';
    if (R.started) {
      if (R.nextCp < N) {
        const cp = T.checkpoints[R.nextCp];
        if (dist2(myPos, cp.pos) < cfg.checkpointRadius) {
          R.passed.push(R.nextCp);
          R.nextCp++;
          this.audio.foundChime?.();
          T.setCheckpointVisualState(R.nextCp);
          T.setNextRing(R.nextCp < N ? R.nextCp : -1);
        }
        target = (R.nextCp < N) ? T.checkpoints[R.nextCp].pos : T.finish;
        counterText = `${R.nextCp} / ${N}`;
      } else {
        // All checkpoints done — FINISH now counts.
        target = T.finish;
        counterText = `${N} / ${N}`;
        if (dist2(myPos, T.finish) < cfg.finishRadius) {
          this._recordLocalFinish();
          return null;
        }
      }
    }

    // 3) Direction arrow + WRONG WAY (relative to the player's facing).
    const toT = new THREE.Vector3(target.x - myPos.x, 0, target.z - myPos.z);
    const bearing = Math.atan2(toT.x, toT.z);
    const headingVec = new THREE.Vector3(Math.sin(facing), 0, Math.cos(facing));
    const toTn = toT.clone().normalize();
    const dot = headingVec.dot(toTn);
    const wrongWay = R.started && this.mountedId && dot < cfg.wrongWayDot && this.vehCtrl?.speedKmh > 8;
    return { counterText, bearing, wrongWay, started: R.started };
  }

  _recordLocalFinish() {
    const R = this.race;
    R.finished = true;
    R.finishTime = (performance.now() - R.startTime) / 1000;
    this.myFinishTime = R.finishTime;
    this.audio.finishFanfare();
    // Send full progress so the HOST can re-validate (start + all checkpoints).
    const payload = { time: R.finishTime, started: R.started, passed: R.passed.slice(), n: this.track.checkpoints.length };
    this.net.reportFinish(payload);
    if (this.net.isHost) this._hostRecordFinish(this.net.selfId, payload);
  }

  // ─────────────────────── Mount / claim ───────────────────────
  _tryMount() {
    if (this.mountedId) return; // already riding
    // Find nearest unclaimed vehicle within range.
    let best = null, bestD = CONFIG.vehicle.mountRange;
    for (const v of this.vehicles.values()) {
      if (v.claimedBy) continue;
      const d = v.mesh.position.distanceTo(this.local.position);
      if (d < bestD) { best = v; bestD = d; }
    }
    if (!best) return;
    // The host IS a player too, but Trystero never loops a sent action back to
    // its own sender — so the host must arbitrate its own claim locally instead
    // of "requesting" it over the wire (which would go nowhere).
    if (this.net.isHost) this._hostArbitrateClaim(this.net.selfId, best.id);
    else this.net.requestClaim(best.id); // non-host asks the host (first-come)
  }

  // HOST ONLY: resolve a claim request (first-come wins).
  _hostArbitrateClaim(peerId, vehId) {
    const v = this.vehicles.get(vehId);
    const granted = v && !v.claimedBy;
    if (granted) v.claimedBy = peerId;
    // Broadcast outcome to everyone (and the requester learns grant/deny).
    this.net.sendClaimResult({ vehId, by: granted ? peerId : v?.claimedBy ?? null, granted, who: peerId });
    // Locally apply too (host is also a player).
    this._applyClaimResult({ vehId, by: granted ? peerId : v?.claimedBy ?? null, granted, who: peerId });
  }

  _applyClaimResult(res) {
    const v = this.vehicles.get(res.vehId);
    if (!v) return;
    v.claimedBy = res.by || null;

    if (res.granted && res.who === this.net.selfId) {
      // It's mine — mount it.
      this._mountVehicle(v);
    } else if (v.claimedBy && v.claimedBy !== this.net.selfId) {
      // A remote claimed it: hand the vehicle mesh to that remote + nametag.
      this._assignVehicleToRemote(v, v.claimedBy);
    }
  }

  _mountVehicle(v) {
    this.mountedId = v.id;
    this.vehCtrl = new VehicleController(v.mesh, this.world);
    this.vehCtrl.syncFromMesh();
    this.controls.orbit = 0; // recenter the camera behind the new vehicle
    this.chase.reset();
    // Hide on-foot avatar; the player now rides the vehicle.
    this.local.setVisible(false);
    this.hud.setDriving(true);
    this.effects.emitSparkle(v.mesh.position);
    this.audio.foundChime();
    v.glow.material.opacity = 0;
    if (this.phase === 'racing') this.audio.startEngine();
  }

  _dismount() {
    if (!this.mountedId) return;
    const v = this.vehicles.get(this.mountedId);
    if (v) {
      this.local.reset(v.mesh.position.clone());
      this.local.setVisible(true);
      v.claimedBy = null; // free it (host will rebroadcast on next claim)
      if (this.net.isHost) this.net.sendClaimResult({ vehId: v.id, by: null, granted: false, who: this.net.selfId });
    }
    this.mountedId = null;
    this.vehCtrl = null;
    this.hud.setDriving(false);
    this.audio.stopEngine();
    this.controls.orbit = 0; // recenter the free-look camera back behind the avatar
    this.chase.reset();
  }

  _assignVehicleToRemote(v, peerId) {
    const rec = this.remotes.get(peerId);
    if (rec) {
      rec.vehId = v.id;
      // hide their on-foot avatar; their vehicle will follow their transform
      rec.mesh.visible = false;
      // attach a nametag above the vehicle
      if (!v.userNameTag) {
        const tag = makeNametag(rec.name, 0xffffff);
        tag.position.set(0, 2.4, 0);
        v.mesh.add(tag);
        v.userNameTag = tag;
      }
    }
  }

  // ─────────────────────── Remote players ───────────────────────
  _ensureRemote(peerId) {
    if (this.remotes.has(peerId)) return this.remotes.get(peerId);
    const info = this.net.roster.get(peerId) || { name: 'Racer', animalIndex: 1 };
    const mesh = buildAvatar(info.animalIndex, info.name);
    this.sm.scene.add(mesh);
    const rec = { peerId, name: info.name, mesh, buffer: [], vehId: null, lastPhase: 'search' };
    this.remotes.set(peerId, rec);
    return rec;
  }

  _onRemoteXform(peerId, data) {
    if (peerId === this.net.selfId) return;
    const rec = this._ensureRemote(peerId);
    // data: { p:[x,y,z], a:yaw, m:mountId|null }
    rec.buffer.push({ t: performance.now() / 1000, p: data.p, a: data.a, m: data.m });
    if (rec.buffer.length > 12) rec.buffer.shift();
    rec.mounted = data.m;
  }

  _removeRemote(peerId) {
    const rec = this.remotes.get(peerId);
    if (rec) {
      this.sm.scene.remove(rec.mesh);
      // free any vehicle they rode
      if (rec.vehId) {
        const v = this.vehicles.get(rec.vehId);
        if (v) {
          if (v.userNameTag) { v.mesh.remove(v.userNameTag); v.userNameTag = null; }
          if (this.net.isHost) {
            v.claimedBy = null;
            this.net.sendClaimResult({ vehId: v.id, by: null, granted: false, who: peerId });
          }
        }
      }
      this.remotes.delete(peerId);
    }
    this._refreshLobby();
  }

  // Interpolate a remote entity to (now - INTERP_DELAY) and apply to the right mesh.
  _interpolateRemote(rec) {
    const buf = rec.buffer;
    if (buf.length === 0) return;
    const renderT = performance.now() / 1000 - INTERP_DELAY;

    let a = buf[0], b = buf[buf.length - 1];
    for (let i = 0; i < buf.length - 1; i++) {
      if (buf[i].t <= renderT && buf[i + 1].t >= renderT) { a = buf[i]; b = buf[i + 1]; break; }
    }
    const span = Math.max(1e-3, b.t - a.t);
    const f = THREE.MathUtils.clamp((renderT - a.t) / span, 0, 1);

    const px = THREE.MathUtils.lerp(a.p[0], b.p[0], f);
    const py = THREE.MathUtils.lerp(a.p[1], b.p[1], f);
    const pz = THREE.MathUtils.lerp(a.p[2], b.p[2], f);
    const yaw = lerpAngle(a.a, b.a, f);

    // Which mesh represents this remote right now?
    if (rec.mounted) {
      // ensure the vehicle is assigned to them
      const v = this.vehicles.get(rec.mounted);
      if (v) {
        if (rec.vehId !== rec.mounted) { rec.vehId = rec.mounted; this._assignVehicleToRemote(v, rec.peerId); }
        v.mesh.position.set(px, py, pz);
        v.mesh.rotation.y = yaw;
        rec.mesh.visible = false;
        // dust if moving
        if (v.mesh.position.distanceTo(v._lastPos || v.mesh.position) > 0.05) {
          this.effects.emitDust(v.userData?.dustAnchor ? v.mesh.localToWorld(new THREE.Vector3(0,0.3,-1.1)) : v.mesh.position, 1);
        }
        v._lastPos = v.mesh.position.clone();
      }
    } else {
      rec.mesh.visible = true;
      rec.mesh.position.set(px, py, pz);
      rec.mesh.rotation.y = yaw;
    }
  }

  // ─────────────────────── Race state sync ───────────────────────
  _onRaceState(data) {
    // Apply claim snapshot if present (keeps late joiners consistent).
    if (data.claims) {
      for (const c of data.claims) {
        const v = this.vehicles.get(c.vehId);
        if (v) {
          v.claimedBy = c.by;
          if (c.by === this.net.selfId && !this.mountedId) this._mountVehicle(v);
          else if (c.by && c.by !== this.net.selfId) this._assignVehicleToRemote(v, c.by);
        }
      }
    }
    if (data.phase && data.phase !== this.phase) this._enterPhase(data.phase);
  }

  // ─────────────────────── Finish / standings ───────────────────────
  // HOST: validate + collect finishes; broadcast live standings; finalize when
  // all done. `payload` = { time, started, passed:[idx...], n }.
  _hostRecordFinish(peerId, payload) {
    if (!this.net.isHost) return;
    if (this._finishes.has(peerId)) return;
    if (!this._validateFinish(payload)) {
      console.warn('[race] rejected invalid finish from', peerId, payload);
      return; // ignore finishes that didn't start or skipped/reordered checkpoints
    }
    this._finishes.set(peerId, payload.time);
    this._broadcastStandings();

    // Finalize if everyone who is racing has finished.
    const racers = this._currentRacers();
    const allDone = racers.every((id) => this._finishes.has(id));
    if (allDone) this._finalizeRace();
    else if (!this._finishTimeout) {
      // Safety: end the race 45s after the first finisher (DNF the rest).
      this._finishTimeout = setTimeout(() => this._finalizeRace(), 45000);
    }
  }

  // HOST validation: a finish counts only if the player started (crossed START
  // after GO), passed EVERY checkpoint, and did so strictly IN ORDER.
  _validateFinish(payload) {
    if (!payload || payload.started !== true) return false;
    if (typeof payload.time !== 'number' || !(payload.time > 0)) return false;
    const expectedN = this.track ? this.track.checkpoints.length : payload.n;
    if (payload.n !== expectedN) return false;
    const passed = payload.passed;
    if (!Array.isArray(passed) || passed.length !== expectedN) return false;
    for (let i = 0; i < expectedN; i++) if (passed[i] !== i) return false; // in order, none skipped
    return true;
  }

  _currentRacers() {
    // Players currently riding a vehicle = racers.
    const ids = new Set();
    for (const v of this.vehicles.values()) if (v.claimedBy) ids.add(v.claimedBy);
    return [...ids];
  }

  _broadcastStandings() {
    const list = this._computeStandings(false);
    this.net.sendStandings(list);
    this._onStandings(list);
  }

  _finalizeRace() {
    clearTimeout(this._finishTimeout);
    this._finishTimeout = null;
    const list = this._computeStandings(true);
    this.net.sendRace({ phase: 'finished', claims: this._claimSnapshot() });
    this.net.sendStandings(list);
    this._enterPhase('finished');
    this._onStandings(list, true);
  }

  _computeStandings(final) {
    const roster = this.net.roster;
    const entries = [];
    for (const [id, info] of roster) {
      entries.push({ id, name: info.name, time: this._finishes.has(id) ? this._finishes.get(id) : null });
    }
    // finished first (by time asc), then DNF.
    entries.sort((a, b) => {
      if (a.time == null && b.time == null) return 0;
      if (a.time == null) return 1;
      if (b.time == null) return -1;
      return a.time - b.time;
    });
    entries.forEach((e, i) => (e.place = i + 1));
    return entries;
  }

  _onStandings(list, final = false) {
    this.standings = list;
    // Live mini-leaderboard during the race.
    this.hud.setLeaderboard(
      list.map((e) => ({
        id: e.id, name: e.name,
        detail: e.time != null ? `${e.time.toFixed(1)}s` : (this.phase === 'racing' ? '…' : 'DNF'),
      })),
      this.net.selfId
    );
    if (final || this.phase === 'finished') {
      this.audio.stopEngine();
      this.results.show(list, this.net.selfId, this.net.isHost);
    }
  }

  // ─────────────────────── Reset / teardown ───────────────────────
  _teardownRound(clearVehicles = true) {
    clearTimeout(this._cdTimer);
    clearTimeout(this._finishTimeout);
    this._finishTimeout = null;
    this.audio.stopEngine();
    this.hud.setDriving(false);
    this.results.hide();
    if (clearVehicles) {
      for (const v of this.vehicles.values()) this.sm.scene.remove(v.mesh);
      this.vehicles.clear();
    }
    this.mountedId = null;
    this.vehCtrl = null;
  }

  // ─────────────────────── Per-frame update ───────────────────────
  _frame(dt, elapsed) {
    if (this.track) this.track.update(dt, elapsed);
    this.effects.update(dt);

    // Billboards: make sprite nametags always face camera (Sprites do this
    // automatically, so nothing needed here — kept as a hook).

    if (this.phase === 'menu' || this.phase === 'lobby') {
      // idle camera slowly orbiting the world for a nice menu backdrop
      const r = 40;
      this.sm.camera.position.set(Math.sin(elapsed * 0.1) * r, 22, Math.cos(elapsed * 0.1) * r);
      this.sm.camera.lookAt(0, 0, 0);
      return;
    }

    // --- Local player / vehicle update ---
    this.controls.applyOrbitKeys(dt);

    // Capture mounted state for THIS update step. Note: mounting/dismounting can
    // flip this mid-frame, so everything after the input block recomputes it
    // from this.mountedId rather than reusing `driving` (otherwise a dismount
    // would leave the camera/network code dereferencing a now-null vehCtrl).
    const wasDriving = !!this.mountedId;

    if (wasDriving && this.vehCtrl) {
      // While driving the camera trails the vehicle heading (+ orbit offset).
      const allowDrive = this.phase === 'racing';
      const input = this.controls.driveInput();
      this.vehCtrl.update(dt, input, allowDrive);
      // dust + engine
      if (allowDrive && this.vehCtrl.speedKmh > 6) {
        const anchorPos = this.vehCtrl.mesh.localToWorld(new THREE.Vector3(0, 0.3, -1.1));
        this.effects.emitDust(anchorPos, Math.min(2, this.vehCtrl.speedKmh / 30));
      }
      this.audio.setEngineSpeed(THREE.MathUtils.clamp(this.vehCtrl.speed / CONFIG.vehicle.maxSpeed, 0, 1));
      this.hud.setSpeed(this.vehCtrl.speedKmh);
      // dismount (M or F). E is reserved for camera orbit only.
      if (this.controls.consume('m') || this.controls.consume('f')) this._dismount();
    } else if (this.local) {
      // Turn-to-steer: A/D turn, W/S forward/back. The camera auto-trails the
      // heading; any manual look offset (orbit) decays so the view re-centers.
      this.local.update(dt, this.controls.footDrive());
      this.controls.orbit *= 1 - Math.min(1, dt * 2.5); // re-center toward behind
      // mount with M (E/Q orbit the camera, so they can't double as mount)
      if (this.controls.consume('m')) this._tryMount();
    }

    // Recompute AFTER input so a mid-frame mount/dismount is reflected below.
    // Camera yaw auto-trails the heading (vehicle heading when driving, the
    // avatar's heading on foot) plus any manual look offset.
    const driving = !!this.mountedId;
    const camYaw = (driving ? this.vehCtrl.heading : (this.local?.heading ?? 0)) + this.controls.orbit;
    const myPos = driving ? this.vehCtrl.mesh.position : this.local?.position;

    // --- Chase camera ---
    if (myPos) {
      this.sm.updateSun(myPos); // keep shadows centred on the player
      this.chase.update(dt, myPos, {
        camYaw,
        distance: driving ? 11 : 8,
        height: driving ? 5 : 4.2,
        pitch: 0.18 + this.controls.pitch,
        lookHeight: driving ? 1.6 : 1.5,
      });
    }

    // --- Remote interpolation ---
    for (const rec of this.remotes.values()) this._interpolateRemote(rec);

    // --- Broadcast my transform at fixed Hz ---
    const now = performance.now();
    if (myPos && now - this._lastTxSend > 1000 / CONFIG.transformHz) {
      this._lastTxSend = now;
      const a = driving ? this.vehCtrl.heading : this.local.mesh.rotation.y;
      this.net.sendTransform({ p: [myPos.x, myPos.y, myPos.z], a, m: this.mountedId });
    }

    // --- Radar for hidden vehicles (search phase) ---
    // Vehicles are NOT on the minimap. We only emit a proximity PING (audio +
    // HUD text) that quickens as you approach, and mark a vehicle "discovered"
    // (then shown on the minimap) once you get within revealRange.
    let nearestD = Infinity;
    if (myPos) {
      const showBeacons = this.phase === 'search'; // only guide during the hunt
      for (const v of this.vehicles.values()) {
        const d = v.mesh.position.distanceTo(myPos);
        if (d < CONFIG.proximity.revealRange) v.discovered = true;
        v.setNearbyHint(d < CONFIG.proximity.hintRange && !v.claimedBy);
        v.updateBeacon(showBeacons && d < CONFIG.proximity.beaconRange, d);
        if (!v.claimedBy && d < nearestD) nearestD = d;
      }
    }
    if (this.phase === 'search' && !driving && nearestD < CONFIG.proximity.pingRange) {
      const within = nearestD < CONFIG.vehicle.mountRange;
      this.hud.showHint(true, within ? '🚲 Found one — press M to mount' : '📡 Signal — something hidden nearby…');
      const f = THREE.MathUtils.clamp(nearestD / CONFIG.proximity.pingRange, 0, 1);
      const interval = THREE.MathUtils.lerp(200, 1100, f); // faster pings when closer
      if (now - (this._lastPing || 0) > interval) { this._lastPing = now; this.audio.radarPing(1 - f); }
    } else {
      this.hud.showHint(false);
    }

    // --- Race state machine (START → checkpoints → FINISH) + HUD cues ---
    const facing = driving ? this.vehCtrl.heading : (this.local?.mesh.rotation.y ?? 0);
    if (this.phase === 'racing' && myPos) {
      const info = this._updateRaceProgress(myPos, facing);
      if (info) {
        // Arrow points from camera-forward toward the next target.
        const screenAngle = info.bearing - camYaw;
        this.hud.setCheckpoint(info.counterText, screenAngle, info.wrongWay, info.started);
      } else {
        this.hud.setCheckpoint(this.race.finished ? 'DONE' : 'START', 0, false, this.race.started);
      }
    }

    // --- HUD timer (only ticks once START is crossed) ---
    if (this.phase === 'racing') {
      const t = this.race.finished
        ? this.race.finishTime
        : (this.race.started ? (now - this.race.startTime) / 1000 : 0);
      this.hud.setTimer(t);
    } else if (this.phase === 'search') {
      this.hud.setTimer(0);
    }

    // --- Host: auto-start countdown logic ---
    if (this.net.isHost && this.phase === 'search' && !this._countdownStarted) {
      const racers = this._currentRacers();
      const mounted = racers.length;
      if (mounted >= 1) this._searchTimer += dt;
      const everyoneMounted = mounted >= this.net.playerCount && this.net.playerCount >= 1;
      if (everyoneMounted || (mounted >= 1 && this._searchTimer >= SEARCH_GRACE)) {
        this._countdownStarted = true;
        this.net.sendRace({ phase: 'countdown', claims: this._claimSnapshot() });
        this._enterPhase('countdown');
      }
    }

    // --- Minimap (shows the avatar/vehicle's actual facing) ---
    this._drawMinimap(myPos, facing, driving);

    this.controls.endFrame();
  }

  _drawMinimap(myPos, yaw, driving) {
    if (!myPos) return;
    const players = [];
    for (const rec of this.remotes.values()) {
      const info = this.net.roster.get(rec.peerId);
      const color = info ? colorForAnimal(info.animalIndex) : 0xffffff;
      const p = rec.mounted ? this.vehicles.get(rec.mounted)?.mesh.position : rec.mesh.position;
      if (p) players.push({ x: p.x, z: p.z, color });
    }
    // Only DISCOVERED (or claimed) vehicles appear on the minimap — never the
    // undiscovered hidden ones.
    const vehicles = [...this.vehicles.values()]
      .filter((v) => v.discovered || v.claimedBy)
      .map((v) => ({ x: v.mesh.position.x, z: v.mesh.position.z, claimed: !!v.claimedBy }));
    const T = this.track;
    const checkpoints = T ? T.checkpoints.map((c) => ({
      x: c.pos.x, z: c.pos.z,
      passed: this.race.passed.includes(c.index),
      next: this.race.started && this.race.nextCp === c.index,
    })) : [];
    this.minimap.draw({
      self: { x: myPos.x, z: myPos.z, heading: yaw },
      players, vehicles, checkpoints,
      trackPath: T ? T.minimapPoints() : null,
      start: T ? T.start : null, finish: T ? T.finish : null,
    });
  }
}

// ── helpers ──
// XZ-plane distance between a Vector3-ish {x,z} and a Vector3.
function dist2(a, b) { return Math.hypot(a.x - b.x, a.z - b.z); }

function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  return a + d * t;
}
function colorForAnimal(i) {
  // mirror of ANIMALS palette without importing the whole array per-call
  const c = [0xe8743b, 0x6fbf4f, 0x2b2b2b, 0xe8c9d8, 0x9c6b3f];
  return c[i % c.length];
}

// Boot. (window.__game is exposed purely as a debugging handle.)
window.addEventListener('DOMContentLoaded', () => {
  window.__game = new Game();
});

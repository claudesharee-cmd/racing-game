// net.js — all multiplayer over Trystero (serverless WebRTC P2P, MIT). No
// backend: peers find each other through a public signaling strategy, then all
// game data flows directly peer-to-peer (end-to-end encrypted).
//
// ── SIGNALING STRATEGY: one-line switch ──────────────────────────────────────
// Trystero ships several strategies. If a public broker is flaky, change just
// this import (and nothing else): 'trystero/nostr' | 'trystero/mqtt' |
// 'trystero/torrent' | 'trystero/supabase' | 'trystero/firebase'.
// We default to Nostr: it uses public relays, needs no API keys, and is
// generally reliable for small same-WiFi rooms.
import { joinRoom, selfId } from 'trystero/nostr';
import { CONFIG } from './config.js';

// Tiny event emitter so main.js can subscribe to network events cleanly.
class Emitter {
  constructor() { this._h = {}; }
  on(ev, cb) { (this._h[ev] ||= new Set()).add(cb); return () => this._h[ev].delete(cb); }
  emit(ev, ...a) { (this._h[ev] || []).forEach((cb) => cb(...a)); }
}

export class NetManager extends Emitter {
  constructor() {
    super();
    this.selfId = selfId;
    this.isHost = false;
    this.hostId = null;
    this.code = null;
    this.room = null;
    // roster: peerId -> { id, name, animalIndex }
    this.roster = new Map();
    this._actions = {};
  }

  get connected() { return !!this.room; }
  get playerCount() { return this.roster.size; }

  // A short, human-friendly room code -> deterministic Trystero roomId.
  static makeCode() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O for legibility
    let s = '';
    for (let i = 0; i < 5; i++) s += A[(Math.random() * A.length) | 0];
    return s;
  }

  _roomIdFromCode(code) {
    // Trystero roomIds are arbitrary strings; namespace the code to avoid
    // colliding with other apps using the same signaling relays.
    return `hw-${code.toUpperCase()}`;
  }

  // self info shared with peers
  setIdentity(name, animalIndex) {
    this.name = name;
    this.animalIndex = animalIndex;
  }

  // Create a room as host. Returns the shareable code.
  host(name, animalIndex) {
    this.code = NetManager.makeCode();
    this.isHost = true;
    this.hostId = this.selfId;
    this.setIdentity(name, animalIndex);
    this.roster.set(this.selfId, { id: this.selfId, name, animalIndex });
    this._connect(this.code);
    return this.code;
  }

  // Join an existing room by code.
  join(code, name, animalIndex) {
    this.code = code.toUpperCase();
    this.isHost = false;
    this.setIdentity(name, animalIndex);
    this._connect(this.code);
  }

  _connect(code) {
    this.emit('status', 'connecting');
    this.room = joinRoom({ appId: CONFIG.appId }, this._roomIdFromCode(code));

    // ── Define actions. Each makeAction returns [send, onReceive]. ──
    const A = this._actions;
    [A.join, A.onJoin] = this.room.makeAction('join');
    [A.roster, A.onRoster] = this.room.makeAction('roster');
    [A.reject, A.onReject] = this.room.makeAction('reject');
    [A.xform, A.onXform] = this.room.makeAction('xform');
    [A.claim, A.onClaim] = this.room.makeAction('claim');
    [A.claimRes, A.onClaimRes] = this.room.makeAction('claimRes');
    [A.layout, A.onLayout] = this.room.makeAction('vehLayout');
    [A.race, A.onRace] = this.room.makeAction('race');
    [A.finish, A.onFinish] = this.room.makeAction('finish');
    [A.standings, A.onStandings] = this.room.makeAction('standings');

    this._wire();

    this.room.onPeerJoin((peerId) => {
      this.emit('status', 'connected');
      // A newcomer announces itself; if I'm the new peer I also send my join.
      // Both sides fire onPeerJoin, so we (re)send our identity to the peer.
      A.join({ name: this.name, animalIndex: this.animalIndex }, peerId);
      // Host immediately shares the authoritative roster + current state.
      if (this.isHost) this._broadcastRoster();
      this.emit('peerjoin', peerId);
    });

    this.room.onPeerLeave((peerId) => {
      const wasHost = peerId === this.hostId;
      this.roster.delete(peerId);
      this.emit('peerleave', peerId);
      if (wasHost) this._onHostLeft();
      else if (this.isHost) this._broadcastRoster();
      this.emit('roster', this._rosterArray());
    });

    // Consider ourselves "connected" to the signaling layer shortly after join
    // even before a peer arrives (so a host alone sees a ready lobby).
    setTimeout(() => this.emit('status', 'connected'), 1500);
  }

  _wire() {
    const A = this._actions;

    // A peer told us its identity.
    A.onJoin((data, peerId) => {
      if (this.isHost) {
        // Capacity check: reject a 6th joiner.
        const known = this.roster.has(peerId);
        if (!known && this.roster.size >= CONFIG.maxPlayers) {
          A.reject({ reason: 'Room is full (max 5).' }, peerId);
          return;
        }
        this.roster.set(peerId, { id: peerId, name: data.name, animalIndex: data.animalIndex });
        this._broadcastRoster();
        // Re-send current vehicle layout + race state to the late joiner.
        this.emit('hostSyncTo', peerId);
      } else {
        // Non-hosts also track names locally for nametags.
        this.roster.set(peerId, { id: peerId, name: data.name, animalIndex: data.animalIndex });
        this.emit('roster', this._rosterArray());
      }
    });

    A.onRoster((data) => {
      this.hostId = data.hostId;
      this.roster.clear();
      for (const p of data.players) this.roster.set(p.id, p);
      this.emit('roster', this._rosterArray());
    });

    A.onReject((data) => {
      this.emit('rejected', data.reason);
      this.leave();
    });

    A.onXform((data, peerId) => this.emit('xform', peerId, data));

    // Claims: only the host arbitrates (first-come wins).
    A.onClaim((data, peerId) => {
      if (this.isHost) this.emit('claimRequest', peerId, data.vehId);
    });
    A.onClaimRes((data) => this.emit('claimResult', data));

    A.onLayout((data) => this.emit('layout', data));
    A.onRace((data) => this.emit('race', data));
    A.onFinish((data, peerId) => {
      // data carries the full race progress so the host can validate it.
      if (this.isHost) this.emit('finishReport', peerId, data);
    });
    A.onStandings((data) => this.emit('standings', data));
  }

  _rosterArray() {
    return [...this.roster.values()];
  }

  _broadcastRoster() {
    this._actions.roster({
      hostId: this.hostId,
      players: this._rosterArray(),
      full: this.roster.size >= CONFIG.maxPlayers,
    });
    this.emit('roster', this._rosterArray());
  }

  // ── Host authority migration ──
  // When the host disconnects, deterministically elect the peer with the
  // smallest id among everyone still present. Everyone runs the same election
  // so they all agree without extra messaging.
  _onHostLeft() {
    const ids = [...this.roster.keys(), this.selfId].filter((id) => id !== this.hostId);
    const newHost = ids.sort()[0];
    this.hostId = newHost;
    if (newHost === this.selfId) {
      this.isHost = true;
      this.emit('becameHost');
      this._broadcastRoster();
    }
    this.emit('hostChanged', newHost);
  }

  // ── Outbound helpers used by main.js ──
  sendTransform(data) { this._actions.xform?.(data); }
  requestClaim(vehId) { this._actions.claim?.({ vehId }, this.hostId); }
  sendClaimResult(res) { this._actions.claimRes?.(res); }      // host only
  sendLayout(layout, target) { this._actions.layout?.(layout, target); } // host only
  sendRace(state, target) { this._actions.race?.(state, target); }       // host only
  reportFinish(payload) { this._actions.finish?.(payload, this.hostId); }
  sendStandings(list) { this._actions.standings?.(list); }     // host only

  leave() {
    try { this.room?.leave(); } catch {}
    this.room = null;
    this.roster.clear();
    this.emit('status', 'disconnected');
  }
}

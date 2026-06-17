import { CONFIG } from './config.js';

// minimap.js draws a corner radar on a 2D canvas: arena bounds, START/FINISH
// markers, the local player (always centered-ish as an arrow), other players as
// dots, and pulsing pings for nearby UNCLAIMED hidden vehicles.

export class Minimap {
  constructor() {
    this.size = 180;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = this.size;
    this.canvas.className = 'minimap';
    document.getElementById('ui-root').appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.world = CONFIG.worldSize;
  }

  // Scale the radar to the actual (host-authoritative) world size.
  setWorldSize(size) { this.world = size; }

  // world coords -> canvas pixels
  _proj(x, z) {
    const px = ((x + this.world / 2) / this.world) * this.size;
    const pz = ((z + this.world / 2) / this.world) * this.size;
    return [px, pz];
  }

  // state: { self:{x,z,heading}, players:[{x,z,color}], vehicles:[{x,z,claimed,near}],
  //          start:{x,z}, finish:{x,z} }
  draw(state) {
    const ctx = this.ctx;
    const S = this.size;
    ctx.clearRect(0, 0, S, S);

    // background
    ctx.fillStyle = 'rgba(20,30,20,0.7)';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.strokeRect(1, 1, S - 2, S - 2);

    // track path
    if (state.trackPath && state.trackPath.length > 1) {
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      state.trackPath.forEach((p, i) => {
        const [x, z] = this._proj(p.x, p.z);
        if (i === 0) ctx.moveTo(x, z); else ctx.lineTo(x, z);
      });
      ctx.stroke();
    }

    // Radar detection ring around the player: shows how close you must get for a
    // hidden bike to start pinging (and how small that reach is on the big map).
    if (state.self) {
      const [sx, sz] = this._proj(state.self.x, state.self.z);
      const r = (CONFIG.proximity.pingRange / this.world) * this.size;
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.004);
      ctx.beginPath(); ctx.arc(sx, sz, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(77,208,255,0.10)';
      ctx.fill();
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = `rgba(77,208,255,${(0.35 + pulse * 0.35).toFixed(2)})`;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // ordered checkpoints — passed ones dimmed, next one highlighted
    for (const c of state.checkpoints || []) {
      const [x, z] = this._proj(c.x, c.z);
      ctx.beginPath();
      ctx.rect(x - 3, z - 3, 6, 6);
      if (c.passed) ctx.fillStyle = 'rgba(59,209,111,0.35)';      // dim green = done
      else if (c.next) ctx.fillStyle = '#ffd24d';                 // bright = next
      else ctx.fillStyle = 'rgba(77,208,255,0.85)';               // upcoming
      ctx.fill();
    }

    // start / finish
    const drawMarker = (p, color, label) => {
      const [x, z] = this._proj(p.x, p.z);
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(x, z, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = '8px system-ui';
      ctx.fillText(label, x - 8, z - 7);
    };
    if (state.start) drawMarker(state.start, '#3bd16f', 'S');
    if (state.finish) drawMarker(state.finish, '#ff5d5d', 'F');

    // DISCOVERED hidden vehicles only (undiscovered ones never appear — the
    // search is radar-guided, not map-guided). Claimed ones are dimmed.
    for (const v of state.vehicles || []) {
      const [x, z] = this._proj(v.x, v.z);
      ctx.fillStyle = v.claimed ? 'rgba(150,150,150,0.6)' : '#ffe27a';
      ctx.beginPath(); ctx.moveTo(x, z - 4); ctx.lineTo(x + 3.5, z + 3); ctx.lineTo(x - 3.5, z + 3);
      ctx.closePath(); ctx.fill();
    }

    // other players
    for (const p of state.players || []) {
      const [x, z] = this._proj(p.x, p.z);
      ctx.fillStyle = '#' + p.color.toString(16).padStart(6, '0');
      ctx.beginPath(); ctx.arc(x, z, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1; ctx.stroke();
    }

    // self as a heading arrow
    if (state.self) {
      const [x, z] = this._proj(state.self.x, state.self.z);
      ctx.save();
      ctx.translate(x, z);
      ctx.rotate(-state.self.heading + Math.PI); // canvas z grows downward
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(0, -7); ctx.lineTo(5, 5); ctx.lineTo(0, 2); ctx.lineTo(-5, 5);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }

  setVisible(v) { this.canvas.style.display = v ? 'block' : 'none'; }
}

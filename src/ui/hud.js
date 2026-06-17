// hud.js — the persistent in-game heads-up display: phase + race timer, the
// "vehicle nearby" hint, live mini-leaderboard, speedometer (driving only),
// the 3-2-1 countdown overlay, and a mute toggle.

export class HUD {
  constructor({ onToggleMute }) {
    this._build(onToggleMute);
  }

  _build(onToggleMute) {
    this.el = document.createElement('div');
    this.el.className = 'hud hidden';
    this.el.innerHTML = `
      <div class="top-left">
        <div class="phase" id="phase">SEARCH</div>
        <div class="timer" id="timer">0.0</div>
      </div>
      <div class="hint" id="hint">🚲 Vehicle nearby — press M to mount</div>
      <div class="cp-hud hidden" id="cphud">
        <div class="cp-arrow" id="cparrow">▲</div>
        <div class="cp-count" id="cpcount">START</div>
      </div>
      <div class="wrongway hidden" id="wrongway">⚠ WRONG WAY ⚠</div>
      <div class="leaderboard">
        <h4>Standings</h4>
        <ol id="board"></ol>
      </div>
      <div class="speedo" id="speedo"><span class="val" id="speed">0</span> <span class="unit">km/h</span></div>
      <div class="controls-hint" id="chint"></div>`;

    this.countdownEl = document.createElement('div');
    this.countdownEl.className = 'countdown hidden';
    this.countdownEl.innerHTML = `<div class="num" id="cd"></div>`;

    this.muteBtn = document.createElement('button');
    this.muteBtn.className = 'mute-btn';
    this.muteBtn.textContent = '🔊';
    this._muted = false;
    this.muteBtn.onclick = () => {
      this._muted = !this._muted;
      this.muteBtn.textContent = this._muted ? '🔇' : '🔊';
      onToggleMute(this._muted);
    };

    const root = document.getElementById('ui-root');
    root.appendChild(this.el);
    root.appendChild(this.countdownEl);
    root.appendChild(this.muteBtn);

    this.phaseEl = this.el.querySelector('#phase');
    this.timerEl = this.el.querySelector('#timer');
    this.hintEl = this.el.querySelector('#hint');
    this.boardEl = this.el.querySelector('#board');
    this.speedoEl = this.el.querySelector('#speedo');
    this.speedEl = this.el.querySelector('#speed');
    this.chint = this.el.querySelector('#chint');
    this.cdNum = this.countdownEl.querySelector('#cd');
    this.cpHud = this.el.querySelector('#cphud');
    this.cpArrow = this.el.querySelector('#cparrow');
    this.cpCount = this.el.querySelector('#cpcount');
    this.wrongWayEl = this.el.querySelector('#wrongway');
  }

  // Race navigation HUD: a "next target" arrow (screenAngle in radians, 0 = dead
  // ahead), the checkpoint counter text (e.g. "3 / 8"), and the WRONG WAY flash.
  setCheckpoint(counterText, screenAngle, wrongWay, started) {
    this.cpHud.classList.remove('hidden');
    this.cpCount.textContent = counterText;
    // CSS rotation is clockwise-positive; our screenAngle is CCW from forward.
    this.cpArrow.style.transform = `rotate(${-screenAngle}rad)`;
    this.cpArrow.style.opacity = started ? '1' : '0.7';
    this.wrongWayEl.classList.toggle('hidden', !wrongWay);
  }

  hideCheckpoint() {
    this.cpHud.classList.add('hidden');
    this.wrongWayEl.classList.add('hidden');
  }

  setPhase(phase) {
    const labels = { search: 'SEARCH 🔎', countdown: 'GET READY', racing: 'RACE! 🏁', finished: 'FINISHED' };
    this.phaseEl.textContent = labels[phase] || phase.toUpperCase();
    // Show controls hint relevant to phase.
    this.chint.innerHTML = phase === 'search'
      ? 'W/S: move · A/D: turn<br>mouse / Q-E: look<br>M: mount a vehicle'
      : 'W/S: gas/brake · A/D: steer<br>Space: handbrake · M/F: dismount';
    if (phase !== 'racing') this.hideCheckpoint();
  }

  setTimer(seconds) {
    this.timerEl.textContent = seconds.toFixed(1);
  }

  showHint(show, text) {
    if (text) this.hintEl.textContent = text;
    this.hintEl.classList.toggle('show', show);
  }

  setDriving(driving) {
    this.speedoEl.classList.toggle('show', driving);
  }

  setSpeed(kmh) {
    this.speedEl.textContent = Math.round(kmh);
  }

  // entries: [{name, place, status}] sorted; selfId to highlight.
  setLeaderboard(entries, selfId) {
    this.boardEl.innerHTML = '';
    for (const e of entries) {
      const li = document.createElement('li');
      li.className = e.id === selfId ? 'me' : '';
      li.textContent = `${escapeHtml(e.name)}${e.detail ? ' — ' + e.detail : ''}`;
      this.boardEl.appendChild(li);
    }
  }

  // Animate the 3-2-1-GO countdown. Returns when done via onTick callback.
  showCountdown(n) {
    this.countdownEl.classList.remove('hidden');
    this.cdNum.textContent = n > 0 ? String(n) : 'GO!';
    // restart CSS animation
    this.cdNum.style.animation = 'none';
    void this.cdNum.offsetWidth;
    this.cdNum.style.animation = '';
  }
  hideCountdown() { this.countdownEl.classList.add('hidden'); }

  show() { this.el.classList.remove('hidden'); }
  hide() { this.el.classList.add('hidden'); this.hideCountdown(); }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

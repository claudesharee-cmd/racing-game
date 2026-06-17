import { ANIMALS, CONFIG } from '../config.js';

// lobby.js — shows the shareable room code (host), the live roster (2–5), the
// connection status, and a host-only Start button (enabled at >= minPlayers).

export class Lobby {
  constructor({ onStart, onLeave }) {
    this.onStart = onStart;
    this.onLeave = onLeave;
    this._build();
  }

  _build() {
    this.el = document.createElement('div');
    this.el.className = 'screen hidden';
    this.el.innerHTML = `
      <div class="card">
        <h1 class="title" style="font-size:30px">Lobby</h1>
        <p class="subtitle">Waiting for players (${CONFIG.minPlayers}–${CONFIG.maxPlayers})…</p>

        <div class="code-badge" id="code-badge">
          <div><div style="font-size:11px;color:var(--muted)">ROOM CODE</div><div class="code" id="code">—</div></div>
          <button class="ghost" id="copy">Copy</button>
        </div>

        <ul class="player-list" id="list"></ul>

        <div class="status-line"><span class="status-dot" id="dot"></span><span id="status">Connecting…</span></div>
        <div class="error-text" id="err"></div>

        <div class="row">
          <button class="ghost" id="leave">Leave</button>
          <button id="start" disabled>Start game</button>
        </div>
        <p class="subtitle" id="start-hint" style="margin-top:12px;font-size:12px"></p>
      </div>`;

    this.codeEl = this.el.querySelector('#code');
    this.listEl = this.el.querySelector('#list');
    this.dot = this.el.querySelector('#dot');
    this.statusEl = this.el.querySelector('#status');
    this.startBtn = this.el.querySelector('#start');
    this.startHint = this.el.querySelector('#start-hint');
    this.err = this.el.querySelector('#err');
    this.codeBadge = this.el.querySelector('#code-badge');

    this.el.querySelector('#copy').onclick = () => {
      navigator.clipboard?.writeText(this.codeEl.textContent).catch(() => {});
      const b = this.el.querySelector('#copy');
      b.textContent = 'Copied!';
      setTimeout(() => (b.textContent = 'Copy'), 1200);
    };
    this.startBtn.onclick = () => this.onStart();
    this.el.querySelector('#leave').onclick = () => this.onLeave();

    document.getElementById('ui-root').appendChild(this.el);
  }

  setHost(isHost, code) {
    this.codeEl.textContent = code || '—';
    // Only the host sees a Start button; non-hosts wait for the host.
    this.startBtn.style.display = isHost ? 'block' : 'none';
    this.codeBadge.style.display = code ? 'flex' : 'none';
  }

  setStatus(status) {
    const map = { connecting: 'Connecting…', connected: 'Connected', failed: 'Connection failed', disconnected: 'Disconnected' };
    this.statusEl.textContent = map[status] || status;
    this.dot.className = 'status-dot ' + status;
    if (status === 'failed') {
      this.err.textContent = 'Could not connect. Check the code and that everyone is on the same WiFi.';
    }
  }

  setError(msg) { this.err.textContent = msg || ''; }

  // roster: [{id,name,animalIndex}], selfId, hostId
  setRoster(roster, selfId, hostId, isHost) {
    this.listEl.innerHTML = '';
    for (const p of roster) {
      const a = ANIMALS[p.animalIndex % ANIMALS.length];
      const li = document.createElement('li');
      li.innerHTML = `
        <span class="dot" style="background:#${a.color.toString(16).padStart(6, '0')}"></span>
        <span>${escapeHtml(p.name)}</span>
        ${p.id === hostId ? '<span class="host-tag">host</span>' : ''}
        ${p.id === selfId ? '<span class="you">you</span>' : ''}`;
      this.listEl.appendChild(li);
    }
    const n = roster.length;
    const enough = n >= CONFIG.minPlayers;
    if (isHost) {
      this.startBtn.disabled = !enough;
      this.startHint.textContent = enough
        ? 'Ready! Press Start when everyone has joined.'
        : `Need at least ${CONFIG.minPlayers} players to start (${n} so far).`;
    } else {
      this.startHint.textContent = 'Waiting for the host to start the game…';
    }
  }

  show() { this.el.classList.remove('hidden'); }
  hide() { this.el.classList.add('hidden'); }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

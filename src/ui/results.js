// results.js — final standings screen with placement + time, and a "Play again"
// button. Only the host's Play again re-hides vehicles & resets the round; for
// non-hosts the button is hidden and they're told the host controls the rematch.

export class Results {
  constructor({ onPlayAgain, onLeave }) {
    this.onPlayAgain = onPlayAgain;
    this.onLeave = onLeave;
    this._build();
  }

  _build() {
    this.el = document.createElement('div');
    this.el.className = 'screen hidden';
    this.el.innerHTML = `
      <div class="card">
        <h1 class="title" style="font-size:32px">🏁 Results</h1>
        <p class="subtitle" id="sub">Final standings</p>
        <ul class="results-list" id="list"></ul>
        <div class="row">
          <button class="ghost" id="leave">Leave</button>
          <button id="again">Play again</button>
        </div>
        <p class="subtitle" id="hint" style="margin-top:12px;font-size:12px"></p>
      </div>`;

    this.listEl = this.el.querySelector('#list');
    this.againBtn = this.el.querySelector('#again');
    this.hintEl = this.el.querySelector('#hint');
    this.againBtn.onclick = () => this.onPlayAgain();
    this.el.querySelector('#leave').onclick = () => this.onLeave();
    document.getElementById('ui-root').appendChild(this.el);
  }

  // standings: [{place,name,time,id}], selfId, isHost
  show(standings, selfId, isHost) {
    this.listEl.innerHTML = '';
    const medals = ['🥇', '🥈', '🥉'];
    for (const s of standings) {
      const li = document.createElement('li');
      if (s.place === 1) li.className = 'gold';
      const timeText = s.time != null ? `${s.time.toFixed(2)}s` : 'DNF';
      li.innerHTML = `
        <span class="place">${medals[s.place - 1] || s.place}</span>
        <span>${escapeHtml(s.name)}${s.id === selfId ? ' (you)' : ''}</span>
        <span class="time">${timeText}</span>`;
      this.listEl.appendChild(li);
    }
    this.againBtn.style.display = isHost ? 'block' : 'none';
    this.hintEl.textContent = isHost
      ? 'Press Play again to re-hide the vehicles and start a new round.'
      : 'Waiting for the host to start a new round…';
    this.el.classList.remove('hidden');
  }

  hide() { this.el.classList.add('hidden'); }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

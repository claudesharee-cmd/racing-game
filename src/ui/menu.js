import { ANIMALS } from '../config.js';

// menu.js — the entry screen: pick a name + animal, then Host or Join.
// Calls back to main.js via onHost(name, animalIndex) / onJoin(code, name, idx).

export class Menu {
  constructor({ onHost, onJoin }) {
    this.onHost = onHost;
    this.onJoin = onJoin;
    this.animalIndex = 0;
    this._build();
  }

  _build() {
    this.el = document.createElement('div');
    this.el.className = 'screen';
    this.el.innerHTML = `
      <div class="card">
        <h1 class="title">Hidden Wheels</h1>
        <p class="subtitle">Find a hidden ride, then race your friends to the finish. 🐾🏁</p>

        <label>Your name</label>
        <input id="name" type="text" maxlength="14" placeholder="e.g. Zoomer" />

        <label>Pick your animal</label>
        <div class="animals" id="animals"></div>

        <label id="join-label" style="display:none">Room code</label>
        <input id="code" type="text" class="code-input" maxlength="5" placeholder="ABCDE" style="display:none" />

        <div class="row">
          <button id="host">Host a game</button>
          <button id="join" class="secondary">Join a game</button>
        </div>
        <div class="error-text" id="err"></div>
        <p class="subtitle" style="margin-top:18px;font-size:12px">
          Best on the same WiFi. One person hosts &amp; shares the 5-letter code; up to 4 others join.
        </p>
      </div>`;

    // animal chips
    const wrap = this.el.querySelector('#animals');
    ANIMALS.forEach((a, i) => {
      const chip = document.createElement('div');
      chip.className = 'animal-chip' + (i === 0 ? ' sel' : '');
      chip.innerHTML = `<div class="dot" style="background:#${a.color.toString(16).padStart(6, '0')}"></div>${a.species}`;
      chip.onclick = () => {
        this.animalIndex = i;
        wrap.querySelectorAll('.animal-chip').forEach((c) => c.classList.remove('sel'));
        chip.classList.add('sel');
      };
      wrap.appendChild(chip);
    });

    this.nameInput = this.el.querySelector('#name');
    this.codeInput = this.el.querySelector('#code');
    this.joinLabel = this.el.querySelector('#join-label');
    this.err = this.el.querySelector('#err');
    this._joinMode = false;

    this.el.querySelector('#host').onclick = () => {
      const name = this._validName();
      if (name) this.onHost(name, this.animalIndex);
    };

    this.el.querySelector('#join').onclick = () => {
      // First click reveals the code field; second click (with code) joins.
      if (!this._joinMode) {
        this._joinMode = true;
        this.joinLabel.style.display = 'block';
        this.codeInput.style.display = 'block';
        this.codeInput.focus();
        return;
      }
      const name = this._validName();
      const code = this.codeInput.value.trim().toUpperCase();
      if (!name) return;
      if (code.length !== 5) { this.err.textContent = 'Enter the 5-letter room code.'; return; }
      this.onJoin(code, name, this.animalIndex);
    };

    document.getElementById('ui-root').appendChild(this.el);
  }

  _validName() {
    const n = this.nameInput.value.trim();
    if (!n) { this.err.textContent = 'Please enter a name.'; this.nameInput.focus(); return null; }
    this.err.textContent = '';
    return n;
  }

  setError(msg) { this.err.textContent = msg || ''; }
  hide() { this.el.classList.add('hidden'); }
  show() { this.el.classList.remove('hidden'); this.err.textContent = ''; }
}

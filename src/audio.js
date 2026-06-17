// audio.js — all sound is synthesized with the Web Audio API so we ship ZERO
// licensed audio files (fully free / no assets to bundle). If you'd rather use
// CC0 sound files, drop them in assets/audio/ and load them here instead.
//
// Provides: engine loop (pitch follows speed), found chime, countdown beeps,
// finish fanfare, plus a global mute toggle.

export class Audio {
  constructor() {
    this.muted = false;
    this.ctx = null;
    this._engine = null;
  }

  // Must be created after a user gesture (browsers block autoplay). main.js
  // calls this on the first click.
  ensure() {
    if (this.ctx) return;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.6;
    this.master.connect(this.ctx.destination);
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.6;
  }

  _beep(freq, dur, type = 'sine', when = 0, gain = 0.4) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + when;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  foundChime() {
    this._beep(880, 0.12, 'triangle', 0, 0.3);
    this._beep(1320, 0.18, 'triangle', 0.1, 0.3);
  }

  countdownBeep(final = false) {
    this._beep(final ? 880 : 440, final ? 0.4 : 0.15, 'square', 0, 0.35);
  }

  // Radar "sonar" blip for the hidden-vehicle search. intensity 0..1 (closer =
  // higher pitch + louder) gives a hot/cold cue without revealing the location.
  radarPing(intensity = 0.5) {
    const f = 520 + intensity * 700;
    this._beep(f, 0.09, 'sine', 0, 0.12 + intensity * 0.18);
  }

  finishFanfare() {
    [523, 659, 784, 1046].forEach((f, i) => this._beep(f, 0.3, 'triangle', i * 0.12, 0.3));
  }

  // Continuous engine tone whose pitch tracks normalized speed [0..1].
  startEngine() {
    if (!this.ctx || this._engine) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.value = 60;
    g.gain.value = 0.0;
    osc.connect(g).connect(this.master);
    osc.start();
    this._engine = { osc, g };
  }

  setEngineSpeed(norm) {
    if (!this._engine) return;
    const f = 55 + norm * 180;
    this._engine.osc.frequency.setTargetAtTime(f, this.ctx.currentTime, 0.05);
    this._engine.g.gain.setTargetAtTime(0.06 + norm * 0.10, this.ctx.currentTime, 0.1);
  }

  stopEngine() {
    if (!this._engine) return;
    try { this._engine.osc.stop(); } catch {}
    this._engine = null;
  }
}

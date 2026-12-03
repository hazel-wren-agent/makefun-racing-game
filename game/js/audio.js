// audio.js — every sound is synthesised with WebAudio oscillators, so the
// game ships no audio files and makes no network request. The engine note
// follows the player's speed; beeps run the countdown; a short arpeggio
// marks the finish. Nothing plays until the first key or click (autoplay
// rules), and M toggles mute.

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.engineOsc = null;
    this.engineGain = null;
    this.muted = false;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    this.ctx = new AudioCtor();
    this.engineOsc = this.ctx.createOscillator();
    this.engineGain = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 620;
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 55;
    this.engineGain.gain.value = 0;
    this.engineOsc.connect(filter);
    filter.connect(this.engineGain);
    this.engineGain.connect(this.ctx.destination);
    this.engineOsc.start();
  }

  setEngine(speedPx, racing) {
    if (!this.ctx || !this.engineOsc) return;
    const target = this.muted || !racing ? 0 : 0.028 + Math.min(0.05, speedPx / 6000);
    this.engineGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.08);
    this.engineOsc.frequency.setTargetAtTime(52 + speedPx * 0.55, this.ctx.currentTime, 0.06);
  }

  beep(freq, seconds, when = 0, type = 'square', volume = 0.12) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + when;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + seconds);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + seconds + 0.02);
  }

  countdownBeep(final) {
    this.beep(final ? 880 : 440, final ? 0.34 : 0.16, 0, 'square', 0.14);
  }

  finishJingle() {
    const notes = [523, 659, 784, 1047];
    notes.forEach((f, i) => this.beep(f, 0.22, i * 0.13, 'triangle', 0.16));
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }
}

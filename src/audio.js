// Procedural Spatial Web Audio Engine for SUNKEN LIGHT
// Synthesizes a realistic echoing abandoned municipal natatorium:
//   - 3.4s cathedral-scale tiled-hall impulse response convolution reverb
//   - Gentle breeze drifting through broken clerestory windows
//   - Irregular echoing water droplets falling into the deep-end pool
//   - Surface-aware footsteps (dry grit/tile vs. wet puddle splash)

export class NatatoriumAudio {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.master = null;
    this.reverb = null;
    this.dripTimer = null;
    this.stepAccum = 0;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.enabled = true;
      if (this.master) this.master.gain.setTargetAtTime(0.65, this.ctx.currentTime, 0.2);
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.001;
    this.master.connect(this.ctx.destination);

    // Build synthetic 3.2-second large tiled swimming-hall impulse response
    const rate = this.ctx.sampleRate;
    const len = Math.floor(rate * 3.2);
    const ir = this.ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        // Early tiled reflections + bright decaying metallic/ceramic tail
        const env = Math.exp(-t * 1.65) * (1.0 - Math.exp(-t * 45.0));
        const early = (i < rate * 0.14 && i % Math.floor(rate * 0.017) < 4) ? 0.45 : 0.0;
        data[i] = ((Math.random() * 2 - 1) * env * 0.55 + early * (Math.random() * 2 - 1));
      }
    }
    this.reverb = this.ctx.createConvolver();
    this.reverb.buffer = ir;
    const revGain = this.ctx.createGain();
    revGain.gain.value = 0.62;
    this.reverb.connect(revGain);
    revGain.connect(this.master);

    this._startAmbientWind();
    this._scheduleDrip();

    this.enabled = true;
    this.master.gain.setTargetAtTime(0.65, this.ctx.currentTime, 0.5);
  }

  toggle() {
    if (!this.ctx) {
      this.init();
      return true;
    }
    this.enabled = !this.enabled;
    if (this.enabled && this.ctx.state === 'suspended') this.ctx.resume();
    this.master.gain.setTargetAtTime(this.enabled ? 0.65 : 0.0, this.ctx.currentTime, 0.15);
    return this.enabled;
  }

  _startAmbientWind() {
    const rate = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, rate * 4, rate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029;
      b1 = 0.985 * b1 + w * 0.032;
      b2 = 0.950 * b2 + w * 0.048;
      d[i] = (b0 + b1 + b2) * 0.4;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 260;
    filter.Q.value = 1.8;

    // Gentle LFO modulating wind pitch through broken windows
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.09;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 110;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    const gain = this.ctx.createGain();
    gain.gain.value = 0.18;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    gain.connect(this.reverb);
    src.start();
  }

  _scheduleDrip() {
    const delay = 1800 + Math.random() * 4400;
    this.dripTimer = setTimeout(() => {
      if (this.enabled && this.ctx && this.ctx.state === 'running') {
        this._playWaterDrip();
      }
      this._scheduleDrip();
    }, delay);
  }

  _playWaterDrip() {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const baseFreq = 920 + Math.random() * 680;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    // Classic upward bubble pitch chirp of a droplet hitting stagnant water
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.92, now + 0.055);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.09 + Math.random() * 0.05, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

    osc.connect(gain);
    gain.connect(this.master);
    gain.connect(this.reverb);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  playFootstep(isWet = false) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dur = isWet ? 0.14 : 0.085;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, isWet ? 1.8 : 2.8);
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = isWet ? 'bandpass' : 'lowpass';
    filt.frequency.value = isWet ? (1600 + Math.random() * 600) : (680 + Math.random() * 220);
    filt.Q.value = isWet ? 1.4 : 0.7;

    const gain = this.ctx.createGain();
    gain.gain.value = isWet ? 0.16 : 0.13;

    src.connect(filt);
    filt.connect(gain);
    gain.connect(this.master);
    gain.connect(this.reverb);
    src.start(now);
  }
}

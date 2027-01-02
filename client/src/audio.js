// Everything is synthesized, so there is nothing to download. One-shots are short node chains the browser frees itself.
const SURFACES = {
  grass: { freq: 420, q: 0.8, decay: 0.09, gain: 0.7 },
  wood: { freq: 780, q: 3.5, decay: 0.11, gain: 1.1 },
  stone: { freq: 1900, q: 1.6, decay: 0.06, gain: 0.9 },
  slick: { freq: 3200, q: 1.2, decay: 0.12, gain: 0.5 },
};

export class Sound {
  #ctx = null;
  #volume = 0.7;

  /** Must run inside a user gesture. Safe to call repeatedly. */
  start() {
    if (this.#ctx) return void this.#ctx.resume();
    const ctx = (this.#ctx = new AudioContext({ latencyHint: 'interactive' }));
    this.master = ctx.createGain();
    this.master.gain.value = this.#volume;
    this.master.connect(ctx.destination);

    const noise = (this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate));
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    this.breeze = this.#loop(380, 0.035); // always there, quiet
    this.rush = this.#loop(900, 0); // air rushing past, follows speed
  }

  setVolume(v) {
    this.#volume = v;
    this.master?.gain.setTargetAtTime(v, this.#ctx.currentTime, 0.05);
  }

  get running() {
    return this.#ctx?.state === 'running';
  }

  /** Somebody's voice, which comes in pieces: { play(samples, rate), move(point), stop() }. */
  speaker() {
    const ctx = this.#ctx, out = this.#panner({ x: 0, y: 0, z: 0 }, 2.5), queue = new Set();
    let next = 0;
    return {
      play(samples, rate) {
        const now = ctx.currentTime;
        if (next > now + 0.6) return; // a hiccup brought too much at once
        if (next < now + 0.01) next = now + 0.1; // room for the next pieces to be late
        const buffer = ctx.createBuffer(1, samples.length, rate), source = ctx.createBufferSource();
        buffer.copyToChannel(samples, 0);
        source.buffer = buffer;
        source.connect(out);
        source.start(next);
        next += buffer.duration;
        queue.add(source);
        source.onended = () => queue.delete(source);
      },
      move({ x, y, z }) {
        [out.positionX.value, out.positionY.value, out.positionZ.value] = [x, y, z];
      },
      stop() {
        for (const source of queue) source.stop();
        out.disconnect();
      },
    };
  }

  /** Pause everything while the page is hidden. */
  suspend(hidden) {
    if (hidden) this.#ctx?.suspend();
    else this.#ctx?.resume();
  }

  update({ p, q }, speed) {
    if (!this.#ctx) return;
    const now = this.#ctx.currentTime, l = this.#ctx.listener;
    const fx = -2 * (q.x * q.z + q.w * q.y), fy = -2 * (q.y * q.z - q.w * q.x), fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
    if (l.positionX) {
      l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z;
      l.forwardX.value = fx; l.forwardY.value = fy; l.forwardZ.value = fz;
    } else {
      l.setPosition(p.x, p.y, p.z);
      l.setOrientation(fx, fy, fz, 0, 1, 0);
    }
    const k = Math.min(1, Math.max(0, (speed - 2.5) / 10));
    this.rush.gain.gain.setTargetAtTime(k * k * 0.35, now, 0.08);
    this.rush.filter.frequency.setTargetAtTime(500 + 1400 * k, now, 0.08);
  }

  /** A hand landing on a surface. */
  slap(at, material, speed) {
    if (!this.#ctx || this.#ctx.state !== 'running') return;
    const s = SURFACES[material] ?? SURFACES.stone;
    const source = this.#ctx.createBufferSource();
    source.buffer = this.noise;
    source.playbackRate.value = 0.85 + Math.random() * 0.3;
    const filter = this.#filter('bandpass', s.freq * (0.9 + Math.random() * 0.2), s.q);
    const gain = this.#envelope(s.gain * Math.min(1, 0.15 + speed / 7), s.decay);
    source.connect(filter).connect(gain).connect(this.#panner(at));
    source.start(0, Math.random(), s.decay * 5);
  }

  /** Launching off a surface. */
  whoosh(at, speed) {
    if (!this.#ctx || this.#ctx.state !== 'running') return;
    const now = this.#ctx.currentTime;
    const source = this.#ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = this.#filter('bandpass', 350, 1.2);
    filter.frequency.exponentialRampToValueAtTime(1300, now + 0.16);
    const gain = this.#envelope(0.22 * Math.min(1, speed / 6.5), 0.13);
    source.connect(filter).connect(gain).connect(this.#panner(at));
    source.start(0, Math.random(), 0.5);
  }

  /** A gunshot: a crack of noise over a falling thump, bigger for bigger guns. */
  shot(at, { damage, pellets }) {
    if (!this.#ctx || this.#ctx.state !== 'running') return;
    const power = Math.min(1, (damage * pellets) / 110), now = this.#ctx.currentTime, out = this.#panner(at, 5);
    const source = this.#ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = this.#filter('lowpass', 5200 - 2200 * power, 0.6);
    filter.frequency.exponentialRampToValueAtTime(350, now + 0.12 + 0.25 * power);
    source.connect(filter).connect(this.#envelope(0.7 + 0.5 * power, 0.05 + 0.1 * power)).connect(out);
    source.start(0, Math.random(), 0.8);
    this.#tone(150, 38, 0.8 + 0.5 * power, 0.04 + 0.05 * power, out);
  }

  /** Something going into a body. */
  flesh(at, blunt) {
    if (!this.#ctx || this.#ctx.state !== 'running') return;
    const source = this.#ctx.createBufferSource(), out = this.#panner(at, 2);
    source.buffer = this.noise;
    source.playbackRate.value = 0.5 + Math.random() * 0.2;
    source.connect(this.#filter('lowpass', blunt ? 500 : 1300, 2)).connect(this.#envelope(1, 0.05)).connect(out);
    source.start(0, Math.random(), 0.4);
    this.#tone(blunt ? 130 : 210, 60, 0.7, 0.03, out);
  }

  /** A monster. High: a shriek; low: ground breaking open. */
  roar(at, high) {
    if (!this.#ctx || this.#ctx.state !== 'running') return;
    const out = this.#panner(at, 9), now = this.#ctx.currentTime, source = this.#ctx.createBufferSource();
    source.buffer = this.noise;
    source.playbackRate.value = high ? 1.2 : 0.4;
    const filter = this.#filter('bandpass', high ? 1900 : 260, high ? 5 : 1.5);
    filter.frequency.exponentialRampToValueAtTime(high ? 700 : 90, now + 1.1);
    source.connect(filter).connect(this.#envelope(1.6, 0.4)).connect(out);
    source.start(0, Math.random(), 1.6);
    for (const [from, to] of high ? [[1150, 420], [1240, 390], [610, 240]] : [[95, 34], [140, 40]]) this.#tone(from, to, 0.6, 0.32, out);
  }

  click(at) {
    if (!this.#ctx || this.#ctx.state !== 'running') return;
    this.#tone(1500, 700, 0.35, 0.012, this.#panner(at));
  }

  /** An explosion. */
  boom(at) {
    if (!this.#ctx || this.#ctx.state !== 'running') return;
    const source = this.#ctx.createBufferSource(), out = this.#panner(at, 12);
    source.buffer = this.noise;
    source.playbackRate.value = 0.55;
    const filter = this.#filter('lowpass', 3800, 0.6);
    filter.frequency.exponentialRampToValueAtTime(120, this.#ctx.currentTime + 1.1);
    source.connect(filter).connect(this.#envelope(2.2, 0.32)).connect(out);
    source.start(0, 0, 2.4);
    this.#tone(95, 24, 1.8, 0.28, out);
  }

  #tone(from, to, peak, decay, out) {
    const osc = this.#ctx.createOscillator(), now = this.#ctx.currentTime;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(to, now + decay * 3);
    osc.connect(this.#envelope(peak, decay)).connect(out);
    osc.start(now);
    osc.stop(now + decay * 5);
  }

  #filter(type, frequency, q) {
    const f = this.#ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.Q.value = q;
    return f;
  }

  #envelope(peak, decay) {
    const g = this.#ctx.createGain(), now = this.#ctx.currentTime;
    g.gain.setValueAtTime(peak, now);
    g.gain.exponentialRampToValueAtTime(0.0005, now + decay * 4);
    return g;
  }

  #panner({ x, y, z }, refDistance = 1.2) {
    // equalpower instead of HRTF: a fraction of the cost on Quest 2
    const p = new PannerNode(this.#ctx, { panningModel: 'equalpower', distanceModel: 'inverse', refDistance, rolloffFactor: 1.4, positionX: x, positionY: y, positionZ: z });
    p.connect(this.master);
    return p;
  }

  #loop(frequency, level) {
    const source = this.#ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter = this.#filter('lowpass', frequency, 0.5), gain = this.#ctx.createGain();
    gain.gain.value = level;
    source.connect(filter).connect(gain).connect(this.master);
    source.start();
    return { filter, gain };
  }
}

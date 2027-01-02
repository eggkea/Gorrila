const RATE = 48000, PIECE = 40_000; // microseconds of sound in one message
const LOUD = 0.008, HANG = 500; // quieter than this for so many ms is silence, which is not sent
const TALKING = 250; // ms a voice counts as talking after its last message

/** Talking to whoever is near. Every voice goes through the server, so players never learn each other's address. */
export class Voice {
  last = null; // id of whoever was heard last
  paused = false;
  #mic = null; // { stream, ctx, encoder } while the microphone is on
  #wanted = 0; // tells an opening microphone that it is no longer wanted
  #speakers = new Map(); // id -> { decoder, out, until }
  #muted = new Set();

  /** @param onLost called when the microphone stops by itself, for example because it was unplugged */
  constructor(sound, network, onLost) {
    Object.assign(this, { sound, network, onLost });
  }

  static canTalk = Boolean(globalThis.AudioEncoder && navigator.mediaDevices);
  static canHear = Boolean(globalThis.AudioDecoder);

  /** Is the microphone allowed without the browser asking? */
  static async allowed() {
    const answer = await navigator.permissions?.query({ name: 'microphone' }).catch(() => null);
    return answer?.state === 'granted';
  }

  /** Turn the microphone on. The browser asks the player the first time; throws if there is none or they say no. */
  async open() {
    this.close();
    if (!Voice.canTalk) throw new Error('this browser cannot do it');
    const wanted = this.#wanted, stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const stop = () => stream.getTracks().forEach((t) => t.stop());
    if (wanted !== this.#wanted) return stop();
    const mic = (this.#mic = { stream, ctx: new AudioContext({ sampleRate: RATE }), encoder: null });
    const lost = () => {
      if (mic !== this.#mic) return;
      this.close();
      this.onLost();
    };
    stream.getAudioTracks()[0].onended = lost;
    try {
      await mic.ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}mic.js`);
      if (mic !== this.#mic) return;
      mic.encoder = new AudioEncoder({
        output: (chunk) => {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          this.network.sendVoice(bytes);
        },
        error: lost,
      });
      mic.encoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: 24_000, opus: { frameDuration: PIECE, complexity: 4 } });
      const node = new AudioWorkletNode(mic.ctx, 'mic');
      let time = 0, openUntil = 0, before = null;
      const encode = (data) => {
        const piece = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: data.length, numberOfChannels: 1, timestamp: time, data });
        mic.encoder.encode(piece);
        piece.close();
        time += PIECE;
      };
      node.port.onmessage = ({ data }) => {
        if (mic !== this.#mic) return;
        const now = performance.now(), loud = Math.sqrt(data.reduce((sum, s) => sum + s * s, 0) / data.length) > LOUD;
        if (loud && !this.paused) {
          if (now > openUntil && before) encode(before); // how the word began
          openUntil = now + HANG;
        }
        const open = !this.paused && now < openUntil;
        if (open) encode(data);
        before = open ? null : data;
      };
      mic.ctx.createMediaStreamSource(stream).connect(node).connect(mic.ctx.destination); // silent: the node puts nothing out
    } catch (error) {
      if (mic === this.#mic) this.close();
      throw error;
    }
  }

  close() {
    this.#wanted++;
    const mic = this.#mic;
    this.#mic = null;
    if (!mic) return;
    mic.stream.getTracks().forEach((t) => t.stop());
    mic.ctx.close();
    if (mic.encoder && mic.encoder.state !== 'closed') mic.encoder.close();
  }

  /** A piece of somebody's voice. */
  receive(id, data) {
    if (!Voice.canHear || !this.sound.running || this.#muted.has(id)) return;
    this.last = id;
    let speaker = this.#speakers.get(id);
    if (!speaker) {
      const out = this.sound.speaker();
      speaker = { out, until: 0, decoder: new AudioDecoder({
        output: (piece) => {
          const samples = new Float32Array(piece.numberOfFrames);
          piece.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
          out.play(samples, piece.sampleRate);
          piece.close();
        },
        error: () => this.#speakers.get(id) === speaker && this.#silence(id), // the next message starts afresh
      }) };
      speaker.decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1 });
      this.#speakers.set(id, speaker);
    }
    speaker.until = performance.now() + TALKING;
    speaker.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: 0, data }));
  }

  /** Keep a voice where its player's head is. Returns whether they are talking. */
  follow(id, head) {
    const speaker = this.#speakers.get(id);
    speaker?.out.move(head);
    return Boolean(speaker) && performance.now() < speaker.until;
  }

  #silence(id) {
    const speaker = this.#speakers.get(id);
    this.#speakers.delete(id);
    speaker?.out.stop();
    if (speaker && speaker.decoder.state !== 'closed') speaker.decoder.close();
  }

  /** Someone left; their id goes to somebody else. */
  forget(id) {
    this.#silence(id);
    this.#muted.delete(id);
    if (this.last === id) this.last = null;
  }

  isMuted(id) {
    return this.#muted.has(id);
  }

  /** Mute whoever was heard last; once they are muted, unmute everyone. */
  toggleLast() {
    if (this.last === null) return;
    if (this.#muted.has(this.last)) return this.#muted.clear();
    this.#muted.add(this.last);
    this.#silence(this.last);
  }
}

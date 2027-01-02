// Runs on the audio thread: hands the microphone over in pieces of 40 ms.
registerProcessor('mic', class extends AudioWorkletProcessor {
  piece = new Float32Array(1920);
  filled = 0;

  process([[samples]]) {
    if (!samples) return true;
    for (const s of samples) {
      this.piece[this.filled++] = s;
      if (this.filled < this.piece.length) continue;
      this.port.postMessage(this.piece);
      this.filled = 0;
    }
    return true;
  }
});

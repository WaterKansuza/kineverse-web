/**
 * AudioWorkletProcessor that batches 128-sample Web Audio frames off the main thread
 * into ~32ms Float32Array chunks transferred zero-copy to the main Whisper STT bridge.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const targetChunkSamples = Number(options?.processorOptions?.chunkSamples);
    this.chunkSamples =
      Number.isFinite(targetChunkSamples) && targetChunkSamples > 0
        ? Math.round(targetChunkSamples)
        : 1536;
    this.buffer = new Float32Array(this.chunkSamples);
    this.offset = 0;
  }

  process(inputs) {
    const channel = inputs?.[0]?.[0];
    if (!channel || channel.length === 0) return true;
    let i = 0;
    while (i < channel.length) {
      const space = this.chunkSamples - this.offset;
      const take = Math.min(space, channel.length - i);
      this.buffer.set(channel.subarray(i, i + take), this.offset);
      this.offset += take;
      i += take;
      if (this.offset >= this.chunkSamples) {
        const out = this.buffer;
        this.port.postMessage(out, [out.buffer]);
        this.buffer = new Float32Array(this.chunkSamples);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor);

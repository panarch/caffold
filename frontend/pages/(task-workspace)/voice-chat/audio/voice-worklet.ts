// Each node has its own input and port. Only the mic node sends to the socket.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

declare function registerProcessor(name: string, type: typeof PcmFrames): void;

class PcmFrames extends AudioWorkletProcessor {
  private readonly frame: Int16Array;
  private readonly rate: number;
  private phase = 0;
  private count = 0;
  private sum = 0;
  private index = 0;

  constructor(options: { processorOptions: { rate: number } }) {
    super();
    this.rate = options.processorOptions.rate;
    this.frame = new Int16Array(this.rate / 50);
  }

  process(inputs: Float32Array[][]) {
    for (const sample of inputs[0]?.[0] ?? []) {
      this.sum += sample;
      this.count++;
      this.phase += this.rate;
      if (this.phase < sampleRate) continue;

      this.phase -= sampleRate;
      this.frame[this.index++] = Math.round(
        Math.max(-1, Math.min(1, this.sum / this.count)) * 32767,
      );
      this.sum = 0;
      this.count = 0;

      if (this.index === this.frame.length) {
        this.port.postMessage(this.frame);
        this.index = 0;
      }
    }
    return true;
  }
}

registerProcessor("call-pcm", PcmFrames);

export {};

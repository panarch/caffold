// Android can suspend MediaStream playback in the background. Feed the
// rendered remote voice to one live media player, on the audio graph's clock.
const mime = "audio/webm; codecs=opus";
const config: AudioEncoderConfig = {
  codec: "opus",
  numberOfChannels: 1,
  sampleRate: 24000,
  bitrate: 64000,
};

export class LiveSpeaker {
  static supported() {
    return (
      typeof AudioEncoder !== "undefined" &&
      typeof MediaSource !== "undefined" &&
      MediaSource.isTypeSupported(mime)
    );
  }

  readonly player = new Audio();
  private readonly source = new MediaSource();
  private readonly frames: AudioWorkletNode;
  private readonly encoder: AudioEncoder;
  private buffer?: SourceBuffer;
  private readonly pending: Uint8Array<ArrayBuffer>[] = [];
  private timestamp = 0;
  private closed = false;

  constructor(
    private readonly voice: AudioNode,
    private readonly failed: () => void,
  ) {
    this.frames = new AudioWorkletNode(voice.context, "call-pcm", {
      numberOfOutputs: 0,
      processorOptions: { rate: config.sampleRate },
    });
    this.encoder = new AudioEncoder({ output: this.packet, error: this.fail });
  }

  start() {
    this.voice.connect(this.frames);
    this.encoder.configure(config);
    this.frames.port.onmessage = this.encode;
    this.frames.onprocessorerror = this.fail;
    this.source.onsourceopen = () => {
      try {
        this.source.duration = Infinity;
        this.buffer = this.source.addSourceBuffer(mime);
        this.buffer.onupdateend = this.drain;
        this.buffer.onerror = this.fail;
        this.drain();
      } catch {
        this.fail();
      }
    };
    this.player.onerror = this.fail;
    this.player.onseeking = this.followLive;
    this.player.src = URL.createObjectURL(this.source);
    void this.player.play().catch(this.fail);
  }

  close() {
    this.closed = true;
    this.player.onerror = this.player.onseeking = this.player.onpause = null;
    this.source.onsourceopen = null;
    if (this.buffer) this.buffer.onupdateend = this.buffer.onerror = null;
    this.frames.port.onmessage = null;
    this.frames.port.close();
    this.frames.onprocessorerror = null;
    this.voice.disconnect();
    if (this.encoder.state !== "closed") this.encoder.close();
    this.pending.length = 0;
    this.player.pause();
    URL.revokeObjectURL(this.player.src);
    this.player.removeAttribute("src");
    this.player.load();
  }

  private readonly fail = () => {
    if (!this.closed) this.failed();
  };

  private readonly encode = ({
    data,
  }: MessageEvent<Int16Array<ArrayBuffer>>) => {
    if (this.closed) return;
    // Stop queuing if the encoder or player cannot keep up for a second.
    if (this.encoder.encodeQueueSize + this.pending.length >= 50)
      return this.fail();
    const audio = new AudioData({
      ...config,
      format: "s16",
      numberOfFrames: data.length,
      timestamp: this.timestamp,
      data,
    });
    this.timestamp += audio.duration;
    try {
      this.encoder.encode(audio);
    } catch {
      this.fail();
    } finally {
      audio.close();
    }
  };

  private readonly packet = (
    chunk: EncodedAudioChunk,
    metadata?: EncodedAudioChunkMetadata,
  ) => {
    if (this.closed) return;
    const header = metadata?.decoderConfig?.description;
    if (header) this.pending.push(webmHeader(header));
    this.pending.push(webmCluster(chunk));
    this.drain();
  };

  // Only one append or removal may be in flight. Do not retain the call
  // or let a resumed player read back a backlog.
  private readonly drain = () => {
    const buffer = this.buffer;
    if (this.closed || !buffer || buffer.updating) return;
    try {
      const ranges = buffer.buffered;
      if (ranges.length) {
        const end = ranges.end(ranges.length - 1);
        if (end - this.player.currentTime > 0.5) this.followLive();
        if (end - ranges.start(0) > 2) {
          buffer.remove(0, end - 1);
          return;
        }
      }
      const bytes = this.pending.shift();
      if (bytes) buffer.appendBuffer(bytes);
    } catch {
      this.fail();
    }
  };

  private readonly followLive = () => {
    const ranges = this.player.buffered;
    if (!ranges.length) return;
    const end = ranges.end(ranges.length - 1);
    if (Math.abs(end - this.player.currentTime) > 0.15)
      this.player.currentTime = Math.max(0, end - 0.08);
  };
}

// A single mono Opus track, unknown segment length and millisecond timestamps.
// WebCodecs supplies the OpusHead for this encoder as codec private data.
function webmHeader(description: AllowSharedBufferSource) {
  const head = ArrayBuffer.isView(description)
    ? new Uint8Array(
        description.buffer,
        description.byteOffset,
        description.byteLength,
      )
    : new Uint8Array(description);
  const text = new TextEncoder();
  // These fixed EBML fields all fit in a one-byte size.
  const field = (id: number[], ...value: number[]) => [
    ...id,
    0x80 + value.length,
    ...value,
  ];
  const track = field(
    [0xae],
    ...field([0xd7], 1), // TrackNumber
    ...field([0x73, 0xc5], 1), // TrackUID
    ...field([0x83], 2), // audio
    ...field([0x86], ...text.encode("A_OPUS")),
    ...field([0x63, 0xa2], ...head),
    ...field(
      [0xe1],
      ...field([0xb5], 0x47, 0x3b, 0x80, 0), // Opus decodes at 48 kHz
      ...field([0x9f], 1), // mono
    ),
  );
  return new Uint8Array([
    ...field(
      [0x1a, 0x45, 0xdf, 0xa3],
      ...field([0x42, 0x82], ...text.encode("webm")),
      ...field([0x42, 0x87], 4), // DocTypeVersion
      ...field([0x42, 0x85], 2), // DocTypeReadVersion
    ),
    ...[0x18, 0x53, 0x80, 0x67, 0xff], // Segment, unknown length
    ...field(
      [0x15, 0x49, 0xa9, 0x66],
      ...field([0x2a, 0xd7, 0xb1], 0x0f, 0x42, 0x40), // 1 ms
    ),
    ...field([0x16, 0x54, 0xae, 0x6b], ...track),
  ]);
}

// Each cluster holds a timestamp and one independent SimpleBlock on track 1.
function webmCluster(chunk: EncodedAudioChunk) {
  const bytes = new Uint8Array(19 + chunk.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x1f43b675);
  view.setUint16(4, 0x4000 + bytes.length - 6);
  bytes.set([0xe7, 0x84], 6);
  view.setUint32(8, chunk.timestamp / 1000);
  bytes[12] = 0xa3;
  view.setUint16(13, 0x4000 + 4 + chunk.byteLength);
  bytes.set([0x81, 0, 0, 0x80], 15);
  chunk.copyTo(bytes.subarray(19));
  return bytes;
}

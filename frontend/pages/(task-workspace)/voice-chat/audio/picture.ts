type Draw = (frame: CanvasRenderingContext2D) => void;
type Video = HTMLVideoElement & {
  webkitSupportsPresentationMode?: (mode: "picture-in-picture") => boolean;
};

// WebKit needs a playing inline video before it can report support. Other
// browsers create the same video on demand. The call owns both lifetimes.
export class CallPicture {
  private video?: Video;
  private readonly needsInline =
    "webkitSupportsPresentationMode" in HTMLVideoElement.prototype;
  private ready = false;
  private unavailable = false;
  opening = false;
  paint?: () => void;

  constructor(private readonly changed: () => void) {}

  static supported() {
    return (
      document.pictureInPictureEnabled &&
      typeof document.exitPictureInPicture === "function" &&
      typeof HTMLVideoElement.prototype.requestPictureInPicture ===
        "function" &&
      typeof HTMLCanvasElement.prototype.captureStream === "function"
    );
  }

  get showing() {
    return !!this.video && presenting(this.video);
  }

  get available() {
    return !this.needsInline || this.ready;
  }

  syncInline(host: HTMLElement | undefined, draw: Draw) {
    if (!this.needsInline || this.unavailable || this.showing) return;
    if (!host) {
      this.close();
      return;
    }
    if (this.video) return;
    const video: Video = document.createElement("video");
    host.append(video);
    void this.play(video, draw)
      .then(() => {
        if (this.video !== video) return;
        if (!video.webkitSupportsPresentationMode?.("picture-in-picture")) {
          this.unavailable = true;
          this.close();
          return;
        }
        this.ready = true;
        this.changed();
      })
      .catch(() => {
        if (this.video !== video) return;
        this.unavailable = true;
        this.close();
      });
  }

  private async play(video: Video, draw: Draw) {
    this.video = video;
    const canvas = document.createElement("canvas");
    // Keep the video at 16:9 when the system scales the floating window.
    const scale = 3;
    canvas.width = 320 * scale;
    canvas.height = 180 * scale;
    const frame = canvas.getContext("2d");
    if (!frame) throw new Error("Canvas unavailable");
    frame.scale(scale, scale);

    // A video-only stream keeps the call's microphone and playback route intact.
    video.muted = true;
    video.playsInline = true;
    video.srcObject = canvas.captureStream(10);
    this.paint = () => draw(frame);
    this.paint();
    await video.play();
  }

  async open(draw: Draw) {
    if (!this.available || this.opening || this.showing) return;
    const video = this.video ?? document.createElement("video");
    this.opening = true;
    this.changed();
    try {
      // The prepared video must be requested in the original click.
      if (!this.video) await this.play(video, draw);
      if (this.video !== video) return;
      video.onleavepictureinpicture = () => this.close();
      await video.requestPictureInPicture();
      if (this.video !== video) {
        // A call can end while the browser is presenting the window.
        exit(video);
        return;
      }
      if (!this.showing) throw new Error("Picture-in-Picture unavailable");
      this.opening = false;
      video.onerror = () => this.close();
      this.changed();
    } catch (error) {
      if (this.video !== video) return;
      this.close();
      throw error;
    }
  }

  close() {
    const video = this.video;
    if (!video) return;

    this.video = undefined;
    this.ready = false;
    this.opening = false;
    this.paint = undefined;
    video.onleavepictureinpicture = video.onerror = null;
    exit(video);
    video.pause();
    if (video.srcObject instanceof MediaStream)
      for (const track of video.srcObject.getTracks()) track.stop();
    video.srcObject = null;
    video.remove();
    this.changed();
  }
}

function presenting(video: HTMLVideoElement) {
  // Inside a shadow tree the document can report the host instead.
  const root = video.getRootNode();
  return (
    document.pictureInPictureElement === video ||
    (root instanceof ShadowRoot && root.pictureInPictureElement === video)
  );
}

function exit(video: HTMLVideoElement) {
  if (presenting(video)) void document.exitPictureInPicture().catch(() => {});
}

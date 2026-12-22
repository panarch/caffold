import { readVideoFacts } from "../../api/files.js";
import { fetchInChunks } from "../../chunked-fetch.js";
import type { DocumentPreviewFile, VideoPreviewSource } from "../dom.js";
import type { VisualSide, VisualSides } from "./components/visual-diff.js";

// Each slot reads and rechecks its own file. An unused slot owns no request,
// document input, video address, or Blob URL. A video is not fetched but
// streamed by its player, so reading one learns only its size and version.
const PREVIEW_PHASE = Object.freeze({
  // Fetched for the first time; nothing of it is drawn yet.
  READING: "reading",
  // A fetched copy is available.
  SHOWN: "shown",
  // The current copy stays available during a new read.
  RECHECKING: "rechecking",
  // Its first fetch failed; showing it again fetches it again.
  FAILED: "failed",
});

const PREVIEW_EVENT = Object.freeze({
  // Review says the file may have changed.
  RECHECK: "recheck",
  // The fetch answered with the file, or a video's facts, and the version the
  // server named.
  READ: "read",
  FAILED: "failed",
});

type PreviewPhase = (typeof PREVIEW_PHASE)[keyof typeof PREVIEW_PHASE];
type PreviewEvent = (typeof PREVIEW_EVENT)[keyof typeof PREVIEW_EVENT];

type PreviewMove =
  | { event: typeof PREVIEW_EVENT.RECHECK }
  | { event: typeof PREVIEW_EVENT.READ; copy: PreviewCopy }
  | { event: typeof PREVIEW_EVENT.FAILED };

// A read's answer: the version the server named, and how the slot's content
// takes that copy, as a newer one when it replaces a copy already drawn.
interface PreviewCopy {
  version: string | null;
  keep: (newerCopy: boolean) => void;
}

// The complete set of allowed moves; any other event leaves the phase alone.
// Showing another file, another kind of content, or deactivating lets the
// preview file go, and showing it again starts over.
const PREVIEW_EDGES: Readonly<
  Record<PreviewPhase, Readonly<Partial<Record<PreviewEvent, PreviewPhase>>>>
> = Object.freeze({
  [PREVIEW_PHASE.READING]: Object.freeze({
    [PREVIEW_EVENT.RECHECK]: PREVIEW_PHASE.READING,
    [PREVIEW_EVENT.READ]: PREVIEW_PHASE.SHOWN,
    [PREVIEW_EVENT.FAILED]: PREVIEW_PHASE.FAILED,
  }),
  [PREVIEW_PHASE.SHOWN]: Object.freeze({
    [PREVIEW_EVENT.RECHECK]: PREVIEW_PHASE.RECHECKING,
  }),
  [PREVIEW_PHASE.RECHECKING]: Object.freeze({
    [PREVIEW_EVENT.RECHECK]: PREVIEW_PHASE.RECHECKING,
    [PREVIEW_EVENT.READ]: PREVIEW_PHASE.SHOWN,
    // The copy already drawn stays; the next recheck asks again.
    [PREVIEW_EVENT.FAILED]: PREVIEW_PHASE.SHOWN,
  }),
  [PREVIEW_PHASE.FAILED]: Object.freeze({}),
});

export type PreviewSlot = "file" | keyof VisualSides;
export const VISUAL_SLOTS = ["before", "after"] as const;
const SLOTS: readonly PreviewSlot[] = ["file", ...VISUAL_SLOTS];

type PreviewContent =
  | {
      kind: "image";
      picture: Extract<VisualSide, { status: "fetched" }> | null;
    }
  | {
      kind: "document";
      input: DocumentPreviewFile | null;
      bytes: number | null;
    }
  | {
      kind: "video";
      source: VideoPreviewSource | null;
      bytes: number | null;
    };

interface PreviewFile {
  slot: PreviewSlot;
  url: string;
  phase: PreviewPhase;
  fetching: AbortController | null;
  version: string | null;
  recheckAfter: boolean;
  content: PreviewContent;
}

export class PreviewFiles {
  private readonly slots: Partial<Record<PreviewSlot, PreviewFile>> = {};

  constructor(private readonly changed: (slot: PreviewSlot) => void) {}

  get document(): DocumentPreviewFile | null {
    const content = this.slots.file?.content;
    return content?.kind === "document" ? content.input : null;
  }

  get video(): VideoPreviewSource | null {
    const content = this.slots.file?.content;
    return content?.kind === "video" ? content.source : null;
  }

  get size(): number | null {
    const content = this.slots.file?.content;
    return content?.kind === "image"
      ? (content.picture?.bytes ?? null)
      : (content?.bytes ?? null);
  }

  picture(slot: PreviewSlot): VisualSide | null {
    const preview = this.slots[slot];
    if (preview?.content.kind !== "image") {
      return null;
    }
    if (preview.phase === PREVIEW_PHASE.FAILED) {
      return { status: "failed" };
    }
    return preview.content.picture ?? { status: "loading" };
  }

  showImage(slot: PreviewSlot, url: string, recheck: boolean) {
    this.open(slot, url, "image", recheck);
  }

  showDocument(url: string, recheck: boolean) {
    this.open("file", url, "document", recheck);
  }

  showVideo(url: string, recheck: boolean) {
    this.open("file", url, "video", recheck);
  }

  retain(kept: readonly PreviewSlot[]) {
    for (const slot of SLOTS) {
      if (!kept.includes(slot)) {
        this.release(slot);
      }
    }
  }

  release(slot: PreviewSlot) {
    const preview = this.slots[slot];
    if (!preview) {
      return;
    }
    delete this.slots[slot];
    preview.fetching?.abort();
    if (preview.content.kind === "image" && preview.content.picture) {
      URL.revokeObjectURL(preview.content.picture.url);
    }
  }

  private open(
    slot: PreviewSlot,
    url: string,
    kind: PreviewContent["kind"],
    recheck: boolean,
  ) {
    const held = this.slots[slot];
    if (
      held?.url === url &&
      held.content.kind === kind &&
      held.phase !== PREVIEW_PHASE.FAILED
    ) {
      if (recheck) {
        this.move(held, { event: PREVIEW_EVENT.RECHECK });
      }
      return;
    }

    this.release(slot);
    const preview: PreviewFile = {
      slot,
      url,
      phase: PREVIEW_PHASE.READING,
      fetching: null,
      version: null,
      recheckAfter: false,
      content: emptyContent(kind),
    };
    this.slots[slot] = preview;
    this.read(preview);
  }

  private move(preview: PreviewFile, move: PreviewMove) {
    const previous = preview.phase;
    const next = PREVIEW_EDGES[previous][move.event];
    if (!next) {
      return;
    }
    preview.phase = next;

    switch (move.event) {
      case PREVIEW_EVENT.RECHECK:
        if (previous === PREVIEW_PHASE.SHOWN) {
          this.read(preview);
        } else {
          preview.recheckAfter = true;
        }
        return;
      case PREVIEW_EVENT.READ:
        preview.fetching = null;
        if (
          previous === PREVIEW_PHASE.READING ||
          move.copy.version === null ||
          move.copy.version !== preview.version
        ) {
          preview.version = move.copy.version;
          move.copy.keep(previous === PREVIEW_PHASE.RECHECKING);
          this.changed(preview.slot);
        }

        if (preview.recheckAfter && this.slots[preview.slot] === preview) {
          preview.recheckAfter = false;
          this.move(preview, { event: PREVIEW_EVENT.RECHECK });
        }
        return;
      case PREVIEW_EVENT.FAILED:
        preview.fetching = null;
        preview.recheckAfter = false;
        if (
          previous === PREVIEW_PHASE.READING &&
          preview.content.kind === "image"
        ) {
          this.changed(preview.slot);
        }
        return;
    }
  }

  private read(preview: PreviewFile) {
    const fetching = new AbortController();
    preview.fetching = fetching;

    const current = () =>
      this.slots[preview.slot] === preview && preview.fetching === fetching;

    void readCopy(preview, fetching.signal).then(
      (copy) => {
        if (current()) {
          this.move(preview, { event: PREVIEW_EVENT.READ, copy });
        }
      },
      (error) => {
        if (current() && error?.name !== "AbortError") {
          this.move(preview, { event: PREVIEW_EVENT.FAILED });
        }
      },
    );
  }
}

function emptyContent(kind: PreviewContent["kind"]): PreviewContent {
  switch (kind) {
    case "image":
      return { kind, picture: null };
    case "document":
      return { kind, input: null, bytes: null };
    case "video":
      return { kind, source: null, bytes: null };
  }
}

// Reads the preview's file the way its kind of content takes it. The first
// read of a document or video belongs to the renderer even when it rejects. It
// may be canceled before the renderer has mounted and observed the promise.
function readCopy(
  preview: PreviewFile,
  signal: AbortSignal,
): Promise<PreviewCopy> {
  const { content, url } = preview;
  const first = preview.phase === PREVIEW_PHASE.READING;
  switch (content.kind) {
    case "image":
      return fetchInChunks(url, { signal }).then(({ file, version }) => ({
        version,
        keep: () => {
          if (content.picture) {
            URL.revokeObjectURL(content.picture.url);
          }
          content.picture = {
            status: "fetched",
            url: URL.createObjectURL(file),
            bytes: file.size,
          };
        },
      }));
    case "document": {
      const fetched = fetchInChunks(url, { signal });
      if (first) {
        const file = fetched.then((answer) => answer.file);
        void file.catch(() => {});
        content.input = { file, newerCopy: false };
      }
      return fetched.then(({ file, version }) => ({
        version,
        keep: (newerCopy) => {
          content.bytes = file.size;
          if (newerCopy) {
            content.input = { file, newerCopy: true };
          }
        },
      }));
    }
    case "video": {
      const facts = readVideoFacts(url, signal);
      if (first) {
        const address = facts.then((answer) => answer.address);
        void address.catch(() => {});
        content.source = { address, newerCopy: false };
      }
      return facts.then(({ address, version, bytes }) => ({
        version,
        keep: (newerCopy) => {
          content.bytes = bytes;
          if (newerCopy) {
            content.source = { address, newerCopy: true };
          }
        },
      }));
    }
  }
}

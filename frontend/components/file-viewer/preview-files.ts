import { type FetchedFile, fetchInChunks } from "../../chunked-fetch.js";
import type { DocumentPreviewFile } from "../dom.js";
import type { VisualSide, VisualSides } from "./components/visual-diff.js";

// Each slot reads and rechecks its own file. An unused slot owns no request,
// document input, or Blob URL.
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
  // The fetch answered with the file and the version the server named.
  READ: "read",
  FAILED: "failed",
});

type PreviewPhase = (typeof PREVIEW_PHASE)[keyof typeof PREVIEW_PHASE];
type PreviewEvent = (typeof PREVIEW_EVENT)[keyof typeof PREVIEW_EVENT];

type PreviewMove =
  | { event: typeof PREVIEW_EVENT.RECHECK }
  | { event: typeof PREVIEW_EVENT.READ; answer: FetchedFile }
  | { event: typeof PREVIEW_EVENT.FAILED };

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

  get size(): number | null {
    const content = this.slots.file?.content;
    return content?.kind === "document"
      ? content.bytes
      : (content?.picture?.bytes ?? null);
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
      content:
        kind === "image"
          ? { kind, picture: null }
          : { kind, input: null, bytes: null },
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
          move.answer.version === null ||
          move.answer.version !== preview.version
        ) {
          this.keepCopy(
            preview,
            move.answer,
            previous === PREVIEW_PHASE.RECHECKING,
          );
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
    const reading = fetchInChunks(preview.url, { signal: fetching.signal });
    if (
      preview.content.kind === "document" &&
      preview.phase === PREVIEW_PHASE.READING
    ) {
      const file = reading.then((answer) => answer.file);
      // The first read belongs to the renderer even when it rejects. It may
      // be canceled before the renderer has mounted and observed the promise.
      void file.catch(() => {});
      preview.content.input = { file, newerCopy: false };
    }
    void reading.then(
      (answer) => {
        if (current()) {
          this.move(preview, { event: PREVIEW_EVENT.READ, answer });
        }
      },
      (error) => {
        if (current() && error?.name !== "AbortError") {
          this.move(preview, { event: PREVIEW_EVENT.FAILED });
        }
      },
    );
  }

  private keepCopy(
    preview: PreviewFile,
    { file, version }: FetchedFile,
    newerCopy: boolean,
  ) {
    preview.version = version;
    const content = preview.content;
    if (content.kind === "image") {
      if (content.picture) {
        URL.revokeObjectURL(content.picture.url);
      }
      content.picture = {
        status: "fetched",
        url: URL.createObjectURL(file),
        bytes: file.size,
      };
    } else {
      content.bytes = file.size;
      if (newerCopy) {
        content.input = { file, newerCopy: true };
      }
    }
    this.changed(preview.slot);
  }
}

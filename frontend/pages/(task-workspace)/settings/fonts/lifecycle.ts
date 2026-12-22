import {
  downloadFontPreset,
  getFonts,
  removeFontPreset,
  removeUploadedFont,
  uploadFont,
} from "#app/api.js";
import {
  displayFailure,
  type LocalizedText,
  localizedError,
} from "#app/localization.js";
import { copy } from "./lifecycle.locale.js";

export type FontRole = "interface" | "code";
export type PresetState = "absent" | "downloading" | "present" | "failed";

export interface PresetFont {
  id: string;
  name: string;
  role: FontRole;
  nerdFont: boolean;
  source: string;
  downloadBytes: number;
  bytes: number;
  state: PresetState;
  received: number;
  error: string;
}

export interface UploadedFont {
  id: string;
  name: string;
  roles: FontRole[];
  variable: boolean;
  missing: "regular" | "bold" | null;
  bytes: number;
}

export interface HostFonts {
  presets: PresetFont[];
  uploads: UploadedFont[];
}

/** A file the host did not keep, with the reason it gave. */
export interface RejectedFile {
  name: string;
  reason: string;
}

export interface FontSettingsSnapshot {
  fonts: HostFonts | null;
  fresh: boolean;
  busy: boolean;
  uploading: boolean;
  retry: boolean;
  message: string;
  rejected: RejectedFile[];
}

type Request = () => Promise<unknown>;

const DOWNLOAD_POLL_INTERVAL_MS = 1_000;

const PHASES = Object.freeze({
  INACTIVE: "inactive",
  LOADING: "loading",
  IDLE: "idle",
  MUTATING: "mutating",
  POLLING: "polling",
} as const);
type Phase = (typeof PHASES)[keyof typeof PHASES];
const PHASE_EDGES = new Map<Phase, Set<Phase>>([
  [PHASES.INACTIVE, new Set([PHASES.LOADING])],
  [PHASES.LOADING, new Set([PHASES.IDLE, PHASES.POLLING, PHASES.INACTIVE])],
  [PHASES.IDLE, new Set([PHASES.LOADING, PHASES.MUTATING, PHASES.INACTIVE])],
  [PHASES.MUTATING, new Set([PHASES.IDLE, PHASES.POLLING, PHASES.INACTIVE])],
  [PHASES.POLLING, new Set([PHASES.MUTATING, PHASES.IDLE, PHASES.INACTIVE])],
]);

/**
 * Sequences Settings → Fonts reads and changes. The host owns which presets
 * are downloaded and which fonts were uploaded; while a download runs this
 * owner polls, and the page stays usable for other changes. Uploading sends
 * the chosen files one after another as one change.
 */
export class FontSettingsLifecycle {
  private readonly requests: {
    load: Request;
    download: (id: string) => Promise<unknown>;
    removePreset: (id: string) => Promise<unknown>;
    upload: (file: Blob) => Promise<unknown>;
    removeUpload: (id: string) => Promise<unknown>;
  };
  private readonly onChange: (snapshot: FontSettingsSnapshot) => void;
  private readonly schedule: (callback: () => void, delay: number) => number;
  private readonly cancel: (timer: number) => void;

  private active = false;
  private operation = 0;
  private pollTimer: number | null = null;
  phase: Phase = PHASES.INACTIVE;
  private fonts: HostFonts | null = null;
  private fresh = false;
  private uploading = false;
  private failure: Pick<Error, "message"> | null = null;
  private rejected: RejectedFile[] = [];
  snapshot: FontSettingsSnapshot;

  constructor({
    load = getFonts,
    download = downloadFontPreset,
    removePreset = removeFontPreset,
    upload = uploadFont,
    removeUpload = removeUploadedFont,
    onChange = () => {},
    schedule = window.setTimeout.bind(window),
    cancel = window.clearTimeout.bind(window),
  }: {
    load?: Request;
    download?: (id: string) => Promise<unknown>;
    removePreset?: (id: string) => Promise<unknown>;
    upload?: (file: Blob) => Promise<unknown>;
    removeUpload?: (id: string) => Promise<unknown>;
    onChange?: (snapshot: FontSettingsSnapshot) => void;
    schedule?: (callback: () => void, delay: number) => number;
    cancel?: (timer: number) => void;
  } = {}) {
    this.requests = { load, download, removePreset, upload, removeUpload };
    this.onChange = onChange;
    this.schedule = schedule;
    this.cancel = cancel;
    this.snapshot = this.currentSnapshot();
  }

  activate() {
    if (this.active) return;
    this.active = true;
    void this.refresh();
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.operation += 1;
    this.clearPoll();
    this.uploading = false;
    this.transition(PHASES.INACTIVE);
  }

  async refresh() {
    if (
      !this.active ||
      (this.phase !== PHASES.INACTIVE && this.phase !== PHASES.IDLE)
    )
      return;
    const operation = ++this.operation;
    this.transition(PHASES.LOADING);
    this.failure = null;
    this.publish();
    try {
      const fonts = normalizeHostFonts(await this.requests.load());
      if (!this.isCurrent(operation, PHASES.LOADING)) return;
      this.accept(fonts);
      this.settle();
    } catch (error) {
      if (!this.isCurrent(operation, PHASES.LOADING)) return;
      this.fresh = false;
      this.failure = displayFailure(error, copy.fontsCouldNotBeLoaded, {
        allowEmpty: true,
      });
      this.transition(PHASES.IDLE);
      this.publish();
    }
  }

  download(id: string) {
    return this.mutate(
      () => this.requests.download(id),
      copy.fontDownloadCouldNotBeStarted,
    );
  }

  /** Cancels a running download, or deletes a downloaded preset. */
  removePreset(id: string) {
    return this.mutate(
      () => this.requests.removePreset(id),
      copy.fontCouldNotBeRemoved,
    );
  }

  removeUpload(id: string) {
    return this.mutate(
      () => this.requests.removeUpload(id),
      copy.fontCouldNotBeRemoved,
    );
  }

  /**
   * Sends each file in turn. A file the host refuses is listed with its
   * reason and the rest still go; a failure to reach the host stops the rest.
   */
  async upload(files: readonly File[]) {
    if (!this.canMutate() || files.length === 0) return false;
    const operation = ++this.operation;
    this.clearPoll();
    this.transition(PHASES.MUTATING);
    this.uploading = true;
    this.failure = null;
    this.rejected = [];
    this.publish();

    for (const file of files) {
      try {
        const response = (await this.requests.upload(file)) as {
          fonts?: unknown;
        } | null;
        if (!this.isCurrent(operation, PHASES.MUTATING)) return false;
        this.accept(normalizeHostFonts(response?.fonts));
      } catch (error) {
        if (!this.isCurrent(operation, PHASES.MUTATING)) return false;
        const status = (error as { status?: number } | null)?.status ?? 0;
        const failure = displayFailure(error, copy.fontCouldNotBeUploaded, {
          allowEmpty: true,
        });
        if (status >= 400 && status < 500) {
          this.rejected = [
            ...this.rejected,
            {
              name: file.name,
              get reason() {
                return failure.message;
              },
            },
          ];
          continue;
        }
        this.fresh = false;
        this.failure = failure;
        break;
      }
      this.publish();
    }

    this.uploading = false;
    this.settle();
    return this.rejected.length === 0 && !this.failure?.message;
  }

  /** Resolves `true` only when the host accepted the change. */
  private async mutate(request: Request, failureMessage: LocalizedText) {
    if (!this.canMutate()) return false;
    const operation = ++this.operation;
    this.clearPoll();
    this.transition(PHASES.MUTATING);
    this.failure = null;
    this.publish();
    try {
      const fonts = normalizeHostFonts(await request());
      if (!this.isCurrent(operation, PHASES.MUTATING)) return false;
      this.accept(fonts);
      this.settle();
      return true;
    } catch (error) {
      if (!this.isCurrent(operation, PHASES.MUTATING)) return false;
      const status = (error as { status?: number } | null)?.status ?? 0;
      if (status < 400 || status >= 500) {
        this.fresh = false;
      }
      this.failure = displayFailure(error, failureMessage, {
        allowEmpty: true,
      });
      this.settle();
      return false;
    }
  }

  private canMutate() {
    return (
      this.active &&
      this.fresh &&
      (this.phase === PHASES.IDLE || this.phase === PHASES.POLLING)
    );
  }

  private accept(fonts: HostFonts) {
    this.fonts = fonts;
    this.fresh = true;
  }

  /** Leaves a request for the phase the last known fonts call for. */
  private settle() {
    if (this.downloading()) {
      this.transition(PHASES.POLLING);
      this.publish();
      this.schedulePoll(this.operation);
      return;
    }
    this.transition(PHASES.IDLE);
    this.publish();
  }

  private downloading() {
    return Boolean(
      this.fonts?.presets.some((preset) => preset.state === "downloading"),
    );
  }

  private schedulePoll(operation: number) {
    if (!this.isCurrent(operation, PHASES.POLLING)) return;
    this.pollTimer = this.schedule(() => {
      this.pollTimer = null;
      void this.poll(operation);
    }, DOWNLOAD_POLL_INTERVAL_MS);
  }

  private async poll(operation: number) {
    if (!this.isCurrent(operation, PHASES.POLLING)) return;
    try {
      const fonts = normalizeHostFonts(await this.requests.load());
      if (!this.isCurrent(operation, PHASES.POLLING)) return;
      // Reaching the host again clears the failure that made the list stale.
      if (!this.fresh) this.failure = null;
      this.accept(fonts);
      if (!this.downloading()) {
        this.transition(PHASES.IDLE);
        this.publish();
        return;
      }
      this.publish();
    } catch (error) {
      if (!this.isCurrent(operation, PHASES.POLLING)) return;
      this.fresh = false;
      this.failure = displayFailure(error, copy.fontsCouldNotBeRefreshed, {
        allowEmpty: true,
      });
      this.publish();
    }
    this.schedulePoll(operation);
  }

  private clearPoll() {
    if (this.pollTimer !== null) {
      this.cancel(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private transition(next: Phase) {
    if (next === this.phase) return;
    if (!PHASE_EDGES.get(this.phase)?.has(next)) {
      throw new Error(
        `Invalid font settings lifecycle transition: ${this.phase} -> ${next}`,
      );
    }
    this.phase = next;
  }

  private currentSnapshot(): FontSettingsSnapshot {
    const failure = this.failure;
    return {
      fonts: this.fonts,
      fresh: this.fresh,
      busy: this.phase === PHASES.LOADING || this.phase === PHASES.MUTATING,
      uploading: this.uploading,
      retry: this.phase === PHASES.IDLE && !this.fresh,
      get message() {
        return failure?.message ?? "";
      },
      rejected: this.rejected,
    };
  }

  private publish() {
    this.snapshot = this.currentSnapshot();
    this.onChange(this.snapshot);
  }

  private isCurrent(operation: number, phase: Phase) {
    return this.active && operation === this.operation && this.phase === phase;
  }
}

const ROLES: readonly unknown[] = ["interface", "code"];
const PRESET_STATES: readonly unknown[] = [
  "absent",
  "downloading",
  "present",
  "failed",
];

function normalizeHostFonts(payload: unknown): HostFonts {
  const value = payload as { presets?: unknown; uploads?: unknown } | null;
  if (!Array.isArray(value?.presets) || !Array.isArray(value?.uploads)) {
    throw localizedError(copy.caffoldReturnedInvalidFontList);
  }
  return {
    presets: value.presets.map(normalizePreset),
    uploads: value.uploads.map(normalizeUpload),
  };
}

function normalizePreset(payload: unknown): PresetFont {
  const value = payload as Record<string, unknown> | null;
  if (
    typeof value?.id !== "string" ||
    typeof value.name !== "string" ||
    !ROLES.includes(value.role) ||
    typeof value.nerdFont !== "boolean" ||
    typeof value.source !== "string" ||
    !Number.isFinite(value.downloadBytes) ||
    !Number.isFinite(value.bytes) ||
    !PRESET_STATES.includes(value.state)
  ) {
    throw localizedError(copy.caffoldReturnedInvalidFontList);
  }
  return {
    id: value.id,
    name: value.name,
    role: value.role as FontRole,
    nerdFont: value.nerdFont,
    source: value.source,
    downloadBytes: value.downloadBytes as number,
    bytes: value.bytes as number,
    state: value.state as PresetState,
    received: Number.isFinite(value.received) ? (value.received as number) : 0,
    error: typeof value.error === "string" ? value.error : "",
  };
}

function normalizeUpload(payload: unknown): UploadedFont {
  const value = payload as Record<string, unknown> | null;
  if (
    typeof value?.id !== "string" ||
    typeof value.name !== "string" ||
    !Array.isArray(value.roles) ||
    !value.roles.every((role) => ROLES.includes(role)) ||
    typeof value.variable !== "boolean" ||
    !(
      value.missing === null || ["regular", "bold"].includes(`${value.missing}`)
    ) ||
    !Number.isFinite(value.bytes)
  ) {
    throw localizedError(copy.caffoldReturnedInvalidFontList);
  }
  return {
    id: value.id,
    name: value.name,
    roles: value.roles as FontRole[],
    variable: value.variable,
    missing: value.missing as UploadedFont["missing"],
    bytes: value.bytes as number,
  };
}

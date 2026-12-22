// Evidence from this tab. Only the live registration drives the handoff.
// Keep the latest delayed report even if a later, quick update replaces it.
const STORAGE_KEY = "caffold:pwa-update-diagnostics";
export const HANDOFF_DELAY_MS = 5_000;
const REPLY_TIMEOUT_MS = 2_000;

interface Reports {
  latest: string;
  delayed: string;
}

interface ReportEntry {
  line: string;
  keep: boolean;
  attempt?: number;
  acknowledgement?: string;
}

export class UpdateHandoffDiagnostics {
  private reports = readReports();
  private target: ServiceWorker | null = null;
  private outgoing: ServiceWorker | null = null;
  private sequence = 0;
  private firstAttempt = 1;
  private sampleDue = 0;
  private entries: ReportEntry[] = [];
  private sampled = false;
  private controllerObserved = false;
  private sampleTimer: number | undefined;
  private replyTimer: number | undefined;
  private replyPort: MessagePort | null = null;

  constructor(private readonly sampleChanged: () => void) {}

  report() {
    const { latest, delayed } = this.reports;
    return delayed && latest !== delayed ? `${delayed}\n\n${latest}` : latest;
  }

  begin(target: ServiceWorker, from: string, to: string, reason: string) {
    if (this.target !== target) {
      this.stop();
      this.target = target;
      this.outgoing = navigator.serviceWorker.controller;
      this.firstAttempt = this.sequence + 1;
      this.entries = [];
      this.sampled = false;
      this.controllerObserved = false;
      this.record(`handoff ${from} -> ${to} (${reason})`, true);
      this.sampleDue = performance.now() + HANDOFF_DELAY_MS;
      this.connect();
    } else {
      this.event(`request (${reason})`);
    }
  }

  sendingActivation(reason: string) {
    const attempt = ++this.sequence;
    this.record(
      `activate #${attempt} (${reason})`,
      attempt === this.firstAttempt,
      attempt,
    );
    return attempt;
  }

  acknowledge(
    source: MessageEventSource | null,
    attempt: unknown,
    calledAt: unknown,
  ) {
    if (
      !this.target ||
      source !== this.target ||
      typeof attempt !== "number" ||
      typeof calledAt !== "number" ||
      !Number.isFinite(new Date(calledAt).getTime())
    ) {
      return;
    }
    const entry = this.entries.find((entry) => entry.attempt === attempt);
    if (entry && !entry.acknowledgement) {
      entry.acknowledgement = `skipWaiting #${attempt} called ${new Date(calledAt).toISOString()}`;
      this.save();
    }
  }

  stateChanged(worker: ServiceWorker) {
    if (worker === this.target) this.event(`target state ${worker.state}`);
    else if (worker === this.outgoing)
      this.event(`outgoing state ${worker.state}`);
  }

  observeController(confirmed = false) {
    if (
      !this.target ||
      this.controllerObserved ||
      (!confirmed && navigator.serviceWorker.controller !== this.target)
    ) {
      return;
    }
    this.controllerObserved = true;
    window.clearTimeout(this.sampleTimer);
    this.record("target controls document", true);
  }

  connect() {
    if (
      !this.target ||
      !this.outgoing ||
      this.outgoing === this.target ||
      this.sampled ||
      this.controllerObserved ||
      this.sampleTimer !== undefined
    ) {
      return;
    }
    this.sampleTimer = window.setTimeout(
      () => this.inspectOutgoing(),
      Math.max(0, this.sampleDue - performance.now()),
    );
  }

  disconnect() {
    window.clearTimeout(this.sampleTimer);
    this.sampleTimer = undefined;
    this.closePort();
  }

  stop() {
    this.disconnect();
    this.target = null;
    this.outgoing = null;
  }

  event(detail: string) {
    if (this.target) this.record(detail);
  }

  private inspectOutgoing() {
    const worker = this.outgoing;
    if (!worker || navigator.serviceWorker.controller !== worker) return;
    this.sampled = true;
    const channel = new MessageChannel();
    this.replyPort = channel.port1;

    // Preserve the unanswered request if the page reloads before timeout.
    const sample = this.record(
      "outgoing worker sample: no reply observed yet",
      true,
    );
    this.sampleChanged();

    const answered = sample.line.replace(": no reply observed yet", "");
    // A newer worker can follow its sample with outcomes for the notification
    // clicks it saw. Do not time out a click or repeat the sample.
    let first = true;
    const finish = (result: string, watching = false) => {
      if (this.replyPort !== channel.port1) return;
      if (watching) window.clearTimeout(this.replyTimer);
      else this.closePort();
      sample.line = watching
        ? `${answered}: notification outcome not yet observed`
        : answered;
      this.record(result, first || !watching);
      first = false;
      this.sampleChanged();
    };

    channel.port1.onmessage = ({ data }) => {
      if (typeof data?.work !== "string" || typeof data.buildId !== "string") {
        return;
      }
      finish(`outgoing ${data.buildId}: ${data.work}`, data.watching === true);
    };
    this.replyTimer = window.setTimeout(
      () => finish("outgoing worker: no reply"),
      REPLY_TIMEOUT_MS,
    );
    try {
      worker.postMessage({ type: "caffold:get-update-work" }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish("outgoing worker: request failed");
    }
  }

  private closePort() {
    window.clearTimeout(this.replyTimer);
    this.replyPort?.close();
    this.replyPort = null;
  }

  private record(detail: string, keep = false, attempt?: number) {
    // Preserve the first intent and activation, sample, final outcome and takeover.
    // Only retries or other intermediate events rotate out of a long report.
    if (this.entries.length === 32) {
      this.entries.splice(
        this.entries.findIndex((entry) => !entry.keep),
        1,
      );
    }
    const entry: ReportEntry = { line: stamp(detail), keep, attempt };
    this.entries.push(entry);
    this.save();
    return entry;
  }

  private save() {
    const latest = this.entries
      .map((entry) => {
        if (entry.attempt === undefined) return entry.line;
        return `${entry.line} [${entry.acknowledgement ?? "confirmation not observed"}]`;
      })
      .join("\n");
    this.reports.latest = latest;
    if (this.sampled) this.reports.delayed = latest;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(this.reports));
    } catch {
      // A tab without session storage can still copy the live report.
    }
  }
}

function stamp(detail: string) {
  return `${new Date().toISOString()} ${detail}`;
}

function readReports(): Reports {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (
      typeof saved?.latest === "string" &&
      typeof saved.delayed === "string"
    ) {
      return { latest: saved.latest, delayed: saved.delayed };
    }
  } catch {
    // The tab may have no readable record.
  }
  return { latest: "", delayed: "" };
}

import type { Task, TaskEventPayload } from "#app/api.js";
import { displayLocale, forDisplayLocale, message } from "#app/localization.js";
import { copy } from "./task-format.locale.js";

export function normalizeTaskPath(path: unknown) {
  return `${path ?? ""}`
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");
}

export function effectiveTaskFileRoot(task: Task | null | undefined) {
  const worktreeRoot = normalizeFilePresentationPath(task?.worktree?.rootPath);
  const cwd = preferredTaskFileCwd(task);
  if (!worktreeRoot) {
    return cwd;
  }
  if (filePresentationPathParts(worktreeRoot).absolute) {
    return worktreeRoot;
  }
  return (
    absoluteWorktreeRootFromCwd(cwd, task?.worktree?.relativeCwd) ||
    worktreeRoot
  );
}

// A path an agent reported, as a Task shows it: the file it names, the path
// as reported, and that path from the Task's root.
export interface TaskFilePath {
  fileIdentity: string;
  originalPath: string;
  displayPath: string;
}

export function presentTaskFilePath(
  path: unknown,
  rootPath: unknown = "",
): TaskFilePath {
  const originalPath = `${path ?? ""}`;
  const pathParts = filePresentationPathParts(originalPath);
  const rootParts = filePresentationPathParts(rootPath);
  const normalizedPath = formatFilePresentationPath(pathParts);
  const normalizedRoot = formatFilePresentationPath(rootParts);
  if (!normalizedPath) {
    return { fileIdentity: "", originalPath, displayPath: "" };
  }

  const resolvedPath =
    pathParts.absolute || !normalizedRoot
      ? pathParts
      : filePresentationPathParts(`${normalizedRoot}/${normalizedPath}`);
  let displayPath = normalizedPath;
  if (normalizedRoot && containsFilePresentationPath(rootParts, resolvedPath)) {
    displayPath =
      resolvedPath.segments.slice(rootParts.segments.length).join("/") || ".";
  } else if (!pathParts.absolute && resolvedPath.absolute) {
    displayPath = formatFilePresentationPath(resolvedPath);
  }

  return {
    fileIdentity: formatFilePresentationPath(resolvedPath),
    originalPath,
    displayPath,
  };
}

function normalizeFilePresentationPath(path: unknown) {
  return formatFilePresentationPath(filePresentationPathParts(path));
}

function preferredTaskFileCwd(task: Task | null | undefined) {
  const candidates = [task?.cwd, task?.cwdPath]
    .map(normalizeFilePresentationPath)
    .filter(Boolean);
  return (
    candidates.find((path) => filePresentationPathParts(path).absolute) ??
    candidates[0] ??
    ""
  );
}

function absoluteWorktreeRootFromCwd(cwd: string, relativeCwd: unknown) {
  const cwdParts = filePresentationPathParts(cwd);
  if (!cwdParts.absolute) {
    return "";
  }
  const relativeParts = filePresentationPathParts(relativeCwd);
  if (relativeParts.absolute) {
    return "";
  }
  if (!relativeParts.segments.length) {
    return formatFilePresentationPath(cwdParts);
  }
  const rootLength = cwdParts.segments.length - relativeParts.segments.length;
  if (
    rootLength < 0 ||
    !relativeParts.segments.every(
      (segment, index) => cwdParts.segments[rootLength + index] === segment,
    )
  ) {
    return "";
  }
  return formatFilePresentationPath({
    ...cwdParts,
    segments: cwdParts.segments.slice(0, rootLength),
  });
}

// A path split into its root (`/`, `//`, a drive, or none) and its segments.
interface PathParts {
  root: string;
  absolute: boolean;
  segments: string[];
}

function filePresentationPathParts(path: unknown): PathParts {
  const source = `${path ?? ""}`.trim();
  const unc = source.startsWith("\\\\");
  const normalized = source.replaceAll("\\", "/");
  const drive = normalized.match(/^([A-Za-z]):\//);
  let root = "";
  let remainder = normalized;
  if (unc) {
    root = "//";
    remainder = normalized.replace(/^\/+/, "");
  } else if (drive) {
    root = `${drive[1].toUpperCase()}:`;
    remainder = normalized.slice(drive[0].length);
  } else if (normalized.startsWith("/")) {
    root = "/";
    remainder = normalized.replace(/^\/+/, "");
  }

  const segments: string[] = [];
  for (const segment of remainder.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (segments.length && segments.at(-1) !== "..") {
        segments.pop();
      } else if (!root) {
        segments.push(segment);
      }
      continue;
    }
    segments.push(segment);
  }
  return { root, absolute: Boolean(root), segments };
}

function formatFilePresentationPath({
  root,
  segments,
}: Pick<PathParts, "root" | "segments">) {
  const suffix = segments.join("/");
  if (root === "/" || root === "//") {
    return `${root}${suffix}`;
  }
  if (root) {
    return `${root}/${suffix}`;
  }
  return suffix;
}

function containsFilePresentationPath(root: PathParts, path: PathParts) {
  return Boolean(
    root.root === path.root &&
      root.segments.length <= path.segments.length &&
      root.segments.every((segment, index) => path.segments[index] === segment),
  );
}

export function cleanRelativeTaskPath(path: unknown) {
  return normalizeTaskPath(path)
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
}

export function cleanLogicalPath(path: unknown) {
  return cleanRelativeTaskPath(path);
}

// The last segment of a Section's logical path, or "Directory".
export function sectionLabel(path: unknown) {
  return (
    `${path ?? ""}`.split("/").filter(Boolean).at(-1) ?? message(copy.directory)
  );
}

// How one piece of other work reads.
//
// Everything an agent does that Caffold draws no surface of its own for arrives
// under the agent's own name for it. The name and how far along it is are all
// there is to say, and saying only that is what lets an agent grow new kinds of
// work without Caffold guessing at them.
//
// A running turn and a finished one show other work in different places. Both
// read this, so the same work does not change shape when the turn ends.
export function otherWorkPresentation(payload: TaskEventPayload = {}): {
  label: string;
  text: string;
  tone: "danger" | "neutral";
} {
  const name = `${payload.name ?? ""}`.trim();
  const status = `${payload.status ?? ""}`.trim();
  return {
    label: name || message(copy.otherWork),
    text: status
      ? message(copy.statusValue, { status: formatStatus(status) })
      : "",
    tone: status === "failed" ? "danger" : "neutral",
  };
}

// Every agent means the same by a context compaction and reports only how far
// it got, so Caffold says it in the reader's language. A status Caffold has no
// words for is left to the server's summary.
export function contextCompactionLabel(status: unknown) {
  if (status === "inProgress") return message(copy.compactingContext);
  if (status === "completed") return message(copy.contextCompacted);
  if (status === "failed") return message(copy.contextCompactionFailed);
  return null;
}

// A wait reads as the time asked for while it runs and the time it actually
// took once it ends, which is shorter when new input cut it short. A wait the
// agent recorded no times for ends without a number rather than with the time
// asked for. A status Caffold has no words for is left to the server's summary.
export function waitLabel(payload: TaskEventPayload = {}) {
  if (payload.status === "inProgress") {
    return message(copy.waitingFor, {
      duration: formatDuration(payload.requestedMs),
    });
  }
  if (payload.status !== "completed") return null;
  if (payload.waitedMs == null) return message(copy.waited);
  return message(copy.waitedFor, {
    duration: formatDuration(payload.waitedMs),
  });
}

const statusText = {
  completed: copy.statusCompleted,
  failed: copy.statusFailed,
  in_progress: copy.statusInProgress,
  interrupted: copy.statusInterrupted,
  pending: copy.statusPending,
  running: copy.statusRunning,
  declined: copy.statusDeclined,
  unknown: copy.statusUnknown,
  waiting_for_approval: copy.statusWaitingForApproval,
  waiting_on_user_input: copy.statusWaitingOnUserInput,
  ready: copy.statusReady,
  cancelled: copy.statusCancelled,
  idle: copy.statusIdle,
  active: copy.statusActive,
  queued: copy.statusQueued,
  accepted: copy.statusAccepted,
  success: copy.statusSuccess,
};

export function formatStatus(status: unknown) {
  const normalized = `${status ?? ""}`.trim();
  const statusKey = normalized || "unknown";
  return Object.hasOwn(statusText, statusKey)
    ? message(statusText[statusKey as keyof typeof statusText])
    : statusKey.replaceAll("_", " ");
}

export function formatRelativeAge(ms: unknown, now = Date.now()) {
  return formatRelativeAgePresentation(ms, now).text;
}

// Task time cells share a three-character notation and a localized spoken label.
export function formatRelativeAgePresentation(
  ms: unknown,
  now = Date.now(),
): { text: string; label: string } {
  const value = Number(ms);
  if (!Number.isFinite(value)) {
    return { text: "", label: "" };
  }

  const seconds = Math.max(0, Math.floor((now - value) / 1000));
  if (seconds < 60) {
    return { text: "now", label: message(copy.justNow) };
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return relativeAgePresentation(minutes, "m", "minute");
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return relativeAgePresentation(hours, "h", "hour");
  }

  const days = Math.floor(hours / 24);
  if (days < 30) {
    return relativeAgePresentation(days, "d", "day");
  }

  const months = Math.floor(days / 30);
  if (months < 12) {
    return relativeAgePresentation(months, "M", "month");
  }

  const years = Math.floor(months / 12);
  return years > 9
    ? {
        text: "9y+",
        label: message(copy.moreThan9YearsAgo),
      }
    : relativeAgePresentation(years, "y", "year");
}

const relativeTime = forDisplayLocale(
  (language) => new Intl.RelativeTimeFormat(language),
);

function relativeAgePresentation(
  value: number,
  suffix: string,
  unit: Intl.RelativeTimeFormatUnit,
) {
  return {
    text: `${value}${suffix}`,
    label: relativeTime().format(-value, unit),
  };
}

export function formatDecision(decision: string) {
  const labels: Record<string, string> = {
    allow: message(copy.allow),
    allowForSession: message(copy.allowForSession),
    allowAlways: message(copy.allowAlways),
    deny: message(copy.deny),
    cancel: message(copy.cancel),
    denyAndStop: message(copy.denyAndStop),
  };
  return labels[decision] ?? decision;
}

// The first eight characters of an identifier, such as a commit.
export function shortId(id: unknown) {
  return `${id ?? ""}`.slice(0, 8);
}

// A change of display language or system time zone invalidates formatted rows.
let zone: string | undefined;
const dateFormat = forDisplayLocale((language) => {
  let formatter: Intl.DateTimeFormat;
  let formattedZone: string | undefined;
  return (date: Date) => {
    if (!formatter || zone !== formattedZone) {
      formatter = new Intl.DateTimeFormat(language, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      formattedZone = zone;
    }
    return formatter.format(date);
  };
});

export function displayTimeZone() {
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone;
}

export function formatDate(ms: unknown) {
  const date = new Date(Number(ms));
  return Number.isNaN(date.getTime()) ? "" : dateFormat()(date);
}

/// The time the backend has direct evidence for, as distinct from the event's
/// conversation position. `null` means history knows order but no individual
/// item time.
export function taskEventObservedMs(
  event: { observedMs?: unknown } | null | undefined,
) {
  const value = event?.observedMs;
  const numeric = Number(value);
  return value !== null && value !== undefined && Number.isFinite(numeric)
    ? numeric
    : null;
}

export function formatDuration(ms: unknown) {
  const seconds = Math.max(1, Math.round(Number(ms) / 1000));
  if (!Number.isFinite(seconds)) {
    return "";
  }

  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = seconds % 60;

  const parts: string[] = [];
  if (days > 0) {
    parts.push(shortTimeUnit(days, "d", "day"));
  }
  if (hours > 0) {
    parts.push(shortTimeUnit(hours, "h", "hour"));
  }
  if (minutes > 0) {
    parts.push(shortTimeUnit(minutes, "m", "minute"));
  }
  if (remainingSeconds > 0) {
    parts.push(shortTimeUnit(remainingSeconds, "s", "second"));
  }
  return parts.join(" ");
}

const unitFormats = forDisplayLocale(
  () => new Map<Intl.RelativeTimeFormatUnit, Intl.NumberFormat>(),
);

function shortTimeUnit(
  value: number,
  suffix: string,
  unit: Intl.RelativeTimeFormatUnit,
) {
  const language = displayLocale();
  if (language === "en") return String(value) + suffix;
  const formats = unitFormats();
  let format = formats.get(unit);
  if (!format) {
    format = new Intl.NumberFormat(language, {
      style: "unit",
      unit,
      unitDisplay: "narrow",
    });
    formats.set(unit, format);
  }
  return format.format(value);
}

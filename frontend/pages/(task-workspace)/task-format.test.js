import assert from "node:assert/strict";
import test from "node:test";

import { applyDisplayLocale } from "#app/localization.js";
import {
  cleanRelativeTaskPath,
  contextCompactionLabel,
  effectiveTaskFileRoot,
  formatDate,
  displayTimeZone,
  formatDecision,
  formatDuration,
  formatRelativeAge,
  formatRelativeAgePresentation,
  normalizeTaskPath,
  presentTaskFilePath,
  sectionLabel,
  shortId,
  taskEventObservedMs,
  otherWorkPresentation,
  waitLabel,
} from "./task-format.js";

test("Task age keeps its compact notation while its accessible label follows the host language", (t) => {
  const now = 300000;
  const then = now - 120000;
  assert.deepEqual(formatRelativeAgePresentation(then, now), { text: "2m", label: "2 minutes ago" });

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.deepEqual(formatRelativeAgePresentation(then, now), { text: "2m", label: "2분 전" });
  assert.deepEqual(formatRelativeAgePresentation(now, now), { text: "now", label: "방금" });
  assert.equal(formatRelativeAge(now - 10 * 365 * 86400000, now), "9y+");
});

test("Task event time distinguishes direct evidence from a history placement anchor", () => {
  assert.equal(taskEventObservedMs({ observedMs: 120 }), 120);
  assert.equal(taskEventObservedMs({ observedMs: null }), null);
  assert.equal(taskEventObservedMs({}), null);
});

test("task paths normalize separators without allowing parent traversal", () => {
  assert.equal(normalizeTaskPath(".\\workspace//project/"), "workspace/project");
  assert.equal(
    cleanRelativeTaskPath("../workspace/./project/../../src"),
    "workspace/project/src",
  );
});

test("a Section is named after the last part of its directory path", () => {
  assert.equal(sectionLabel("Users/me/Workspace/rust/glues"), "glues");
  assert.equal(sectionLabel("Workspace/lumen/"), "lumen");
  assert.equal(sectionLabel(""), "Directory");
});

test("Task file presentation prefers the managed worktree root and falls back to cwd", () => {
  assert.equal(
    effectiveTaskFileRoot({
      cwdPath: "/repo/project",
      worktree: { rootPath: "/managed/task/./" },
    }),
    "/managed/task",
  );
  assert.equal(
    effectiveTaskFileRoot({ cwdPath: "/repo/project/" }),
    "/repo/project",
  );
  assert.equal(
    effectiveTaskFileRoot({
      cwdPath: "/repo/project/",
      worktree: { rootPath: " " },
    }),
    "/repo/project",
  );
  assert.equal(
    effectiveTaskFileRoot({ cwd: "C:\\repo\\project\\" }),
    "C:/repo/project",
  );
  assert.equal(
    effectiveTaskFileRoot({
      cwd: "/managed/task",
      cwdPath: "managed/task",
      worktree: { rootPath: "managed/task", relativeCwd: "" },
    }),
    "/managed/task",
  );
  assert.equal(
    effectiveTaskFileRoot({
      cwd: "/managed/task/packages/app",
      cwdPath: "managed/task/packages/app",
      worktree: {
        rootPath: "managed/task",
        relativeCwd: "packages/app",
      },
    }),
    "/managed/task",
  );
  assert.equal(
    effectiveTaskFileRoot({
      cwd: "/ordinary/task",
      cwdPath: "ordinary/task",
    }),
    "/ordinary/task",
  );

  const ordinaryRoot = effectiveTaskFileRoot({ cwdPath: "/repo/project/" });
  assert.equal(
    presentTaskFilePath("/repo/project/src/main.rs", ordinaryRoot).displayPath,
    "src/main.rs",
  );
});

test("Task-local file paths are normalized and displayed relative to the Task root", () => {
  const absolute = "/repo/task/src/./planner/../lib.rs";
  assert.deepEqual(presentTaskFilePath(absolute, "/repo/task/"), {
    fileIdentity: "/repo/task/src/lib.rs",
    originalPath: absolute,
    displayPath: "src/lib.rs",
  });
  assert.deepEqual(
    presentTaskFilePath("./tests\\unit\\..\\path.test.mjs", "/repo/task"),
    {
      fileIdentity: "/repo/task/tests/path.test.mjs",
      originalPath: "./tests\\unit\\..\\path.test.mjs",
      displayPath: "tests/path.test.mjs",
    },
  );
  assert.equal(
    presentTaskFilePath("C:\\repo\\task\\src\\lib.rs", "c:\\repo\\task\\")
      .displayPath,
    "src/lib.rs",
  );
  assert.equal(
    presentTaskFilePath("/repo/task/src/lib.rs///", "/repo/task///")
      .displayPath,
    "src/lib.rs",
  );
});

test("file path presentation preserves outside-root paths by segment boundary", () => {
  assert.equal(
    presentTaskFilePath("/repo/task-copy/file.rs", "/repo/task").displayPath,
    "/repo/task-copy/file.rs",
  );
  assert.equal(
    presentTaskFilePath("../shared/file.rs", "/repo/task").displayPath,
    "/repo/shared/file.rs",
  );
  assert.equal(
    presentTaskFilePath("/repo/task", "/repo/task/").displayPath,
    ".",
  );
});

test("formats Task navigator relative ages within three characters", () => {
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const month = 30 * day;
  const year = 12 * month;
  const now = 20 * year;
  const cases = [
    [59_000, "now", "just now"],
    [minute, "1m", "1 minute ago"],
    [59 * minute, "59m", "59 minutes ago"],
    [hour, "1h", "1 hour ago"],
    [23 * hour, "23h", "23 hours ago"],
    [day, "1d", "1 day ago"],
    [29 * day, "29d", "29 days ago"],
    [month, "1M", "1 month ago"],
    [9 * month, "9M", "9 months ago"],
    [10 * month, "10M", "10 months ago"],
    [11 * month, "11M", "11 months ago"],
    [year, "1y", "1 year ago"],
    [9 * year, "9y", "9 years ago"],
    [10 * year, "9y+", "more than 9 years ago"],
  ];

  for (const [elapsed, text, label] of cases) {
    assert.deepEqual(formatRelativeAgePresentation(now - elapsed, now), {
      text,
      label,
    });
    assert.equal(formatRelativeAge(now - elapsed, now), text);
    assert.ok(text.length <= 3, `${text} exceeds the three-character slot`);
  }
});

test("elapsed duration formatter decomposes rounded seconds into compact units", () => {
  assert.equal(formatDuration(1), "1s");
  assert.equal(formatDuration(1_500), "2s");
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(60_000), "1m");
  assert.equal(formatDuration(61_000), "1m 1s");
  assert.equal(formatDuration(188_000), "3m 8s");
  assert.equal(formatDuration(3_600_000), "1h");
  assert.equal(formatDuration(3_912_000), "1h 5m 12s");
  assert.equal(formatDuration(86_400_000), "1d");
  assert.equal(formatDuration(90_000_000), "1d 1h");
  assert.equal(formatDuration(90_308_000), "1d 1h 5m 8s");
});

test("short IDs use the first eight characters", () => {
  assert.equal(shortId("1234567890"), "12345678");
});

test("every decision Caffold offers has a label", () => {
  assert.equal(formatDecision("allow"), "Allow");
  assert.equal(formatDecision("allowForSession"), "Allow for this session");
  assert.equal(formatDecision("cancel"), "Cancel");
  assert.equal(formatDecision("allowAlways"), "Allow Always");
  assert.equal(formatDecision("deny"), "Deny");
  assert.equal(formatDecision("denyAndStop"), "Deny and Stop");
});

test("other work reads by the agent's own name for it", () => {
  assert.deepEqual(otherWorkPresentation({ name: "Web search", status: "inProgress" }), {
    label: "Web search",
    text: "Status: inProgress",
    tone: "neutral",
  });
  assert.deepEqual(otherWorkPresentation({ name: "Working with a subagent", status: "failed" }), {
    label: "Working with a subagent",
    text: "Status: failed",
    tone: "danger",
  });
});

test("a context compaction reads in the reader's language by how far it got", (t) => {
  assert.equal(contextCompactionLabel("inProgress"), "Compacting context");
  assert.equal(contextCompactionLabel("completed"), "Context compacted");
  assert.equal(contextCompactionLabel("failed"), "Context compaction failed");
  assert.equal(contextCompactionLabel("declined"), null);
  assert.equal(contextCompactionLabel(undefined), null);

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(contextCompactionLabel("inProgress"), "컨텍스트 압축 중");
  assert.equal(contextCompactionLabel("completed"), "컨텍스트 압축 완료");
  assert.equal(contextCompactionLabel("failed"), "컨텍스트 압축 실패");
});

test("a wait reads as the time asked while it runs and the time it lasted once it ends", (t) => {
  const running = { status: "inProgress", requestedMs: 30_000 };
  // New input ended this one before the 20 seconds it asked for.
  const cutShort = { status: "completed", requestedMs: 20_000, waitedMs: 15_723 };
  // Recorded before Codex kept start and end times.
  const untimed = { status: "completed", requestedMs: 30_000, waitedMs: null };

  assert.equal(waitLabel(running), "Waiting for 30s");
  assert.equal(waitLabel(cutShort), "Waited 16s");
  assert.equal(waitLabel(untimed), "Waited");
  assert.equal(waitLabel({ status: "failed", requestedMs: 30_000 }), null);
  assert.equal(waitLabel(), null);

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(waitLabel(running), "30초 대기 중");
  assert.equal(waitLabel(cutShort), "16초 대기");
  assert.equal(waitLabel(untimed), "대기 완료");
});

test("other work with nothing said about it is still nameable", () => {
  assert.deepEqual(otherWorkPresentation({}), {
    label: "Other work",
    text: "",
    tone: "neutral",
  });
});

test("dated rows follow the display language and current time zone", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    displayTimeZone();
    applyDisplayLocale("en");
  });
  const ms = Date.UTC(2026, 0, 5, 18, 15);
  for (const language of ["en", "ko"]) {
    applyDisplayLocale(language);
    for (const target of ["UTC", "Asia/Seoul"]) {
      process.env.TZ = target;
      assert.equal(displayTimeZone(), target);
      const expected = new Date(ms).toLocaleString(language, {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
      });
      assert.equal(formatDate(ms), expected);
      assert.equal(formatDate(ms), expected);
    }
  }
  assert.equal(formatDate(NaN), "");
});

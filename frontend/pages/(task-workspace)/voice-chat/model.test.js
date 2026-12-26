import assert from "node:assert/strict";
import test from "node:test";

import { applyDisplayLocale } from "#app/localization.js";
import { callDay, callsByDay, dayLabel, dateLabel, elapsed, prioritize, resultLabel, voiceInfo } from "./model.js";

test("call dates use the user's calendar including yesterday across years", (t) => {
  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  const now = new Date(2026, 0, 1, 0, 10);
  const at = (year, month, day, hour, minute) => new Date(year, month, day, hour, minute).getTime();
  assert.equal(dayLabel(at(2026, 0, 1, 0, 1), now), "오늘");
  assert.equal(dayLabel(at(2025, 11, 31, 23, 59), now), "어제");
  assert.match(dayLabel(at(2025, 11, 30, 23, 59), now), /2025/);
  assert.doesNotMatch(dayLabel(at(2026, 0, 1, 0, 0), new Date(2026, 1, 20)), /2026/);
  assert.match(dateLabel(at(2026, 0, 1, 0, 1)), /오전 12:01/);
  assert.match(dateLabel(at(2026, 0, 1, 12, 1)), /오후 12:01/);
  assert.match(dateLabel(at(2026, 0, 1, 13, 22)), /오후 1:22/);
  assert.match(dateLabel(at(2026, 0, 1, 13, 22), true), /13:22/);
  const today = at(2026, 0, 1, 0, 0);
  assert.deepEqual(callDay(today - 1), { from: at(2025, 11, 31, 0, 0), to: today });
  const rows = Array.from({ length: 52 }, (_, i) => ({
    callId: String(i),
    createdAt: i === 51 ? today - 1 : today,
  }));
  const days = callsByDay(rows);
  assert.deepEqual(days.map((d) => d.calls.length), [51, 1]);
  assert.deepEqual(days.flatMap((d) => d.calls), rows);
  assert.equal(elapsed(3599999), "59:59");
  assert.equal(elapsed(3600000), "01:00:00");
  assert.equal(elapsed(-1), "00:00");
});

test("recent calls and detailed call lengths use only known endpoints", (t) => {
  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  const row = { result: "failed", connectedAt: 1000, endedAt: 83000 };
  assert.equal(resultLabel(row), "연결 끊김");
  assert.match(resultLabel(row, true), /1분 22초/);
  assert.equal(resultLabel({ ...row, endedAt: null }, true), "연결 끊김");
  assert.equal(resultLabel({ ...row, connectedAt: null }, true), "연결 실패");
  assert.equal(resultLabel({ ...row, result: "canceled", connectedAt: null }), "취소");
  assert.equal(resultLabel({ ...row, result: "completed", endedAt: null }), "");
});

test("language priority is stable and preserves provider voice names and untagged options", () => {
  const voices = [
    { id: "A" },
    { id: "B", language: "ko-KR" },
    { id: "C", language: "en" },
    { id: "D", name: "Fourth", language: "ko" },
  ];
  assert.deepEqual(
    prioritize(voices, "ko").map((v) => v.id),
    ["B", "D", "A", "C"],
  );
  const languages = new Intl.DisplayNames(["en"], { type: "language" });
  assert.equal(voiceInfo(voices[3], languages), "Korean");
  assert.equal(voiceInfo(voices[0], languages), "");
  assert.equal(voiceInfo({ gender: "female" }, languages), voiceInfo({ gender: "f" }, languages));
  assert.equal(voiceInfo({ gender: "male" }, languages), voiceInfo({ gender: "m" }, languages));
  assert.equal(voiceInfo({ language: "custom label" }, languages), "custom label");
});

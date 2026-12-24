import assert from "node:assert/strict";
import test from "node:test";
import { applyDisplayLocale, displayLanguages } from "#app/localization.js";
import { conditions, versions } from "./schedule-conditions.js";

const schedule = {
  startLocal: "2026-12-15T09:00",
  timeZone: "Asia/Seoul",
  nextRunAt: "2026-12-15T15:00:00Z",
  recurrence: null,
};
const now = new Date("2026-12-15T14:55:00Z");
const week = ["MO", "TU", "WE", "TH", "FR"].map((day) => ({ day }));

test("calendar day and zone use the schedule location, including aliases", () => {
  applyDisplayLocale("ko");
  const rows = (zone, compact = true) =>
    conditions(schedule, compact, now, zone);
  assert.deepEqual(rows("Asia/Seoul"), [
    ["주기", "한 번"],
    ["다음 실행", "내일 00:00"],
  ]);
  assert.deepEqual(rows("ROK"), rows("Asia/Seoul"));
  assert.deepEqual(rows("Asia/Tokyo").at(-2), ["시간대", "Asia/Seoul"]);
  assert.deepEqual(rows("Asia/Seoul", false).at(-2), ["시간대", "Asia/Seoul"]);
});

test("do not lose phase, filter holes or the period of a position", () => {
  applyDisplayLocale("ko");
  const show = (recurrence, startLocal = schedule.startLocal) =>
    Object.fromEntries(
      conditions(
        { ...schedule, recurrence, startLocal },
        true,
        now,
        "Asia/Seoul",
      ),
    );

  const hourly = {
    frequency: "minutely",
    interval: 30,
    hours: [9, 10, 11, 12, 13, 14, 15, 16, 17],
    weekdays: week,
  };
  assert.match(show(hourly)["시간"], /09:00–17:30/);
  assert.match(show(hourly, "2026-12-15T09:05")["시간"], /09:05–17:35/);
  assert.ok(show({ ...hourly, hours: [9, 11] })["시"]);

  const quarterly = {
    frequency: "monthly",
    interval: 1,
    months: [3, 6, 9, 12],
    weekdays: week,
    setPositions: [-1],
    times: ["17:00"],
  };
  assert.equal(show(quarterly)["날짜"], "각 달의 마지막 평일");
  assert.ok(show({ ...quarterly, frequency: "yearly" })["주기 내 순번"]);
  assert.ok(show({ ...quarterly, times: ["09:00", "17:00"] })["주기 내 순번"]);
  assert.equal(
    show({ ...quarterly, weekdays: [{ day: "FR" }] })["요일"],
    show({
      ...quarterly,
      setPositions: [],
      weekdays: [{ day: "FR", ordinal: -1 }],
    })["요일"],
  );
});

test("a weekday counted from the end has only one ordinal marker", () => {
  const recurrence = {
    frequency: "monthly",
    interval: 1,
    weekdays: [{ day: "FR", ordinal: -2 }],
  };
  for (const [locale, expected] of [
    ["ko", "금 (끝에서 2번째)"],
    ["ja", "最後から2番目の金"],
    ["zh-Hans", "倒数第2个周五"],
    ["zh-Hant", "倒數第2個週五"],
  ]) {
    applyDisplayLocale(locale);
    const rows = conditions({ ...schedule, recurrence }, false, now);
    assert.equal(rows[2][1], expected);
  }
});

test("all twelve locales render the structured conditions and historical settings", () => {
  for (const locale of Object.keys(displayLanguages)) {
    applyDisplayLocale(locale);
    for (const frequency of [
      "minutely",
      "hourly",
      "daily",
      "weekly",
      "monthly",
      "yearly",
    ]) {
      const recurrence = {
        frequency,
        interval: 3,
        weekStart: "SU",
        weekdays: [
          { day: "MO", ordinal: 2 },
          { day: "FR", ordinal: -2 },
        ],
        times: ["09:00", "17:30"],
        months: [1, 6],
        monthDays: [-1, 2],
        yearDays: [6],
        weekNumbers: [2],
        setPositions: [-1],
        count: 3,
      };

      const rows = conditions({ ...schedule, recurrence }, false, now);
      assert.equal(rows.length, 13);
      assert.ok(
        rows.every(
          ([label, value]) =>
            label && value && !/undefined|\{\w+\}/.test(value),
        ),
      );
      assert.equal(rows.at(-2)[1], "Asia/Seoul");
    }
  }
});

test("all twelve locales distinguish three statuses and both version links", () => {
  for (const locale of Object.keys(displayLanguages)) {
    applyDisplayLocale(locale);

    const linked = { ...schedule, previousScheduleId: "a", nextScheduleId: "c" };
    const statuses = [
      { ...schedule, active: true },
      { ...linked, active: false, nextRunAt: null },
      { ...schedule, active: false, nextRunAt: null },
    ].map((row) => conditions(row, false, now)[0][1]);
    assert.equal(new Set(statuses).size, 3);
    assert.ok(statuses.every(Boolean));

    const labels = versions(linked).map((link) => link.label);
    assert.equal(new Set(labels).size, 2);
    assert.ok(labels.every(Boolean));
  }
});

test("status and version links describe the schedule independently of submission results", () => {
  applyDisplayLocale("ko");

  const b = {
    ...schedule,
    active: false,
    previousScheduleId: "a",
    nextScheduleId: "c",
    nextRunAt: null,
  };
  assert.deepEqual(conditions(b, false)[0], ["상태", "교체됨"]);
  assert.deepEqual(
    versions(b).map(({ id, label }) => [id, label]),
    [
      ["a", "이전 버전"],
      ["c", "다음 버전"],
    ],
  );

  const c = { ...schedule, active: true, previousScheduleId: "b", nextScheduleId: null };
  assert.deepEqual(conditions(c, false, new Date("2030-01-01"))[0], ["상태", "활성"]);
  assert.equal(versions(c).length, 1);

  const ended = { ...c, active: false, nextRunAt: null };
  assert.deepEqual(conditions(ended, false)[0], ["상태", "종료됨"]);
  assert.deepEqual(versions({ ...ended, previousScheduleId: null }), []);

  assert.deepEqual(
    conditions(c, true, now, "Asia/Seoul"),
    conditions(schedule, true, now, "Asia/Seoul"),
  );
});

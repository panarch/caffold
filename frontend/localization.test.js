import assert from "node:assert/strict";
import test from "node:test";
import { applyDisplayLocale, displayFailure, localizedError, message, preferredDisplayLocale } from "./localization.js";

test("the first supported browser language initializes the host", () => {
  assert.equal(preferredDisplayLocale(["fr", "ko-KR", "en-US"]), "ko");
  assert.equal(preferredDisplayLocale(["en-GB", "ko-KR"]), "en");
  assert.equal(preferredDisplayLocale(["fr", "ja-JP", "ko-KR"]), "ja");
  assert.equal(preferredDisplayLocale(["de-DE", "es-ES", "ja-JP"]), "es");
  assert.equal(preferredDisplayLocale(["es-MX", "en-US"]), "es");
  assert.equal(preferredDisplayLocale(["zh", "en-US"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["zh-CN", "zh-TW"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["zh-SG"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["fr", "zh-TW", "zh-CN"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-HK"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-MO"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-Hans-TW"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["ZH-hant-CN"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-Latn", "ja-JP"]), "ja");
  assert.equal(preferredDisplayLocale(["zh-!", "ko-KR"]), "ko");
  assert.equal(preferredDisplayLocale(["fr", "de"]), "en");
});

test("an open error keeps its details and follows the display language", (t) => {
  const failure = localizedError({ en: "Could not open {path}", ko: "{path} 열기 실패", ja: "{path}を開けませんでした", es: "No se pudo abrir {path}" }, { path: "a.txt" });
  assert.ok(failure instanceof Error);
  assert.equal(failure.message, "Could not open a.txt");
  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(failure.message, "a.txt 열기 실패");
  failure.message = "Original diagnostic";
  applyDisplayLocale("en");
  assert.equal(failure.message, "Original diagnostic");
});

test("keeps a reported failure or formats the fallback in the language at display time", (t) => {
  const fallback = { en: "Could not load", ko: "불러오지 못했습니다", ja: "読み込めませんでした", es: "No se pudo cargar" };
  const raw = { message: "external diagnostic" };
  assert.equal(displayFailure(raw, fallback), raw);

  const empty = new Error("");
  assert.equal(displayFailure(empty, fallback, { allowEmpty: true }), empty);
  const missing = displayFailure(empty, fallback);
  assert.equal(missing.message, "Could not load");
  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(missing.message, "불러오지 못했습니다");
});

test("translations place named values in the language's own order", () => {
  const pages = { en: "Page {page} of {total}", ko: "전체 {total}쪽 중 {page}쪽", ja: "{total}ページ中{page}ページ", es: "Página {page} de {total}" };
  applyDisplayLocale("ko");
  try {
    assert.equal(message(pages, { page: 2, total: 5 }), "전체 5쪽 중 2쪽");
  } finally {
    applyDisplayLocale("en");
  }
  assert.equal(message(pages, { page: 2, total: 5 }), "Page 2 of 5");
});

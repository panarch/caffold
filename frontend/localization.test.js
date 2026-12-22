import assert from "node:assert/strict";
import test from "node:test";
import { applyDisplayLocale, countMessage, displayFailure, localizedError, message, preferredDisplayLocale, directionalValue, isolateText, localeChanges } from "./localization.js";

test("the first supported browser language initializes the host", () => {
  assert.equal(preferredDisplayLocale(["pl", "ko-KR", "en-US"]), "ko");
  assert.equal(preferredDisplayLocale(["en-GB", "ko-KR"]), "en");
  assert.equal(preferredDisplayLocale(["pl", "ja-JP", "ko-KR"]), "ja");
  assert.equal(preferredDisplayLocale(["pl-PL", "es-ES", "ja-JP"]), "es");
  assert.equal(preferredDisplayLocale(["es-MX", "en-US"]), "es");
  assert.equal(preferredDisplayLocale(["zh", "en-US"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["zh-CN", "zh-TW"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["zh-SG"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["pl", "zh-TW", "zh-CN"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-HK"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-MO"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-Hans-TW"]), "zh-Hans");
  assert.equal(preferredDisplayLocale(["ZH-hant-CN"]), "zh-Hant");
  assert.equal(preferredDisplayLocale(["zh-Latn", "ja-JP"]), "ja");
  assert.equal(preferredDisplayLocale(["zh-!", "ko-KR"]), "ko");
  assert.equal(preferredDisplayLocale(["pt-BR", "en-US"]), "pt");
  assert.equal(preferredDisplayLocale(["pt-PT", "fr-FR"]), "pt");
  assert.equal(preferredDisplayLocale(["fr-CA", "fr-FR"]), "fr");
  assert.equal(preferredDisplayLocale(["de-CH", "it-IT"]), "de");
  assert.equal(preferredDisplayLocale(["it-IT", "ru-RU"]), "it");
  assert.equal(preferredDisplayLocale(["pl", "ru-RU", "en-US"]), "ru");
  assert.equal(preferredDisplayLocale(["pl", "nl"]), "en");
  assert.equal(preferredDisplayLocale(["ar-EG", "en"]), "ar");
  assert.equal(preferredDisplayLocale(["ar-SA"]), "ar");
  assert.equal(preferredDisplayLocale(["ar"]), "ar");
});

test("changes the document language and direction before notifying open components", (t) => {
  const root = { lang: "en", dir: "ltr" };
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: { documentElement: root }, configurable: true });
  const changes = [];
  const track = () => changes.push({ ...root });
  localeChanges.addEventListener("change", track);
  t.after(() => {
    localeChanges.removeEventListener("change", track);
    if (saved) Object.defineProperty(globalThis, "document", saved);
    else delete globalThis.document;
    applyDisplayLocale("en");
  });

  applyDisplayLocale("ar");
  applyDisplayLocale("en");
  assert.deepEqual(changes, [{ lang: "ar", dir: "rtl" }, { lang: "en", dir: "ltr" }]);
});

test("isolates technical and user values at the point of formatting", (t) => {
  const path = "src/main.ts:147";
  const texts = { en: "Could not open ({path})", ar: "تعذّر فتح ({path})" };
  const failure = localizedError(texts, { path: directionalValue(path, "ltr") });
  t.after(() => applyDisplayLocale("en"));

  assert.equal(failure.message, "Could not open (src/main.ts:147)");
  assert.equal(isolateText("ملف 2"), "\u2068ملف 2\u2069");

  applyDisplayLocale("ar");
  assert.equal(failure.message, "تعذّر فتح (\u2066src/main.ts:147\u2069)");
  assert.equal(isolateText("Feature #2"), "\u2068Feature #2\u2069");
  assert.equal(path, "src/main.ts:147");
});

test("uses an Arabic count label with each plural category", (t) => {
  const single = { en: "{count} file", ar: "عدد الملفات: {count}" };
  const multiple = { en: "{count} files", ar: "عدد الملفات: {count}" };
  const number = new Intl.NumberFormat("ar");
  applyDisplayLocale("ar");
  t.after(() => applyDisplayLocale("en"));

  assert.equal(countMessage(0, single, multiple), `عدد الملفات: ${number.format(0)}`);
  assert.equal(countMessage(1, single, multiple), `عدد الملفات: ${number.format(1)}`);
  assert.equal(countMessage(2, single, multiple), `عدد الملفات: ${number.format(2)}`);
  assert.equal(countMessage(3, single, multiple), `عدد الملفات: ${number.format(3)}`);
  assert.equal(countMessage(11, single, multiple), `عدد الملفات: ${number.format(11)}`);
  assert.equal(countMessage(100, single, multiple), `عدد الملفات: ${number.format(100)}`);

  applyDisplayLocale("en");
  assert.equal(countMessage(1, single, multiple), "1 file");
  assert.equal(countMessage(2, single, multiple), "2 files");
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

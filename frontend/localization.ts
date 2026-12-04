export const displayLanguages = {
  en: "English",
  ko: "한국어",
  ja: "日本語",
  es: "Español",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  pt: "Português",
  fr: "Français",
  de: "Deutsch",
  it: "Italiano",
  ru: "Русский",
  ar: "العربية",
} as const;
export type DisplayLocale = keyof typeof displayLanguages;

export type LocalizedText = Readonly<Record<DisplayLocale, string>>;
type DirectionalValue = { text: string; direction: "auto" | "ltr" };
type MessageValues = Readonly<
  Record<string, string | number | DirectionalValue | null | undefined>
>;
export type Messages = Readonly<Record<string, LocalizedText>>;

export function isDisplayLocale(value: unknown): value is DisplayLocale {
  return typeof value === "string" && Object.hasOwn(displayLanguages, value);
}

export function preferredDisplayLocale(
  languages: readonly string[],
): DisplayLocale {
  for (const language of languages) {
    const primary = language.toLowerCase().split("-")[0];
    if (isDisplayLocale(primary)) return primary;
    if (primary === "zh") {
      try {
        const { script } = new Intl.Locale(language).maximize();
        if (script === "Hans") return "zh-Hans";
        if (script === "Hant") return "zh-Hant";
      } catch {
        // Ignore a malformed browser preference and try the next one.
      }
    }
  }
  return "en";
}

const initialLanguage = globalThis.document?.documentElement?.lang;
let current: DisplayLocale = isDisplayLocale(initialLanguage)
  ? initialLanguage
  : "en";
export const localeChanges = new EventTarget();

export function displayLocale(): DisplayLocale {
  return current;
}

export function applyDisplayLocale(locale: DisplayLocale) {
  if (globalThis.document?.documentElement) {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
  }
  if (current === locale) return;
  current = locale;
  localeChanges.dispatchEvent(new Event("change"));
}

// An empty editor inherits the interface direction; the browser reads
// non-empty text in its own direction.
export function syncTextFieldDirection(
  field: HTMLInputElement | HTMLTextAreaElement,
) {
  const direction = field.value.trim() ? "auto" : "";
  if (field.dir === direction) return;
  if (direction) {
    field.dir = direction;
  } else {
    field.removeAttribute("dir");
  }
}

// Lists can format hundreds of rows per render. Reuse the same native
// formatter until the host language changes.
export function forDisplayLocale<T>(
  create: (language: DisplayLocale) => T,
): () => T {
  let cached: { language: DisplayLocale; value: T } | undefined;
  return () => {
    if (cached?.language !== current)
      cached = { language: current, value: create(current) };
    return cached.value;
  };
}

export const pluralRules = forDisplayLocale(
  (language) => new Intl.PluralRules(language),
);

const countFormat = forDisplayLocale(
  (language) => new Intl.NumberFormat(language),
);

export function countMessage(
  count: number,
  one: LocalizedText,
  other: LocalizedText,
) {
  return message(pluralRules().select(count) === "one" ? one : other, {
    count: countFormat().format(count),
  });
}

export function message(text: LocalizedText, values?: MessageValues): string {
  const translation = text[current];
  if (!values) return translation;
  return translation.replace(/\{(\w+)\}/g, (slot, key: string) => {
    if (!Object.hasOwn(values, key)) return slot;
    const value = values[key];
    return value && typeof value === "object"
      ? isolateText(value.text, value.direction)
      : String(value ?? "");
  });
}

export function directionalValue(
  value: string | number | null | undefined,
  direction: DirectionalValue["direction"] = "auto",
): DirectionalValue {
  return { text: String(value ?? ""), direction };
}

// Isolate a value in a plain-text label. Keep the unformatted value for
// clipboard, links, storage, and API calls.
export function isolateText(value: string, direction: "auto" | "ltr" = "auto") {
  if (
    !value ||
    (current !== "ar" && !/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(value))
  ) {
    return value;
  }
  const open = direction === "ltr" ? "\u2066" : "\u2068";
  return `${open}${value}\u2069`;
}

// A view can keep the same failure while another window switches languages.
export function localizedError(
  text: LocalizedText,
  values?: MessageValues,
): Error {
  let replacement: string | undefined;
  return Object.defineProperty(new Error(), "message", {
    configurable: true,
    get: () => replacement ?? message(text, values),
    set(value: string) {
      replacement = value;
    },
  });
}

// Keep a reported diagnostic, including an app error whose text follows the
// locale. A view that keeps the failure reads its message when it renders.
export function displayFailure(
  error: unknown,
  fallback: LocalizedText,
  { allowEmpty = false }: { allowEmpty?: boolean } = {},
): Pick<Error, "message"> {
  const reported = error as { message?: unknown } | null;
  if (
    typeof reported?.message === "string" &&
    (allowEmpty || reported.message)
  ) {
    return reported as Pick<Error, "message">;
  }
  return localizedError(fallback);
}

// Render named inline elements in the order of the selected language.
export function messageParts<T>(
  text: LocalizedText,
  values: Readonly<Record<string, T>>,
) {
  return text[current].split(/(\{\w+\})/).map((part) => {
    const name = part.slice(1, -1);
    return part.startsWith("{") && Object.hasOwn(values, name)
      ? values[name]
      : part;
  });
}

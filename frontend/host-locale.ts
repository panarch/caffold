import { getServerSettings, updateServerSettings } from "./api.js";
import {
  applyDisplayLocale,
  type DisplayLocale,
  isDisplayLocale,
  preferredDisplayLocale,
} from "./localization.js";

// Each refresh reads the host again. A newer read or a manual selection retires
// older reads, including initialization started by a different browser language.
let generation = 0;
let confirmed: DisplayLocale | null = null;
let status: "loading" | "ready" | "unavailable" = "loading";
export const hostLocaleChanges = new EventTarget();

const OFFLINE_LOCALE_CACHE = "caffold-host-display-language";
const OFFLINE_LOCALE_PATH = "/.caffold/display-language";

export function confirmedHostLocale() {
  return confirmed;
}

export function hostLocaleStatus() {
  return status;
}

export async function refreshHostLocale() {
  const request = ++generation;
  try {
    let settings = await getServerSettings();
    if (request !== generation) return;
    if (settings.displayLocale === null) {
      settings = await updateServerSettings({
        initialDisplayLocale: preferredDisplayLocale(navigator.languages),
      });
    }
    if (request !== generation) return;

    if (!isDisplayLocale(settings.displayLocale)) {
      setStatus("unavailable");
      return;
    }
    if (confirmed !== settings.displayLocale) {
      confirmed = settings.displayLocale;
      updateManifestLanguage(confirmed);
      void rememberOfflineLanguage(confirmed);
    }
    applyDisplayLocale(confirmed);
    setStatus("ready");
  } catch {
    if (request !== generation) return;
    if (confirmed === null) {
      const previous = await readOfflineLanguage();
      if (request !== generation) return;
      if (isDisplayLocale(previous)) applyDisplayLocale(previous);
    }
    setStatus("unavailable");
  }
}

export async function saveHostLocale(displayLocale: DisplayLocale) {
  ++generation;
  await updateServerSettings({ displayLocale });
  // Another window can change the selection before this response arrives.
  await refreshHostLocale();
}

function setStatus(next: typeof status) {
  if (status === next) return;
  status = next;
  hostLocaleChanges.dispatchEvent(new Event("change"));
}

function updateManifestLanguage(locale: DisplayLocale) {
  const manifest = globalThis.document?.querySelector<HTMLLinkElement>(
    'link[rel="manifest"]',
  );
  if (!manifest) return;
  const url = new URL(manifest.href);
  if (url.searchParams.get("lang") !== locale) {
    url.searchParams.set("lang", locale);
    manifest.href = url.href;
  }
}

// A cold offline window and the classic worker can read this last host answer.
// Only the server can confirm a selection or initialize an unset host.
async function rememberOfflineLanguage(locale: DisplayLocale) {
  try {
    const cache = await globalThis.caches.open(OFFLINE_LOCALE_CACHE);
    if (confirmed === locale)
      await cache.put(OFFLINE_LOCALE_PATH, new Response(locale));
  } catch {
    // Storage can be unavailable even while the host is reachable.
  }
}

async function readOfflineLanguage() {
  try {
    const response = await globalThis.caches.match(OFFLINE_LOCALE_PATH, {
      cacheName: OFFLINE_LOCALE_CACHE,
    });
    return await response?.text();
  } catch {
    return undefined;
  }
}

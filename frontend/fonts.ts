import { message } from "#app/localization.js";
import { getFontFaces } from "./api.js";
import { copy } from "./fonts.locale.js";

export interface TypefacePreset {
  id: string;
  label: string;
  stack: string;
  nerdFont?: boolean;
}

export type TypefaceRole = "ui" | "code";

/**
 * How a font the host serves is doing in this browser: its faces are loading,
 * drawn, could not be fetched from the host, or were fetched but this browser
 * could not read them.
 */
export type HostTypefaceOutcome =
  | "loading"
  | "ready"
  | "unavailable"
  | "unreadable";

export interface TypefaceChangeDetail {
  role: TypefaceRole;
  id: string;
  outcome: HostTypefaceOutcome;
}

export const DEFAULT_UI_TYPEFACE_PRESET = "geist-sans";
export const DEFAULT_CODE_TYPEFACE_PRESET = "geist-mono-nerd-font";
export const TYPEFACE_CHANGE_EVENT = "caffold:typeface-change";

const SYSTEM_SANS_STACK = "system-ui, sans-serif";
const SYSTEM_MONO_STACK = "ui-monospace, monospace";
const FACES_CACHE_KEY = "caffold:font-faces";
// Preset ids such as `jetbrains-mono`, and `upload-<uuid>` for uploaded fonts.
const HOST_FONT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// The fonts the app ships with. Any other font is one the host serves, a
// downloaded preset or an uploaded font, chosen by its id.
export const UI_TYPEFACE_PRESETS: Readonly<Record<string, TypefacePreset>> =
  Object.freeze({
    "geist-sans": bundledTypeface(
      "geist-sans",
      "Geist Sans",
      SYSTEM_SANS_STACK,
    ),
    system: Object.freeze({
      id: "system",
      get label() {
        return message(copy.system);
      },
      stack: SYSTEM_SANS_STACK,
    }),
  });

export const CODE_TYPEFACE_PRESETS: Readonly<Record<string, TypefacePreset>> =
  Object.freeze({
    "system-mono": Object.freeze({
      id: "system-mono",
      get label() {
        return message(copy.systemMono);
      },
      stack: SYSTEM_MONO_STACK,
    }),
    "geist-mono-nerd-font": Object.freeze({
      ...bundledTypeface(
        "geist-mono-nerd-font",
        "GeistMono Nerd Font",
        SYSTEM_MONO_STACK,
      ),
      nerdFont: true,
    }),
  });

const ROLES = Object.freeze({
  ui: Object.freeze({
    token: "--font-ui",
    presets: UI_TYPEFACE_PRESETS,
    fallback: DEFAULT_UI_TYPEFACE_PRESET,
  }),
  code: Object.freeze({
    token: "--font-code",
    presets: CODE_TYPEFACE_PRESETS,
    fallback: DEFAULT_CODE_TYPEFACE_PRESET,
  }),
});

interface HostFace {
  url: string;
  weight: string;
  format: string;
}

interface StyleRoot {
  style: { setProperty(name: string, value: string): void };
  dataset: DOMStringMap;
}

// Each role draws with the latest choice only; a load that a newer choice
// replaced is ignored when it finishes.
const applied: Record<
  TypefaceRole,
  { id: string; outcome: HostTypefaceOutcome | null; generation: number }
> = {
  ui: { id: "", outcome: null, generation: 0 },
  code: { id: "", outcome: null, generation: 0 },
};

export function normalizeUiTypefacePreset(value: unknown) {
  return normalizePreset("ui", value);
}

export function normalizeCodeTypefacePreset(value: unknown) {
  return normalizePreset("code", value);
}

export function applyUiTypefacePreset(
  value: unknown,
  root: StyleRoot = document.documentElement,
) {
  applyTypeface("ui", value, root);
}

export function applyCodeTypefacePreset(
  value: unknown,
  root: StyleRoot = document.documentElement,
) {
  applyTypeface("code", value, root);
}

/** The outcome of the role's current choice, or null for a built-in font. */
export function hostTypefaceOutcome(role: TypefaceRole) {
  return applied[role].outcome;
}

/**
 * Loads a role's host font again when the host did not have it, for when the
 * host has just downloaded or received it. A font this browser could not
 * read stays unread until it is chosen again.
 */
export function retryHostTypefaces(
  ids: ReadonlySet<string>,
  root: StyleRoot = document.documentElement,
) {
  for (const role of Object.keys(ROLES) as TypefaceRole[]) {
    const state = applied[role];
    if (state.outcome === "unavailable" && ids.has(state.id)) {
      startHostLoad(role, state.id, root);
    }
  }
}

/** The family a host font registers as, and so the name a stack names it by. */
export function hostTypefaceFamily(id: string) {
  return `Caffold font ${id}`;
}

function normalizePreset(role: TypefaceRole, value: unknown) {
  const { presets, fallback } = ROLES[role];
  return typeof value === "string" &&
    (Object.hasOwn(presets, value) || HOST_FONT_ID.test(value))
    ? value
    : fallback;
}

function applyTypeface(role: TypefaceRole, value: unknown, root: StyleRoot) {
  const { token, presets } = ROLES[role];
  const id = normalizePreset(role, value);
  root.dataset[role === "ui" ? "uiTypefacePreset" : "codeTypefacePreset"] = id;
  const state = applied[role];
  const builtIn = presets[id];
  if (builtIn) {
    state.generation += 1;
    state.id = id;
    state.outcome = null;
    root.style.setProperty(token, builtIn.stack);
    return;
  }
  if (
    state.id === id &&
    (state.outcome === "loading" || state.outcome === "ready")
  ) {
    return;
  }
  startHostLoad(role, id, root);
}

// The role keeps drawing with its current font until the new one has loaded,
// so code that measures text, such as the terminal, never measures a font
// that is still arriving.
function startHostLoad(role: TypefaceRole, id: string, root: StyleRoot) {
  const state = applied[role];
  state.generation += 1;
  state.id = id;
  state.outcome = "loading";
  void loadHostTypeface(role, id, state.generation, root);
}

async function loadHostTypeface(
  role: TypefaceRole,
  id: string,
  generation: number,
  root: StyleRoot,
) {
  const cached = cachedFaces(id);
  if (cached && (await registerFaces(id, cached))) {
    settle(role, id, generation, root, "ready");
  }

  const requested = await requestFaces(id);
  if (!isCurrent(role, generation)) return;
  if (requested === "failed") {
    if (applied[role].outcome !== "ready") {
      settle(role, id, generation, root, "unavailable");
    }
    return;
  }
  if (requested === "missing") {
    forgetFaces(id);
    settle(role, id, generation, root, "unavailable");
    return;
  }

  if (applied[role].outcome === "ready" && sameFaces(cached, requested)) {
    return;
  }
  rememberFaces(id, requested);
  const loaded = await registerFaces(id, requested);
  settle(role, id, generation, root, loaded ? "ready" : "unreadable");
}

function settle(
  role: TypefaceRole,
  id: string,
  generation: number,
  root: StyleRoot,
  outcome: HostTypefaceOutcome,
) {
  if (!isCurrent(role, generation)) return;
  const { token, presets, fallback } = ROLES[role];
  const state = applied[role];
  const changed = state.outcome !== outcome;
  state.outcome = outcome;
  const fallbackStack = presets[fallback].stack;
  root.style.setProperty(
    token,
    outcome === "ready"
      ? `"${hostTypefaceFamily(id)}", ${fallbackStack}`
      : fallbackStack,
  );
  if (changed && typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<TypefaceChangeDetail>(TYPEFACE_CHANGE_EVENT, {
        detail: { role, id, outcome },
      }),
    );
  }
}

function isCurrent(role: TypefaceRole, generation: number) {
  return applied[role].generation === generation;
}

async function requestFaces(
  id: string,
): Promise<HostFace[] | "missing" | "failed"> {
  try {
    const payload = (await getFontFaces(id)) as { faces?: unknown } | null;
    const faces = Array.isArray(payload?.faces) ? payload.faces : [];
    const valid = faces.every(
      (face) =>
        typeof face?.url === "string" &&
        face.url.startsWith("/api/fonts/files/") &&
        typeof face.weight === "string" &&
        typeof face.format === "string",
    );
    return valid && faces.length > 0 ? (faces as HostFace[]) : "failed";
  } catch (error) {
    return (error as { status?: number } | null)?.status === 404
      ? "missing"
      : "failed";
  }
}

// Registers the faces under the font's family, replacing any it had, and
// resolves whether every face loaded.
async function registerFaces(id: string, faces: HostFace[]) {
  const fontSet = globalThis.document?.fonts;
  if (!fontSet || typeof FontFace === "undefined") return false;
  const family = hostTypefaceFamily(id);
  const previous: FontFace[] = [];
  fontSet.forEach((face) => {
    if (face.family.replace(/^"|"$/g, "") === family) previous.push(face);
  });
  for (const face of previous) fontSet.delete(face);

  const created = faces.map(
    (face) =>
      new FontFace(family, `url("${face.url}") format("${face.format}")`, {
        weight: face.weight,
        display: "swap",
      }),
  );
  for (const face of created) fontSet.add(face);
  try {
    await Promise.all(created.map((face) => face.load()));
    return true;
  } catch {
    for (const face of created) fontSet.delete(face);
    return false;
  }
}

function sameFaces(a: HostFace[] | null, b: HostFace[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// The faces of the fonts this browser chose, kept so the next start can draw
// with them before the host answers. What the host has is still decided by
// the host's answer.
function cachedFaces(id: string): HostFace[] | null {
  return readFacesCache()[id] ?? null;
}

function rememberFaces(id: string, faces: HostFace[]) {
  const cache = readFacesCache();
  const chosen = new Set(Object.values(applied).map((state) => state.id));
  const kept = Object.fromEntries(
    Object.entries(cache).filter(([cachedId]) => chosen.has(cachedId)),
  );
  writeFacesCache({ ...kept, [id]: faces });
}

function forgetFaces(id: string) {
  const { [id]: _forgotten, ...rest } = readFacesCache();
  writeFacesCache(rest);
}

function readFacesCache(): Record<string, HostFace[]> {
  try {
    const stored = JSON.parse(
      globalThis.localStorage?.getItem(FACES_CACHE_KEY) ?? "{}",
    );
    return stored && typeof stored === "object" ? stored : {};
  } catch {
    return {};
  }
}

function writeFacesCache(cache: Record<string, HostFace[]>) {
  try {
    globalThis.localStorage?.setItem(FACES_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Without storage the next start waits for the host's answer.
  }
}

// Each bundled label matches a "Caffold <label>" @font-face family in styles.css.
function bundledTypeface(
  id: string,
  label: string,
  systemFallback: string,
): TypefacePreset {
  return Object.freeze({
    id,
    label,
    stack: `"Caffold ${label}", ${systemFallback}`,
  });
}

declare global {
  interface WindowEventMap {
    "caffold:typeface-change": CustomEvent<TypefaceChangeDetail>;
  }
}

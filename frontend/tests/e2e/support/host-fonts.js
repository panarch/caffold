import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The preset files caffold.dev publishes, which the host downloads.
const PRESETS = new URL("../../../../website/docs/assets/fonts/presets/", import.meta.url);

// The faces of the presets browser tests draw with, by preset id.
const PRESET_FACES = Object.freeze({
  inter: [["Inter-Variable.woff2", "100 900"]],
  pretendard: [["Pretendard-Variable.woff2", "45 930"]],
  "jetbrains-mono": [
    ["JetBrainsMono-Regular.woff2", "400"],
    ["JetBrainsMono-Bold.woff2", "700"],
  ],
  "d2-koding-ligature-nerd-font": [["D2KodingLigatureNerdFontMono-Regular.woff2", "400"]],
  "0xproto-nerd-font": [["0xProtoNerdFontMono-Regular.woff2", "400"]],
  "blex-mono-nerd-font": [["BlexMonoNerdFontMono-Regular.woff2", "400"]],
  "jetbrains-mono-nerd-font": [["JetBrainsMonoNerdFontMono-Regular.woff2", "400"]],
  "monaspice-ne-nerd-font": [["MonaspiceNeNerdFontMono-Regular.woff2", "400"]],
});

/**
 * Answers the face requests of the named presets the way a host that
 * downloaded them does, serving each file under its hash. `uploads` adds
 * uploaded fonts: an id and its faces as `[body, weight, format]`. Any other
 * font is not on the host.
 */
export async function routeHostFaces(page, presetIds, uploads = {}) {
  const files = new Map();
  const faces = (entries) =>
    entries.map(([body, weight, format]) => {
      const sha256 = createHash("sha256").update(body).digest("hex");
      files.set(sha256, body);
      return { url: `/api/fonts/files/${sha256}`, weight, format };
    });
  const published = Object.fromEntries(
    presetIds.map((id) => [
      id,
      faces(
        PRESET_FACES[id].map(([name, weight]) => [
          readFileSync(new URL(name, PRESETS)),
          weight,
          "woff2",
        ]),
      ),
    ]),
  );
  for (const [id, entries] of Object.entries(uploads)) {
    published[id] = faces(entries);
  }
  await page.route("**/api/fonts/*/faces", (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    return published[id]
      ? route.fulfill({ json: { faces: published[id] }, headers: { "cache-control": "no-cache" } })
      : route.fulfill({ status: 404, json: { error: { code: "font_not_found", message: "That font is not on this host." } } });
  });
  await page.route("**/api/fonts/files/*", (route) => {
    const body = files.get(new URL(route.request().url()).pathname.split("/").pop());
    return body
      ? route.fulfill({ body, headers: { "cache-control": "public, max-age=31536000, immutable" } })
      : route.fulfill({ status: 404, json: { error: { code: "font_not_found" } } });
  });
}

/** A preset file's bytes, for tests that draw with it directly. */
export function presetFile(name) {
  return readFileSync(new URL(name, PRESETS));
}

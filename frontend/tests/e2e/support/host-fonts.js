import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// These routes exercise loading host face descriptors. The upstream browser
// suite installs the actual catalog and checks its glyph metrics.
const FIXTURES = new URL("../../../../caffold/src/app/fonts/fixtures/", import.meta.url);
const PRESET_FACES = {
  inter: [["Geist-Regular.ttf", "400", "truetype"]],
  pretendard: [["Geist-Variable.ttf", "100 900", "truetype"]],
  "jetbrains-mono": [
    ["GeistMono-Regular.ttf", "400", "truetype"],
    ["GeistMono-Bold.otf", "700", "opentype"],
  ],
};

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
        PRESET_FACES[id].map(([name, weight, format]) => [
          readFileSync(new URL(name, FIXTURES)),
          weight,
          format,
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

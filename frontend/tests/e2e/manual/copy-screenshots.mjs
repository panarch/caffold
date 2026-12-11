// Copies manual scenario screenshots into the user manual as lossless WebP.
import { basename } from "node:path";
import sharp from "sharp";

import { repositoryPath } from "../../repository-paths.mjs";

const manualScreenshots = "website/docs/assets/screenshots";

const screenshots = process.argv.slice(2);
if (screenshots.length === 0 || !screenshots.every((path) => path.endsWith(".png"))) {
  console.error("Usage: node tests/e2e/manual/copy-screenshots.mjs <screenshot.png>...");
  process.exit(1);
}

for (const screenshot of screenshots) {
  const name = `${basename(screenshot, ".png")}.webp`;
  await sharp(screenshot)
    .webp({ lossless: true, effort: 6 })
    .toFile(repositoryPath(manualScreenshots, name));
  console.log(`${manualScreenshots}/${name}`);
}

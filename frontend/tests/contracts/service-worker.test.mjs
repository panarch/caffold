import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { repositoryRoot } from "../repository-paths.mjs";

const frontendRoot = path.join(repositoryRoot, "frontend");
const source = readFileSync(
  path.join(frontendRoot, "service-worker.ts"),
  "utf8",
);

test("precaches every bundled runtime asset", () => {
  const shellAssets = appShellAssets(source);
  const moduleStylesheets = stylesheetsImportedAsModules(frontendRoot);
  const documentStylesheets = stylesheetsTheDocumentLoads();
  // The host serves the manifest with its current name, icon, and language.
  const runtimeAssets = runtimeFrontendFiles(frontendRoot).flatMap((relative) => {
    if (relative === "manifest.webmanifest") {
      return [];
    }
    if (!moduleStylesheets.has(relative)) {
      return [assetUrl(relative)];
    }
    // A stylesheet a module imports is the module the build writes beside it.
    const module = `${assetUrl(relative)}.js`;
    return documentStylesheets.has(relative) ? [assetUrl(relative), module] : [module];
  });
  runtimeAssets.push("/assets/build-info.js");

  assert.equal(new Set(shellAssets).size, shellAssets.length);
  const missing = runtimeAssets.filter((asset) => !shellAssets.includes(asset));
  assert.deepEqual(missing, []);
  assert.ok(!shellAssets.includes("/assets/manifest.webmanifest"));
});

test("precaches no stylesheet the document does not load", () => {
  const shellAssets = appShellAssets(source);
  const documentStylesheets = stylesheetsTheDocumentLoads();
  const unloaded = shellAssets.filter((asset) =>
    asset.endsWith(".css") && !documentStylesheets.has(asset.slice("/assets/".length)),
  );
  assert.deepEqual(unloaded, []);
});

// Stylesheets production modules import as `<stylesheet>.js`, by a relative
// path or through an alias in `package.json`.
function stylesheetsImportedAsModules(root) {
  const aliases = Object.entries(
    JSON.parse(readFileSync(path.join(frontendRoot, "package.json"), "utf8")).imports,
  ).map(([alias, target]) => [alias.slice(0, -1), target.slice("./".length, -1)]);
  const stylesheets = new Set();
  for (const relative of runtimeFrontendFiles(root)) {
    if (!relative.endsWith(".ts")) continue;
    const module = readFileSync(path.join(root, relative), "utf8");
    for (const [, specifier] of module.matchAll(/\bfrom\s+"([^"]+\.css)\.js"/g)) {
      const [alias, target] = aliases.find(([alias]) => specifier.startsWith(alias)) ?? [];
      stylesheets.add(alias
        ? `${target}${specifier.slice(alias.length)}`
        : path.posix.join(path.posix.dirname(relative), specifier));
    }
  }
  return stylesheets;
}

// `styles.css` with every stylesheet it imports.
function stylesheetsTheDocumentLoads() {
  const stylesheets = new Set();
  const visit = (relative) => {
    if (stylesheets.has(relative)) return;
    stylesheets.add(relative);
    const css = readFileSync(path.join(frontendRoot, relative), "utf8");
    for (const [, specifier] of css.matchAll(/@import "([^"]+)"/g)) {
      visit(path.posix.join(path.posix.dirname(relative), specifier));
    }
  };
  visit("styles.css");
  return stylesheets;
}

function appShellAssets(serviceWorkerSource) {
  const sourceList = serviceWorkerSource.match(
    /const APP_SHELL_ASSETS = \[(.*?)\];/s,
  )?.[1];
  assert.ok(sourceList);
  return [...sourceList.matchAll(/^\s*"([^"]+)",$/gm)].map(([, asset]) => asset);
}

function runtimeFrontendFiles(root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "tests") {
      continue;
    }
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...runtimeFrontendFiles(fullPath));
      continue;
    }
    const relative = path.relative(frontendRoot, fullPath).split(path.sep).join("/");
    if (
      relative === "service-worker.ts" ||
      relative === "entry.locale.ts" || // inlined by the entry document
      relative === "preview.locale.ts" || // inlined by the preview document
      relative === "preview.html" || // requires a current device session
      relative === "assets/fonts/D2Coding-OFL.txt" ||
      /\.(?:test|d)\.[jt]s$/.test(relative) ||
      !/[.](?:css|html|js|png|svg|ts|webmanifest|woff2)$/.test(relative)
    ) {
      continue;
    }
    files.push(relative);
  }
  return files;
}

function assetUrl(relative) {
  if (relative === "index.html" || relative === "entry.html") {
    return "/";
  }
  // A TypeScript module is served as the JavaScript tsc writes for it.
  return `/assets/${relative.replace(/^assets\//, "").replace(/\.ts$/, ".js")}`;
}

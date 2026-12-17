#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";

import { nextReleaseVersion } from "./bump-release-version.mjs";

const draft = "docs/releases/next.md";
const index = "docs/README.md";
const draftLink = "[Next release](releases/next.md)";
const repository = "panarch/caffold";
const compare = `https://github.com/${repository}/compare/`;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`Release notes: ${error.message}`);
  process.exitCode = 1;
}

function main([mode, ...args]) {
  if (mode === "preview" && args.length === 0) {
    if (!git("ls-tree", "HEAD", "--", draft)) return;
    const previous = JSON.parse(readBlob("HEAD", "frontend/package.json")).version;
    prepareDraft(previous, { preview: true });
  } else if (mode === "finalize" && args.length === 2) {
    const [previous, version] = args;
    prepareDraft(previous, { version });
  } else if (mode === "render" && args.length === 3) {
    renderRelease(...args);
  } else {
    throw new Error("Expected preview, finalize PREVIOUS VERSION, or render VERSION SHA OUTPUT");
  }
}

function prepareDraft(previous, { version, preview = false }) {
  const source = readBlob("HEAD", draft);
  if (preview) {
    version = source.split("\n", 1)[0].match(/^# Caffold v(\d+\.\d+\.\d+)\r?$/)?.[1];
    if (!version) {
      console.log("Release draft has no target version yet.");
      return;
    }
  }
  const { title, body } = parseNotes(source, version);
  const footer = changelog(previous, version);
  const rendered = renderBody(body, version, "HEAD");
  const contents = readBlob("HEAD", index);
  if (contents.split("](releases/next.md)").length !== 2 || !contents.includes(draftLink)) {
    throw new Error(`${index} must contain exactly one ${draftLink}`);
  }
  const destination = `docs/releases/v${version}.md`;
  if (contents.includes(`](releases/v${version}.md)`) || git("ls-tree", "HEAD", "--", destination)) {
    throw new Error(`Release notes already exist for v${version}`);
  }
  if (preview) {
    console.log(`# ${title}\n\n${rendered}\n\n${footer}`);
    return;
  }

  git("diff", "--quiet", "HEAD", "--", index, "docs/releases");
  const updated = contents.replace(draftLink, `[v${version}](releases/v${version}.md)`);
  writeFileSync(destination, `# ${title}\n${body}\n\n${footer}\n`, { flag: "wx" });
  try {
    writeFileSync(index, updated);
    unlinkSync(draft);
  } catch (error) {
    writeFileSync(index, contents);
    unlinkSync(destination);
    throw error;
  }
}

function renderRelease(version, ref, output) {
  if (!stable.test(version) || !/^[a-f0-9]{40}$/.test(ref)) {
    throw new Error("Expected a stable version and full release commit SHA");
  }
  const source = readBlob(ref, `docs/releases/v${version}.md`);
  const { title, body } = parseNotes(source, version);
  const split = body.lastIndexOf("\n\n");
  const footer = body.slice(split + 2);
  const previous = footer.match(/\/compare\/v(\d+\.\d+\.\d+)\.\.\./)?.[1];
  if (split < 0 || !previous || footer !== changelog(previous, version)) {
    throw new Error(`Invalid Full changelog link for v${version}`);
  }
  const rendered = renderBody(body.slice(0, split), version, ref);
  writeFileSync(output, `${rendered}\n\n${footer}\n`, { flag: "wx" });
  console.log(title);
}

function parseNotes(source, version) {
  const [heading, ...lines] = source.replaceAll("\r\n", "\n").split("\n");
  if (heading !== `# Caffold v${version}`) {
    throw new Error(`Expected first line: # Caffold v${version}`);
  }
  return { title: heading.slice(2), body: lines.join("\n").trimEnd() };
}

function changelog(previous, version) {
  if (
    !stable.test(previous) ||
    !stable.test(version) ||
    !["major", "minor", "patch"].some((bump) => nextReleaseVersion(previous, bump) === version)
  ) {
    throw new Error(`Invalid release transition: ${previous} to ${version}`);
  }
  return `[Full changelog](${compare}v${previous}...v${version})`;
}

function renderBody(source, version, ref) {
  let fence;
  const prose = [];
  const lines = source.split("\n").map((line) => {
    // Keep literal Markdown in fenced examples and inline code.
    if (fence) {
      if (fence.test(line)) fence = undefined;
      return line;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = new RegExp(`^ {0,3}${opening[1][0]}{${opening[1].length},}\\s*$`);
      return line;
    }
    const text = line.replace(/(`+).*?\1/g, "");
    if (/^ {0,3}#\s/.test(text)) throw new Error("Use level two or deeper for section headings");
    if (/^ *\[.*\]:|<img\b/i.test(text)) {
      throw new Error("Use inline Markdown links and images in release notes");
    }
    if (text.includes(compare) || /\[full changelog\]/i.test(text)) {
      throw new Error("The release workflow adds the Full changelog link");
    }
    if (text.includes("![")) return renderImage(line, version, ref);
    for (const [, target] of text.matchAll(/\[[^\]]*\]\(([^)]*)\)/g)) {
      if (!target.startsWith("https://") || !URL.canParse(target)) {
        throw new Error(`Use an absolute HTTPS link in release notes: ${target}`);
      }
    }
    prose.push(text.replace(/\[[^\]]*\]\([^)]*\)/g, ""));
    return line;
  });
  if (fence) throw new Error("Unclosed code fence in release notes");
  const visible = prose.join("\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/^ *#+[ \t].*$/gm, "");
  if (!/[\p{L}\p{N}]/u.test(visible)) throw new Error("Release notes need a non-empty body");
  return lines.join("\n").replace(/^\n+/, "");
}

function renderImage(line, version, ref) {
  const image = /^!\[([^\]]+)\]\((assets\/(?:[\w.-]+\/)*[\w.-]+\.webp)\)$/.exec(line);
  if (!image || !image[1].trim() || image[2].split("/").some((part) => /^\.+$/.test(part))) {
    throw new Error("Use ![description](assets/name.webp) on its own line");
  }
  const [, alt, relativePath] = image;
  const path = `docs/releases/${relativePath}`;
  requireFile(ref, path);
  return `![${alt}](https://raw.githubusercontent.com/${repository}/v${version}/${path})`;
}

// Resolve reviewed documents and their images at the same commit.
function readBlob(ref, path) {
  requireFile(ref, path);
  return git("show", `${ref}:${path}`);
}

function requireFile(ref, path) {
  const entry = git("ls-tree", ref, "--", path);
  if (!entry.startsWith("100644 blob ") && !entry.startsWith("100755 blob ")) {
    throw new Error(`${path} must be a regular file committed at ${ref}`);
  }
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

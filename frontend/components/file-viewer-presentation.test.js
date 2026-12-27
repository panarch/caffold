import assert from "node:assert/strict";
import test from "node:test";
import { applyDisplayLocale, displayLocale } from "#app/localization.js";
import {
  diffViewerPresentation,
  sourceViewerPresentation,
} from "./file-viewer-presentation.js";

// Where the files sit: a worktree of the repository `codger`, on a server
// whose root is the filesystem root and whose home is /Users/taehoon.
const place = {
  rootPath: "Users/taehoon/worktrees/956f",
  rootName: "codger",
  showPath: (path) => `~/${path.replace(/^Users\/taehoon\//, "")}`,
};

test("source presentation keeps a stable basename while facts become available", () => {
  const loading = sourceViewerPresentation({ path: "src/planner/mod.rs" });
  const loaded = sourceViewerPresentation({
    path: "src/planner/mod.rs",
    name: "mod.rs",
    size: 2048,
    modifiedMs: 1_767_000_000_000,
    language: "Rust",
  });

  assert.equal(loading.title, "mod.rs");
  assert.equal(loaded.title, loading.title);
  assert.equal(loading.subtitle, "");
  assert.equal(loaded.subtitle, loading.subtitle);
  assert.equal(loading.details.downloadPath, "src/planner/mod.rs");
  assert.equal(loaded.details.downloadPath, loading.details.downloadPath);
  // Before the read arrives, both facts wait to be looked up.
  assert.deepEqual(loading.details.facts, [
    { field: "size", label: "Size", value: "" },
    { field: "modified", label: "Modified", value: "" },
  ]);
  assert.deepEqual(
    loaded.details.facts.map(({ field, value }) => [field, Boolean(value)]),
    [["size", true], ["modified", true]],
  );
  assert.equal(loaded.details.kind, "Rust");
});

test("a picture or document read without its time leaves Modified to be looked up", () => {
  for (const source of [
    { path: "assets/logo.png", name: "logo.png", imageType: "PNG image" },
    { path: "docs/report.pdf", name: "report.pdf" },
  ]) {
    assert.deepEqual(
      sourceViewerPresentation(source).details.facts.find(({ field }) => field === "modified"),
      { field: "modified", label: "Modified", value: "" },
    );
  }
});

test("loaded source keeps explicit unknown facts instead of looking incomplete", () => {
  const presentation = sourceViewerPresentation({
    path: "notes/README",
    name: "README",
    size: 0,
    modifiedMs: null,
    language: "Plain Text",
  });

  assert.equal(presentation.details.kind, "Plain Text");
  assert.deepEqual(presentation.details.facts, [
    { field: "size", label: "Size", value: "0 B" },
    { field: "modified", label: "Modified", value: "Unknown" },
  ]);
});

test("source details name the folder below the place's root and the full path as the server reads it", () => {
  const nested = sourceViewerPresentation(
    { path: "Users/taehoon/worktrees/956f/docs/review/frontend/glossary.md" },
    place,
  ).details;
  assert.equal(nested.name, "glossary.md");
  assert.equal(nested.folder, "docs/review/frontend");
  assert.deepEqual(nested.paths, [
    {
      name: "path",
      label: "Path",
      path: "~/worktrees/956f/docs/review/frontend/glossary.md",
    },
  ]);

  const atRoot = sourceViewerPresentation(
    { path: "Users/taehoon/worktrees/956f/README.md" },
    place,
  ).details;
  assert.equal(atRoot.folder, "codger", "a file in the root names the root");

  const image = sourceViewerPresentation({
    path: "assets/logo.png",
    imageType: "PNG image",
  }).details;
  assert.equal(image.kind, "PNG image");
  assert.equal(image.folder, "assets");
  assert.equal(image.paths[0].path, "assets/logo.png", "no place reads the path as given");
});

test("a source without a path offers no details", () => {
  assert.equal(sourceViewerPresentation({ name: "loading" }).details, null);
});

test("a changed file has the same details in each view, with one current size", (t) => {
  const initial = displayLocale();
  t.after(() => applyDisplayLocale(initial));
  const path = "repo/ko-dark.webp";
  const change = { path, repository: { rootPath: "repo" }, kind: "vs HEAD", status: "A" };
  const visual = diffViewerPresentation(change, place, { path }).details;
  const preview = sourceViewerPresentation({ path, change }, place).details;
  assert.deepEqual(visual, preview);
  assert.equal(visual.downloadPath, path);
  assert.equal(visual.kind, "Added");
  assert.deepEqual(visual.facts, [
    { field: "format", label: "Format", value: "WebP image" },
    { field: "size", label: "Size", value: "" },
    { field: "modified", label: "Modified", value: "" },
    { field: "diff", label: "Diff", value: "vs HEAD" },
  ]);
  applyDisplayLocale("ko");
  assert.equal(visual.facts[0].label, "형식");
  assert.equal(visual.facts[0].value, "WebP 이미지");
  assert.equal(visual.facts[3].value, "HEAD 대비");
});

test("a text change reuses the file language and any facts Source already read", () => {
  const path = "repo/app.rs";
  const change = { path, kind: "vs origin/main", status: "M" };
  const file = { path, language: "Rust" };
  const diff = diffViewerPresentation(change, place, file).details;
  const source = sourceViewerPresentation({ ...file, change, size: 0, modifiedMs: null }, place).details;
  assert.equal(diff.facts[0].value, "Rust");
  assert.deepEqual(source.facts.map(({ value }) => value), ["Rust", "0 B", "Unknown", "vs origin/main"]);
  assert.equal(sourceViewerPresentation({ path: "report.pdf" }).details.kind, "PDF");
});

test("diff presentation derives one title and subtitle before content arrives", () => {
  const presentation = diffViewerPresentation({
    repository: { rootPath: "src" },
    path: "src/planner/mod.rs",
    kind: "commit abcdef1",
    status: "M",
  });

  assert.equal(presentation.title, "planner/mod.rs");
  assert.equal(presentation.subtitle, "Modified · Commit abcdef1");
  assert.equal(presentation.lineStats, null);
  assert.equal(presentation.details.downloadPath, "");
  assert.deepEqual(
    presentation.details.paths.map(({ name }) => name),
    ["repository", "path"],
  );
});

test("diff details name the file, its change, its folder, and both full paths", () => {
  const details = diffViewerPresentation(
    {
      repository: { rootPath: "Users/taehoon/worktrees/956f" },
      path: "Users/taehoon/worktrees/956f/docs/review/frontend/glossary.md",
      repoRelativePath: "docs/review/frontend/glossary.md",
      kind: "vs HEAD",
      status: "M",
    },
    place,
  ).details;

  assert.deepEqual(details, {
    name: "glossary.md",
    kind: "Modified",
    folder: "docs/review/frontend",
    paths: [
      { name: "repository", label: "Repository", path: "~/worktrees/956f" },
      {
        name: "path",
        label: "Path",
        path: "~/worktrees/956f/docs/review/frontend/glossary.md",
      },
    ],
    facts: [{ field: "diff", label: "Diff", value: "vs HEAD" }],
    downloadPath: "",
  });

  assert.equal(
    diffViewerPresentation({ path: "Cargo.toml", repoRelativePath: "Cargo.toml" }, place)
      .details.folder,
    "codger",
  );
});

test("diff presentation exposes authoritative line statistics when available", () => {
  const presentation = diffViewerPresentation({
    path: "src/planner/mod.rs",
    kind: "vs HEAD",
    status: "M",
    additions: 42,
    deletions: 17,
  });

  assert.deepEqual(presentation.lineStats, { additions: 42, deletions: 17 });
});

test("diff presentation omits unavailable line statistics", () => {
  const presentation = diffViewerPresentation({
    path: "assets/logo.png",
    kind: "vs HEAD",
    status: "M",
    additions: null,
    deletions: null,
  });

  assert.equal(presentation.lineStats, null);
});

test("diff presentation names the change and what it compares with", () => {
  const presentation = diffViewerPresentation({
    path: "new-file.rs",
    kind: "vs HEAD",
    status: "A",
  });

  assert.equal(presentation.title, "new-file.rs");
  assert.equal(presentation.subtitle, "Added · vs HEAD");
  assert.equal(presentation.details.kind, "Added");
  assert.deepEqual(presentation.details.facts, [
    { field: "diff", label: "Diff", value: "vs HEAD" },
  ]);
});

test("diff presentation uses the safe shared label for unknown status input", () => {
  const presentation = diffViewerPresentation({
    path: "future-state.rs",
    status: "provider-mystery",
  });

  assert.equal(presentation.subtitle, "Unknown");
});

test("an open diff keeps its file and updates the status, comparison and facts when the language changes", (t) => {
  const initial = displayLocale();
  t.after(() => applyDisplayLocale(initial));
  applyDisplayLocale("en");
  const open = diffViewerPresentation({ path: "src/untouched.rs", status: "M", kind: "vs feature/main" });
  assert.equal(open.subtitle, "Modified · vs feature/main");

  applyDisplayLocale("ko");
  assert.equal(open.subtitle, "수정됨 · feature/main 대비");
  assert.equal(open.details.facts[0].label, "Diff");
  assert.equal(open.details.facts[0].value, "feature/main 대비");
  assert.equal(open.details.paths[0].path, "src/untouched.rs");
});

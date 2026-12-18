import assert from "node:assert/strict";
import test from "node:test";

import {
  changeRepresentationChoices,
  changeRepresentationFor,
  changeRepresentations,
  fileRepresentationCapabilities,
} from "./dom.js";

test("file previews determine whether source can also be offered", () => {
  assert.deepEqual(fileRepresentationCapabilities("tickets/entry.PDF"), {
    source: false, previewKind: "document", documentKind: "pdf",
  });
  for (const path of ["take.wav", "theme.M4A", "voice.aac", "podcast.mp3", "master.flac"]) {
    assert.deepEqual(fileRepresentationCapabilities(`renders/${path}`), {
      source: false, previewKind: "document", documentKind: "audio",
    }, path);
  }
  for (const path of ["demo.mp4", "trailer.M4V", "screen.mov", "clip.webm"]) {
    assert.deepEqual(fileRepresentationCapabilities(`renders/${path}`), {
      source: false, previewKind: "document", documentKind: "video",
    }, path);
  }
  for (const path of ["loop.ogg", "film.mkv"]) {
    assert.deepEqual(fileRepresentationCapabilities(path), {
      source: true, previewKind: null,
    }, path);
  }
  assert.deepEqual(fileRepresentationCapabilities("photo.jpg"), {
    source: false, previewKind: "image",
  });
  assert.deepEqual(fileRepresentationCapabilities("map.SVG"), {
    source: true, previewKind: "image",
  });
  assert.deepEqual(fileRepresentationCapabilities("README.markdown"), {
    source: true, previewKind: "markdown",
  });
  assert.deepEqual(fileRepresentationCapabilities("guide.txt"), {
    source: true, previewKind: null,
  });
});

test("a picture other than SVG changes as pictures alone, and SVG both ways", () => {
  for (const path of ["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "f.avif"]) {
    assert.deepEqual(changeRepresentations(path), { diff: false, visual: true }, path);
  }
  assert.deepEqual(changeRepresentations("assets/logo.svg"), {
    diff: true,
    visual: true,
  });
  for (const path of ["README.md", "report.pdf", "src/main.rs", "Makefile", ""]) {
    assert.deepEqual(changeRepresentations(path), { diff: true, visual: false }, path);
  }
});

test("a file's change opens the way the last one showed when it can", () => {
  assert.equal(changeRepresentationFor("a.png", "diff"), "visual");
  assert.equal(changeRepresentationFor("a.rs", "visual"), "diff");
  assert.equal(changeRepresentationFor("logo.svg", "visual"), "visual");
  assert.equal(changeRepresentationFor("logo.svg", "diff"), "diff");
});

test("a viewer offers the choice only for a file that has both", () => {
  assert.deepEqual(changeRepresentationChoices("logo.svg", "visual"), {
    choices: [
      { value: "diff", label: "Diff", icon: "FileDiff" },
      { value: "visual", label: "Visual", icon: "Images" },
    ],
    selected: "visual",
  });
  assert.deepEqual(changeRepresentationChoices("a.png", "visual"), {
    choices: [],
    selected: "visual",
  });
  assert.deepEqual(changeRepresentationChoices("a.rs", "diff"), {
    choices: [],
    selected: "diff",
  });
});

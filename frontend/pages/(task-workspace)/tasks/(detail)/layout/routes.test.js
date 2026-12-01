import assert from "node:assert/strict";
import test from "node:test";
import { parseRoute, routeUrl } from "#app/navigation-routes.js";
import {
  repositoryFilePath,
  routeForChild,
  routeForView,
  routeFromRepository,
  routeFromReview,
} from "./routes.js";
import { DetailSubject } from "./subject.js";

globalThis.window = { location: { origin: "http://caffold.test" } };

test("the Task header opens its conversation or chooses a first Review from its worktree", () => {
  const subject = new DetailSubject();
  subject.selectTask("alpha");
  assert.deepEqual(routeForView(subject, "conversation"), { kind: "tasks", threadId: "alpha" });

  subject.observeTask({ threadId: "alpha", task: { threadId: "alpha", cwdPath: "src" } });
  assert.deepEqual(routeForView(subject, "working"), {
    kind: "tasks", threadId: "alpha", review: true, reviewScope: "working",
    reviewNavigator: "files", reviewViewer: "source", path: "", baseRef: "",
  });

  subject.observeTask({ threadId: "alpha", task: { threadId: "alpha", worktree: { rootPath: "work/alpha" } } });
  assert.deepEqual(routeForView(subject, "branch"), {
    kind: "tasks", threadId: "alpha", review: true, reviewScope: "branch",
    reviewNavigator: "changes", reviewViewer: "diff", path: "", baseRef: "",
  });
});

test("a Task reopens its cached Review file, line and search when the header changes scope", () => {
  const subject = new DetailSubject();
  subject.selectTask("alpha");
  const saved = {
    kind: "tasks", threadId: "alpha", review: true, reviewScope: "branch",
    reviewNavigator: "files", reviewViewer: "source", path: "../shared.rs",
    line: 17, baseRef: "origin/main", reviewFind: "definitions", reviewFindAt: "lib.rs:5:2",
  };
  const requested = routeForView(subject, "working", saved);
  assert.deepEqual(requested, { ...saved, reviewScope: "working" });
  assert.equal(saved.reviewScope, "branch");
  subject.selectTask("alpha", requested);
  assert.deepEqual(routeForChild(subject), requested);
  assert.equal(routeFromReview(subject, requested), requested);
});

test("a Section Review file and name search round trip through the Section address", () => {
  const subject = new DetailSubject();
  subject.selectSection({ id: "alpha", name: "repo", repository: true });
  const chosen = {
    kind: "tasks", threadId: "section:alpha", review: true, reviewScope: "branch",
    reviewNavigator: "files", reviewViewer: "source", path: "/shared/lib.rs",
    line: 11, baseRef: "origin/main", reviewFind: "references", reviewFindAt: "src/a.rs:7:3",
  };
  const address = routeFromReview(subject, chosen);
  assert.equal(address.sectionId, "alpha");
  assert.equal(address.sectionSurface, "review");
  assert.equal(address.threadId, "");
  const reloaded = parseRoute(routeUrl(address));
  subject.selectSection(subject.section, reloaded);
  assert.deepEqual(routeForChild(subject), chosen);
  assert.deepEqual(routeForView(subject, "working"), { ...address, reviewScope: "working" });
  const cached = { ...chosen, path: "cached.rs", line: 3 };
  const reopened = routeForView(subject, "branch", cached);
  subject.selectSection(subject.section, reopened);
  assert.deepEqual(routeForChild(subject), cached);
  assert.equal(routeUrl(routeForView(subject, "new", cached)), "/?section=alpha");
});

test("a Section outside Git opens Review on its folder's files while the folder is there", () => {
  const subject = new DetailSubject();
  subject.selectSection({ id: "alpha", name: "notes" });
  assert.equal(subject.reviewAvailable, true);
  assert.equal(
    routeUrl(routeForView(subject, "review")),
    "/?section=alpha&surface=review&nav=files&view=source",
  );
  // A Review it left keeps its place.
  const saved = {
    kind: "tasks", threadId: "section:alpha", review: true,
    reviewNavigator: "files", reviewViewer: "preview", path: "README.md",
  };
  assert.equal(
    routeUrl(routeForView(subject, "review", saved)),
    "/?section=alpha&surface=review&nav=files&view=preview&file=README.md",
  );

  subject.selectSection({ id: "alpha", name: "notes", directory: { status: "missing" } });
  assert.equal(subject.reviewAvailable, false);
});

test("a Task PR file uses its own checkout once in each direction", () => {
  const subject = new DetailSubject();
  subject.selectTask("alpha");
  subject.observeTask({ threadId: "alpha", task: { threadId: "alpha", worktree: { rootPath: "work/alpha" } } });
  const file = routeFromRepository(subject, "github", {
    kind: "pulls", number: 8, files: true, path: "work/alpha/src/main.rs",
  });
  assert.deepEqual(file, { kind: "pulls", threadId: "alpha", number: 8, files: true, path: "src/main.rs" });
  const reloaded = parseRoute(routeUrl(file));
  subject.selectTask("alpha", reloaded);
  assert.deepEqual(routeForChild(subject), reloaded);
  assert.equal(repositoryFilePath(subject.repositoryRoot, reloaded.path), "work/alpha/src/main.rs");

  assert.deepEqual(routeFromRepository(subject, "github", { kind: "issues" }), { kind: "issues", threadId: "alpha" });
});

test("a Section commit file keeps a same-named subdirectory and rejects parent segments", () => {
  const subject = new DetailSubject();
  subject.selectSection({ id: "alpha", name: "src", repository: true });
  const commitFile = { kind: "log", sha: "abc", page: 3, path: "src/src/lib.rs" };
  const file = routeFromRepository(subject, "git", commitFile);
  assert.equal(file.path, "src/lib.rs");
  subject.selectSection(subject.section, parseRoute(routeUrl(file)));
  const child = routeForChild(subject);
  assert.deepEqual(child, {
    kind: "log", threadId: "section:alpha", page: 3, sha: "abc", path: "src/lib.rs",
    baseRef: "", headRef: "", number: null, files: false,
  });
  assert.equal(repositoryFilePath(subject.repositoryRoot, child.path), "src/src/lib.rs");

  const alreadyRelative = routeFromRepository(subject, "git", { ...commitFile, path: "src-copy/lib.rs" });
  assert.equal(alreadyRelative.path, "src-copy/lib.rs");
  const parent = routeFromRepository(subject, "git", { ...commitFile, path: "src/../lib.rs" });
  assert.equal(parent.path, "");
  const root = routeFromRepository(subject, "git", { ...commitFile, path: "src" });
  assert.equal(root.path, "");
  assert.equal(repositoryFilePath(subject.repositoryRoot, root.path), "src");
});

test("changing Section Compare refs clears the file and retains only the requested Review choices", () => {
  const subject = new DetailSubject();
  subject.selectSection({ id: "alpha", name: "repo", repository: true }, {
    sectionSurface: "git", sectionTool: "compare", path: "old.rs",
    baseRef: "old", headRef: "topic", reviewScope: "branch", reviewNavigator: "files", reviewViewer: "source",
  });
  const compare = routeFromRepository(subject, "git", { kind: "compare", baseRef: "new", headRef: "topic" }, true);
  assert.deepEqual(compare, { ...subject.route, path: "", baseRef: "new" });
  const menu = routeFromRepository(subject, "git", { kind: "log" });
  assert.equal(routeUrl(menu), "/?section=alpha&surface=git&tool=log");
  assert.equal(menu.reviewScope, "working");
});

test("a released selection has no destination for a late header or child request", () => {
  const subject = new DetailSubject();
  subject.selectTask("alpha");
  subject.release();
  assert.equal(routeForChild(subject), null);
  assert.equal(routeForView(subject, "working"), null);
  assert.equal(routeFromReview(subject, { kind: "tasks", threadId: "alpha", review: true }), null);
  assert.equal(routeFromRepository(subject, "github", { kind: "pulls" }), null);
});

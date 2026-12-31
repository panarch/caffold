import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { parseEnv } from "node:util";

const root = resolve(import.meta.dirname, "../..");
const draft = "docs/releases/next.md";
const index = "docs/README.md";
const draftIndex = "- [Next release](releases/next.md)\n- [Earlier](releases/v0.34.0.md)\n";
const heading = "# Caffold v0.36.0";
const article = "## Board\n\nOrganize work.\n\n![Board](assets/board.webp)";
const image = "docs/releases/assets/board.webp";
const footer = "[Full changelog](https://github.com/caffold/caffold/compare/v0.35.0...v0.36.0)";
const rendered = article.replace(
  "assets/board.webp",
  `https://raw.githubusercontent.com/caffold/caffold/v0.36.0/${image}`,
) + `\n\n${footer}\n`;

const unused = step("release.yml", "Require an unused release version");
const finalize = step("release.yml", "Finalize the reviewed release notes");
const commit = step("release.yml", "Commit the release version locally");
const publish = step("release.yml", "Publish or verify the immutable GitHub Release");

const bump = "node scripts/bump-release-version.mjs minor";
const preview = "node scripts/prepare-release-notes.mjs preview";

test("preview, commit and publish the same reviewed Markdown for a stable release", (t) => {
  const { run, git, read, env } = fixture(t);
  assert.equal(run(preview), `${heading}\n\n${rendered}`);
  assert.equal(git("status", "--porcelain"), "");
  run(bump);
  run(unused);
  run(finalize);
  run(commit);
  env.RELEASE_SHA = git("rev-parse", "HEAD");
  assert.equal(git("log", "-1", "--format=%s"), "Release v0.36.0");
  assert.equal(git("diff", "--no-renames", "--name-only", "HEAD^", "HEAD").split("\n").length, 6);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(read(index), draftIndex.replace("[Next release](releases/next.md)", "[v0.36.0](releases/v0.36.0.md)"));
  assert.equal(read("docs/releases/v0.36.0.md"), `${heading}\n\n${article}\n\n${footer}\n`);
  run(publish);
  const args = read("../create");
  assert.match(args, /--title\nCaffold v0\.36\.0\n--notes-file\n/);
  assert.doesNotMatch(args, /--generate-notes|--notes-start-tag|--prerelease/);
  assert.ok(args.includes(`--target\n${env.RELEASE_SHA}\n`));
  assert.equal(read("../body"), rendered);
});

test("dry-run needs no draft, stable releases do", (t) => {
  const { run, git, write, snapshot } = fixture(t, null);
  assert.equal(run(preview), "");
  run(finalize, /next.md must be a regular file/);
  write(draft, "# Caffold next\n\nWork in progress.");
  snapshot();
  assert.match(run(preview), /no target version/);
  run(finalize, /Expected first line/);
  assert.equal(git("status", "--porcelain"), "");
});

test("literal image examples remain untouched", (t) => {
  const examples = "`![inline](example.png)`\n\n```md\n![fenced](example.png)\n```";
  const { run } = fixture(t, `${heading}\n\nRead this.\n\n${examples}`);
  assert.ok(run(preview).includes(examples));
});

for (const [name, source, error] of [
  ["wrong target", "# Caffold v0.35.1\n\nPatch", /Expected first line/],
  ["empty body", `${heading}\n\n  `, /non-empty body/],
  ["only a section heading", `${heading}\n\n  ## Changes\n`, /non-empty body/],
  ["only a review comment", `${heading}\n\n<!--\nReview before shipping.\n-->`, /non-empty body/],
  ["duplicate changelog", `${heading}\n\nText\n\n${footer}`, /adds the Full changelog/],
  ["missing image", `${heading}\n\nText\n\n![Board](assets/no.webp)`, /no.webp must be a regular file/],
  ["image escape", `${heading}\n\nText\n\n![Board](assets/../board.webp)`, /on its own line/],
  ["relative link", `${heading}\n\nText [guide](guide.md)`, /absolute HTTPS/],
]) {
  test(`reject ${name} before consuming the draft`, (t) => {
    const { run, git, read } = fixture(t, source);
    run(finalize, error);
    assert.equal(read(draft), source);
    assert.equal(git("status", "--porcelain"), "");
  });
}

test("a duplicate index entry or a pre-existing destination stops finalization", (t) => {
  const { run, write, snapshot, read } = fixture(t);
  write(index, draftIndex.repeat(2));
  snapshot();
  run(finalize, /exactly one/);
  write(index, draftIndex);
  write("docs/releases/v0.36.0.md", "preserve");
  snapshot();
  run(finalize, /already exist/);
  assert.equal(read("docs/releases/v0.36.0.md"), "preserve");
});

test("checked paths include unstaged, untracked and already staged changes", (t) => {
  const { run, git, path, write } = fixture(t);
  run(bump);
  run(finalize);
  write("other", "file");
  run(commit, /Unexpected release changes/);
  git("restore", "--staged", ".");
  git("add", "other");
  run(commit, /Unexpected release changes/);
  git("restore", "--staged", ".");
  rmSync(path("other"));
  write(image, "unstaged edit");
  run(commit, /Unexpected release changes/);
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
});

test("an RC keeps the draft and uses the previous candidate, including the install command", (t) => {
  const { git, run, read, env } = fixture(t);
  git("tag", "v0.36.0-rc.1");
  env.RELEASE_ACTION = "rc-minor";
  env.RELEASE_VERSION = "0.36.0-rc.2";
  run(`${bump} --rc`);
  run(commit);
  env.RELEASE_SHA = git("rev-parse", "HEAD");
  git("tag", "v0.36.0-rc.2");
  assert.equal(git("diff", "--name-only", "HEAD^", "HEAD"), "Cargo.lock\ncaffold/Cargo.toml\nfrontend/package.json");
  assert.equal(read(draft), `${heading}\n\n${article}\n`);
  run(publish);
  const args = read("../create");
  assert.match(args, /--prerelease\n--generate-notes\n--notes-start-tag\nv0\.36\.0-rc\.1/);
  assert.match(args, /--notes\nInstall this release candidate on Linux/);
  assert.match(args, /--verify-tag/);
  assert.doesNotMatch(args, /--notes-file/);
});

test("a failed query, draft, or unfinished previous release cannot authorize publication", (t) => {
  const { run, env, releases, read } = fixture(t);
  env.LATEST = "v0.34.0";
  run(finalize, /latest stable release/);
  env.FAIL_API = "yes";
  run(unused, /API unavailable/);
  run(publish, /API unavailable/);
  delete env.FAIL_API;
  releases({ tag_name: "v0.36.0", draft: true });
  run(unused, /already exists/);
  run(publish, /draft/);
  assert.throws(() => read("../create"), { code: "ENOENT" });
});

test("only pre-adoption versions may resume with generated notes", (t) => {
  const { run, env, read } = fixture(t);
  env.RELEASE_ACTION = "resume";
  env.RELEASE_VERSION = "0.35.1";
  run(publish, /v0.35.1.md must be a regular file/);
  env.RELEASE_VERSION = "0.35.0";
  env.LATEST = "v0.34.3";
  run(publish);
  assert.match(read("../create"), /--generate-notes\n--notes-start-tag\nv0\.34\.3/);
});

test("an unpublished tag must point to the selected commit", (t) => {
  const { run, env, git, read } = fixture(t);
  run(bump);
  run(finalize);
  run(commit);
  env.RELEASE_SHA = git("rev-parse", "HEAD");
  env.RELEASE_ACTION = "resume";
  git("tag", "v0.36.0", "HEAD^");
  run(publish, /points to/);
  assert.throws(() => read("../create"), { code: "ENOENT" });
});

test("resume builds the original version commit after main advances, with or without the tag", (t) => {
  const { run, env, git, read, write, snapshot } = fixture(t);
  const script = "distribution/site/release.mjs";
  const dispatchScript = read(script);
  write(script, 'throw new Error("ran the old website preparation");\n');
  write(".gitignore", "/target\n");
  snapshot();
  run(bump);
  run(finalize);
  run(commit);
  const release = git("rev-parse", "HEAD");
  git("branch", "-M", "main");
  const action = ".github/actions/prepare-website/action.yml";
  const dispatchAction = readFileSync(join(root, action), "utf8");
  write(action, dispatchAction);
  write(script, dispatchScript);
  snapshot();
  env.RELEASE_ACTION = "resume";
  env.REQUESTED_SHA = git("rev-parse", "HEAD");
  env.GITHUB_SHA = env.REQUESTED_SHA;
  const prepare = step("release.yml", "Prepare the local release branch");

  run(prepare);
  assert.equal(git("rev-parse", "HEAD"), release);
  const saved = read("target/prepare-website/action.yml");
  assert.equal(saved, dispatchAction);

  // Run the saved action's shell after checkout, with only the dispatch script able to prepare.
  const pin = saved.split("      run: |\n")[1].split("\n\n")[0];
  const lock = Buffer.from(JSON.stringify({ readyFor: "v0.36.0" })).toString("base64");
  write("../gh", `#!/bin/bash
case "$*" in
  "api repos/caffold/caffold-website/commits/main") echo '{"sha":"abc"}' ;;
  "api repos/caffold/caffold-website/contents/caffold.lock.json?ref=abc") echo '{"content":"${lock}"}' ;;
  "api repos/caffold/caffold-website/actions/workflows/website.yml/runs?branch=main&head_sha=abc&per_page=1")
    echo '{"workflow_runs":[{"id":10,"head_sha":"abc","head_repository":{"full_name":"caffold/caffold-website"},"event":"workflow_dispatch","status":"completed","conclusion":"success"}]}' ;;
  "api repos/caffold/caffold-website/actions/runs/10/artifacts?name=website-dist")
    echo '{"total_count":1,"artifacts":[{"id":20,"digest":"sha256:abc","expires_at":"2099-01-01"}]}' ;;
  *) exit 1 ;;
esac
`, 0o755);
  env.PATH = `${env.RUNNER_TEMP}:${env.PATH}`;
  env.GITHUB_OUTPUT = join(env.RUNNER_TEMP, "website");
  run(pin);
  assert.equal(read("../website"), "run=10\nartifact=20\n");
  run(`unset GITHUB_SHA\n${pin}`, /GITHUB_SHA/);
  assert.equal(git("status", "--porcelain"), "");
  git("checkout", "-B", "main", env.REQUESTED_SHA);
  git("tag", "v0.36.0", release);
  run(prepare);
  assert.equal(git("rev-parse", "HEAD"), release);
  git("checkout", "-B", "main", env.REQUESTED_SHA);
  git("tag", "-f", "v0.36.0", env.REQUESTED_SHA);
  run(prepare, /tag does not match/);
});

test("Website Release assembles the published tag's installer even after a newer version reaches main", (t) => {
  const { run, env, git, read, write, snapshot } = fixture(t);
  env.GITHUB_REF = "refs/heads/main";
  env.GITHUB_OUTPUT = join(env.RUNNER_TEMP, "source");
  const installer = "distribution/linux/install.sh";
  write(installer, "echo stable\n");
  write("distribution/site/_headers", "/*\n  Cache-Control: no-cache\n");
  snapshot();
  const stable = git("rev-parse", "HEAD");
  git("tag", "-a", env.LATEST, "-m", "Published");

  run(bump);
  write(installer, "echo next\n");
  snapshot();
  run(step("website-release.yml", "Resolve the latest stable release tag"));
  const source = parseEnv(read("../source"));
  assert.equal(source.version, "0.35.0");
  assert.equal(source.release_sha, stable);

  env.RELEASE_SHA = source.release_sha;
  write("distribution/site/public/index.html", "updated manual");
  run("node distribution/site/release.mjs assemble");
  assert.equal(read("distribution/site/public/install.sh"), "echo stable\n");
  assert.equal(read(installer), "echo next\n");
});

test("Website Release requires main and a resolvable stable release tag", (t) => {
  const { run, env, read } = fixture(t);
  const select = step("website-release.yml", "Resolve the latest stable release tag");
  env.GITHUB_OUTPUT = join(env.RUNNER_TEMP, "source");
  env.GITHUB_REF = "refs/heads/preview";
  run(select, /dispatched from main/);

  env.GITHUB_REF = "refs/heads/main";
  run(select, /Missing tag/);
  for (const tag of ["", "0.35.0", "v0.36.0-rc.1"]) {
    env.LATEST = tag;
    run(select, /Expected a stable release tag/);
  }
  assert.throws(() => read("../source"), { code: "ENOENT" });
});

test("site publication stops before checkout if the selected job outputs are missing", (t) => {
  const { run, env } = fixture(t);
  const requireInputs = step("website-release.yml", "Require the selected publication inputs");
  run(requireInputs, /Missing website artifact ID/);
  env.WEBSITE_ARTIFACT = "20";
  run(requireInputs);
  env.RELEASE_SHA = "";
  run(requireInputs, /Missing release commit/);
});

test("a published legacy release needs its tag and assets but no Markdown", (t) => {
  const { run, env, git, releases, read, publishedAssets } = fixture(t, null);
  env.RELEASE_ACTION = "resume";
  env.RELEASE_VERSION = "0.35.0";
  releases({ tag_name: "v0.35.0", draft: false, prerelease: false, body: "Generated notes" });
  run(publish, /without a matching tag/);
  git("tag", "v0.35.0");
  publishedAssets();
  run(publish);
  assert.equal(read("target/caffold-server/mac.zip"), "published\n");
  assert.throws(() => read("../create"), { code: "ENOENT" });
});

test("resume can retry an interrupted upload with the existing tag and the same notes", (t) => {
  const { run, env, git, releases, read } = fixture(t);
  run(bump);
  run(finalize);
  run(commit);
  env.RELEASE_SHA = git("rev-parse", "HEAD");
  env.LOST_RESPONSE = "yes";
  run(publish, /Disconnected/);
  git("tag", "v0.36.0");
  delete env.LOST_RESPONSE;
  env.RELEASE_ACTION = "resume";
  releases({ tag_name: "v0.36.0", draft: true });
  run(publish, /draft/);
  assert.equal(read("../create").match(/^create$/gm).length, 1);
  // The operator has cleared the incomplete draft after inspecting the upload.
  releases();
  run(publish);
  assert.ok(read("../create").endsWith("--verify-tag\n"));
  assert.equal(read("../body"), rendered);
  assert.equal(git("rev-parse", "HEAD"), env.RELEASE_SHA);
});

test("after publication, edited text never blocks asset recovery or causes a second release", (t) => {
  const { run, env, git, releases, read, write, snapshot, publishedAssets } = fixture(t);
  run(bump);
  run(finalize);
  run(commit);
  env.RELEASE_SHA = git("rev-parse", "HEAD");
  env.RELEASE_ACTION = "resume";
  env.LOST_RESPONSE = "yes";
  run(publish, /Disconnected/);
  git("tag", "v0.36.0");
  delete env.LOST_RESPONSE;
  write(draft, "# Caffold v0.37.0\n\nAnother release.");
  write("docs/releases/v0.36.0.md", "Later edit on main");
  snapshot();
  releases({ tag_name: "v0.36.0", draft: false, prerelease: false, name: "Edited title", body: "Edited notes" });
  publishedAssets();
  // A newer main is not the published release. Only the pinned SHA may resume.
  run(publish, /points to/);
  env.RELEASE_SHA = git("rev-parse", "v0.36.0");
  run(publish);
  assert.equal(read("target/caffold-server/mac.zip"), "published\n");
  assert.equal(read("../create").match(/^create$/gm).length, 1);
  assert.match(read(draft), /0\.37\.0/);
  write("../assets/Caffold-0.36.0-linux-aarch64.tar.gz", "damaged");
  run(publish, /FAILED/);
});

// The preparation runner alone has the unpublished commit. Every other runner
// starts at the dispatch SHA with a file-only origin and the run's bundle.
const bundle = step("release.yml", "Bundle the unpublished release commit");
const selection = readFileSync(join(root, ".github/actions/select-release-source/action.yml"), "utf8");
const selectSource = selection.split("      run: |\n")[1].replace(/^        /gm, "");
const pushStable = step("release.yml", "Push the verified release commit");
const pushCandidate = step("release.yml", "Push the verified release candidate tag");

function prepareBundle(t, candidate = false) {
  const f = fixture(t);
  const { git, env, run } = f;
  git("branch", "-M", "main");
  git("clone", "--bare", "--no-local", ".", "../origin.git");
  git("remote", "set-url", "origin", "../origin.git");
  env.GITHUB_REF = "refs/heads/main";
  env.GITHUB_SHA = env.REQUESTED_SHA = git("rev-parse", "HEAD");

  if (candidate) {
    env.RELEASE_ACTION = "rc-minor";
    env.RELEASE_VERSION += "-rc.1";
    run(`${bump} --rc`);
  } else {
    run(bump);
    run(finalize);
  }
  run(commit);
  env.RELEASE_SHA = git("rev-parse", "HEAD");
  run(bundle);

  function runner(name) {
    git("clone", "--no-local", "../origin.git", `../${name}`);
    const cwd = f.path(`../${name}`);
    const localGit = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
    assert.equal(localGit("rev-parse", "HEAD"), env.GITHUB_SHA);
    assert.equal(localGit("rev-list", "--all"), env.GITHUB_SHA);
    return {
      git: localGit,
      run: (script, failure) => run(`cd "../${name}"\n${script}`, failure),
    };
  }
  return { ...f, runner };
}

test("all four runners select one unpublished commit, then publication pushes it unchanged", (t) => {
  const { env, runner, git } = prepareBundle(t);
  assert.ok(selection.includes("name: release-source-${{ inputs.release_sha }}"));
  assert.ok(selection.includes("digest-mismatch: error"));
  for (const name of ["mac-checks", "mac-package", "linux-x86_64", "linux-aarch64"]) {
    const worker = runner(name);
    worker.run(selectSource);
    assert.equal(worker.git("rev-parse", "HEAD"), env.RELEASE_SHA);
    assert.equal(worker.git("branch", "--show-current"), "main");
    assert.equal(worker.git("status", "--porcelain"), "");
  }
  assert.equal(git("ls-remote", "origin", "refs/heads/main"), `${env.GITHUB_SHA}\trefs/heads/main`);
  const publish = runner("publish");
  publish.run(selectSource);
  publish.run(pushStable);
  assert.equal(git("ls-remote", "origin", "refs/heads/main"), `${env.RELEASE_SHA}\trefs/heads/main`);
  assert.equal(git("ls-remote", "--tags", "origin"), "");
});

test("all three archive checksums must pass before the version push", (t) => {
  const { env, run, write } = fixture(t);
  const verify = step("release.yml", "Verify the three release archives");
  const archives = [
    "target/caffold-server/mac.zip",
    ...["x86_64", "aarch64"].map((arch) => `target/caffold-linux/Caffold-${env.RELEASE_VERSION}-linux-${arch}.tar.gz`),
  ];
  for (const file of archives) {
    write(file, "verified");
    run(`cd "${dirname(file)}" && shasum -a 256 "${basename(file)}" > "${basename(file)}.sha256"`);
  }
  run(verify);
  for (const file of archives) {
    write(file, "changed");
    run(verify, /FAILED/);
    write(file, "verified");
  }
});

test("candidate publication pushes only the verified tag", (t) => {
  const { env, runner, git } = prepareBundle(t, true);
  const publish = runner("publish");
  publish.run(selectSource);
  publish.run(pushCandidate);
  assert.equal(git("ls-remote", "origin", "refs/heads/main"), `${env.GITHUB_SHA}\trefs/heads/main`);
  assert.equal(git("ls-remote", "--tags", "origin"), `${env.RELEASE_SHA}\trefs/tags/v${env.RELEASE_VERSION}`);
});

test("a missing SHA, substituted bundle or extra commit cannot select a release", (t) => {
  const { env, runner, snapshot, run, write } = prepareBundle(t);
  const worker = runner("verify");
  const expected = env.RELEASE_SHA;
  env.RELEASE_SHA = "";
  worker.run(selectSource, /Expected the main dispatch/);
  env.RELEASE_SHA = env.GITHUB_SHA;
  worker.run(selectSource, /does not contain/);
  write("extra", "unexpected");
  snapshot();
  run(bundle);
  worker.run(selectSource, /directly on the dispatch/);
  env.RELEASE_SHA = expected;
  write("../release.bundle", "damaged");
  worker.run(selectSource, /bundle/i);
  assert.equal(worker.git("rev-parse", "HEAD"), env.GITHUB_SHA);
});

test("a dirty checkout or advancing main blocks the release push", (t) => {
  const { env, runner, write, git } = prepareBundle(t);
  const dirty = runner("dirty");
  dirty.run(selectSource);
  write("../dirty/unexpected", "changes");
  dirty.run(pushStable, /changed during verification/);

  const publish = runner("publish");
  publish.run(selectSource);
  const other = runner("other");
  other.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "Another change");
  other.git("push", "origin", "main");
  publish.run(pushStable, /main changed after verification/);
  assert.equal(git("ls-remote", "origin", "refs/heads/main"), `${other.git("rev-parse", "HEAD")}\trefs/heads/main`);
  assert.notEqual(other.git("rev-parse", "HEAD"), env.RELEASE_SHA);
});

test("dry-run and resume select existing commits without a bundle", (t) => {
  const { env, git, run, snapshot, write } = fixture(t);
  git("branch", "-M", "main");
  env.GITHUB_REF = "refs/heads/main";
  env.RELEASE_ACTION = "dry-run";
  env.GITHUB_SHA = env.RELEASE_SHA;
  run(selectSource);
  const release = env.RELEASE_SHA;
  write("later", "new main");
  snapshot();
  env.GITHUB_SHA = env.RELEASE_SHA;
  env.RELEASE_SHA = release;
  run(selectSource, /requires the current main commit/);
  env.RELEASE_ACTION = "resume";
  run(selectSource);
  assert.equal(git("rev-parse", "HEAD"), release);
});

function step(workflow, name) {
  const source = readFileSync(join(root, ".github/workflows", workflow), "utf8");
  const block = source.split(`      - name: ${name}\n`)[1]?.split("\n      - name: ")[0];
  assert.ok(block?.includes("run: |\n"), name);
  return block.split("run: |\n")[1].replace(/^          /gm, "");
}

// Exercise the workflow's own bash with only a local origin and a fake GitHub.
const mockGitHub = `
gh() {
  case "$1 $2" in
    "auth setup-git") return 0 ;;
    "api --paginate")
      if [[ "$FAIL_API" == yes ]]; then echo "API unavailable" >&2; return 1; fi
      if [[ "$4" == --jq ]]; then
        jq -r "$5" "$RUNNER_TEMP/releases.json"
      else
        cat "$RUNNER_TEMP/releases.json"
      fi ;;
    "api repos/caffold/caffold/releases/latest") echo "$LATEST" ;;
    "api repos/caffold/caffold/commits/refs/tags/"*)
      git rev-parse --verify --quiet "refs/tags/\${2##*/}^{commit}" || { echo "Missing tag" >&2; return 1; } ;;
    "release create")
      printf '%s\\n' "$@" >>"$RUNNER_TEMP/create"
      while (( $# )); do
        if [[ "$1" == --notes-file ]]; then cp "$2" "$RUNNER_TEMP/body"; fi
        shift
      done
      if [[ "$LOST_RESPONSE" == yes ]]; then echo "Disconnected" >&2; return 1; fi ;;
    "release download")
      echo download >>"$RUNNER_TEMP/download"
      cp "$RUNNER_TEMP/assets/"* "\${!#}/" ;;
    *) echo "Unexpected gh $*" >&2; return 1 ;;
  esac
}
`;

function fixture(t, source = `${heading}\n\n${article}\n`) {
  const temp = mkdtempSync(join(tmpdir(), "caffold notes "));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const cwd = join(temp, "checkout");
  const path = (file) => join(cwd, file);
  const read = (file) => readFileSync(path(file), "utf8");

  function write(file, data, mode = 0o644) {
    mkdirSync(dirname(path(file)), { recursive: true });
    writeFileSync(path(file), data, { mode });
  }

  const env = {
    PATH: process.env.PATH,
    TMPDIR: tmpdir(),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GITHUB_WORKSPACE: cwd,
    GITHUB_REPOSITORY: "caffold/caffold",
    RUNNER_TEMP: temp,
    PREVIOUS_VERSION: "0.35.0",
    LATEST: "v0.35.0",
    RELEASE_VERSION: "0.36.0",
    RELEASE_ACTION: "release-minor",
    RELEASE_ARCHIVE: "mac.zip",
    RELEASE_CHECKSUM: "mac.zip.sha256",
  };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();

  function snapshot() {
    git("add", ".");
    git("commit", "-qm", "Fixture");
    env.RELEASE_SHA = git("rev-parse", "HEAD");
  }

  function run(command, failure) {
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", mockGitHub + command], {
      cwd, env, encoding: "utf8",
    });
    if (failure) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr + result.stdout, failure);
    } else {
      assert.equal(result.status, 0, result.stderr + result.stdout);
    }
    return result.stdout;
  }

  function releases(...entries) {
    write("../releases.json", JSON.stringify(entries));
  }

  function publishedAssets() {
    run(`mkdir "$RUNNER_TEMP/assets"
      cd "$RUNNER_TEMP/assets"
      for file in mac.zip Caffold-"$RELEASE_VERSION"-linux-{x86_64,aarch64}.tar.gz; do
        echo published > "$file"
        shasum -a 256 "$file" > "$file.sha256"
      done`);
  }

  releases();
  write("frontend/package.json", '{"name":"caffold","version":"0.35.0"}\n');
  write("caffold/Cargo.toml", '[package]\nname = "caffold"\nversion = "0.35.0"\n');
  write("Cargo.lock", '[[package]]\nname = "caffold"\nversion = "0.35.0"\n');
  write(index, draftIndex);
  if (source !== null) write(draft, source);
  write(image, "fixture");
  write("docs/tests/index.test.mjs", `
    import { execFileSync } from "node:child_process";
    import { readFileSync } from "node:fs";
    const files = execFileSync("git", ["ls-files", "docs/releases"], { encoding: "utf8" });
    if (files.includes("next.md") || !files.includes("v" + process.env.RELEASE_VERSION + ".md")
        || readFileSync("docs/README.md", "utf8").includes("next.md")) throw Error("stale index");
  `);
  write("desktop/macos/package-app", '#!/bin/bash\n[[ "$1" == verify-archive && "$4" == "$RELEASE_VERSION" ]]\n', 0o755);
  mkdirSync(path("target/caffold-server"), { recursive: true });
  mkdirSync(path("distribution/site"), { recursive: true });
  copyFileSync(join(root, "distribution/site/release.mjs"), path("distribution/site/release.mjs"));
  mkdirSync(path("scripts"));
  for (const name of ["bump-release-version.mjs", "prepare-release-notes.mjs"]) {
    copyFileSync(join(root, "scripts", name), path(`scripts/${name}`));
  }
  git("init", "--quiet");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("remote", "add", "origin", ".");
  snapshot();
  return { env, git, path, read, write, run, releases, publishedAssets, snapshot };
}

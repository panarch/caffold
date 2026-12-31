import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const packageApp = resolve(repoRoot, "desktop/macos/package-app");
const release = resolve(repoRoot, "desktop/macos/release");
const renderCask = resolve(repoRoot, "desktop/macos/render-cask");
const releaseWorkflow = resolve(repoRoot, ".github/workflows/release.yml");
const sharedWorkflows = {
  frontend: "frontend-tests.yml",
  documentation: "documentation-contracts.yml",
  repository_tooling: "repository-tooling-tests.yml",
  macos_packaging: "macos-packaging-contracts.yml",
  linux_packaging: "linux-packaging-contracts.yml",
  browser: "browser-tests.yml",
  rust: "rust-checks.yml",
};
const bundlePlist = resolve(repoRoot, "desktop/macos/Info.plist");
const menuBarWrapper = resolve(repoRoot, "desktop/macos/CaffoldServer.swift");
const rootReadme = resolve(repoRoot, "README.md");
const macosReadme = resolve(repoRoot, "desktop/macos/README.md");
const macosArm64Only =
  process.platform === "darwin" && process.arch === "arm64"
    ? false
    : "requires a macOS arm64 host";

function run(command, args = []) {
  return execFileSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

function parseMetadata(output) {
  return Object.fromEntries(
    output
      .trim()
      .split("\n")
      .map((line) => line.split("=", 2)),
  );
}

function workflowJob(workflow, name) {
  const match = workflow.match(
    new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z_]+:|(?![\\s\\S]))`, "m"),
  );
  assert.ok(match, `${name} must exist`);
  return match[0];
}

function workflowStep(workflow, name) {
  const match = workflow.match(
    new RegExp(`^      - name: ${name}\\n([\\s\\S]*?)(?=^      - name: |(?![\\s\\S]))`, "m"),
  );
  assert.ok(match, `${name} must exist`);
  return match[0];
}

test(
  "macOS package metadata has one versioned arm64 archive identity",
  { skip: macosArm64Only },
  () => {
    const metadata = parseMetadata(run(packageApp, ["metadata"]));
    const cargoVersion = readFileSync(resolve(repoRoot, "caffold/Cargo.toml"), "utf8").match(
      /^version = "([^"]+)"$/m,
    )?.[1];
    const webVersion = JSON.parse(readFileSync(resolve(repoRoot, "frontend/package.json"), "utf8")).version;

    assert.equal(metadata.version, cargoVersion);
    assert.equal(metadata.version, webVersion);
    assert.equal(metadata.arch, "arm64");
    assert.equal(metadata.archive, `Caffold-Server-${metadata.version}-macos-arm64.zip`);
    assert.equal(metadata.checksum, `${metadata.archive}.sha256`);
  },
);

test("macOS bundle identity separates a monotonic build number from a readable commit", () => {
  const source = readFileSync(packageApp, "utf8");

  assert.match(source, /^BUILD_NUMBER="\$\(date '\+%s'\)"$/m);
  assert.doesNotMatch(source, /rev-list --count/);
  assert.doesNotMatch(source, /--expected-build-number/);
  assert.match(source, /'\+%Y-%m-%d %H:%M:%S %Z'/);
  assert.match(source, /Set :CaffoldBuildCommit \$\{BUILD_COMMIT\}/);
  assert.match(source, /CFBundleVersion '\^\[0-9\]\{10\}\$'/);

  assert.match(readFileSync(bundlePlist, "utf8"), /<key>CaffoldBuildCommit<\/key>/);

  const wrapper = readFileSync(menuBarWrapper, "utf8");
  assert.match(wrapper, /forInfoDictionaryKey: "CaffoldBuildCommit"/);
  assert.match(wrapper, /\.version: buildCommit \?\? ""/);
});

test("macOS release preparation is syntax-valid and dry-run only", () => {
  run("bash", ["-n", packageApp]);
  run("bash", ["-n", release]);

  const help = run(release, ["--help"]);
  assert.match(help, /--dry-run/);
  assert.match(help, /does not\s+create a tag or GitHub Release/i);

  const withoutMode = spawnSync(release, [], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(withoutMode.status, 2);
  assert.match(withoutMode.stderr, /usage: desktop\/macos\/release --dry-run/);

  const source = readFileSync(release, "utf8");
  for (const publishingCommand of ["git push", "git tag", "gh release", "brew install"]) {
    assert.doesNotMatch(source, new RegExp(publishingCommand, "i"));
  }
});

test("Homebrew cask installs the app and bundled CLI without a user quarantine flag", () => {
  const sha256 = "a".repeat(64);
  const cask = run(renderCask, ["--version", "1.2.3", "--sha256", sha256]);

  assert.match(cask, /^cask "caffold" do$/m);
  assert.match(cask, /^  version "1\.2\.3"$/m);
  assert.match(cask, new RegExp(`^  sha256 "${sha256}"$`, "m"));
  assert.ok(cask.includes('url "https://github.com/caffold/caffold/releases/download/v#{version}/Caffold-Server-#{version}-macos-arm64.zip"'));
  assert.ok(cask.includes('homepage "https://github.com/caffold/caffold"'));
  assert.match(cask, /^  depends_on arch: :arm64$/m);
  assert.match(cask, /^  depends_on macos: :sonoma$/m);
  assert.match(cask, /^  app "Caffold Server\.app"$/m);
  assert.match(cask, /binary "#\{appdir\}\/Caffold Server\.app\/Contents\/Resources\/caffold"/);
  assert.match(cask, /^  postflight_steps do$/m);
  assert.match(
    cask,
    /^    run "\/usr\/bin\/xattr", args: \["-cr", "\{\{appdir\}\}\/Caffold Server\.app"\]$/m,
  );

  const invalid = spawnSync(
    renderCask,
    ["--version", "1.2.3", "--sha256", "not-a-checksum"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /64 lowercase hexadecimal characters/);

  for (const readme of [rootReadme, macosReadme]) {
    const documentation = readFileSync(readme, "utf8");
    assert.match(documentation, /brew install --cask panarch\/tap\/caffold/);
    assert.match(documentation, /Homebrew/);
  }
});

test("Release prepares a single commit after shared checks and publishes after both platforms pass", () => {
  const source = readFileSync(releaseWorkflow, "utf8");
  const readWorkflow = (name) => readFileSync(
    resolve(repoRoot, ".github/workflows", name), "utf8",
  );
  const prepare = workflowJob(source, "prepare");
  const macosCall = workflowJob(source, "macos");
  const releaseJob = workflowJob(source, "publish_release");
  const homebrewJob = workflowJob(source, "publish_homebrew");
  const siteCall = workflowJob(source, "publish_site");
  const common = Object.values(sharedWorkflows).map(readWorkflow).join("\n");
  const macos = readWorkflow("macos-release.yml");
  const checks = readWorkflow("checks.yml");

  assert.match(source, /^name: Release$/m);
  assert.match(source, /^\s+workflow_dispatch:$/m);
  assert.doesNotMatch(source, /^\s+(push|pull_request|schedule):$/m);
  assert.match(source, /^\s+default: dry-run$/m);
  const actions = source.match(/^        options:\n((?:          - .+\n)+)/m)?.[1] ?? "";
  assert.deepEqual(
    [...actions.matchAll(/- (.+)/g)].map(([, action]) => action),
    ["dry-run", "release-patch", "release-minor", "release-major", "rc-patch", "rc-minor", "rc-major", "resume"],
  );
  assert.match(source, /^permissions:\n  contents: read$/m);
  assert.equal(source.match(/contents: write/g)?.length, 1);
  assert.doesNotMatch(prepare + macosCall + macos, /contents: write|git push|gh release create|HOMEBREW_TAP_TOKEN|CLOUDFLARE/);

  // CI and release call the same source checks without release-specific inputs.
  for (const [name, filename] of Object.entries(sharedWorkflows)) {
    const workflow = readWorkflow(filename);
    const check = workflowJob(workflow, name);
    const checkCall = workflowJob(checks, name);
    const releaseCall = workflowJob(source, name);
    assert.equal(checkCall.trim(), releaseCall.trim());
    assert.ok(checkCall.includes(`uses: ./.github/workflows/${filename}`));
    assert.doesNotMatch(checkCall, /with:|needs:|steps:/);
    assert.match(workflow, /^  workflow_call:$/m);
    assert.doesNotMatch(workflow, /inputs:/);
    assert.deepEqual(
      [...workflow.split("\njobs:\n")[1].matchAll(/^  ([a-z_]+):/gm)].map(([, id]) => id),
      [name],
      `${filename} must own only its named check`,
    );
    assert.match(check, /runs-on: ubuntu-26\.04/);
    assert.match(check, /ref: \$\{\{ github\.sha \}\}/);
    assert.match(prepare, new RegExp(`^      - ${name}$`, "m"));
  }
  assert.doesNotMatch(common, /contents: write|HOMEBREW_TAP_TOKEN|git push|gh release create/);
  assert.match(macosCall, /uses: \.\/\.github\/workflows\/macos-release\.yml/);
  assert.match(macosCall, /action: \$\{\{ inputs\.action \}\}/);
  assert.ok(macosCall.includes("release_sha: ${{ needs.prepare.outputs.release_sha }}"));
  assert.doesNotMatch(macosCall + macos, /secrets:|WEBSITE_READ_TOKEN/);

  const browser = workflowJob(readWorkflow("browser-tests.yml"), "browser");
  assert.match(browser, /fail-fast: false/);
  assert.ok(browser.includes(
    "name: Browser Tests / ${{ matrix.project }} (${{ matrix.shard }}/${{ matrix.shard_total }})",
  ));
  assert.match(
    browser,
    /npm run test:e2e -- --project=\$\{\{ matrix\.project \}\} --shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ matrix\.shard_total \}\}/,
  );
  assert.ok(browser.indexOf("cargo build --locked") < browser.indexOf("npm run test:e2e"));
  assert.match(
    browser,
    /name: playwright-results-\$\{\{ matrix\.project \}\}-\$\{\{ matrix\.shard \}\}-of-\$\{\{ matrix\.shard_total \}\}/,
  );
  assert.match(browser, /if: failure\(\)/);

  // Direct dispatch explains its purpose and offers only verification and packaging.
  assert.match(macos, /^  workflow_call:$/m);
  const dispatch = macos.match(/^  workflow_dispatch:\n([\s\S]*?)(?=^permissions:)/m)?.[1];
  assert.ok(dispatch);
  assert.match(dispatch, /description: \S/);
  assert.match(dispatch, /type: choice/);
  assert.deepEqual([...dispatch.matchAll(/^          - (.+)$/gm)].map(([, option]) => option), ["dry-run"]);
  assert.match(dispatch, /^        default: dry-run$/m);
  assert.match(macos, /^        default: dry-run$/m);
  assert.match(macos, /runs-on: macos-26/);
  assert.match(macos, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(macos, /persist-credentials: false/);
  assert.match(macos, /^permissions:\n  contents: read$/m);
  assert.match(macos, /timeout-minutes: 45/);
  assert.match(macos, /fail-fast: false\n      matrix:\n        task: \[checks, package\]/);
  assert.ok(macos.includes("key: ${{ matrix.task }}"));
  assert.ok(macos.includes("uses: ./.github/actions/select-release-source"));
  assert.ok(macos.includes("release_sha: ${{ env.RELEASE_SHA }}"));
  assert.match(macos, /Check the release notes preview\n        if: matrix\.task == 'checks' && inputs\.action == 'dry-run'/);
  assert.match(prepare, /git checkout -B main "\$\{REQUESTED_SHA\}"/);
  assert.match(prepare, /main changed after this workflow was dispatched/);
  assert.match(prepare, /release\.mjs resume-sha/);
  assert.equal((source + macos).match(/git commit -m "Release v/g)?.length, 1);

  const stableOrCandidate = "startsWith(inputs.action, 'release-') || startsWith(inputs.action, 'rc-')";
  for (const [job, name, condition] of [
    [prepare, "Bump the release version locally", stableOrCandidate],
    [prepare, "Finalize the reviewed release notes", "startsWith(inputs.action, 'release-')"],
    [prepare, "Prepare the website", "startsWith(inputs.action, 'release-') || inputs.action == 'resume'"],
    [prepare, "Commit the release version locally", stableOrCandidate],
    [prepare, "Bundle the unpublished release commit", stableOrCandidate],
    [prepare, "Share the release commit with this run", stableOrCandidate],
    [releaseJob, "Require an unused release version", stableOrCandidate],
    [releaseJob, "Push the verified release commit", "startsWith(inputs.action, 'release-')"],
    [releaseJob, "Push the verified release candidate tag", "startsWith(inputs.action, 'rc-')"],
  ]) {
    assert.ok(job.includes(`- name: ${name}\n        if: ${condition}\n`), name);
  }
  assert.match(prepare, /if \[\[ "\$\{RELEASE_ACTION\}" == rc-\* \]\]; then\n\s+args\+=\(--rc\)/);

  const inOrder = (job, commands) => {
    const positions = commands.map((command) => job.indexOf(command));
    assert.ok(positions.every((pos, i) => pos >= 0 && (i === 0 || pos > positions[i - 1])), positions.join(","));
  };
  inOrder(prepare, [
    "node scripts/bump-release-version.mjs", "node scripts/prepare-release-notes.mjs finalize",
    'git add -- "${files[@]}"', "git diff --cached --no-renames --name-only",
    "git diff --cached --check", "node --test docs/tests/*.test.mjs",
    'git commit -m "Release v${RELEASE_VERSION}"',
    "desktop/macos/package-app metadata", "uses: ./target/prepare-website",
    "git bundle create", "git bundle verify", "name: release-source-${{ steps.source.outputs.release_sha }}",
  ]);
  inOrder(macos, [
    "select-release-source", "npm ci --omit=dev", "Restore Cargo cache", "desktop/macos/release --dry-run",
    "Check the verified source", "Upload the verified macOS artifact",
  ]);
  for (const [task, commands] of Object.entries({
    checks: ["desktop/macos/test-contracts", "desktop/macos/test-runtime", "desktop/macos/test-system-status",
      "desktop/macos/test-updater", "cargo fmt --check", "cargo test --locked", "cargo clippy --locked --all-targets -- -D warnings"],
    package: ["desktop/macos/release --dry-run", "actions/upload-artifact@v7"],
  })) {
    for (const command of commands) {
      const step = macos.split("      - name: ").find((block) => block.includes(command));
      assert.ok(step?.includes(`if: matrix.task == '${task}'\n`), command);
    }
  }
  assert.doesNotMatch(macos, /test:e2e|playwright install|brew install/);

  inOrder(releaseJob, [
    "select-release-source", "Download the verified artifact", "Download the verified Linux artifacts",
    "Verify the three release archives", "Require an unused release version",
    "gh auth setup-git", "main changed after verification", 'git push origin "${RELEASE_SHA}:refs/heads/main"',
    'git push origin "${RELEASE_SHA}:refs/tags/${tag}"', "gh release create",
  ]);
  const candidateTagPush = workflowStep(releaseJob, "Push the verified release candidate tag");
  assert.match(candidateTagPush, /Release source changed during verification/);
  assert.match(candidateTagPush, /git ls-remote origin "refs\/tags\/\$\{tag\}"/);
  assert.doesNotMatch(candidateTagPush, /refs\/heads\/main|main changed/);
  assert.match(releaseJob, /git ls-remote origin refs\/heads\/main/);
  assert.equal(releaseJob.match(/digest-mismatch: error/g)?.length, 2);
  assert.ok(macos.includes("name: caffold-macos-arm64-${{ env.RELEASE_SHA }}"));
  assert.ok(releaseJob.includes("name: caffold-macos-arm64-${{ needs.prepare.outputs.release_sha }}"));
  assert.match(releaseJob, /^    if: inputs\.action != 'dry-run'$/m);
  assert.match(releaseJob, /^\s+contents: write$/m);
  assert.match(releaseJob, /RELEASE_SHA: \$\{\{ needs\.prepare\.outputs\.release_sha \}\}/);
  assert.match(releaseJob, /actions\/download-artifact@v\d+/);
  assert.match(releaseJob, /published-caffold-macos-arm64-v/);
  assert.match(releaseJob, /gh release create/);
  assert.match(releaseJob, /gh release download/);
  assert.match(releaseJob, /package-app verify-archive/);
  assert.match(releaseJob, /--expected-version "\$\{RELEASE_VERSION\}"/);
  assert.match(releaseJob, /shasum -a 256 -c/);
  assert.match(releaseJob, /node scripts\/prepare-release-notes\.mjs render/);
  assert.ok(releaseJob.includes('--notes-file "${notes_file}"'));

  const existingReleaseIndex = releaseJob.indexOf('if [[ -n "${state}" ]]');
  const tagMismatchIndex = releaseJob.indexOf('if [[ "${tag_sha}" != "${RELEASE_SHA}" ]]');
  assert.ok(tagMismatchIndex >= 0 && tagMismatchIndex < existingReleaseIndex);
  assert.doesNotMatch(releaseJob, /rev-list --count/);
  assert.doesNotMatch(releaseJob, /cmp --/);
  assert.doesNotMatch(releaseJob, /HOMEBREW_TAP_TOKEN/);
  assert.doesNotMatch(releaseJob, /brew install/);

  assert.match(
    homebrewJob,
    /^    if: startsWith\(inputs\.action, 'release-'\) \|\| inputs\.action == 'resume'$/m,
  );
  assert.match(homebrewJob, /^\s+environment: release$/m);
  assert.match(homebrewJob, /^\s+contents: read$/m);
  assert.ok(homebrewJob.includes("ref: ${{ needs.prepare.outputs.release_sha }}"));
  assert.doesNotMatch(homebrewJob, /contents: write/);
  assert.match(homebrewJob, /published-caffold-macos-arm64-v/);
  assert.match(homebrewJob, /repository: panarch\/homebrew-tap/);
  assert.match(homebrewJob, /token: \$\{\{ secrets\.HOMEBREW_TAP_TOKEN \}\}/);

  const renderIndex = homebrewJob.indexOf(
    ">homebrew-tap/Casks/caffold.rb",
  );
  const commitIndex = homebrewJob.indexOf(
    'git commit -m "Update Caffold to ${RELEASE_VERSION}"',
  );
  const tapIndex = homebrewJob.indexOf(
    'brew tap panarch/tap "${GITHUB_WORKSPACE}/homebrew-tap"',
  );
  const trustIndex = homebrewJob.indexOf(
    "brew trust --cask panarch/tap/caffold",
  );
  const auditIndex = homebrewJob.indexOf(
    "brew audit --cask --strict panarch/tap/caffold",
  );
  const installIndex = homebrewJob.indexOf(
    "brew install --cask panarch/tap/caffold",
  );
  const pushIndex = homebrewJob.indexOf("git push origin HEAD:main");
  assert.ok(
    renderIndex >= 0 &&
      commitIndex > renderIndex &&
      tapIndex > commitIndex &&
      trustIndex > tapIndex &&
      auditIndex > trustIndex &&
      installIndex > auditIndex &&
      pushIndex > installIndex,
  );
  assert.match(homebrewJob, /if: steps\.tap_update\.outputs\.changed == 'true'/);
  assert.doesNotMatch(homebrewJob, /HOMEBREW_NO_REQUIRE_TAP_TRUST/);
  assert.match(homebrewJob, /brew install --cask panarch\/tap\/caffold/);
  assert.match(homebrewJob, /git push origin HEAD:main/);
  assert.doesNotMatch(homebrewJob, /gh release create/);

  assert.ok(siteCall.includes("uses: ./.github/workflows/website-release.yml"));
  assert.ok(siteCall.includes("release_sha: ${{ needs.prepare.outputs.release_sha }}"));
  assert.ok(siteCall.includes("website_artifact: ${{ needs.prepare.outputs.website_artifact }}"));
  assert.doesNotMatch(siteCall, /environment:|steps:/);
  assert.equal(workflowSecrets(siteCall), "CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}");
  assert.ok(workflowStep(prepare, "Prepare the website").includes("version: ${{ steps.metadata.outputs.version }}"));
  assert.doesNotMatch(source + macos, /refs\/heads\/site/);
});

test("the browser matrix runs every project shard exactly once in its assigned engine", () => {
  const browser = workflowJob(
    readFileSync(resolve(repoRoot, ".github/workflows/browser-tests.yml"), "utf8"),
    "browser",
  );
  const matrix = browser.match(/^      matrix:\n([\s\S]*?)^    steps:/m)?.[1];
  assert.ok(matrix);
  const rows = matrix.split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  assert.equal(rows.shift(), "include:");

  const expected = [];
  for (const [project, total] of [
    ["desktop", 4],
    ["phone", 4],
    ["foldable", 3],
    ["server-changes", 3],
    ["server-steady", 3],
    ["webkit", 2],
  ]) {
    const engine = project === "webkit" ? "webkit" : "chromium";
    for (let shard = 1; shard <= total; shard++) {
      expected.push(`- { project: ${project}, browser: ${engine}, shard: ${shard}, shard_total: ${total} }`);
    }
  }
  assert.deepEqual(rows.sort(), expected.sort());
  assert.match(workflowStep(browser, "Install Chromium"), /if: matrix\.browser == 'chromium'$/m);
});

test("the WebKit shards stage cached downloads for APT and run the install even on a cache hit", () => {
  const browser = workflowJob(
    readFileSync(resolve(repoRoot, ".github/workflows/browser-tests.yml"), "utf8"),
    "browser",
  );
  const key = workflowStep(browser, "Select WebKit package cache");
  const cache = workflowStep(browser, "Cache WebKit package downloads");
  const stage = workflowStep(browser, "Stage cached packages for APT verification");
  const install = workflowStep(browser, "Install WebKit");
  const collect = workflowStep(browser, "Collect WebKit package downloads");

  const steps = [key, cache, stage, install, collect];
  const positions = steps.map((step) => browser.indexOf(step));
  assert.deepEqual(positions, positions.toSorted((a, b) => a - b));
  for (const step of steps) {
    assert.match(step, /if: matrix\.browser == 'webkit'/);
  }

  assert.match(key, /playwright-core\/package\.json/);
  assert.ok(cache.includes("path: ${{ runner.temp }}/webkit-debs"));
  assert.ok(cache.includes("key: ${{ steps.webkit-key.outputs.prefix }}${{ steps.webkit-key.outputs.week }}"));
  assert.ok(cache.includes("restore-keys: ${{ steps.webkit-key.outputs.prefix }}"));
  assert.match(stage, /-type f -name '\*\.deb'/);
  assert.match(stage, /-t \/var\/cache\/apt\/archives\/partial\b/);
  assert.match(install, /if: matrix\.browser == 'webkit'$/m);
  assert.match(install, /run: npx playwright install --with-deps webkit$/m);
  assert.doesNotMatch(install, /continue-on-error/);
  assert.match(collect, /steps\.webkit-cache\.outputs\.cache-hit != 'true'/);
  assert.match(collect, /find \/var\/cache\/apt\/archives -maxdepth 1 -type f -name '\*\.deb'/);
});

test("Website Release selects a build only on direct dispatch and publishes through one protected job", () => {
  const website = readFileSync(resolve(repoRoot, ".github/workflows/website-release.yml"), "utf8");
  const triggers = website.split("\npermissions:")[0];
  assert.deepEqual([...triggers.matchAll(/^  (\w+):/gm)].map(([, event]) => event), ["workflow_call", "workflow_dispatch"]);
  assert.match(triggers, /from_release:\n        type: boolean\n        default: true/);
  assert.equal(workflowSecrets(triggers), "CLOUDFLARE_API_TOKEN:\n        required: true");
  assert.match(triggers, /workflow_dispatch:\s*$/);
  const jobs = website.split("\njobs:\n")[1];
  assert.deepEqual([...jobs.matchAll(/^  (\w+):/gm)].map(([, job]) => job), ["prepare", "publish_site"]);
  assert.match(website, /^permissions:\n  contents: read$/m);
  assert.ok(website.includes("group: ${{ inputs.from_release && github.run_id || format('release-{0}', github.ref) }}"));
  assert.match(website, /cancel-in-progress: false/);
  assert.doesNotMatch(website, /contents: write|HOMEBREW|git push|gh release|cargo |bump-release-version|npm run build/);

  const standalone = workflowJob(website, "prepare");
  assert.ok(standalone.includes("if: ${{ !inputs.from_release }}"));
  assert.doesNotMatch(standalone, /CLOUDFLARE|environment:/);
  assert.ok(standalone.includes("release_sha: ${{ steps.source.outputs.release_sha }}"));
  assert.ok(standalone.includes("website_artifact: ${{ steps.website.outputs.artifact }}"));
  assert.ok(standalone.includes("ref: ${{ github.sha }}"));
  assert.ok(standalone.includes("uses: ./.github/actions/prepare-website"));
  assert.ok(standalone.includes("version: ${{ steps.source.outputs.version }}"));
  assert.ok(standalone.includes("token: ${{ secrets.WEBSITE_READ_TOKEN }}"));

  const prepare = readFileSync(resolve(repoRoot, ".github/actions/prepare-website/action.yml"), "utf8");
  assert.ok(prepare.includes("RELEASE_VERSION: ${{ inputs.version }}"));
  assert.match(prepare, /^        repository: caffold\/caffold-website$/m);
  assert.ok(prepare.includes("github-token: ${{ inputs.token }}"));
  assert.ok(prepare.includes("run-id: ${{ steps.website.outputs.run }}"));
  assert.ok(prepare.includes("artifact-ids: ${{ steps.website.outputs.artifact }}"));
  assert.ok(prepare.includes("digest-mismatch: error"));
  assert.ok(prepare.includes("name: website-${{ steps.website.outputs.artifact }}"));
  assert.ok(prepare.includes("path: ${{ runner.temp }}/website/dist"));
  assert.ok(prepare.includes("if-no-files-found: error"));

  const siteJob = workflowJob(website, "publish_site");
  assert.match(siteJob, /^    needs: prepare$/m);
  assert.ok(siteJob.includes("if: ${{ !cancelled() && (inputs.from_release || needs.prepare.result == 'success') }}"));
  assert.match(siteJob, /environment: website-production/);
  const publish = workflowStep(siteJob, "Publish the website");
  assert.ok(publish.includes("CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}"));
  assert.ok(publish.includes("CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}"));
  assert.ok(siteJob.includes("RELEASE_SHA: ${{ inputs.release_sha || needs.prepare.outputs.release_sha }}"));
  assert.ok(siteJob.includes("WEBSITE_ARTIFACT: ${{ inputs.website_artifact || needs.prepare.outputs.website_artifact }}"));
  assert.ok(siteJob.includes("ref: ${{ env.RELEASE_SHA }}"));
  assert.ok(siteJob.includes("name: website-${{ env.WEBSITE_ARTIFACT }}"));
  assert.match(siteJob, /digest-mismatch: error/);
  assert.doesNotMatch(siteJob, /WEBSITE_READ_TOKEN|release\.mjs prepare/);
  const publication = [
    "Require the selected publication inputs", "actions/checkout", "actions/download-artifact",
    "distribution/site/release.mjs assemble", "distribution/site/release.mjs publish",
  ].map((step) => siteJob.indexOf(step));
  assert.ok(publication.every((index, i) => index >= 0 && (i === 0 || index > publication[i - 1])));
});

function workflowSecrets(section) {
  return section.match(/^    secrets:((?:\n      .*|\n$)+)/m)?.[1].trim();
}

test("a release candidate is a pre-release whose notes start from the candidate before it", () => {
  const releaseJob = workflowJob(readFileSync(releaseWorkflow, "utf8"), "publish_release");
  const start = releaseJob.indexOf('notes_start=""');
  const end = releaseJob.indexOf('release_args+=(--generate-notes --notes-start-tag "${notes_start}")');
  assert.ok(start >= 0 && end > start && releaseJob.indexOf("            release_args=(") < start);

  // Actions runs these steps with bash -e.
  const notesFor = (version) => run("bash", ["-c", `
    set -e
    gh() {
      [[ "$*" == "api repos/caffold/caffold/releases/latest --jq .tag_name" ]] || return 1
      echo v0.22.2
    }
    GITHUB_REPOSITORY=caffold/caffold
    RELEASE_VERSION=${version}
    release_args=()
${releaseJob.slice(start, end)}
    echo "\${notes_start} \${release_args[*]}"
  `]).trim();

  assert.equal(notesFor("0.23.0"), "v0.22.2");
  assert.equal(notesFor("0.23.0-rc.1"), "v0.22.2 --prerelease");
  assert.equal(notesFor("0.23.0-rc.3"), "v0.23.0-rc.2 --prerelease");
  assert.equal(notesFor("0.23.0-rc.10"), "v0.23.0-rc.9 --prerelease");
});

test("failed or skipped checks block the release chain in every mode", () => {
  const source = readFileSync(releaseWorkflow, "utf8");
  const dependencies = (name) => {
    const job = workflowJob(source, name);
    const list = job.match(/^    needs:\n((?:      - \w+\n)+)/m)?.[1];
    return list
      ? [...list.matchAll(/- (\w+)/g)].map(([, dependency]) => dependency)
      : [job.match(/^    needs: (\w+)$/m)?.[1]];
  };

  const chain = ["prepare", "macos", "linux", "publish_release", "publish_homebrew", "publish_site"];
  const requiredChecks = ["localization", ...Object.keys(sharedWorkflows)];
  assert.match(workflowJob(source, "localization"), /uses: \.\/\.github\/workflows\/localization-layout\.yml/);
  assert.deepEqual(dependencies("prepare"), requiredChecks);
  assert.deepEqual(dependencies("macos"), ["prepare"]);
  assert.deepEqual(dependencies("linux"), ["prepare"]);
  assert.deepEqual(dependencies("publish_release"), ["prepare", "macos", "linux"]);
  assert.deepEqual(dependencies("publish_homebrew"), ["prepare", "publish_release"]);
  assert.deepEqual(dependencies("publish_site"), ["prepare", "publish_homebrew"]);

  // These jobs intentionally use Actions' default success() condition. A
  // status-function override would invalidate this failure-propagation model.
  const stableOrResume = [
    "startsWith(inputs.action, 'release-') || inputs.action == 'resume'",
    (action) => action.startsWith("release-") || action === "resume",
  ];
  const conditions = {
    prepare: [undefined, () => true],
    macos: [undefined, () => true],
    linux: [undefined, () => true],
    publish_release: ["inputs.action != 'dry-run'", (action) => action !== "dry-run"],
    publish_homebrew: stableOrResume,
    publish_site: stableOrResume,
  };
  for (const name of chain) {
    const condition = workflowJob(source, name).match(/^    if: (.+)$/m)?.[1];
    assert.equal(condition, conditions[name][0]);
  }

  const runChain = (action, overrides = {}) => {
    const results = Object.fromEntries(requiredChecks.map((name) => [name, "success"]));
    for (const name of requiredChecks) results[name] = overrides[name] ?? results[name];
    for (const name of chain) {
      const enabled = dependencies(name).every((dependency) => results[dependency] === "success")
        && conditions[name][1](action);
      results[name] = enabled ? overrides[name] ?? "success" : "skipped";
    }
    return results;
  };

  for (const action of [
    "dry-run", "resume", "release-patch", "release-minor", "release-major", "rc-patch", "rc-minor", "rc-major",
  ]) {
    const success = runChain(action);
    assert.equal(success.prepare, "success");
    assert.equal(success.macos, "success");
    assert.equal(success.linux, "success");
    assert.equal(success.publish_release, action === "dry-run" ? "skipped" : "success");
    assert.equal(success.publish_homebrew, action.startsWith("rc-") ? "skipped" : success.publish_release);
    assert.equal(success.publish_site, success.publish_homebrew);
    for (const name of [...requiredChecks, ...chain.slice(0, -1)]) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const failed = runChain(action, { [name]: result });
        if (requiredChecks.includes(name)) assert.equal(failed.prepare, "skipped");
        if ([...requiredChecks, "prepare"].includes(name)) {
          assert.equal(failed.macos, "skipped");
          assert.equal(failed.linux, "skipped");
        }
        if (name === "macos") assert.equal(failed.linux, "success");
        if (name === "linux") assert.equal(failed.macos, "success");
        if (!["publish_release", "publish_homebrew"].includes(name)) {
          assert.equal(failed.publish_release, "skipped");
        }
        if (name !== "publish_homebrew") {
          assert.equal(failed.publish_homebrew, "skipped", `${action}: ${name} ${result} must stop publication`);
        }
        assert.equal(failed.publish_site, "skipped", `${action}: ${name} ${result} must stop the website`);
      }
    }
  }
});

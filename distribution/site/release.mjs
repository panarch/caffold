// Stable releases and resumes use one Website build per dispatch.
import { execFileSync } from "node:child_process";
import { appendFileSync, constants, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const website = "panarch/caffold-website";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

if (import.meta.main) {
  const { RELEASE_VERSION, RELEASE_SHA, WEBSITE_ARTIFACT, GITHUB_OUTPUT } = process.env;
  switch (process.argv[2]) {
    case "resume-sha":
      console.log(resumeSha());
      break;
    case "prepare": {
      const { run, artifact } = websiteBuild(`v${RELEASE_VERSION}`);
      appendFileSync(GITHUB_OUTPUT, `run=${run}\nartifact=${artifact}\n`);
      break;
    }
    case "assemble":
      assemble(RELEASE_SHA);
      break;
    case "publish":
      publish(`caffold/${RELEASE_SHA}/${WEBSITE_ARTIFACT}`);
      break;
    default:
      throw new Error("Expected resume-sha, prepare, assemble or publish");
  }
}

// Read main once. Website CI owns all checks inside dist.
export function websiteBuild(tag, api = github) {
  const { sha } = api("commits/main");
  const lock = api(`contents/caffold.lock.json?ref=${sha}`);
  const { readyFor } = JSON.parse(Buffer.from(lock.content, "base64"));
  if (readyFor !== tag) throw new Error(`Website ${sha} has readyFor ${readyFor}, expected ${tag}`);

  const runs = api(`actions/workflows/website.yml/runs?branch=main&head_sha=${sha}&per_page=1`);
  const [run] = runs.workflow_runs; // A newer failed run must block publication.
  if (run?.head_sha !== sha || run.head_repository?.full_name !== website ||
      !["push", "workflow_dispatch"].includes(run.event) || run.conclusion !== "success" ||
      run.status !== "completed") {
    throw new Error(`Website CI has not succeeded on main at ${sha}`);
  }

  const files = api(`actions/runs/${run.id}/artifacts?name=website-dist`);
  const [zip] = files.artifacts;
  if (files.total_count !== 1 || !zip?.id || zip.expired || !(Date.parse(zip.expires_at) > Date.now()) ||
      !zip.digest || (run.run_attempt > 1 && Date.parse(zip.created_at) < Date.parse(run.run_started_at))) {
    throw new Error("Missing or expired website-dist. Build a fresh website main and dispatch Release again.");
  }
  console.log(`Website ${sha} for ${tag}, run ${run.id}, website-dist ${zip.id}, ${zip.digest}`);
  return { run: run.id, artifact: zip.id };
}

export function assemble(sha, root = join(import.meta.dirname, "public")) {
  const installer = join(root, "install.sh");
  const script = execFileSync("git", ["show", `${sha}:distribution/linux/install.sh`]);
  writeFileSync(installer, script, { flag: "wx" });
  if (!readFileSync(installer).equals(script)) throw new Error("Installer byte mismatch");
  execFileSync("sh", ["-n", installer]);
  copyFileSync(join(import.meta.dirname, "_headers"), join(root, "_headers"), constants.COPYFILE_EXCL);
}

export function publish(marker, cli = wrangler) {
  const history = () => JSON.parse(cli("deployments", "list", "--json"));
  const ours = entry => entry.annotations?.["workers/message"] === marker;
  const before = history(); // Wrangler lists deployments oldest first.
  const live = before.at(-1);
  if (live?.versions.length !== 1 || live.versions[0].percentage !== 100) {
    throw new Error("Inspect the current Worker traffic before publishing");
  }
  if (ours(live)) return console.log("Already serving this website");
  if (before.some(ours)) throw new Error("Another deployment superseded this website");

  const id = cli("versions", "upload", "--message", marker);
  if (!id || history().at(-1).id !== live.id) throw new Error("Missing upload or deployment changed");
  cli("versions", "deploy", `${id}@100%`, "--message", marker, "--yes");
  const after = history();
  const current = after.at(-1);
  if (after.at(-2)?.id !== live.id || !ours(current) ||
      current.versions[0]?.version_id !== id || current.versions[0].percentage !== 100) {
    throw new Error("Unconfirmed deployment. Inspect Worker traffic before retrying.");
  }
}

function resumeSha() {
  const { version } = JSON.parse(readFileSync("frontend/package.json"));
  const tag = `v${version}`;
  const log = git("log", "--first-parent", "--format=%H%x00%s", "origin/main");
  const commits = log.split("\n").map(line => line.split("\0"));
  const matches = commits.filter(([, subject]) => subject === `Release ${tag}`);
  if (matches.length !== 1) throw new Error(`Cannot identify a unique Release ${tag} commit`);
  const [sha] = matches[0];
  if (JSON.parse(git("show", `${sha}:frontend/package.json`)).version !== version) {
    throw new Error(`Version mismatch at ${sha}`);
  }
  if (git("tag", "--list", tag) && git("rev-parse", `refs/tags/${tag}^{commit}`) !== sha) {
    throw new Error(`The tag does not match Release ${tag}`);
  }
  return sha;
}

function github(path) {
  return JSON.parse(execFileSync("gh", ["api", `repos/${website}/${path}`]));
}

function wrangler(...args) {
  const options = { cwd: import.meta.dirname, encoding: "utf8" };
  const bin = "node_modules/.bin/wrangler";
  if (args[1] !== "upload") return execFileSync(bin, args, options);

  const log = join(process.env.RUNNER_TEMP, "version.jsonl");
  const env = { ...process.env, WRANGLER_OUTPUT_FILE_PATH: log };
  execFileSync(bin, args, { ...options, env, stdio: "inherit" });
  const records = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  return records.find(row => row.type === "version-upload")?.version_id;
}

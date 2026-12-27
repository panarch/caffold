import type { SyntaxSpan } from "./files.js";
import { requestJson } from "./request.js";

export async function getGitStatus(path = "") {
  return requestJson<GitStatus>("/api/git/status", { path });
}

export interface GitStatus {
  repository: GitRepository;
  files: GitChangedFile[];
  additions: number;
  deletions: number;
}

export interface GitRepository {
  rootPath?: string;
  root?: string;
  path?: string;
  branch?: string | null;
  dirty?: boolean;
}

// A file Git status lists, with how it is staged. `status` is its change
// since the last commit as one letter, empty when it has none.
export interface GitChangedFile {
  path: string;
  repoRelativePath: string;
  status: string;
  category: "staged" | "unstaged" | "untracked";
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

// What the working tree changes since it left `base`, or the default base,
// with its untracked files.
export async function getGitBranchChanges(
  path = "",
  base: string | null = null,
) {
  return requestJson<GitCompare>("/api/git/branch-changes", { path, base });
}

// A file's diff from `base` to the working tree: `HEAD` for the last commit,
// or a ref, for where HEAD left it.
export async function getGitDiff(path = "", file: string, base = "HEAD") {
  return requestJson<GitDiff>("/api/git/diff", { path, file, base });
}

export async function getGitDiffVersions(
  path = "",
  file: string,
  base = "HEAD",
) {
  return requestJson<GitDiffVersions>("/api/git/diff-versions", {
    path,
    file,
    base,
  });
}

// A file's diff in the Working Tree, a commit, or a comparison.
export interface GitDiff {
  path?: string;
  repoRelativePath?: string;
  repository?: GitRepository | null;
  kind?: string;
  diff?: string;
  language?: string;
  syntaxSpans?: Array<SyntaxSpan[] | null> | null;
  additions?: number;
  deletions?: number;
}

// The two sides a file's diff compares, each absent where the file does not
// exist on that side.
export interface GitDiffVersions {
  path?: string;
  repoRelativePath?: string;
  repository?: GitRepository | null;
  kind?: string;
  before: GitFileVersion | null;
  after: GitFileVersion | null;
}

// A blob git keeps, or the file on disk.
export type GitFileVersion =
  | { source: "blob"; oid: string }
  | { source: "workingTree" };

// A blob git keeps, as an image a viewer fetches. `path` names the
// repository the way the Git routes do; `file` names the image, for its type.
export function gitBlobUrl(path: string, file: string, oid: string) {
  const url = new URL("/api/git/blob", window.location.origin);
  url.searchParams.set("path", path);
  url.searchParams.set("file", file);
  url.searchParams.set("oid", oid);
  return url.toString();
}

export async function getGitRefs(path = "") {
  return requestJson<GitRefs>("/api/git/refs", { path });
}

export interface GitRefs {
  repository: GitRepository;
  refs: GitRef[];
  currentRef?: string | null;
  defaultBaseRef?: string | null;
  defaultHeadRef?: string | null;
}

export interface GitRef {
  name: string;
  kind?: string;
}

export async function fetchGitRemote(path = "") {
  return requestJson<GitFetchResult>(
    "/api/git/fetch",
    {},
    {
      method: "POST",
      body: { path },
    },
  );
}

export interface GitFetchResult {
  repository: GitRepository;
  remote: string;
  branch: string;
  reference: string;
  ahead: number;
  behind: number;
}

export async function getGitLog(path = "", page = 1, perPage = 50) {
  return requestJson<GitLog>("/api/git/log", { path, page, perPage });
}

export interface GitLog {
  repository: GitRepository;
  commits: GitCommitSummary[];
  page: number;
  perPage: number;
  totalCommits: number;
  totalPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  authorName: string;
  authorEmail: string;
  authorTimeMs: number;
}

export async function getGitCommit(path = "", sha: string) {
  return requestJson<GitCommit>("/api/git/commit", { path, sha });
}

export async function getGitCommitDiff(path = "", sha: string, file: string) {
  return requestJson<GitDiff>("/api/git/commit-diff", { path, sha, file });
}

export async function getGitCommitDiffVersions(
  path = "",
  sha: string,
  file: string,
) {
  return requestJson<GitDiffVersions>("/api/git/commit-diff-versions", {
    path,
    sha,
    file,
  });
}

export interface GitCommit {
  repository: GitRepository;
  commit: GitCommitSummary;
  files: GitCommitFile[];
  additions: number;
  deletions: number;
}

export interface GitCommitFile {
  path: string;
  repoRelativePath: string;
  status: string;
}

export async function getGitCompare(
  path = "",
  base: string | null = null,
  head: string | null = null,
) {
  return requestJson<GitCompare>("/api/git/compare", { path, base, head });
}

export async function getGitCompareDiff(
  path = "",
  base: string | null = null,
  head: string | null = null,
  file: string,
) {
  return requestJson<GitDiff>("/api/git/compare-diff", {
    path,
    base,
    head,
    file,
  });
}

export async function getGitCompareDiffVersions(
  path = "",
  base: string | null = null,
  head: string | null = null,
  file: string,
) {
  return requestJson<GitDiffVersions>("/api/git/compare-diff-versions", {
    path,
    base,
    head,
    file,
  });
}

export interface GitCompare {
  repository: GitRepository;
  baseRef: string | null;
  headRef: string | null;
  files?: GitCompareFile[];
  additions?: number;
  deletions?: number;
}

export interface GitCompareFile {
  path: string;
  repoRelativePath: string;
  status?: string;
}

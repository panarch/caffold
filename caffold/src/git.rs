use std::{
    collections::HashSet,
    ffi::OsStr,
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
};

mod worktree;

pub(crate) use worktree::{
    WorktreeCheckout, WorktreeError, WorktreeIsolationMode, WorktreeReconnection,
    attached_worktree_is_dirty, delete_local_branch_if_matches, delete_transfer_snapshot,
    execute_worktree_transfer, inspect_attached_worktree, prepare_reconnection,
    prepare_worktree_transfer, recover_worktree_transfer, remove_attached_worktree,
    remove_worktree_admin_entries, restore_attached_worktree, worktree_admin_entries,
};
#[cfg(test)]
pub(crate) use worktree::{create_attached_worktree, managed_repository};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Repository {
    pub root: PathBuf,
    pub branch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RepositoryMetadataPaths {
    pub git_dir: PathBuf,
    pub common_dir: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StatusEntry {
    pub repo_relative_path: String,
    pub staged_rename_from: Option<String>,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct DiffStats {
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileDiffStats {
    Available(DiffStats),
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LogEntry {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    pub body: String,
    pub author_name: String,
    pub author_email: String,
    pub author_time_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CommitFile {
    pub repo_relative_path: String,
    pub status: String,
}

/// The two sides of one file's change, each absent where the file does not
/// exist on that side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FileVersions {
    pub before: Option<FileVersion>,
    pub after: Option<FileVersion>,
}

/// One side of a file's change: a blob git keeps, or the file on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FileVersion {
    Blob(String),
    WorkingTree,
}

/// What a Review scope compares the working tree with: the last commit for
/// Working Tree, or the commit where the branch left its base for Branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DiffBase {
    /// The ref the scope names: `HEAD` or the chosen base.
    pub name: String,
    /// The commit the working tree is compared with, or the empty tree while
    /// HEAD has no commit yet.
    pub commit: String,
}

/// Where a file on disk differs from its base, by the file's own lines: the
/// first and last line of each added run, and each place lines were removed,
/// as the line they followed (0 before the first line).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct LineChanges {
    pub added: Vec<(u64, u64)>,
    pub removed_after: Vec<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CompareRefs {
    pub base: String,
    pub head: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitFetchResult {
    pub remote: String,
    pub branch: String,
    pub reference: String,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum GitFetchError {
    RemoteNotFound,
    RemoteAmbiguous,
    RemoteHeadUnavailable { remote: String },
    FetchFailed { remote: String, branch: String },
    RelationshipUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BranchRef {
    pub name: String,
    pub kind: BranchRefKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BranchRefKind {
    Head,
    Local,
    Remote,
}

pub(crate) fn repository_for(path: &Path) -> Option<Repository> {
    let root = PathBuf::from(run_git(path, &["rev-parse", "--show-toplevel"])?)
        .canonicalize()
        .ok()?;
    let branch = current_branch(path);

    Some(Repository { root, branch })
}

pub(crate) fn has_git_marker(path: &Path) -> bool {
    path.join(".git").exists()
}

pub(crate) fn repository_metadata_paths(
    repository: &Repository,
) -> Option<RepositoryMetadataPaths> {
    let git_dir = PathBuf::from(run_git(
        &repository.root,
        &["rev-parse", "--absolute-git-dir"],
    )?)
    .canonicalize()
    .ok()?;
    let common_dir = PathBuf::from(run_git(
        &repository.root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?)
    .canonicalize()
    .ok()?;

    Some(RepositoryMetadataPaths {
        git_dir,
        common_dir,
    })
}

pub(crate) fn head_sha(repository: &Repository) -> Option<String> {
    run_git(&repository.root, &["rev-parse", "HEAD"]).filter(|head| !head.is_empty())
}

pub(crate) fn is_dirty(repository: &Repository) -> bool {
    run_git(
        &repository.root,
        &["status", "--porcelain=v1", "--untracked-files=normal"],
    )
    .is_some_and(|output| !output.is_empty())
}

pub(crate) fn status_entries(repository: &Repository) -> Option<Vec<StatusEntry>> {
    let output = run_git_bytes(
        &repository.root,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;

    Some(parse_status_entries(&output))
}

/// The base `base` names. `HEAD` is the last commit, or the empty tree before
/// the first one; any other ref is where HEAD left it, their merge base.
pub(crate) fn diff_base(repository: &Repository, base: &str) -> Option<DiffBase> {
    if base.trim() == "HEAD" {
        let commit = match run_git(
            &repository.root,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        ) {
            Some(commit) => commit,
            None if head_is_unborn(repository) => empty_tree(repository)?,
            None => return None,
        };
        return Some(DiffBase {
            name: "HEAD".to_string(),
            commit,
        });
    }

    let name = resolve_compare_ref(repository, base)?;
    let commit = run_git(&repository.root, &["merge-base", &name, "HEAD"])?;
    Some(DiffBase { name, commit })
}

/// The files the working tree changes from `base`, each with git's status
/// letter. A renamed or copied file is named by its new path; an untracked
/// file is not among them.
pub(crate) fn changed_files(repository: &Repository, base: &DiffBase) -> Option<Vec<CommitFile>> {
    let output = run_git_bytes(
        &repository.root,
        &[
            "diff",
            "--name-status",
            "-z",
            "--find-renames",
            &base.commit,
            "--",
        ],
    )?;
    Some(parse_name_status(&output))
}

/// The lines the working tree adds and removes from `base`, counting the
/// lines of each `untracked` text file as added.
pub(crate) fn changed_stats(
    repository: &Repository,
    base: &DiffBase,
    untracked: &[String],
) -> Option<DiffStats> {
    let output = run_git_bytes(
        &repository.root,
        &["diff", "--numstat", "--find-renames", &base.commit, "--"],
    )?;
    let mut stats = parse_diff_stats(&output);
    for path in untracked {
        let lines = text_file_line_count(&repository.root.join(path)).unwrap_or(0);
        stats.additions = stats.additions.saturating_add(lines);
    }
    Some(stats)
}

/// The files git lists as untracked: neither tracked nor ignored.
pub(crate) fn untracked_paths(repository: &Repository) -> Option<Vec<String>> {
    let output = run_git_bytes(
        &repository.root,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    Some(
        output
            .split(|byte| *byte == 0)
            .filter(|record| !record.is_empty())
            .map(|record| String::from_utf8_lossy(record).into_owned())
            .collect(),
    )
}

pub(crate) fn is_untracked(repository: &Repository, repo_relative_path: &str) -> Option<bool> {
    let output = run_git_bytes(
        &repository.root,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            repo_relative_path,
        ],
    )?;
    Some(
        output
            .split(|byte| *byte == 0)
            .any(|record| record == repo_relative_path.as_bytes()),
    )
}

fn head_is_unborn(repository: &Repository) -> bool {
    run_git(&repository.root, &["symbolic-ref", "--quiet", "HEAD"]).is_some()
}

fn empty_tree(repository: &Repository) -> Option<String> {
    let output = run_git_with_stdin_allowing_status(
        &repository.root,
        &["hash-object", "-t", "tree", "--stdin"],
        b"",
        &[0],
    )?;
    String::from_utf8(output)
        .ok()
        .map(|id| id.trim().to_string())
}

pub(crate) fn ignored_paths(
    repository: &Repository,
    repo_relative_paths: impl IntoIterator<Item = String>,
) -> HashSet<String> {
    let input = repo_relative_paths
        .into_iter()
        .filter(|path| !path.is_empty())
        .collect::<Vec<_>>()
        .join("\0");

    if input.is_empty() {
        return HashSet::new();
    }

    let input = format!("{input}\0");
    let Some(output) = run_git_with_stdin_allowing_status(
        &repository.root,
        &["check-ignore", "-z", "--stdin"],
        input.as_bytes(),
        &[0, 1],
    ) else {
        return HashSet::new();
    };

    output
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
        .map(|record| String::from_utf8_lossy(record).into_owned())
        .collect()
}

/// The file's diff from `base` to the working tree. An `untracked` file is
/// compared with nothing, so all of it is added.
pub(crate) fn diff(
    repository: &Repository,
    base: &DiffBase,
    repo_relative_path: &str,
    untracked: bool,
) -> Option<String> {
    let args = diff_args(base, repo_relative_path, untracked, DiffOutput::Patch);
    let output = run_git_allowing_status(&repository.root, &args, diff_exit_codes(untracked))?;

    String::from_utf8(output)
        .ok()
        .map(|stdout| stdout.trim_end().to_string())
}

/// The same diff as `diff`, with both files whole as its context, unless its
/// output exceeds `limit` bytes.
pub(crate) fn whole_file_diff(
    repository: &Repository,
    base: &DiffBase,
    repo_relative_path: &str,
    untracked: bool,
    limit: u64,
) -> Option<String> {
    let args = diff_args(base, repo_relative_path, untracked, DiffOutput::WholeFiles);
    let output = run_git_bounded(&repository.root, &args, diff_exit_codes(untracked), limit)?;
    String::from_utf8(output).ok()
}

/// The two sides `diff` compares for the file.
pub(crate) fn diff_versions(
    repository: &Repository,
    base: &DiffBase,
    repo_relative_path: &str,
    untracked: bool,
) -> Option<FileVersions> {
    let args = diff_args(base, repo_relative_path, untracked, DiffOutput::Versions);
    let output = run_git_allowing_status(&repository.root, &args, diff_exit_codes(untracked))?;
    Some(parse_file_versions(&output))
}

/// Where `contents`, the file as read from disk, differs from `base`. Git
/// reads the file again to compare it, so the answer is kept only when the
/// file git compared has the id of `contents`; a file that changed between
/// the two reads has none.
pub(crate) fn line_changes(
    repository: &Repository,
    base: &DiffBase,
    repo_relative_path: &str,
    untracked: bool,
    contents: &[u8],
) -> Option<LineChanges> {
    if untracked {
        return Some(all_lines_added(contents));
    }

    let path_attributes = format!("--path={repo_relative_path}");
    let read_id = run_git_with_stdin_allowing_status(
        &repository.root,
        &["hash-object", "--stdin", &path_attributes],
        contents,
        &[0],
    )?;
    let read_id = String::from_utf8(read_id).ok()?.trim().to_string();

    let patch = run_git_bytes(
        &repository.root,
        &[
            "diff",
            "--unified=0",
            "--full-index",
            &base.commit,
            "--",
            repo_relative_path,
        ],
    )?;
    let patch = String::from_utf8_lossy(&patch);

    // A file whose contents match its base prints no index line; its id is
    // then the base's.
    let compared_id = match new_side_id(&patch) {
        Some(id) => id.to_string(),
        None => run_git(
            &repository.root,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("{}:{repo_relative_path}", base.commit),
            ],
        )?,
    };
    (compared_id == read_id).then(|| parse_line_changes(&patch))
}

/// What a diff prints for its file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DiffOutput {
    /// The patch, with git's own context.
    Patch,
    /// The patch, with both files whole as its context.
    WholeFiles,
    /// One raw record naming the blob on each side instead of the patch.
    Versions,
}

impl DiffOutput {
    fn args(self) -> &'static [&'static str] {
        match self {
            Self::Patch => &[],
            Self::WholeFiles => &[WHOLE_FILE_CONTEXT],
            Self::Versions => &["--raw", "--no-abbrev", "-z"],
        }
    }
}

fn diff_args<'a>(
    base: &'a DiffBase,
    repo_relative_path: &'a str,
    untracked: bool,
    output: DiffOutput,
) -> Vec<&'a str> {
    let mut args = vec!["diff"];
    args.extend(output.args());
    if untracked {
        args.extend(["--no-index", "--", NULL_PATH, repo_relative_path]);
    } else {
        args.extend([base.commit.as_str(), "--", repo_relative_path]);
    }
    args
}

/// `git diff --no-index` exits with 1 when the files differ.
fn diff_exit_codes(untracked: bool) -> &'static [i32] {
    if untracked { &[0, 1] } else { &[0] }
}

const NULL_PATH: &str = if cfg!(windows) { "NUL" } else { "/dev/null" };

/// Unified context wide enough to hold any file whole.
const WHOLE_FILE_CONTEXT: &str = "--unified=2147483647";

pub(crate) fn diff_stats(
    repository: &Repository,
    base: &DiffBase,
    repo_relative_path: &str,
    untracked: bool,
) -> Option<FileDiffStats> {
    let output = if untracked {
        run_git_allowing_status(
            &repository.root,
            &[
                "diff",
                "--no-index",
                "--numstat",
                "-z",
                "--",
                NULL_PATH,
                repo_relative_path,
            ],
            &[0, 1],
        )?
    } else {
        run_git_bytes(
            &repository.root,
            &[
                "diff",
                "--numstat",
                "--find-renames",
                "-z",
                &base.commit,
                "--",
            ],
        )?
    };

    Some(parse_file_diff_stats_for_path(&output, repo_relative_path))
}

pub(crate) fn log_count(repository: &Repository) -> Option<usize> {
    let output = run_git_owned_allowing_status(
        &repository.root,
        &[
            "rev-list".to_string(),
            "--count".to_string(),
            "HEAD".to_string(),
        ],
        &[0, 128],
    )?;
    let count = String::from_utf8_lossy(&output);
    let count = count.trim();
    if count.is_empty() {
        return Some(0);
    }

    count.parse().ok()
}

pub(crate) fn log_entries(
    repository: &Repository,
    page: usize,
    per_page: usize,
) -> Option<Vec<LogEntry>> {
    let per_page = per_page.clamp(1, 100);
    let offset = page.saturating_sub(1).saturating_mul(per_page);
    let args = vec![
        "log".to_string(),
        "--date=unix".to_string(),
        "--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1e".to_string(),
        "--skip".to_string(),
        offset.to_string(),
        "-n".to_string(),
        per_page.to_string(),
    ];
    let output = run_git_owned_allowing_status(&repository.root, &args, &[0, 128])?;
    Some(parse_log_entries(&output))
}

pub(crate) fn commit_summary(repository: &Repository, commit_sha: &str) -> Option<LogEntry> {
    let commit_sha = normalize_commit_sha(commit_sha)?;
    let args = vec![
        "log".to_string(),
        "--date=unix".to_string(),
        "--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1e".to_string(),
        "-n".to_string(),
        "1".to_string(),
        commit_sha.to_string(),
    ];
    parse_log_entries(&run_git_owned(&repository.root, &args)?)
        .into_iter()
        .next()
}

pub(crate) fn commit_files(repository: &Repository, commit_sha: &str) -> Option<Vec<CommitFile>> {
    let commit_sha = normalize_commit_sha(commit_sha)?;
    let args = vec![
        "show".to_string(),
        "--format=".to_string(),
        "--name-status".to_string(),
        "--find-renames".to_string(),
        "--first-parent".to_string(),
        commit_sha.to_string(),
    ];

    let output = run_git_owned(&repository.root, &args)?;
    Some(parse_commit_files(&output))
}

pub(crate) fn commit_stats(repository: &Repository, commit_sha: &str) -> Option<DiffStats> {
    let commit_sha = normalize_commit_sha(commit_sha)?;
    let args = vec![
        "show".to_string(),
        "--format=".to_string(),
        "--numstat".to_string(),
        "--find-renames".to_string(),
        "--first-parent".to_string(),
        commit_sha.to_string(),
    ];

    Some(parse_diff_stats(&run_git_owned(&repository.root, &args)?))
}

pub(crate) fn commit_diff(
    repository: &Repository,
    commit_sha: &str,
    repo_relative_path: &str,
) -> Option<String> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let args = commit_diff_args(
        normalize_commit_sha(commit_sha)?,
        repo_relative_path,
        DiffOutput::Patch,
    );

    String::from_utf8(run_git_owned(&repository.root, &args)?)
        .ok()
        .map(|stdout| stdout.trim_end().to_string())
}

/// The same diff as `commit_diff`, with both files whole as its context,
/// unless its output exceeds `limit` bytes.
pub(crate) fn commit_whole_file_diff(
    repository: &Repository,
    commit_sha: &str,
    repo_relative_path: &str,
    limit: u64,
) -> Option<String> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let args = commit_diff_args(
        normalize_commit_sha(commit_sha)?,
        repo_relative_path,
        DiffOutput::WholeFiles,
    );
    String::from_utf8(run_git_bounded(&repository.root, &args, &[0], limit)?).ok()
}

/// The two sides `commit_diff` compares for the file.
pub(crate) fn commit_diff_versions(
    repository: &Repository,
    commit_sha: &str,
    repo_relative_path: &str,
) -> Option<FileVersions> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let args = commit_diff_args(
        normalize_commit_sha(commit_sha)?,
        repo_relative_path,
        DiffOutput::Versions,
    );
    Some(parse_file_versions(&run_git_owned(
        &repository.root,
        &args,
    )?))
}

fn commit_diff_args(commit_sha: &str, repo_relative_path: &str, output: DiffOutput) -> Vec<String> {
    let mut args = vec![
        "show".to_string(),
        "--format=".to_string(),
        "--first-parent".to_string(),
        "--find-renames".to_string(),
    ];
    args.extend(output.args().iter().map(|arg| arg.to_string()));
    args.extend([
        commit_sha.to_string(),
        "--".to_string(),
        repo_relative_path.to_string(),
    ]);
    args
}

pub(crate) fn commit_diff_stats(
    repository: &Repository,
    commit_sha: &str,
    repo_relative_path: &str,
) -> Option<FileDiffStats> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let commit_sha = normalize_commit_sha(commit_sha)?;
    let args = vec![
        "show".to_string(),
        "--format=".to_string(),
        "--numstat".to_string(),
        "--first-parent".to_string(),
        "--find-renames".to_string(),
        "-z".to_string(),
        commit_sha.to_string(),
    ];

    Some(parse_file_diff_stats_for_path(
        &run_git_owned(&repository.root, &args)?,
        repo_relative_path,
    ))
}

pub(crate) fn compare_refs(
    repository: &Repository,
    base_ref: Option<&str>,
    head_ref: Option<&str>,
) -> Option<CompareRefs> {
    let head = match head_ref {
        Some(head_ref) => resolve_compare_ref(repository, head_ref)?,
        None => current_compare_ref(repository)?,
    };
    let base = match base_ref {
        Some(base_ref) => resolve_compare_ref(repository, base_ref)?,
        None => default_compare_base_ref(repository)?,
    };

    Some(CompareRefs { base, head })
}

pub(crate) fn branch_refs(repository: &Repository) -> Option<Vec<BranchRef>> {
    let output = run_git_bytes(
        &repository.root,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(refname:short)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;

    let mut refs = parse_branch_refs(&output);
    if current_compare_ref(repository).as_deref() == Some("HEAD")
        && !refs.iter().any(|branch_ref| branch_ref.name == "HEAD")
    {
        refs.insert(
            0,
            BranchRef {
                name: "HEAD".to_string(),
                kind: BranchRefKind::Head,
            },
        );
    }

    Some(refs)
}

pub(crate) fn compare_files(
    repository: &Repository,
    refs: &CompareRefs,
) -> Option<Vec<CommitFile>> {
    let range = compare_range(refs);
    let args = vec![
        "diff".to_string(),
        "--name-status".to_string(),
        "--find-renames".to_string(),
        range,
    ];

    let output = run_git_owned(&repository.root, &args)?;
    Some(parse_commit_files(&output))
}

pub(crate) fn compare_stats(repository: &Repository, refs: &CompareRefs) -> Option<DiffStats> {
    let range = compare_range(refs);
    let args = vec![
        "diff".to_string(),
        "--numstat".to_string(),
        "--find-renames".to_string(),
        range,
    ];

    Some(parse_diff_stats(&run_git_owned(&repository.root, &args)?))
}

pub(crate) fn compare_diff(
    repository: &Repository,
    refs: &CompareRefs,
    repo_relative_path: &str,
) -> Option<String> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let args = compare_diff_args(refs, repo_relative_path, DiffOutput::Patch);

    String::from_utf8(run_git_owned(&repository.root, &args)?)
        .ok()
        .map(|stdout| stdout.trim_end().to_string())
}

/// The same diff as `compare_diff`, with both files whole as its context,
/// unless its output exceeds `limit` bytes.
pub(crate) fn compare_whole_file_diff(
    repository: &Repository,
    refs: &CompareRefs,
    repo_relative_path: &str,
    limit: u64,
) -> Option<String> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let args = compare_diff_args(refs, repo_relative_path, DiffOutput::WholeFiles);
    String::from_utf8(run_git_bounded(&repository.root, &args, &[0], limit)?).ok()
}

/// The two sides `compare_diff` compares for the file.
pub(crate) fn compare_diff_versions(
    repository: &Repository,
    refs: &CompareRefs,
    repo_relative_path: &str,
) -> Option<FileVersions> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let args = compare_diff_args(refs, repo_relative_path, DiffOutput::Versions);
    Some(parse_file_versions(&run_git_owned(
        &repository.root,
        &args,
    )?))
}

fn compare_diff_args(
    refs: &CompareRefs,
    repo_relative_path: &str,
    output: DiffOutput,
) -> Vec<String> {
    let mut args = vec!["diff".to_string(), "--find-renames".to_string()];
    args.extend(output.args().iter().map(|arg| arg.to_string()));
    args.extend([
        compare_range(refs),
        "--".to_string(),
        repo_relative_path.to_string(),
    ]);
    args
}

pub(crate) fn compare_diff_stats(
    repository: &Repository,
    refs: &CompareRefs,
    repo_relative_path: &str,
) -> Option<FileDiffStats> {
    if repo_relative_path.is_empty() {
        return None;
    }

    let range = compare_range(refs);
    let args = vec![
        "diff".to_string(),
        "--numstat".to_string(),
        "--find-renames".to_string(),
        "-z".to_string(),
        range,
    ];

    Some(parse_file_diff_stats_for_path(
        &run_git_owned(&repository.root, &args)?,
        repo_relative_path,
    ))
}

/// The size of blob `blob_id`, or None when the repository holds no blob by
/// that id.
pub(crate) fn blob_size(repository: &Repository, blob_id: &str) -> Option<u64> {
    let blob_id = normalize_object_id(blob_id)?;
    let output = run_git_with_stdin_allowing_status(
        &repository.root,
        &["cat-file", "--batch-check=%(objecttype) %(objectsize)"],
        format!("{blob_id}\n").as_bytes(),
        &[0],
    )?;
    let output = String::from_utf8(output).ok()?;
    let (object_type, size) = output.trim_end().split_once(' ')?;
    if object_type != "blob" {
        return None;
    }
    size.parse().ok()
}

/// Bytes `first` through `last` of blob `blob_id`. git cannot start a blob in
/// the middle, so the bytes before `first` stream past and only the asked part
/// is kept.
pub(crate) fn read_blob_part(
    repository: &Repository,
    blob_id: &str,
    first: u64,
    last: u64,
) -> Option<Vec<u8>> {
    let blob_id = normalize_object_id(blob_id)?;
    let length = last.checked_sub(first)?.checked_add(1)?;
    let mut child = Command::new("git")
        .arg("-C")
        .arg(&repository.root)
        .args(["cat-file", "blob", blob_id])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let mut stdout = child.stdout.take()?;
    let skipped = io::copy(&mut (&mut stdout).take(first), &mut io::sink());
    let mut part = Vec::new();
    let read = stdout.take(length).read_to_end(&mut part);

    let _ = child.kill();
    let _ = child.wait();
    (skipped.ok()? == first && read.is_ok() && part.len() as u64 == length).then_some(part)
}

/// Blob `blob_id` whole, unless it holds more than `limit` bytes.
pub(crate) fn read_blob(repository: &Repository, blob_id: &str, limit: u64) -> Option<Vec<u8>> {
    let blob_id = normalize_object_id(blob_id)?;
    run_git_bounded(
        &repository.root,
        &["cat-file", "blob", blob_id],
        &[0],
        limit,
    )
}

fn current_branch(path: &Path) -> Option<String> {
    let branch = run_git(path, &["branch", "--show-current"])?;
    if !branch.is_empty() {
        return Some(branch);
    }

    run_git(path, &["rev-parse", "--short", "HEAD"])
        .filter(|head| !head.is_empty())
        .map(|head| format!("HEAD {head}"))
}

pub(crate) fn current_compare_ref(repository: &Repository) -> Option<String> {
    if let Some(branch) = repository.branch.as_deref()
        && !branch.starts_with("HEAD ")
        && let Some(branch) = resolve_compare_ref(repository, branch)
    {
        return Some(branch);
    }

    resolve_compare_ref(repository, "HEAD")
}

pub(crate) fn default_compare_base_ref(repository: &Repository) -> Option<String> {
    if let Some(remote_head) = run_git(
        &repository.root,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    ) && let Some(remote_head) = resolve_compare_ref(repository, &remote_head)
    {
        return Some(remote_head);
    }
    ["origin/main", "origin/master", "main", "master"]
        .into_iter()
        .find_map(|candidate| resolve_compare_ref(repository, candidate))
}

pub(crate) fn fetch_remote_default(
    repository: &Repository,
) -> Result<GitFetchResult, GitFetchError> {
    let remotes = remote_names(repository).ok_or(GitFetchError::RemoteNotFound)?;
    let configured = repository
        .branch
        .as_deref()
        .and_then(|branch| configured_branch_remote(repository, branch));
    let remote = select_fetch_remote(configured.as_deref(), &remotes)?;
    let branch = remote_default_branch(repository, &remote)?;

    let reference = format!("{remote}/{branch}");
    let destination = format!("refs/remotes/{reference}");
    let refspec = format!("+refs/heads/{branch}:{destination}");
    let fetched = Command::new("git")
        .arg("-C")
        .arg(&repository.root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "fetch",
            "--no-write-fetch-head",
            "--no-recurse-submodules",
            "--no-tags",
            "--",
            &remote,
            &refspec,
        ])
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false);
    if !fetched {
        return Err(GitFetchError::FetchFailed { remote, branch });
    }

    let relationship = format!("HEAD...{destination}");
    let counts = run_git(
        &repository.root,
        &["rev-list", "--left-right", "--count", &relationship],
    )
    .and_then(|output| parse_ahead_behind(&output))
    .ok_or(GitFetchError::RelationshipUnavailable)?;

    Ok(GitFetchResult {
        remote,
        branch,
        reference,
        ahead: counts.0,
        behind: counts.1,
    })
}

fn remote_names(repository: &Repository) -> Option<Vec<String>> {
    Some(
        run_git(&repository.root, &["remote"])?
            .lines()
            .map(str::trim)
            .filter(|remote| !remote.is_empty())
            .map(str::to_string)
            .collect(),
    )
}

fn configured_branch_remote(repository: &Repository, branch: &str) -> Option<String> {
    let key = format!("branch.{branch}.remote");
    run_git(&repository.root, &["config", "--get", &key])
        .filter(|remote| remote != "." && !remote.is_empty())
}

fn select_fetch_remote(
    configured: Option<&str>,
    remotes: &[String],
) -> Result<String, GitFetchError> {
    if let Some(configured) = configured
        && remotes.iter().any(|remote| remote == configured)
    {
        return Ok(configured.to_string());
    }
    if remotes.len() == 1 {
        return Ok(remotes[0].clone());
    }
    if remotes.iter().any(|remote| remote == "origin") {
        return Ok("origin".to_string());
    }
    if remotes.is_empty() {
        return Err(GitFetchError::RemoteNotFound);
    }
    Err(GitFetchError::RemoteAmbiguous)
}

fn remote_default_branch(repository: &Repository, remote: &str) -> Result<String, GitFetchError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(&repository.root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["ls-remote", "--symref", "--", remote, "HEAD"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .ok_or_else(|| GitFetchError::RemoteHeadUnavailable {
            remote: remote.to_string(),
        })?;
    parse_remote_head(&output.stdout).ok_or_else(|| GitFetchError::RemoteHeadUnavailable {
        remote: remote.to_string(),
    })
}

fn parse_remote_head(output: &[u8]) -> Option<String> {
    String::from_utf8_lossy(output).lines().find_map(|line| {
        let reference = line
            .strip_prefix("ref: refs/heads/")?
            .strip_suffix("\tHEAD")?;
        (!reference.is_empty()).then(|| reference.to_string())
    })
}

fn parse_ahead_behind(output: &str) -> Option<(usize, usize)> {
    let mut counts = output.split_whitespace();
    let ahead = counts.next()?.parse().ok()?;
    let behind = counts.next()?.parse().ok()?;
    counts.next().is_none().then_some((ahead, behind))
}

fn resolve_compare_ref(repository: &Repository, ref_name: &str) -> Option<String> {
    let ref_name = normalize_compare_ref(repository, ref_name)?;
    let commit_ref = format!("{ref_name}^{{commit}}");
    let args = vec![
        "rev-parse".to_string(),
        "--verify".to_string(),
        "--quiet".to_string(),
        commit_ref,
    ];
    run_git_owned(&repository.root, &args)?;

    Some(ref_name)
}

fn normalize_compare_ref(repository: &Repository, ref_name: &str) -> Option<String> {
    let ref_name = ref_name.trim();
    if ref_name == "HEAD" {
        return Some(ref_name.to_string());
    }

    if ref_name.is_empty()
        || ref_name.starts_with('-')
        || ref_name.contains("..")
        || ref_name.contains("@{")
    {
        return None;
    }

    let checked = run_git(
        &repository.root,
        &["check-ref-format", "--branch", ref_name],
    )?;
    (checked == ref_name).then_some(ref_name.to_string())
}

fn compare_range(refs: &CompareRefs) -> String {
    format!("{}...{}", refs.base, refs.head)
}

fn run_git(path: &Path, args: &[&str]) -> Option<String> {
    String::from_utf8(run_git_bytes(path, args)?)
        .ok()
        .map(|stdout| stdout.trim_end().to_string())
}

fn run_git_bytes(path: &Path, args: &[&str]) -> Option<Vec<u8>> {
    run_git_allowing_status(path, args, &[0])
}

fn run_git_owned(path: &Path, args: &[String]) -> Option<Vec<u8>> {
    run_git_owned_allowing_status(path, args, &[0])
}

fn run_git_owned_allowing_status(
    path: &Path,
    args: &[String],
    allowed_codes: &[i32],
) -> Option<Vec<u8>> {
    let output = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .output()
        .ok()?;

    let status_code = output.status.code()?;
    if !allowed_codes.contains(&status_code) {
        return None;
    }

    Some(output.stdout)
}

/// Runs git and keeps its output only when it fits in `limit` bytes; past
/// that, git is stopped.
fn run_git_bounded<S: AsRef<OsStr>>(
    path: &Path,
    args: &[S],
    allowed_codes: &[i32],
    limit: u64,
) -> Option<Vec<u8>> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut output = Vec::new();
    let read = child
        .stdout
        .take()?
        .take(limit + 1)
        .read_to_end(&mut output);
    if read.is_err() || output.len() as u64 > limit {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }

    let status_code = child.wait().ok()?.code()?;
    allowed_codes.contains(&status_code).then_some(output)
}

fn run_git_allowing_status(path: &Path, args: &[&str], allowed_codes: &[i32]) -> Option<Vec<u8>> {
    let output = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .output()
        .ok()?;

    let status_code = output.status.code()?;
    if !allowed_codes.contains(&status_code) {
        return None;
    }

    Some(output.stdout)
}

fn run_git_with_stdin_allowing_status(
    path: &Path,
    args: &[&str],
    input: &[u8],
    allowed_codes: &[i32],
) -> Option<Vec<u8>> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;

    let mut stdin = child.stdin.take()?;
    let input = input.to_vec();
    let writer = thread::spawn(move || stdin.write_all(&input));
    let output = child.wait_with_output().ok()?;
    writer.join().ok()?.ok()?;

    let status_code = output.status.code()?;
    if !allowed_codes.contains(&status_code) {
        return None;
    }

    Some(output.stdout)
}

fn parse_status_entries(output: &[u8]) -> Vec<StatusEntry> {
    let mut records = output
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    let mut entries = Vec::new();

    while let Some(record) = records.next() {
        if record.len() < 4 {
            continue;
        }

        let staged = record[0] as char;
        let unstaged = record[1] as char;
        let repo_relative_path = String::from_utf8_lossy(&record[3..]).into_owned();

        // Porcelain -z puts the source after the destination for both moves
        // and copies. Only a move in the index stages a deletion there.
        let staged_rename_from = match (staged, unstaged) {
            ('R', _) => records
                .next()
                .map(|path| String::from_utf8_lossy(path).into_owned()),
            ('C', _) | (_, 'R' | 'C') => {
                records.next();
                None
            }
            _ => None,
        };

        entries.push(StatusEntry {
            repo_relative_path,
            staged_rename_from,
            staged: staged != ' ' && staged != '?',
            unstaged: unstaged != ' ' && unstaged != '?',
            untracked: staged == '?' && unstaged == '?',
        });
    }

    entries
}

fn parse_diff_stats(output: &[u8]) -> DiffStats {
    String::from_utf8_lossy(output)
        .lines()
        .fold(DiffStats::default(), |mut stats, line| {
            let mut fields = line.splitn(3, '\t');
            let additions = fields.next().and_then(|value| value.parse::<u64>().ok());
            let deletions = fields.next().and_then(|value| value.parse::<u64>().ok());
            if let (Some(additions), Some(deletions)) = (additions, deletions) {
                stats.additions = stats.additions.saturating_add(additions);
                stats.deletions = stats.deletions.saturating_add(deletions);
            }
            stats
        })
}

fn parse_file_diff_stats_for_path(output: &[u8], repo_relative_path: &str) -> FileDiffStats {
    let records = output.split(|byte| *byte == 0).collect::<Vec<_>>();
    let expected_path = repo_relative_path.as_bytes();
    let mut stats = DiffStats::default();
    let mut has_entry = false;
    let mut index = 0;

    while index < records.len() {
        let record = records[index];
        index += 1;
        if record.is_empty() {
            continue;
        }

        let mut fields = record.splitn(3, |byte| *byte == b'\t');
        let additions = fields.next().unwrap_or_default();
        let deletions = fields.next().unwrap_or_default();
        let path = fields.next().unwrap_or_default();
        let matches_path = if path.is_empty() {
            let old_path = records.get(index).copied().unwrap_or_default();
            let new_path = records.get(index + 1).copied().unwrap_or_default();
            index = index.saturating_add(2);
            old_path == expected_path || new_path == expected_path
        } else {
            path == expected_path
        };

        if !matches_path {
            continue;
        }

        let additions = std::str::from_utf8(additions)
            .ok()
            .and_then(|value| value.parse::<u64>().ok());
        let deletions = std::str::from_utf8(deletions)
            .ok()
            .and_then(|value| value.parse::<u64>().ok());
        let (Some(additions), Some(deletions)) = (additions, deletions) else {
            return FileDiffStats::Unavailable;
        };
        has_entry = true;
        stats.additions = stats.additions.saturating_add(additions);
        stats.deletions = stats.deletions.saturating_add(deletions);
    }

    if has_entry {
        FileDiffStats::Available(stats)
    } else {
        FileDiffStats::Unavailable
    }
}

fn text_file_line_count(path: &Path) -> Option<u64> {
    let metadata = path.symlink_metadata().ok()?;
    if !metadata.file_type().is_file() {
        return Some(0);
    }

    let mut file = File::open(path).ok()?;
    let mut buffer = [0; 8192];
    let mut lines = 0_u64;
    let mut has_bytes = false;
    let mut ends_with_newline = false;

    loop {
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }

        let chunk = &buffer[..read];
        if chunk.contains(&0) {
            return Some(0);
        }
        has_bytes = true;
        ends_with_newline = chunk.last() == Some(&b'\n');
        lines = lines.saturating_add(chunk.iter().filter(|byte| **byte == b'\n').count() as u64);
    }

    Some(lines.saturating_add(u64::from(has_bytes && !ends_with_newline)))
}

fn parse_log_entries(output: &[u8]) -> Vec<LogEntry> {
    String::from_utf8_lossy(output)
        .split('\x1e')
        .filter_map(parse_log_entry)
        .collect()
}

fn parse_log_entry(record: &str) -> Option<LogEntry> {
    let record = record.trim_start_matches('\n').trim_end_matches('\n');
    if record.is_empty() {
        return None;
    }

    let mut parts = record.splitn(7, '\x1f');
    let sha = parts.next()?.to_string();
    let short_sha = parts.next()?.to_string();
    let author_name = parts.next()?.to_string();
    let author_email = parts.next()?.to_string();
    let author_time_ms = parts.next()?.parse::<u64>().ok()? * 1000;
    let subject = parts.next()?.to_string();
    let body = parts
        .next()
        .unwrap_or("")
        .trim_end_matches('\n')
        .to_string();

    Some(LogEntry {
        sha,
        short_sha,
        subject,
        body,
        author_name,
        author_email,
        author_time_ms,
    })
}

fn parse_commit_files(output: &[u8]) -> Vec<CommitFile> {
    String::from_utf8_lossy(output)
        .lines()
        .filter_map(parse_commit_file)
        .collect()
}

fn parse_branch_refs(output: &[u8]) -> Vec<BranchRef> {
    let mut refs = String::from_utf8_lossy(output)
        .lines()
        .filter_map(parse_branch_ref)
        .collect::<Vec<_>>();
    refs.sort_by(|left, right| {
        branch_ref_sort_key(&left.kind)
            .cmp(&branch_ref_sort_key(&right.kind))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });

    refs
}

fn parse_branch_ref(line: &str) -> Option<BranchRef> {
    let (full_ref, short_ref) = line.split_once('\t')?;
    let kind = if full_ref.starts_with("refs/heads/") {
        BranchRefKind::Local
    } else if full_ref.starts_with("refs/remotes/") {
        BranchRefKind::Remote
    } else {
        return None;
    };

    let name = short_ref.trim();
    if name.is_empty() || name.ends_with("/HEAD") {
        return None;
    }

    Some(BranchRef {
        name: name.to_string(),
        kind,
    })
}

fn branch_ref_sort_key(kind: &BranchRefKind) -> u8 {
    match kind {
        BranchRefKind::Head => 0,
        BranchRefKind::Local => 1,
        BranchRefKind::Remote => 2,
    }
}

fn parse_commit_file(line: &str) -> Option<CommitFile> {
    let mut parts = line.split('\t');
    let raw_status = parts.next()?;
    let first_path = parts.next()?;
    let status = raw_status.chars().next()?.to_string();
    let repo_relative_path = if matches!(status.as_str(), "R" | "C") {
        parts.next().unwrap_or(first_path)
    } else {
        first_path
    };

    Some(CommitFile {
        repo_relative_path: repo_relative_path.to_string(),
        status,
    })
}

/// Reads `--name-status -z` records: a status, then its path, or the old and
/// new paths of a rename or copy.
fn parse_name_status(output: &[u8]) -> Vec<CommitFile> {
    let mut records = output.split(|byte| *byte == 0).map(String::from_utf8_lossy);
    let mut files = Vec::new();
    while let Some(raw_status) = records.next() {
        let Some(status) = raw_status.chars().next().map(String::from) else {
            continue;
        };
        let Some(mut path) = records.next() else {
            break;
        };
        if matches!(status.as_str(), "R" | "C") {
            path = records.next().unwrap_or(path);
        }
        files.push(CommitFile {
            repo_relative_path: path.into_owned(),
            status,
        });
    }
    files
}

/// The id of the new side a patch names in its `index <old>..<new>` line.
fn new_side_id(patch: &str) -> Option<&str> {
    let ids = patch.lines().find_map(|line| line.strip_prefix("index "))?;
    let (_, new_side) = ids.split_once("..")?;
    new_side.split(' ').next()
}

/// Reads the hunk headers of a patch without context, `@@ -a,b +c,d @@`,
/// where a count left out is 1.
fn parse_line_changes(patch: &str) -> LineChanges {
    let mut changes = LineChanges::default();
    for header in patch.lines().filter_map(|line| line.strip_prefix("@@ -")) {
        let mut ranges = header.split(' ');
        let removed = ranges.next().and_then(hunk_range);
        let added = ranges
            .next()
            .and_then(|range| range.strip_prefix('+'))
            .and_then(hunk_range);
        let (Some((_, removed)), Some((first, added))) = (removed, added) else {
            continue;
        };

        if added > 0 {
            changes.added.push((first, first + added - 1));
        }
        // A hunk that adds nothing names the line its removal follows; one
        // that adds lines names the first of them.
        if removed > 0 {
            changes
                .removed_after
                .push(if added == 0 { first } else { first - 1 });
        }
    }
    changes
}

fn hunk_range(range: &str) -> Option<(u64, u64)> {
    match range.split_once(',') {
        Some((first, count)) => Some((first.parse().ok()?, count.parse().ok()?)),
        None => Some((range.parse().ok()?, 1)),
    }
}

/// Every line of a file compared with nothing, counted as git counts them: a
/// last line without a newline is still a line.
fn all_lines_added(contents: &[u8]) -> LineChanges {
    let newlines = contents.iter().filter(|byte| **byte == b'\n').count() as u64;
    let lines = newlines + u64::from(contents.last().is_some_and(|byte| *byte != b'\n'));
    LineChanges {
        added: if lines > 0 {
            vec![(1, lines)]
        } else {
            Vec::new()
        },
        removed_after: Vec::new(),
    }
}

/// Reads the first raw record of a `--raw -z` diff: each side's blob id, where
/// an id of only zeros names no blob. On the new side that is the working tree
/// file, unless the file is gone. A diff with no record changed nothing.
fn parse_file_versions(output: &[u8]) -> FileVersions {
    let header = output
        .split(|byte| *byte == 0)
        .next()
        .map(String::from_utf8_lossy)
        .unwrap_or_default();
    let fields = header
        .strip_prefix(':')
        .map(|header| header.split(' ').collect::<Vec<_>>())
        .unwrap_or_default();
    let [_, _, old_id, new_id, status] = fields[..] else {
        return FileVersions {
            before: None,
            after: None,
        };
    };
    let blob = |id: &str| {
        (!id.bytes().all(|byte| byte == b'0')).then(|| FileVersion::Blob(id.to_string()))
    };
    FileVersions {
        before: blob(old_id),
        after: blob(new_id)
            .or_else(|| (!status.starts_with('D')).then_some(FileVersion::WorkingTree)),
    }
}

/// A full object id: SHA-1 or SHA-256 in hexadecimal.
fn normalize_object_id(object_id: &str) -> Option<&str> {
    let valid_length = matches!(object_id.len(), 40 | 64);
    let valid_chars = object_id.bytes().all(|byte| byte.is_ascii_hexdigit());
    (valid_length && valid_chars).then_some(object_id)
}

fn normalize_commit_sha(commit_sha: &str) -> Option<&str> {
    let commit_sha = commit_sha.trim();
    let valid_length = (4..=64).contains(&commit_sha.len());
    let valid_chars = commit_sha.bytes().all(|byte| byte.is_ascii_hexdigit());

    (valid_length && valid_chars).then_some(commit_sha)
}

#[cfg(test)]
mod tests {
    use std::{fs, process::Command};

    use super::*;

    #[test]
    fn detects_repository_root_and_dirty_state() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("new.txt"), "hello").unwrap();

        let repository = repository_for(temp.path()).unwrap();

        assert_eq!(repository.root, temp.path().canonicalize().unwrap());
        assert!(repository.branch.is_some());
        assert!(is_dirty(&repository));
    }

    #[test]
    fn resolves_linked_worktree_git_and_common_directories() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repository_root = temp.path().join("repository");
        let linked_root = temp.path().join("linked");
        fs::create_dir(&repository_root).unwrap();
        git(&repository_root, &["init"]);
        fs::write(repository_root.join("tracked.txt"), "tracked\n").unwrap();
        git(&repository_root, &["add", "tracked.txt"]);
        commit(&repository_root, "Initial commit");
        let linked = linked_root.to_string_lossy().into_owned();
        git(
            &repository_root,
            &["worktree", "add", "-b", "linked", &linked],
        );

        let repository = repository_for(&linked_root).unwrap();
        let metadata = repository_metadata_paths(&repository).unwrap();
        let common_dir = repository_root.join(".git").canonicalize().unwrap();

        assert_eq!(metadata.common_dir, common_dir);
        assert_ne!(metadata.git_dir, metadata.common_dir);
        assert!(
            metadata
                .git_dir
                .starts_with(metadata.common_dir.join("worktrees"))
        );
    }

    #[test]
    fn parses_porcelain_z_status_entries() {
        let entries = parse_status_entries(b" M src/main.rs\0?? notes/todo.md\0");

        assert_eq!(
            entries,
            vec![
                StatusEntry {
                    repo_relative_path: "src/main.rs".to_string(),
                    staged_rename_from: None,
                    staged: false,
                    unstaged: true,
                    untracked: false,
                },
                StatusEntry {
                    repo_relative_path: "notes/todo.md".to_string(),
                    staged_rename_from: None,
                    staged: false,
                    unstaged: false,
                    untracked: true,
                },
            ]
        );
    }

    #[test]
    fn porcelain_keeps_the_source_only_for_a_staged_rename() {
        let entries =
            parse_status_entries(b"RM moved.rs\0old name.rs\0 R renamed.rs\0old.rs\0 M next.rs\0");
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].repo_relative_path, "moved.rs");
        assert_eq!(
            entries[0].staged_rename_from.as_deref(),
            Some("old name.rs")
        );
        assert_eq!(entries[1].repo_relative_path, "renamed.rs");
        assert_eq!(entries[1].staged_rename_from, None);
        assert_eq!(entries[2].repo_relative_path, "next.rs");
    }

    #[test]
    fn porcelain_copies_consume_their_source_before_the_next_status() {
        let entries = parse_status_entries(
            b"C  staged.rs\0original.rs\0 C unstaged.rs\0source.rs\0 M next.rs\0",
        );
        let paths: Vec<_> = entries
            .iter()
            .map(|entry| entry.repo_relative_path.as_str())
            .collect();
        assert_eq!(paths, ["staged.rs", "unstaged.rs", "next.rs"]);
        assert!(
            entries
                .iter()
                .all(|entry| entry.staged_rename_from.is_none())
        );
    }

    #[test]
    fn parses_text_numstat_and_skips_binary_entries() {
        let stats =
            parse_diff_stats(b"12\t3\tsrc/main.rs\n-\t-\tassets/image.png\n4\t0\tREADME.md\n");

        assert_eq!(
            stats,
            DiffStats {
                additions: 16,
                deletions: 3,
            }
        );
    }

    #[test]
    fn parses_available_and_unavailable_file_numstat() {
        assert_eq!(
            parse_file_diff_stats_for_path(
                b"2\t1\tsrc/main.rs\0-\t-\tassets/image.png\0",
                "src/main.rs",
            ),
            FileDiffStats::Available(DiffStats {
                additions: 2,
                deletions: 1,
            })
        );
        assert_eq!(
            parse_file_diff_stats_for_path(b"0\t0\t\0old-name.txt\0new-name.txt\0", "new-name.txt",),
            FileDiffStats::Available(DiffStats {
                additions: 0,
                deletions: 0,
            })
        );
        assert_eq!(
            parse_file_diff_stats_for_path(
                b"2\t1\tsrc/main.rs\0-\t-\tassets/image.png\0",
                "assets/image.png",
            ),
            FileDiffStats::Unavailable
        );
        assert_eq!(
            parse_file_diff_stats_for_path(b"", "missing.txt"),
            FileDiffStats::Unavailable
        );
    }

    #[test]
    fn reads_working_tree_file_stats_from_the_last_commit() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("sample.txt"), "base\nkeep\n").unwrap();
        fs::write(temp.path().join("old-name.txt"), "rename me\n").unwrap();
        git(temp.path(), &["add", "sample.txt", "old-name.txt"]);
        commit(temp.path(), "Add samples");

        fs::write(temp.path().join("sample.txt"), "staged\nkeep\n").unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        fs::write(temp.path().join("sample.txt"), "unstaged\nkeep\nextra\n").unwrap();
        fs::write(temp.path().join("untracked.txt"), "first\nsecond").unwrap();
        fs::write(temp.path().join("binary.dat"), b"before\0after\n").unwrap();
        git(temp.path(), &["mv", "old-name.txt", "new-name.txt"]);

        let repository = repository_for(temp.path()).unwrap();
        let head = diff_base(&repository, "HEAD").unwrap();
        // The staged and the unstaged edit count together.
        assert_eq!(
            diff_stats(&repository, &head, "sample.txt", false),
            Some(FileDiffStats::Available(DiffStats {
                additions: 2,
                deletions: 1,
            }))
        );
        assert_eq!(
            diff_stats(&repository, &head, "untracked.txt", true),
            Some(FileDiffStats::Available(DiffStats {
                additions: 2,
                deletions: 0,
            }))
        );
        assert_eq!(
            diff_stats(&repository, &head, "binary.dat", true),
            Some(FileDiffStats::Unavailable)
        );
        assert_eq!(
            diff_stats(&repository, &head, "new-name.txt", false),
            Some(FileDiffStats::Available(DiffStats {
                additions: 0,
                deletions: 0,
            }))
        );
    }

    #[test]
    fn reads_rename_aware_commit_and_compare_file_stats() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("old-name.txt"), "rename me\n").unwrap();
        git(temp.path(), &["add", "old-name.txt"]);
        commit(temp.path(), "Add old name");
        git(
            temp.path(),
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        );
        git(temp.path(), &["checkout", "-b", "feature/rename"]);
        git(temp.path(), &["mv", "old-name.txt", "new-name.txt"]);
        commit(temp.path(), "Rename sample");

        let repository = repository_for(temp.path()).unwrap();
        let rename_commit = log_entries(&repository, 1, 1).unwrap()[0].sha.clone();
        let refs = compare_refs(&repository, Some("origin/main"), Some("feature/rename")).unwrap();
        let expected = Some(FileDiffStats::Available(DiffStats {
            additions: 0,
            deletions: 0,
        }));

        assert_eq!(
            commit_diff_stats(&repository, &rename_commit, "new-name.txt"),
            expected
        );
        assert_eq!(
            compare_diff_stats(&repository, &refs, "new-name.txt"),
            expected
        );
    }

    #[test]
    fn counts_working_tree_changes_and_untracked_text_lines() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("tracked.txt"), "old\nkeep\n").unwrap();
        git(temp.path(), &["add", "tracked.txt"]);
        commit(temp.path(), "Add tracked file");

        fs::write(
            temp.path().join("tracked.txt"),
            "new\nkeep\nadded tracked line\n",
        )
        .unwrap();
        fs::write(temp.path().join("untracked.txt"), "first\nsecond").unwrap();
        fs::write(temp.path().join("binary.dat"), b"before\0after\n").unwrap();

        let repository = repository_for(temp.path()).unwrap();
        let head = diff_base(&repository, "HEAD").unwrap();
        let untracked = untracked_paths(&repository).unwrap();
        let stats = changed_stats(&repository, &head, &untracked).unwrap();

        assert_eq!(
            stats,
            DiffStats {
                additions: 4,
                deletions: 1,
            }
        );
    }

    #[test]
    fn resolves_the_commit_each_scope_compares_with() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        git(root, &["init", "-b", "main"]);
        let repository = repository_for(root).unwrap();
        let empty_tree = run_git(root, &["hash-object", "-t", "tree", "/dev/null"]).unwrap();
        assert_eq!(
            diff_base(&repository, "HEAD"),
            Some(DiffBase {
                name: "HEAD".to_string(),
                commit: empty_tree,
            })
        );

        fs::write(root.join("sample.txt"), "base\n").unwrap();
        git(root, &["add", "sample.txt"]);
        commit(root, "Add sample");
        let first = object_id(root, "HEAD");
        git(root, &["checkout", "-b", "feature"]);
        fs::write(root.join("sample.txt"), "feature\n").unwrap();
        git(root, &["add", "sample.txt"]);
        commit(root, "Change sample");
        let second = object_id(root, "HEAD");

        assert_eq!(diff_base(&repository, "HEAD").unwrap().commit, second);
        assert_eq!(
            diff_base(&repository, "main"),
            Some(DiffBase {
                name: "main".to_string(),
                commit: first,
            })
        );
        assert_eq!(diff_base(&repository, "missing"), None);
        assert_eq!(diff_base(&repository, "--output=x"), None);
    }

    #[test]
    fn lists_each_changed_file_with_its_letter_since_the_base() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        git(root, &["init"]);
        for name in ["both.txt", "moved.txt", "staged-then-gone.txt"] {
            fs::write(root.join(name), format!("{name}\n")).unwrap();
        }
        fs::write(root.join(".gitignore"), "ignored.log\n").unwrap();
        git(root, &["add", "."]);
        commit(root, "Add files");

        fs::write(root.join("both.txt"), "staged\n").unwrap();
        git(root, &["add", "both.txt"]);
        fs::write(root.join("both.txt"), "staged\nunstaged\n").unwrap();
        fs::write(root.join("added.txt"), "added\n").unwrap();
        git(root, &["add", "added.txt"]);
        fs::write(root.join("added.txt"), "added\nedited\n").unwrap();
        git(root, &["mv", "moved.txt", "renamed.txt"]);
        fs::write(root.join("renamed.txt"), "moved.txt\nedited\n").unwrap();
        fs::write(root.join("staged-then-gone.txt"), "changed\n").unwrap();
        git(root, &["add", "staged-then-gone.txt"]);
        fs::remove_file(root.join("staged-then-gone.txt")).unwrap();
        fs::write(root.join("added-then-gone.txt"), "brief\n").unwrap();
        git(root, &["add", "added-then-gone.txt"]);
        fs::remove_file(root.join("added-then-gone.txt")).unwrap();
        fs::write(root.join("untracked.txt"), "new\n").unwrap();
        fs::write(root.join("ignored.log"), "ignored\n").unwrap();

        let repository = repository_for(root).unwrap();
        let head = diff_base(&repository, "HEAD").unwrap();
        let mut letters = changed_files(&repository, &head)
            .unwrap()
            .into_iter()
            .map(|file| (file.repo_relative_path, file.status))
            .collect::<Vec<_>>();
        letters.sort();

        // git status names these AM, MM, RM, MD, and AD; a file added and
        // then removed from disk is no change from the last commit.
        assert_eq!(
            letters,
            [
                ("added.txt", "A"),
                ("both.txt", "M"),
                ("renamed.txt", "R"),
                ("staged-then-gone.txt", "D"),
            ]
            .map(|(path, letter)| (path.to_string(), letter.to_string()))
        );

        assert_eq!(
            untracked_paths(&repository),
            Some(vec!["untracked.txt".to_string()])
        );
        assert_eq!(is_untracked(&repository, "untracked.txt"), Some(true));
        assert_eq!(is_untracked(&repository, "ignored.log"), Some(false));
        assert_eq!(is_untracked(&repository, "both.txt"), Some(false));
    }

    #[test]
    fn reads_line_changes_for_the_contents_read() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        git(root, &["init"]);
        fs::write(root.join("sample.txt"), "1\n2\n3\n4\n5\n").unwrap();
        git(root, &["add", "sample.txt"]);
        commit(root, "Add sample");
        let repository = repository_for(root).unwrap();
        let head = diff_base(&repository, "HEAD").unwrap();
        let read = |contents: &str| {
            fs::write(root.join("sample.txt"), contents).unwrap();
            line_changes(&repository, &head, "sample.txt", false, contents.as_bytes())
        };

        assert_eq!(read("1\n2\n3\n4\n5\n"), Some(LineChanges::default()));
        // Line 1 replaced, line 3 removed, and line 6 added.
        assert_eq!(
            read("Z\n2\n4\n5\n6\n"),
            Some(LineChanges {
                added: vec![(1, 1), (5, 5)],
                removed_after: vec![0, 2],
            })
        );

        // The file git compares is not the one read.
        fs::write(root.join("sample.txt"), "changed again\n").unwrap();
        assert_eq!(
            line_changes(&repository, &head, "sample.txt", false, b"Z\n2\n4\n5\n6\n"),
            None
        );
        assert_eq!(
            line_changes(&repository, &head, "sample.txt", false, b"1\n2\n3\n4\n5\n"),
            None
        );

        assert_eq!(
            line_changes(&repository, &head, "new.txt", true, b"a\nb"),
            Some(LineChanges {
                added: vec![(1, 2)],
                removed_after: Vec::new(),
            })
        );
        assert_eq!(
            line_changes(&repository, &head, "empty.txt", true, b""),
            Some(LineChanges::default())
        );
    }

    #[test]
    fn reads_where_lines_were_added_and_removed_from_hunk_headers() {
        let patch = "diff --git a/f b/f\n\
            index 1111111..2222222 100644\n\
            --- a/f\n\
            +++ b/f\n\
            @@ -0,0 +1,2 @@\n\
            +new first\n\
            +new second\n\
            @@ -4,2 +5,0 @@ fn context\n\
            -gone\n\
            -gone\n\
            @@ -9 +8,3 @@\n\
            -old\n\
            +new\n\
            +new\n\
            +new\n\
            @@ -20,3 +23,0 @@\n";

        assert_eq!(
            parse_line_changes(patch),
            LineChanges {
                added: vec![(1, 2), (8, 10)],
                removed_after: vec![5, 7, 23],
            }
        );
        assert_eq!(new_side_id(patch), Some("2222222"));
        assert_eq!(new_side_id("diff --git a/f b/f\nold mode 100644\n"), None);
    }

    #[test]
    fn detects_ignored_paths() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join(".gitignore"), "ignored.log\nbuild/\n").unwrap();
        fs::write(temp.path().join("ignored.log"), "ignore me").unwrap();
        fs::write(temp.path().join("visible.log"), "show me").unwrap();
        fs::create_dir(temp.path().join("build")).unwrap();

        let repository = repository_for(temp.path()).unwrap();
        let ignored = ignored_paths(
            &repository,
            [
                "ignored.log".to_string(),
                "visible.log".to_string(),
                "build".to_string(),
            ],
        );

        assert!(ignored.contains("ignored.log"));
        assert!(ignored.contains("build"));
        assert!(!ignored.contains("visible.log"));
    }

    #[test]
    fn detects_large_ignored_path_batches_without_blocking_on_git_output() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join(".gitignore"), "ignored-*\n").unwrap();
        let paths = (0..5_000)
            .map(|index| format!("ignored-{index:04}.log"))
            .collect::<Vec<_>>();

        let repository = repository_for(temp.path()).unwrap();
        let ignored = ignored_paths(&repository, paths.iter().cloned());

        assert_eq!(ignored.len(), paths.len());
        assert!(paths.iter().all(|path| ignored.contains(path)));
    }

    #[test]
    fn reads_log_files_and_diff_for_commits() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("sample.txt"), "old\n").unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        commit(temp.path(), "Add sample");
        fs::write(temp.path().join("sample.txt"), "new\n").unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        commit_with_body(
            temp.path(),
            "Update sample",
            "Explain the sample update.\n\nKeep the body available.",
        );

        let repository = repository_for(temp.path()).unwrap();
        assert_eq!(log_count(&repository), Some(2));

        let log = log_entries(&repository, 1, 10).unwrap();
        assert_eq!(log[0].subject, "Update sample");
        assert_eq!(
            log[0].body,
            "Explain the sample update.\n\nKeep the body available."
        );

        let older_log = log_entries(&repository, 2, 1).unwrap();
        assert_eq!(older_log[0].subject, "Add sample");

        let files = commit_files(&repository, &log[0].sha).unwrap();
        assert_eq!(
            files,
            vec![CommitFile {
                repo_relative_path: "sample.txt".to_string(),
                status: "M".to_string(),
            }]
        );
        assert_eq!(
            commit_stats(&repository, &log[0].sha),
            Some(DiffStats {
                additions: 1,
                deletions: 1,
            })
        );

        let diff = commit_diff(&repository, &log[0].sha, "sample.txt").unwrap();
        assert!(diff.contains("-old"));
        assert!(diff.contains("+new"));
        assert_eq!(
            commit_diff_stats(&repository, &log[0].sha, "sample.txt"),
            Some(FileDiffStats::Available(DiffStats {
                additions: 1,
                deletions: 1,
            }))
        );
    }

    #[test]
    fn reads_each_diff_with_both_files_whole_as_its_context() {
        if !git_is_available() {
            return;
        }

        let lines = |changes: &[(usize, &str)]| -> String {
            (1..=20)
                .map(|n| match changes.iter().find(|(line, _)| *line == n) {
                    Some((_, text)) => format!("{text}\n"),
                    None => format!("line {n}\n"),
                })
                .collect()
        };
        let base = lines(&[]);
        let committed = lines(&[(10, "commit 10")]);
        let staged = lines(&[(2, "staged 2"), (10, "commit 10")]);
        let unstaged = lines(&[(2, "staged 2"), (10, "commit 10"), (18, "unstaged 18")]);

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init", "-b", "main"]);
        fs::write(temp.path().join("sample.txt"), &base).unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        commit(temp.path(), "Add sample");
        git(temp.path(), &["checkout", "-b", "feature"]);
        fs::write(temp.path().join("sample.txt"), &committed).unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        commit(temp.path(), "Change line 10");
        fs::write(temp.path().join("sample.txt"), &staged).unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        fs::write(temp.path().join("sample.txt"), &unstaged).unwrap();
        fs::write(temp.path().join("new.txt"), &base).unwrap();

        let repository = repository_for(temp.path()).unwrap();
        let limit = 1024 * 1024;
        let head = run_git(temp.path(), &["rev-parse", "HEAD"]).unwrap();
        let refs = compare_refs(&repository, Some("main"), Some("feature")).unwrap();

        let since_head = diff_base(&repository, "HEAD").unwrap();
        let since_main = diff_base(&repository, "main").unwrap();

        let head_diff =
            whole_file_diff(&repository, &since_head, "sample.txt", false, limit).unwrap();
        let branch_diff =
            whole_file_diff(&repository, &since_main, "sample.txt", false, limit).unwrap();
        let untracked_diff =
            whole_file_diff(&repository, &since_head, "new.txt", true, limit).unwrap();
        let commit_diff = commit_whole_file_diff(&repository, &head, "sample.txt", limit).unwrap();
        let compare_diff =
            compare_whole_file_diff(&repository, &refs, "sample.txt", limit).unwrap();

        assert_eq!(
            whole_files(&head_diff),
            (committed.clone(), unstaged.clone())
        );
        assert_eq!(whole_files(&branch_diff), (base.clone(), unstaged));
        assert_eq!(whole_files(&untracked_diff), (String::new(), base.clone()));
        assert_eq!(whole_files(&commit_diff), (base.clone(), committed.clone()));
        assert_eq!(whole_files(&compare_diff), (base, committed));
        // Git's own context stops a few lines from lines 2 and 18.
        assert!(
            !diff(&repository, &since_head, "sample.txt", false)
                .unwrap()
                .contains("line 9\n")
        );

        let size = head_diff.len() as u64;
        assert_eq!(
            whole_file_diff(&repository, &since_head, "sample.txt", false, size).as_deref(),
            Some(head_diff.as_str())
        );
        assert_eq!(
            whole_file_diff(&repository, &since_head, "sample.txt", false, size - 1),
            None
        );
    }

    /// The old and new files a diff holds, read from its context, removed,
    /// and added lines.
    fn whole_files(diff: &str) -> (String, String) {
        let (mut old, mut new) = (String::new(), String::new());
        let body = diff
            .split_inclusive('\n')
            .skip_while(|line| !line.starts_with("@@"));
        for line in body.skip(1) {
            let text = &line[1..];
            match line.as_bytes()[0] {
                b' ' => {
                    old.push_str(text);
                    new.push_str(text);
                }
                b'-' => old.push_str(text),
                b'+' => new.push_str(text),
                _ => {}
            }
        }
        (old, new)
    }

    #[test]
    fn reads_compare_files_and_diff_between_refs() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("sample.txt"), "old\n").unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        commit(temp.path(), "Add sample");
        git(
            temp.path(),
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        );
        git(temp.path(), &["checkout", "-b", "feature/review"]);
        fs::write(temp.path().join("sample.txt"), "new\n").unwrap();
        fs::write(temp.path().join("added.txt"), "added\n").unwrap();
        git(temp.path(), &["add", "sample.txt", "added.txt"]);
        commit(temp.path(), "Update sample");

        let repository = repository_for(temp.path()).unwrap();
        let refs = compare_refs(&repository, None, None).unwrap();
        assert_eq!(refs.base, "origin/main");
        assert_eq!(refs.head, "feature/review");

        let files = compare_files(&repository, &refs).unwrap();
        assert_eq!(
            files,
            vec![
                CommitFile {
                    repo_relative_path: "added.txt".to_string(),
                    status: "A".to_string(),
                },
                CommitFile {
                    repo_relative_path: "sample.txt".to_string(),
                    status: "M".to_string(),
                },
            ]
        );
        assert_eq!(
            compare_stats(&repository, &refs),
            Some(DiffStats {
                additions: 2,
                deletions: 1,
            })
        );

        let diff = compare_diff(&repository, &refs, "sample.txt").unwrap();
        assert!(diff.contains("-old"));
        assert!(diff.contains("+new"));
        assert_eq!(
            compare_diff_stats(&repository, &refs, "sample.txt"),
            Some(FileDiffStats::Available(DiffStats {
                additions: 1,
                deletions: 1,
            }))
        );
    }

    #[test]
    fn parses_renamed_commit_file_paths() {
        let files = parse_commit_files(b"R100\told.txt\tnew.txt\n");

        assert_eq!(
            files,
            vec![CommitFile {
                repo_relative_path: "new.txt".to_string(),
                status: "R".to_string(),
            }]
        );
    }

    #[test]
    fn normalizes_compare_refs_with_hashes() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        let repository = repository_for(temp.path()).unwrap();

        assert_eq!(
            normalize_compare_ref(
                &repository,
                "origin/codex/complete-pr-#1599-work-on-main-branch"
            ),
            Some("origin/codex/complete-pr-#1599-work-on-main-branch".to_string())
        );
    }

    #[test]
    fn normalizes_compare_refs_with_git_branch_rules() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        let repository = repository_for(temp.path()).unwrap();

        for ref_name in [
            "feature/foo+bar",
            "feature/foo=bar",
            "feature/foo,bar",
            "feature/foo#bar",
        ] {
            assert_eq!(
                normalize_compare_ref(&repository, ref_name),
                Some(ref_name.to_string())
            );
        }

        for ref_name in ["-bad", "feature/foo..bar", "feature/foo@{bar"] {
            assert_eq!(normalize_compare_ref(&repository, ref_name), None);
        }
    }

    #[test]
    fn lists_head_ref_for_detached_compare_state() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("sample.txt"), "hello\n").unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        commit(temp.path(), "Add sample");
        git(temp.path(), &["checkout", "--detach", "HEAD"]);

        let repository = repository_for(temp.path()).unwrap();
        assert_eq!(current_compare_ref(&repository).as_deref(), Some("HEAD"));

        let refs = branch_refs(&repository).unwrap();
        assert!(
            refs.iter()
                .any(|branch_ref| branch_ref.name == "HEAD"
                    && branch_ref.kind == BranchRefKind::Head)
        );
    }

    #[test]
    fn prefers_the_resolved_origin_head_as_the_default_base_ref() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init"]);
        fs::write(temp.path().join("sample.txt"), "hello\n").unwrap();
        git(temp.path(), &["add", "sample.txt"]);
        commit(temp.path(), "Add sample");
        git(temp.path(), &["branch", "-M", "main"]);
        git(
            temp.path(),
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        );
        git(
            temp.path(),
            &["update-ref", "refs/remotes/origin/release", "HEAD"],
        );
        git(
            temp.path(),
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/release",
            ],
        );

        let repository = repository_for(temp.path()).unwrap();
        assert_eq!(
            default_compare_base_ref(&repository).as_deref(),
            Some("origin/release")
        );
    }

    #[test]
    fn parses_branch_refs_without_remote_head_aliases() {
        let refs = parse_branch_refs(
            b"refs/remotes/origin/HEAD\torigin/HEAD\nrefs/heads/feature/review\tfeature/review\nrefs/remotes/origin/main\torigin/main\n",
        );

        assert_eq!(
            refs,
            vec![
                BranchRef {
                    name: "feature/review".to_string(),
                    kind: BranchRefKind::Local,
                },
                BranchRef {
                    name: "origin/main".to_string(),
                    kind: BranchRefKind::Remote,
                },
            ]
        );
    }

    #[test]
    fn selects_fetch_remote_without_treating_origin_as_required() {
        let remotes = vec!["company".to_string(), "origin".to_string()];
        assert_eq!(
            select_fetch_remote(Some("company"), &remotes),
            Ok("company".to_string())
        );
        assert_eq!(
            select_fetch_remote(None, &remotes),
            Ok("origin".to_string())
        );
        assert_eq!(
            select_fetch_remote(None, &["company".to_string()]),
            Ok("company".to_string())
        );
        assert_eq!(
            select_fetch_remote(None, &["company".to_string(), "upstream".to_string()]),
            Err(GitFetchError::RemoteAmbiguous)
        );
        assert_eq!(
            select_fetch_remote(None, &[]),
            Err(GitFetchError::RemoteNotFound)
        );
    }

    #[test]
    fn parses_remote_head_and_relationship_counts() {
        assert_eq!(
            parse_remote_head(b"ref: refs/heads/main\tHEAD\n0123456789\tHEAD\n").as_deref(),
            Some("main")
        );
        assert_eq!(parse_remote_head(b"0123456789\tHEAD\n"), None);
        assert_eq!(parse_ahead_behind("3\t2\n"), Some((3, 2)));
        assert_eq!(parse_ahead_behind("3"), None);
    }

    #[test]
    fn fetches_a_renamed_remote_default_without_changing_checkout_state() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let seed = temp.path().join("seed");
        let remote = temp.path().join("remote.git");
        let local = temp.path().join("local");
        fs::create_dir(&seed).unwrap();
        fs::create_dir(&remote).unwrap();
        git(&seed, &["init"]);
        fs::write(seed.join("base.txt"), "base\n").unwrap();
        git(&seed, &["add", "base.txt"]);
        commit(&seed, "Add base");
        git(&seed, &["branch", "-M", "main"]);
        git(&remote, &["init", "--bare"]);
        git(&remote, &["symbolic-ref", "HEAD", "refs/heads/main"]);
        git(
            &seed,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        git(&seed, &["push", "origin", "main"]);

        git(
            temp.path(),
            &["clone", remote.to_str().unwrap(), local.to_str().unwrap()],
        );
        git(&local, &["remote", "rename", "origin", "company"]);
        git(&local, &["checkout", "-b", "feature/review"]);
        fs::write(local.join("feature.txt"), "feature\n").unwrap();
        git(&local, &["add", "feature.txt"]);
        commit(&local, "Add feature");
        fs::write(local.join("base.txt"), "dirty\n").unwrap();
        fs::write(local.join("untracked.txt"), "untracked\n").unwrap();

        fs::write(seed.join("remote.txt"), "remote\n").unwrap();
        git(&seed, &["add", "remote.txt"]);
        commit(&seed, "Advance main");
        git(&seed, &["push", "origin", "main"]);

        let repository = repository_for(&local).unwrap();
        let head = run_git(&local, &["rev-parse", "HEAD"]).unwrap();
        let status = run_git(&local, &["status", "--short"]).unwrap();
        let fetch_head = local.join(".git/FETCH_HEAD");
        fs::write(&fetch_head, "existing fetch state\n").unwrap();
        let result = fetch_remote_default(&repository).unwrap();

        assert_eq!(
            result,
            GitFetchResult {
                remote: "company".to_string(),
                branch: "main".to_string(),
                reference: "company/main".to_string(),
                ahead: 1,
                behind: 1,
            }
        );
        assert_eq!(
            run_git(&local, &["rev-parse", "HEAD"]).as_deref(),
            Some(head.as_str())
        );
        assert_eq!(
            run_git(&local, &["status", "--short"]).as_deref(),
            Some(status.as_str())
        );
        assert_eq!(
            fs::read_to_string(fetch_head).unwrap(),
            "existing fetch state\n"
        );
        assert_eq!(
            run_git(&local, &["rev-parse", "company/main"]),
            run_git(&seed, &["rev-parse", "main"])
        );
    }

    #[test]
    fn fetches_an_option_like_remote_name_as_data() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let seed = temp.path().join("seed");
        let remote = temp.path().join("remote.git");
        let local = temp.path().join("local");
        fs::create_dir(&seed).unwrap();
        fs::create_dir(&remote).unwrap();
        git(&seed, &["init"]);
        fs::write(seed.join("base.txt"), "base\n").unwrap();
        git(&seed, &["add", "base.txt"]);
        commit(&seed, "Add base");
        git(&seed, &["branch", "-M", "main"]);
        git(&remote, &["init", "--bare"]);
        git(&remote, &["symbolic-ref", "HEAD", "refs/heads/main"]);
        git(
            &seed,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        git(&seed, &["push", "origin", "main"]);
        git(
            temp.path(),
            &["clone", remote.to_str().unwrap(), local.to_str().unwrap()],
        );
        git(
            &local,
            &[
                "config",
                "--rename-section",
                "remote.origin",
                "remote.-company",
            ],
        );
        git(&local, &["config", "branch.main.remote", "-company"]);

        let repository = repository_for(&local).unwrap();
        let result = fetch_remote_default(&repository).unwrap();
        assert_eq!(result.remote, "-company");
        assert_eq!(result.branch, "main");
        assert_eq!(result.ahead, 0);
        assert_eq!(result.behind, 0);
        assert_eq!(
            run_git(&local, &["rev-parse", "refs/remotes/-company/main"]),
            run_git(&seed, &["rev-parse", "main"])
        );
    }

    #[test]
    fn reads_the_versions_each_diff_compares() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        git(root, &["init"]);
        for (name, contents) in [
            ("kept.png", "kept"),
            ("changed.png", "old"),
            ("gone.png", "gone"),
            ("moved.png", "moved"),
        ] {
            fs::write(root.join(name), contents).unwrap();
        }
        git(root, &["add", "."]);
        commit(root, "Add pictures");
        git(root, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        let repository = repository_for(root).unwrap();
        let blob = |object: &str| Some(FileVersion::Blob(object_id(root, object)));
        let versions = |before, after| Some(FileVersions { before, after });
        let old = blob("HEAD:changed.png");

        fs::write(root.join("changed.png"), "new").unwrap();
        fs::remove_file(root.join("gone.png")).unwrap();
        fs::write(root.join("fresh.png"), "fresh").unwrap();
        let since_head = diff_base(&repository, "HEAD").unwrap();
        assert_eq!(
            diff_versions(&repository, &since_head, "changed.png", false),
            versions(old.clone(), Some(FileVersion::WorkingTree))
        );
        assert_eq!(
            diff_versions(&repository, &since_head, "gone.png", false),
            versions(blob("HEAD:gone.png"), None)
        );
        assert_eq!(
            diff_versions(&repository, &since_head, "fresh.png", true),
            versions(None, Some(FileVersion::WorkingTree))
        );
        assert_eq!(
            diff_versions(&repository, &since_head, "kept.png", false),
            versions(None, None)
        );

        // A staged file the working tree still matches is named by the blob
        // git keeps for it.
        git(root, &["add", "changed.png"]);
        git(root, &["mv", "moved.png", "renamed.png"]);
        let staged = blob(":changed.png");
        assert_eq!(
            diff_versions(&repository, &since_head, "changed.png", false),
            versions(old.clone(), staged.clone())
        );
        // The diff names one path, so a renamed file reads as added.
        assert_eq!(
            diff_versions(&repository, &since_head, "renamed.png", false),
            versions(None, blob(":renamed.png"))
        );

        commit(root, "Change pictures");
        let sha = object_id(root, "HEAD");
        let refs = CompareRefs {
            base: "origin/main".to_string(),
            head: "HEAD".to_string(),
        };
        assert_eq!(
            commit_diff_versions(&repository, &sha, "changed.png"),
            versions(old.clone(), staged.clone())
        );
        assert_eq!(
            compare_diff_versions(&repository, &refs, "changed.png"),
            versions(old.clone(), staged)
        );

        fs::write(root.join("changed.png"), "newer").unwrap();
        let since_main = diff_base(&repository, "origin/main").unwrap();
        assert_eq!(
            diff_versions(&repository, &since_main, "changed.png", false),
            versions(old, Some(FileVersion::WorkingTree))
        );
        assert_eq!(
            commit_diff_versions(&repository, "not a sha", "changed.png"),
            None
        );
    }

    #[test]
    fn reads_a_blob_whole_or_in_part() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        git(root, &["init"]);
        fs::write(root.join("digits.png"), "0123456789").unwrap();
        git(root, &["add", "digits.png"]);
        commit(root, "Add digits");
        let repository = repository_for(root).unwrap();
        let id = object_id(root, "HEAD:digits.png");

        assert_eq!(blob_size(&repository, &id), Some(10));
        assert_eq!(
            read_blob(&repository, &id, 10).as_deref(),
            Some(&b"0123456789"[..])
        );
        assert_eq!(read_blob(&repository, &id, 9), None);

        for (first, last, part) in [(0, 3, &b"0123"[..]), (4, 6, b"456"), (7, 9, b"789")] {
            assert_eq!(
                read_blob_part(&repository, &id, first, last).as_deref(),
                Some(part)
            );
        }
        assert_eq!(read_blob_part(&repository, &id, 8, 10), None);
        assert_eq!(read_blob_part(&repository, &id, 5, 4), None);

        for not_a_blob in [
            object_id(root, "HEAD^{tree}"),
            "0".repeat(40),
            "HEAD".to_string(),
            "--batch".to_string(),
        ] {
            assert_eq!(blob_size(&repository, &not_a_blob), None, "{not_a_blob}");
        }
        assert_eq!(read_blob_part(&repository, "--batch", 0, 1), None);
    }

    #[test]
    fn a_raw_diff_without_a_record_changed_nothing() {
        assert_eq!(
            parse_file_versions(b""),
            FileVersions {
                before: None,
                after: None
            }
        );
    }

    fn object_id(path: &Path, object: &str) -> String {
        let output = Command::new("git")
            .arg("-C")
            .arg(path)
            .args(["rev-parse", object])
            .output()
            .unwrap();
        assert!(output.status.success(), "{object}");
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    }

    fn git_is_available() -> bool {
        Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    fn git(path: &Path, args: &[&str]) {
        let output = Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn commit(path: &Path, message: &str) {
        git(
            path,
            &[
                "-c",
                "user.name=Caffold Test",
                "-c",
                "user.email=caffold@example.test",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-m",
                message,
            ],
        );
    }

    fn commit_with_body(path: &Path, subject: &str, body: &str) {
        git(
            path,
            &[
                "-c",
                "user.name=Caffold Test",
                "-c",
                "user.email=caffold@example.test",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-m",
                subject,
                "-m",
                body,
            ],
        );
    }
}

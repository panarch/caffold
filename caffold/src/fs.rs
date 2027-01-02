mod github;
mod read;
mod syntax;

use std::{
    collections::{BTreeSet, HashMap},
    env, fs, io,
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use thiserror::Error;

use crate::git;

pub use github::{
    GithubIssueDetail, GithubIssueResponse, GithubIssueSummary, GithubIssuesResponse,
    GithubPullComment, GithubPullCommit, GithubPullDetail, GithubPullFile, GithubPullFileResponse,
    GithubPullFilesResponse, GithubPullHeadResponse, GithubPullRepositoryInfo, GithubPullResponse,
    GithubPullReview, GithubPullSummary, GithubPullsResponse, GithubRepositoryInfo,
    GithubStatusResponse,
};
pub use read::{FileBody, FileBytes, FileResponse, MAX_FILE_BYTES, MAX_IMAGE_BYTES, OpenedBinary};

#[derive(Debug, Clone)]
pub struct RootedFs {
    root: PathBuf,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ListResponse {
    pub root: String,
    pub path: String,
    pub entries: Vec<DirectoryEntry>,
    pub git: Option<DirectoryGitInfo>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub is_symlink: bool,
    pub supported: bool,
    pub git_ignored: bool,
    pub size: Option<u64>,
    pub modified_ms: Option<u64>,
    pub git: Option<EntryGitInfo>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryGitInfo {
    pub root_path: String,
    pub branch: Option<String>,
    pub dirty: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EntryGitInfo {
    pub is_repo_root: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Directory,
    File,
    Symlink,
    Other,
}

#[derive(Debug)]
pub struct DownloadFile {
    pub name: String,
    pub size: u64,
    pub modified: Option<SystemTime>,
    pub file: fs::File,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResponse {
    pub repository: DirectoryGitInfo,
    pub files: Vec<GitChangedFile>,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitLogResponse {
    pub repository: DirectoryGitInfo,
    pub commits: Vec<GitCommitSummary>,
    pub page: usize,
    pub per_page: usize,
    pub total_commits: usize,
    pub total_pages: usize,
    pub has_previous: bool,
    pub has_next: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFetchResponse {
    pub repository: DirectoryGitInfo,
    pub remote: String,
    pub branch: String,
    pub reference: String,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResponse {
    pub repository: DirectoryGitInfo,
    pub commit: GitCommitSummary,
    pub files: Vec<GitCommitFile>,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCompareResponse {
    pub repository: DirectoryGitInfo,
    pub base_ref: String,
    pub head_ref: String,
    pub files: Vec<GitCompareFile>,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitRefsResponse {
    pub repository: DirectoryGitInfo,
    pub refs: Vec<GitRef>,
    pub current_ref: Option<String>,
    pub default_base_ref: Option<String>,
    pub default_head_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitSummary {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    pub body: String,
    pub author_name: String,
    pub author_email: String,
    pub author_time_ms: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
    pub path: String,
    pub repo_relative_path: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCompareFile {
    pub path: String,
    pub repo_relative_path: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitRef {
    pub name: String,
    pub kind: GitRefKind,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GitRefKind {
    Head,
    Local,
    Remote,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitChangedFile {
    pub path: String,
    pub repo_relative_path: String,
    pub status: String,
    pub category: GitChangeCategory,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GitChangeCategory {
    Staged,
    Unstaged,
    Untracked,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffResponse {
    pub repository: DirectoryGitInfo,
    pub path: String,
    pub repo_relative_path: String,
    pub kind: String,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
    pub diff: String,
    /// The language of the current file in a working tree text diff.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// Colored spans for each line of `diff`; see `syntax::diff_syntax_spans`.
    pub syntax_spans: Option<Vec<Option<syntax::LineSpans>>>,
}

/// The two sides a file's diff compares, for a viewer that draws each side
/// itself. A side is absent where the file does not exist.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffVersionsResponse {
    pub repository: DirectoryGitInfo,
    pub path: String,
    pub repo_relative_path: String,
    pub kind: String,
    pub before: Option<GitFileVersion>,
    pub after: Option<GitFileVersion>,
}

/// A blob git keeps, read through `/api/git/blob`, or the file on disk.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "source", rename_all = "camelCase")]
pub enum GitFileVersion {
    Blob { oid: String },
    WorkingTree,
}

impl From<git::FileVersion> for GitFileVersion {
    fn from(version: git::FileVersion) -> Self {
        match version {
            git::FileVersion::Blob(oid) => Self::Blob { oid },
            git::FileVersion::WorkingTree => Self::WorkingTree,
        }
    }
}

#[derive(Debug, Error)]
pub enum FsError {
    #[error("root path is not accessible: {path}")]
    RootUnavailable {
        path: PathBuf,
        #[source]
        source: io::Error,
    },
    #[error("root path is not a directory: {path}")]
    RootNotDirectory { path: PathBuf },
    #[error("path escapes browsing root")]
    PathEscapesRoot,
    #[error("path was not found: {path}")]
    NotFound { path: String },
    #[error("path is not a directory: {path}")]
    NotDirectory { path: String },
    #[error("path is a directory, not a file: {path}")]
    IsDirectory { path: String },
    #[error("path is not a regular file: {path}")]
    NotFile { path: String },
    #[error("file is too large: {path} ({size} bytes, limit {limit} bytes)")]
    FileTooLarge { path: String, size: u64, limit: u64 },
    #[error("binary-looking files are not supported: {path}")]
    BinaryFile { path: String },
    #[error("invalid UTF-8 files are not supported: {path}")]
    InvalidUtf8 { path: String },
    #[error("image preview is not supported for this file type: {path}")]
    UnsupportedImage { path: String },
    #[error("document preview is not supported for this file type: {path}")]
    UnsupportedDocument { path: String },
    #[error("path is not inside a Git repository: {path}")]
    GitRepositoryNotFound { path: String },
    #[error("git command failed while trying to {action}: {path}")]
    GitCommandFailed { action: &'static str, path: String },
    #[error("no Git fetch remote is configured for: {path}")]
    GitRemoteNotFound { path: String },
    #[error("multiple Git fetch remotes are configured for: {path}")]
    GitRemoteAmbiguous { path: String },
    #[error("the default branch is unavailable for Git remote: {remote}")]
    GitRemoteHeadUnavailable { remote: String },
    #[error("Git fetch failed for {remote}/{branch}")]
    GitFetchFailed { remote: String, branch: String },
    #[error("path is not inside a GitHub repository: {path}")]
    GithubRepositoryNotFound { path: String },
    #[error("GitHub is unavailable for {action}: {path}")]
    GithubUnavailable { action: &'static str, path: String },
    #[error("GitHub CLI command failed while trying to {action}: {path}")]
    GithubCommandFailed { action: &'static str, path: String },
    #[error("invalid pull request head OID: {oid}")]
    InvalidGithubPullHeadOid { oid: String },
    #[error("pull request head is unavailable: {path}")]
    GithubPullHeadUnavailable { path: String },
    #[error("pull request head moved from {expected} to {actual}")]
    GithubPullHeadStale { expected: String, actual: String },
    #[error("pull request base repository changed from {expected} to {actual}")]
    GithubPullRepositoryMismatch { expected: String, actual: String },
    #[error("filesystem error while trying to {action}: {path}")]
    Io {
        action: &'static str,
        path: String,
        #[source]
        source: io::Error,
    },
}

impl RootedFs {
    pub fn new(root: impl Into<PathBuf>) -> Result<Self, FsError> {
        let path = root.into();
        let root = path
            .canonicalize()
            .map_err(|source| FsError::RootUnavailable { path, source })?;

        if !root.is_dir() {
            return Err(FsError::RootNotDirectory { path: root });
        }

        Ok(Self { root })
    }

    pub fn from_home() -> Result<Self, FsError> {
        Self::new(Self::home_dir()?)
    }

    pub fn from_filesystem_root() -> Result<Self, FsError> {
        Self::new(PathBuf::from("/"))
    }

    pub fn home_dir() -> Result<PathBuf, FsError> {
        let home =
            env::var_os("HOME")
                .map(PathBuf::from)
                .ok_or_else(|| FsError::RootUnavailable {
                    path: PathBuf::from("$HOME"),
                    source: io::Error::new(io::ErrorKind::NotFound, "HOME is not set"),
                })?;

        Ok(home)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn logical_path_for_absolute(&self, path: &Path) -> Result<String, FsError> {
        let path = path.to_path_buf();
        let canonical = path
            .canonicalize()
            .map_err(|source| FsError::RootUnavailable { path, source })?;

        if !canonical.starts_with(&self.root) {
            return Err(FsError::PathEscapesRoot);
        }

        let relative = canonical
            .strip_prefix(&self.root)
            .map_err(|_| FsError::PathEscapesRoot)?;

        Ok(relative_path_string(relative))
    }

    pub fn absolute_directory_path(&self, requested_path: &str) -> Result<PathBuf, FsError> {
        let resolved = self.resolve_existing(requested_path)?;
        if !resolved.absolute.is_dir() {
            return Err(FsError::NotDirectory {
                path: requested_path.to_string(),
            });
        }

        Ok(resolved.absolute)
    }

    pub fn list(&self, requested_path: &str) -> Result<ListResponse, FsError> {
        let resolved = self.resolve_existing(requested_path)?;
        let metadata = fs::metadata(&resolved.absolute).map_err(|source| FsError::Io {
            action: "read metadata",
            path: requested_path.to_string(),
            source,
        })?;

        if !metadata.is_dir() {
            return Err(FsError::NotDirectory {
                path: requested_path.to_string(),
            });
        }

        let repository = git::repository_for(&resolved.absolute)
            .filter(|repository| repository.root.starts_with(&self.root));
        let git = repository
            .as_ref()
            .and_then(|repository| self.git_info_for_repository(repository).ok());
        let mut entries = Vec::new();

        for entry in fs::read_dir(&resolved.absolute).map_err(|source| FsError::Io {
            action: "list directory",
            path: requested_path.to_string(),
            source,
        })? {
            let entry = entry.map_err(|source| FsError::Io {
                action: "read directory entry",
                path: requested_path.to_string(),
                source,
            })?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let logical_path = resolved.logical.join(&name);
            entries.push(self.directory_entry(name, logical_path, entry.path())?);
        }

        if let Some(repository) = repository.as_ref() {
            self.mark_git_ignored_entries(&mut entries, repository)?;
        }

        entries.sort_by(|left, right| {
            left.kind
                .cmp(&right.kind)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });

        Ok(ListResponse {
            root: self.root.display().to_string(),
            path: relative_path_string(&resolved.logical),
            entries,
            git,
        })
    }

    // A download is the file's bytes as they are, so neither the size limits
    // nor the text checks of the viewers apply to it.
    pub fn open_download(&self, requested_path: &str) -> Result<DownloadFile, FsError> {
        let resolved = self.resolve_existing(requested_path)?;
        let metadata = fs::metadata(&resolved.absolute).map_err(|source| FsError::Io {
            action: "read metadata",
            path: requested_path.to_string(),
            source,
        })?;

        if metadata.is_dir() {
            return Err(FsError::IsDirectory {
                path: requested_path.to_string(),
            });
        }

        if !metadata.is_file() {
            return Err(FsError::NotFile {
                path: requested_path.to_string(),
            });
        }

        let file = fs::File::open(&resolved.absolute).map_err(|source| FsError::Io {
            action: "open file",
            path: requested_path.to_string(),
            source,
        })?;

        Ok(DownloadFile {
            name: resolved
                .logical
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| relative_path_string(&resolved.logical)),
            size: metadata.len(),
            modified: metadata.modified().ok(),
            file,
        })
    }

    pub fn git_status(&self, requested_path: &str) -> Result<GitStatusResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let mut entries =
            git::status_entries(&repository).ok_or_else(|| FsError::GitCommandFailed {
                action: "read status",
                path: requested_path.to_string(),
            })?;

        // Status supplies staging information. Each file's letter describes
        // its change since the last commit, which its diff shows.
        let base = diff_base(&repository, "HEAD", requested_path)?;
        let changes = git::changed_files(&repository, &base)
            .ok_or_else(|| FsError::GitCommandFailed {
                action: "read changed files",
                path: requested_path.to_string(),
            })?
            .into_iter()
            .map(|file| (file.repo_relative_path, file.status))
            .collect::<HashMap<_, _>>();
        include_split_rename_deletions(&mut entries, &changes);

        let untracked = entries
            .iter()
            .filter(|entry| entry.untracked)
            .map(|entry| entry.repo_relative_path.clone())
            .collect::<Vec<_>>();
        let stats = git::changed_stats(&repository, &base, &untracked).ok_or_else(|| {
            FsError::GitCommandFailed {
                action: "read status stats",
                path: requested_path.to_string(),
            }
        })?;

        let files = entries
            .into_iter()
            .map(|entry| {
                let category = git_change_category(&entry);
                let status = if entry.untracked {
                    "A".to_string()
                } else {
                    changes
                        .get(&entry.repo_relative_path)
                        .cloned()
                        .unwrap_or_default()
                };
                GitChangedFile {
                    path: join_relative_path(&repository_info.root_path, &entry.repo_relative_path),
                    repo_relative_path: entry.repo_relative_path,
                    status,
                    category,
                    staged: entry.staged,
                    unstaged: entry.unstaged,
                    untracked: entry.untracked,
                }
            })
            .collect();

        Ok(GitStatusResponse {
            repository: repository_info,
            files,
            additions: stats.additions,
            deletions: stats.deletions,
        })
    }

    /// What the working tree changes since it left `base_ref`, or the default
    /// base: the files git compares and the untracked ones, all added.
    pub fn git_branch_changes(
        &self,
        requested_path: &str,
        base_ref: Option<&str>,
    ) -> Result<GitCompareResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let failed = |action| FsError::GitCommandFailed {
            action,
            path: requested_path.to_string(),
        };
        let base_ref = match base_ref {
            Some(base_ref) => base_ref.to_string(),
            None => {
                git::default_compare_base_ref(&repository).ok_or_else(|| failed("resolve base"))?
            }
        };
        let base = diff_base(&repository, &base_ref, requested_path)?;
        let head_ref =
            git::current_compare_ref(&repository).ok_or_else(|| failed("resolve head"))?;

        let untracked =
            git::untracked_paths(&repository).ok_or_else(|| failed("read untracked files"))?;
        let changed = git::changed_files(&repository, &base)
            .ok_or_else(|| failed("read changed files"))?
            .into_iter()
            .map(|file| (file.repo_relative_path, file.status));
        let added = untracked.iter().map(|path| (path.clone(), "A".to_string()));
        let files = changed
            .chain(added)
            .map(|(repo_relative_path, status)| GitCompareFile {
                path: join_relative_path(&repository_info.root_path, &repo_relative_path),
                repo_relative_path,
                status,
            })
            .collect();
        let stats = git::changed_stats(&repository, &base, &untracked)
            .ok_or_else(|| failed("read changed stats"))?;

        Ok(GitCompareResponse {
            repository: repository_info,
            base_ref: base.name,
            head_ref,
            files,
            additions: stats.additions,
            deletions: stats.deletions,
        })
    }

    pub fn git_log(
        &self,
        requested_path: &str,
        page: usize,
        per_page: usize,
    ) -> Result<GitLogResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;

        let per_page = per_page.clamp(1, 100);
        let requested_page = page.max(1);
        let total_commits =
            git::log_count(&repository).ok_or_else(|| FsError::GitCommandFailed {
                action: "count log",
                path: requested_path.to_string(),
            })?;
        let total_pages = if total_commits == 0 {
            0
        } else {
            total_commits.div_ceil(per_page)
        };
        let page = if total_pages == 0 {
            1
        } else {
            requested_page.min(total_pages)
        };

        let commits = git::log_entries(&repository, page, per_page)
            .ok_or_else(|| FsError::GitCommandFailed {
                action: "read log",
                path: requested_path.to_string(),
            })?
            .into_iter()
            .map(git_commit_summary)
            .collect();

        Ok(GitLogResponse {
            repository: repository_info,
            commits,
            page,
            per_page,
            total_commits,
            total_pages,
            has_previous: page > 1 && total_pages > 0,
            has_next: page < total_pages,
        })
    }

    pub fn git_fetch(&self, requested_path: &str) -> Result<GitFetchResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let fetched = git::fetch_remote_default(&repository).map_err(|error| match error {
            git::GitFetchError::RemoteNotFound => FsError::GitRemoteNotFound {
                path: requested_path.to_string(),
            },
            git::GitFetchError::RemoteAmbiguous => FsError::GitRemoteAmbiguous {
                path: requested_path.to_string(),
            },
            git::GitFetchError::RemoteHeadUnavailable { remote } => {
                FsError::GitRemoteHeadUnavailable { remote }
            }
            git::GitFetchError::FetchFailed { remote, branch } => {
                FsError::GitFetchFailed { remote, branch }
            }
            git::GitFetchError::RelationshipUnavailable => FsError::GitCommandFailed {
                action: "compare the fetched branch",
                path: requested_path.to_string(),
            },
        })?;

        Ok(GitFetchResponse {
            repository: repository_info,
            remote: fetched.remote,
            branch: fetched.branch,
            reference: fetched.reference,
            ahead: fetched.ahead,
            behind: fetched.behind,
        })
    }

    pub fn git_commit(
        &self,
        requested_path: &str,
        commit_sha: &str,
    ) -> Result<GitCommitResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let commit = git::commit_summary(&repository, commit_sha)
            .map(git_commit_summary)
            .ok_or_else(|| FsError::GitCommandFailed {
                action: "read commit",
                path: commit_sha.to_string(),
            })?;
        let files = git::commit_files(&repository, commit_sha)
            .ok_or_else(|| FsError::GitCommandFailed {
                action: "read commit files",
                path: commit_sha.to_string(),
            })?
            .into_iter()
            .map(|file| GitCommitFile {
                path: join_relative_path(&repository_info.root_path, &file.repo_relative_path),
                repo_relative_path: file.repo_relative_path,
                status: file.status,
            })
            .collect();
        let stats = git::commit_stats(&repository, commit_sha).ok_or_else(|| {
            FsError::GitCommandFailed {
                action: "read commit stats",
                path: commit_sha.to_string(),
            }
        })?;

        Ok(GitCommitResponse {
            repository: repository_info,
            commit,
            files,
            additions: stats.additions,
            deletions: stats.deletions,
        })
    }

    pub fn git_commit_diff(
        &self,
        requested_path: &str,
        commit_sha: &str,
        file_path: &str,
    ) -> Result<GitDiffResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let logical_file_path = normalize_relative_path(file_path)?;
        let logical_file_path = relative_path_string(&logical_file_path);
        let repo_relative_path = strip_repo_root(&repository_info.root_path, &logical_file_path)
            .ok_or(FsError::PathEscapesRoot)?
            .to_string();

        let diff =
            git::commit_diff(&repository, commit_sha, &repo_relative_path).ok_or_else(|| {
                FsError::GitCommandFailed {
                    action: "read commit diff",
                    path: file_path.to_string(),
                }
            })?;
        let stats = git::commit_diff_stats(&repository, commit_sha, &repo_relative_path)
            .ok_or_else(|| FsError::GitCommandFailed {
                action: "read commit diff stats",
                path: file_path.to_string(),
            })?;
        let (additions, deletions) = optional_diff_stats(stats);
        let kind = format!("commit {}", short_commit_label(commit_sha));
        let syntax_spans = git::commit_whole_file_diff(
            &repository,
            commit_sha,
            &repo_relative_path,
            MAX_FILE_BYTES,
        )
        .and_then(|whole_file| {
            syntax::diff_syntax_spans(Path::new(&repo_relative_path), &diff, &whole_file)
        });

        Ok(GitDiffResponse {
            repository: repository_info,
            path: logical_file_path,
            repo_relative_path,
            kind,
            additions,
            deletions,
            diff,
            language: None,
            syntax_spans,
        })
    }

    pub fn git_commit_diff_versions(
        &self,
        requested_path: &str,
        commit_sha: &str,
        file_path: &str,
    ) -> Result<GitDiffVersionsResponse, FsError> {
        let file = self.repository_file(requested_path, file_path)?;
        let versions =
            git::commit_diff_versions(&file.repository, commit_sha, &file.repo_relative_path)
                .ok_or_else(|| FsError::GitCommandFailed {
                    action: "read commit diff versions",
                    path: file_path.to_string(),
                })?;
        Ok(file.versions(
            format!("commit {}", short_commit_label(commit_sha)),
            versions,
        ))
    }

    pub fn git_compare(
        &self,
        requested_path: &str,
        base_ref: Option<&str>,
        head_ref: Option<&str>,
    ) -> Result<GitCompareResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let refs = git::compare_refs(&repository, base_ref, head_ref).ok_or_else(|| {
            FsError::GitCommandFailed {
                action: "resolve compare refs",
                path: requested_path.to_string(),
            }
        })?;
        let files = git::compare_files(&repository, &refs)
            .ok_or_else(|| FsError::GitCommandFailed {
                action: "read compare files",
                path: format!("{}...{}", refs.base, refs.head),
            })?
            .into_iter()
            .map(|file| GitCompareFile {
                path: join_relative_path(&repository_info.root_path, &file.repo_relative_path),
                repo_relative_path: file.repo_relative_path,
                status: file.status,
            })
            .collect();
        let stats =
            git::compare_stats(&repository, &refs).ok_or_else(|| FsError::GitCommandFailed {
                action: "read compare stats",
                path: format!("{}...{}", refs.base, refs.head),
            })?;

        Ok(GitCompareResponse {
            repository: repository_info,
            base_ref: refs.base,
            head_ref: refs.head,
            files,
            additions: stats.additions,
            deletions: stats.deletions,
        })
    }

    pub fn git_compare_diff(
        &self,
        requested_path: &str,
        base_ref: Option<&str>,
        head_ref: Option<&str>,
        file_path: &str,
    ) -> Result<GitDiffResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let refs = git::compare_refs(&repository, base_ref, head_ref).ok_or_else(|| {
            FsError::GitCommandFailed {
                action: "resolve compare refs",
                path: requested_path.to_string(),
            }
        })?;
        let logical_file_path = normalize_relative_path(file_path)?;
        let logical_file_path = relative_path_string(&logical_file_path);
        let repo_relative_path = strip_repo_root(&repository_info.root_path, &logical_file_path)
            .ok_or(FsError::PathEscapesRoot)?
            .to_string();

        let diff = git::compare_diff(&repository, &refs, &repo_relative_path).ok_or_else(|| {
            FsError::GitCommandFailed {
                action: "read compare diff",
                path: file_path.to_string(),
            }
        })?;
        let stats =
            git::compare_diff_stats(&repository, &refs, &repo_relative_path).ok_or_else(|| {
                FsError::GitCommandFailed {
                    action: "read compare diff stats",
                    path: file_path.to_string(),
                }
            })?;
        let (additions, deletions) = optional_diff_stats(stats);
        let syntax_spans =
            git::compare_whole_file_diff(&repository, &refs, &repo_relative_path, MAX_FILE_BYTES)
                .and_then(|whole_file| {
                    syntax::diff_syntax_spans(Path::new(&repo_relative_path), &diff, &whole_file)
                });

        Ok(GitDiffResponse {
            repository: repository_info,
            path: logical_file_path,
            repo_relative_path,
            kind: format!("{}...{}", refs.base, refs.head),
            additions,
            deletions,
            diff,
            language: None,
            syntax_spans,
        })
    }

    pub fn git_compare_diff_versions(
        &self,
        requested_path: &str,
        base_ref: Option<&str>,
        head_ref: Option<&str>,
        file_path: &str,
    ) -> Result<GitDiffVersionsResponse, FsError> {
        let file = self.repository_file(requested_path, file_path)?;
        let refs = git::compare_refs(&file.repository, base_ref, head_ref).ok_or_else(|| {
            FsError::GitCommandFailed {
                action: "resolve compare refs",
                path: requested_path.to_string(),
            }
        })?;
        let versions =
            git::compare_diff_versions(&file.repository, &refs, &file.repo_relative_path)
                .ok_or_else(|| FsError::GitCommandFailed {
                    action: "read compare diff versions",
                    path: file_path.to_string(),
                })?;
        Ok(file.versions(format!("{}...{}", refs.base, refs.head), versions))
    }

    pub fn git_refs(&self, requested_path: &str) -> Result<GitRefsResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let refs = git::branch_refs(&repository)
            .ok_or_else(|| FsError::GitCommandFailed {
                action: "read refs",
                path: requested_path.to_string(),
            })?
            .into_iter()
            .map(git_ref)
            .collect();

        Ok(GitRefsResponse {
            repository: repository_info,
            refs,
            current_ref: git::current_compare_ref(&repository),
            default_base_ref: git::default_compare_base_ref(&repository),
            default_head_ref: git::current_compare_ref(&repository),
        })
    }

    /// The file's diff from `base` (`HEAD` for Working Tree, the chosen base
    /// for Branch) to the working tree.
    pub fn git_diff(
        &self,
        requested_path: &str,
        file_path: &str,
        base: &str,
    ) -> Result<GitDiffResponse, FsError> {
        let file = self.repository_file(requested_path, file_path)?;
        if let Ok(canonical) = self.root.join(&file.path).canonicalize()
            && !canonical.starts_with(&file.repository.root)
        {
            return Err(FsError::PathEscapesRoot);
        }
        let failed = |action| FsError::GitCommandFailed {
            action,
            path: file_path.to_string(),
        };
        let base = diff_base(&file.repository, base, file_path)?;
        let repository = &file.repository;
        let repo_relative_path = file.repo_relative_path.as_str();
        let untracked = git::is_untracked(repository, repo_relative_path)
            .ok_or_else(|| failed("read untracked files"))?;

        let diff = git::diff(repository, &base, repo_relative_path, untracked)
            .ok_or_else(|| failed("read diff"))?;
        let stats = git::diff_stats(repository, &base, repo_relative_path, untracked)
            .ok_or_else(|| failed("read diff stats"))?;
        let (additions, deletions) = optional_diff_stats(stats);
        let path = Path::new(repo_relative_path);
        let syntax = git::whole_file_diff(
            repository,
            &base,
            repo_relative_path,
            untracked,
            MAX_FILE_BYTES,
        )
        .map(|whole_file| syntax::diff_syntax(path, &diff, &whole_file))
        .unwrap_or_default();
        // An empty added file has line counts but no hunk. Source can
        // still name its language from the path alone.
        let language = match (additions, deletions) {
            (Some(0), Some(0)) => Some(syntax::file_syntax(path, "").language),
            _ => syntax.language,
        };

        Ok(GitDiffResponse {
            repository: file.info,
            path: file.path,
            repo_relative_path: file.repo_relative_path,
            kind: base.name,
            additions,
            deletions,
            diff,
            language,
            syntax_spans: syntax.spans,
        })
    }

    pub fn git_diff_versions(
        &self,
        requested_path: &str,
        file_path: &str,
        base: &str,
    ) -> Result<GitDiffVersionsResponse, FsError> {
        let file = self.repository_file(requested_path, file_path)?;
        if let Ok(canonical) = self.root.join(&file.path).canonicalize()
            && !canonical.starts_with(&file.repository.root)
        {
            return Err(FsError::PathEscapesRoot);
        }
        let failed = |action| FsError::GitCommandFailed {
            action,
            path: file_path.to_string(),
        };
        let base = diff_base(&file.repository, base, file_path)?;
        let untracked = git::is_untracked(&file.repository, &file.repo_relative_path)
            .ok_or_else(|| failed("read untracked files"))?;
        let versions =
            git::diff_versions(&file.repository, &base, &file.repo_relative_path, untracked)
                .ok_or_else(|| failed("read diff versions"))?;
        Ok(file.versions(base.name, versions))
    }

    /// The repository `requested_path` belongs to and the file `file_path`
    /// names inside it.
    fn repository_file(
        &self,
        requested_path: &str,
        file_path: &str,
    ) -> Result<RepositoryFile, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let info = self.git_info_for_repository(&repository)?;
        let path = relative_path_string(&normalize_relative_path(file_path)?);
        let repo_relative_path = strip_repo_root(&info.root_path, &path)
            .ok_or(FsError::PathEscapesRoot)?
            .to_string();
        Ok(RepositoryFile {
            repository,
            info,
            path,
            repo_relative_path,
        })
    }

    fn resolve_existing(&self, requested_path: &str) -> Result<ResolvedPath, FsError> {
        let logical = normalize_relative_path(requested_path)?;
        let candidate = self.root.join(&logical);
        let absolute = candidate.canonicalize().map_err(|source| {
            if source.kind() == io::ErrorKind::NotFound {
                FsError::NotFound {
                    path: requested_path.to_string(),
                }
            } else {
                FsError::Io {
                    action: "resolve path",
                    path: requested_path.to_string(),
                    source,
                }
            }
        })?;

        if !absolute.starts_with(&self.root) {
            return Err(FsError::PathEscapesRoot);
        }

        Ok(ResolvedPath { logical, absolute })
    }

    fn directory_entry(
        &self,
        name: String,
        logical_path: PathBuf,
        physical_path: PathBuf,
    ) -> Result<DirectoryEntry, FsError> {
        let symlink_metadata =
            fs::symlink_metadata(&physical_path).map_err(|source| FsError::Io {
                action: "read entry metadata",
                path: relative_path_string(&logical_path),
                source,
            })?;
        let is_symlink = symlink_metadata.file_type().is_symlink();

        let target_inside_root = if is_symlink {
            physical_path
                .canonicalize()
                .map(|target| target.starts_with(&self.root))
                .unwrap_or(false)
        } else {
            true
        };

        if !target_inside_root {
            return Ok(DirectoryEntry {
                name,
                path: relative_path_string(&logical_path),
                kind: EntryKind::Symlink,
                is_symlink,
                supported: false,
                git_ignored: false,
                size: None,
                modified_ms: modified_ms(&symlink_metadata),
                git: None,
            });
        }

        let metadata = if is_symlink {
            fs::metadata(&physical_path).unwrap_or(symlink_metadata)
        } else {
            symlink_metadata
        };
        let kind = entry_kind(&metadata);
        let supported = matches!(kind, EntryKind::Directory | EntryKind::File);
        let git = (kind == EntryKind::Directory && git::has_git_marker(&physical_path))
            .then_some(EntryGitInfo { is_repo_root: true });

        Ok(DirectoryEntry {
            name,
            path: relative_path_string(&logical_path),
            kind,
            is_symlink,
            supported,
            git_ignored: false,
            size: metadata.is_file().then_some(metadata.len()),
            modified_ms: modified_ms(&metadata),
            git,
        })
    }

    fn mark_git_ignored_entries(
        &self,
        entries: &mut [DirectoryEntry],
        repository: &git::Repository,
    ) -> Result<(), FsError> {
        let repo_root = repository
            .root
            .strip_prefix(&self.root)
            .map_err(|_| FsError::PathEscapesRoot)?;
        let repo_root = relative_path_string(repo_root);
        let entry_paths = entries
            .iter()
            .filter_map(|entry| strip_repo_root(&repo_root, &entry.path))
            .map(ToString::to_string);
        let ignored = git::ignored_paths(repository, entry_paths);

        if ignored.is_empty() {
            return Ok(());
        }

        for entry in entries {
            if let Some(repo_relative_path) = strip_repo_root(&repo_root, &entry.path) {
                entry.git_ignored = ignored.contains(repo_relative_path);
            }
        }

        Ok(())
    }

    fn git_info_for_repository(
        &self,
        repository: &git::Repository,
    ) -> Result<DirectoryGitInfo, FsError> {
        if !repository.root.starts_with(&self.root) {
            return Err(FsError::PathEscapesRoot);
        }

        let root_path = repository
            .root
            .strip_prefix(&self.root)
            .map_err(|_| FsError::PathEscapesRoot)?;

        Ok(DirectoryGitInfo {
            root_path: relative_path_string(root_path),
            branch: repository.branch.clone(),
            dirty: git::is_dirty(repository),
        })
    }

    fn repository_for_request(&self, requested_path: &str) -> Result<git::Repository, FsError> {
        let git_path = self.directory_for_request(requested_path)?;

        let repository =
            git::repository_for(&git_path).ok_or_else(|| FsError::GitRepositoryNotFound {
                path: requested_path.to_string(),
            })?;

        if !repository.root.starts_with(&self.root) {
            return Err(FsError::PathEscapesRoot);
        }

        Ok(repository)
    }

    fn directory_for_request(&self, requested_path: &str) -> Result<PathBuf, FsError> {
        let resolved = if Path::new(requested_path).is_absolute() {
            let candidate = PathBuf::from(requested_path);
            let absolute = candidate.canonicalize().map_err(|source| FsError::Io {
                action: "resolve path",
                path: requested_path.to_string(),
                source,
            })?;

            if !absolute.starts_with(&self.root) {
                return Err(FsError::PathEscapesRoot);
            }

            let logical = absolute
                .strip_prefix(&self.root)
                .map_err(|_| FsError::PathEscapesRoot)?
                .to_path_buf();
            ResolvedPath { logical, absolute }
        } else {
            self.resolve_existing(requested_path)?
        };
        let metadata = fs::metadata(&resolved.absolute).map_err(|source| FsError::Io {
            action: "read metadata",
            path: requested_path.to_string(),
            source,
        })?;

        if metadata.is_dir() {
            Ok(resolved.absolute)
        } else {
            resolved
                .absolute
                .parent()
                .map(Path::to_path_buf)
                .ok_or(FsError::PathEscapesRoot)
        }
    }
}

#[derive(Debug)]
struct ResolvedPath {
    logical: PathBuf,
    absolute: PathBuf,
}

/// A file named inside the repository a request belongs to.
struct RepositoryFile {
    repository: git::Repository,
    info: DirectoryGitInfo,
    path: String,
    repo_relative_path: String,
}

impl RepositoryFile {
    fn versions(self, kind: String, versions: git::FileVersions) -> GitDiffVersionsResponse {
        GitDiffVersionsResponse {
            repository: self.info,
            path: self.path,
            repo_relative_path: self.repo_relative_path,
            kind,
            before: versions.before.map(GitFileVersion::from),
            after: versions.after.map(GitFileVersion::from),
        }
    }
}

fn normalize_relative_path(requested_path: &str) -> Result<PathBuf, FsError> {
    if requested_path.is_empty() || requested_path == "." {
        return Ok(PathBuf::new());
    }

    let path = Path::new(requested_path);
    if path.is_absolute() {
        return Err(FsError::PathEscapesRoot);
    }

    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(FsError::PathEscapesRoot);
            }
        }
    }

    Ok(normalized)
}

// Editing a staged rename can leave too little in common for the diff
// against HEAD to pair the paths. The source deletion is already staged.
fn include_split_rename_deletions(
    entries: &mut Vec<git::StatusEntry>,
    changes: &HashMap<String, String>,
) {
    let letter = |path: &str| changes.get(path).map(String::as_str);
    let mut missing = BTreeSet::new();
    for entry in entries.iter_mut() {
        if let Some(source) = entry.staged_rename_from.take()
            && letter(&entry.repo_relative_path) == Some("A")
            && letter(&source) == Some("D")
        {
            missing.insert(source);
        }
    }
    if missing.is_empty() {
        return;
    }

    // A file recreated at the old path has its own status entry.
    for entry in entries.iter() {
        missing.remove(&entry.repo_relative_path);
    }
    for repo_relative_path in missing {
        entries.push(git::StatusEntry {
            repo_relative_path,
            staged_rename_from: None,
            staged: true,
            unstaged: false,
            untracked: false,
        });
    }
}

fn git_change_category(entry: &git::StatusEntry) -> GitChangeCategory {
    if entry.untracked {
        GitChangeCategory::Untracked
    } else if entry.unstaged {
        GitChangeCategory::Unstaged
    } else {
        GitChangeCategory::Staged
    }
}

fn diff_base(
    repository: &git::Repository,
    base: &str,
    path: &str,
) -> Result<git::DiffBase, FsError> {
    git::diff_base(repository, base).ok_or_else(|| FsError::GitCommandFailed {
        action: "resolve diff base",
        path: path.to_string(),
    })
}

fn git_commit_summary(entry: git::LogEntry) -> GitCommitSummary {
    GitCommitSummary {
        sha: entry.sha,
        short_sha: entry.short_sha,
        subject: entry.subject,
        body: entry.body,
        author_name: entry.author_name,
        author_email: entry.author_email,
        author_time_ms: entry.author_time_ms,
    }
}

fn git_ref(branch_ref: git::BranchRef) -> GitRef {
    GitRef {
        name: branch_ref.name,
        kind: match branch_ref.kind {
            git::BranchRefKind::Head => GitRefKind::Head,
            git::BranchRefKind::Local => GitRefKind::Local,
            git::BranchRefKind::Remote => GitRefKind::Remote,
        },
    }
}

fn short_commit_label(commit_sha: &str) -> String {
    commit_sha.chars().take(7).collect()
}

fn optional_diff_stats(stats: git::FileDiffStats) -> (Option<u64>, Option<u64>) {
    match stats {
        git::FileDiffStats::Available(stats) => (Some(stats.additions), Some(stats.deletions)),
        git::FileDiffStats::Unavailable => (None, None),
    }
}

fn join_relative_path(base: &str, child: &str) -> String {
    if base.is_empty() {
        child.to_string()
    } else {
        format!("{base}/{child}")
    }
}

fn strip_repo_root<'a>(repo_root: &str, path: &'a str) -> Option<&'a str> {
    if repo_root.is_empty() {
        return (!path.is_empty()).then_some(path);
    }

    if path == repo_root {
        return None;
    }

    path.strip_prefix(&format!("{repo_root}/"))
        .filter(|relative| !relative.is_empty())
}

fn entry_kind(metadata: &fs::Metadata) -> EntryKind {
    if metadata.is_dir() {
        EntryKind::Directory
    } else if metadata.is_file() {
        EntryKind::File
    } else {
        EntryKind::Other
    }
}

fn modified_ms(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
}

fn relative_path_string(path: &Path) -> String {
    path.components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use serde_json::json;

    use super::*;

    #[test]
    fn list_includes_hidden_files() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join(".hidden"), "secret").unwrap();
        fs::write(temp.path().join("visible.txt"), "hello").unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let list = rooted.list("").unwrap();
        let names = list
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect::<Vec<_>>();

        assert!(names.contains(&".hidden"));
        assert!(names.contains(&"visible.txt"));
    }

    #[test]
    fn list_marks_git_repository_entries_and_current_repo() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join("new.txt"), "hello").unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let parent_list = rooted.list("").unwrap();
        let repo_entry = parent_list
            .entries
            .iter()
            .find(|entry| entry.name == "repo")
            .unwrap();

        assert_eq!(repo_entry.git, Some(EntryGitInfo { is_repo_root: true }));

        let repo_list = rooted.list("repo").unwrap();
        let git = repo_list.git.unwrap();
        assert_eq!(git.root_path, "repo");
        assert!(git.branch.is_some());
        assert!(git.dirty);
    }

    #[test]
    fn list_marks_git_ignored_entries_in_current_repo() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join(".gitignore"), "ignored.log\nbuild/\n").unwrap();
        fs::write(repo_path.join("ignored.log"), "ignore me").unwrap();
        fs::write(repo_path.join("visible.log"), "show me").unwrap();
        fs::create_dir(repo_path.join("build")).unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let repo_list = rooted.list("repo").unwrap();
        let ignored_file = repo_list
            .entries
            .iter()
            .find(|entry| entry.name == "ignored.log")
            .unwrap();
        let ignored_dir = repo_list
            .entries
            .iter()
            .find(|entry| entry.name == "build")
            .unwrap();
        let visible_file = repo_list
            .entries
            .iter()
            .find(|entry| entry.name == "visible.log")
            .unwrap();

        assert!(ignored_file.git_ignored);
        assert!(ignored_dir.git_ignored);
        assert!(!visible_file.git_ignored);
    }

    #[test]
    fn reads_git_log_commit_files_and_commit_diff() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join("sample.txt"), "old\n").unwrap();
        git(&repo_path, &["add", "sample.txt"]);
        commit(&repo_path, "Add sample");
        fs::write(repo_path.join("sample.txt"), "new\n").unwrap();
        git(&repo_path, &["add", "sample.txt"]);
        commit_with_body(
            &repo_path,
            "Update sample",
            "Explain the sample update.\n\nKeep the body available.",
        );

        let rooted = RootedFs::new(temp.path()).unwrap();
        let log = rooted.git_log("repo", 1, 10).unwrap();
        assert_eq!(log.repository.root_path, "repo");
        assert_eq!(log.page, 1);
        assert_eq!(log.per_page, 10);
        assert_eq!(log.total_commits, 2);
        assert_eq!(log.total_pages, 1);
        assert!(!log.has_previous);
        assert!(!log.has_next);
        assert_eq!(log.commits[0].subject, "Update sample");
        assert_eq!(
            log.commits[0].body,
            "Explain the sample update.\n\nKeep the body available."
        );

        let older_log = rooted.git_log("repo", 2, 1).unwrap();
        assert_eq!(older_log.page, 2);
        assert_eq!(older_log.per_page, 1);
        assert_eq!(older_log.total_commits, 2);
        assert_eq!(older_log.total_pages, 2);
        assert!(older_log.has_previous);
        assert!(!older_log.has_next);
        assert_eq!(older_log.commits[0].subject, "Add sample");

        let commit = rooted.git_commit("repo", &log.commits[0].sha).unwrap();
        assert_eq!(
            commit.commit.body,
            "Explain the sample update.\n\nKeep the body available."
        );
        assert_eq!(commit.files[0].path, "repo/sample.txt");
        assert_eq!(commit.files[0].repo_relative_path, "sample.txt");
        assert_eq!(commit.files[0].status, "M");
        assert_eq!(commit.additions, 1);
        assert_eq!(commit.deletions, 1);

        let diff = rooted
            .git_commit_diff("repo", &log.commits[0].sha, "repo/sample.txt")
            .unwrap();
        assert_eq!(diff.repo_relative_path, "sample.txt");
        assert_eq!(diff.additions, Some(1));
        assert_eq!(diff.deletions, Some(1));
        assert!(diff.diff.contains("-old"));
        assert!(diff.diff.contains("+new"));
    }

    #[test]
    fn reads_each_working_tree_diff_since_its_base() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init", "-b", "main"]);
        fs::write(repo_path.join("sample.txt"), "base\nkeep\n").unwrap();
        git(&repo_path, &["add", "sample.txt"]);
        commit(&repo_path, "Add sample");
        git(&repo_path, &["checkout", "-b", "feature"]);
        fs::write(repo_path.join("sample.txt"), "committed\nkeep\n").unwrap();
        git(&repo_path, &["add", "sample.txt"]);
        commit(&repo_path, "Change sample");

        fs::write(repo_path.join("sample.txt"), "staged\nkeep\n").unwrap();
        git(&repo_path, &["add", "sample.txt"]);
        fs::write(repo_path.join("sample.txt"), "unstaged\nkeep\nextra\n").unwrap();
        fs::write(repo_path.join("untracked.txt"), "first\nsecond").unwrap();
        fs::write(repo_path.join("binary.dat"), b"before\0after\n").unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let since_head = rooted.git_diff("repo", "repo/sample.txt", "HEAD").unwrap();
        let since_main = rooted.git_diff("repo", "repo/sample.txt", "main").unwrap();
        let untracked = rooted
            .git_diff("repo", "repo/untracked.txt", "HEAD")
            .unwrap();
        let binary = rooted.git_diff("repo", "repo/binary.dat", "HEAD").unwrap();

        // The staged and the unstaged edit show together, from the last
        // commit or from where the branch left main.
        assert_eq!(since_head.kind, "HEAD");
        assert!(since_head.diff.contains("-committed\n+unstaged\n"));
        assert_eq!(
            (since_head.additions, since_head.deletions),
            (Some(2), Some(1))
        );
        assert_eq!(since_main.kind, "main");
        assert!(since_main.diff.contains("-base\n+unstaged\n"));
        assert!(untracked.diff.contains("+first\n+second"));
        assert_eq!(
            (untracked.additions, untracked.deletions),
            (Some(2), Some(0))
        );
        assert_eq!((binary.additions, binary.deletions), (None, None));
        assert!(matches!(
            rooted.git_diff("repo", "repo/sample.txt", "missing"),
            Err(FsError::GitCommandFailed {
                action: "resolve diff base",
                ..
            })
        ));
    }

    #[test]
    fn letters_working_tree_files_by_their_change_since_the_last_commit() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join("both.txt"), "base\n").unwrap();
        git(&repo_path, &["add", "both.txt"]);
        commit(&repo_path, "Add file");
        fs::write(repo_path.join("both.txt"), "staged\n").unwrap();
        git(&repo_path, &["add", "both.txt"]);
        fs::write(repo_path.join("both.txt"), "staged\nunstaged\n").unwrap();
        fs::write(repo_path.join("added.txt"), "added\n").unwrap();
        git(&repo_path, &["add", "added.txt"]);
        fs::write(repo_path.join("added.txt"), "added\nedited\n").unwrap();
        fs::write(repo_path.join("brief.txt"), "brief\n").unwrap();
        git(&repo_path, &["add", "brief.txt"]);
        fs::remove_file(repo_path.join("brief.txt")).unwrap();
        fs::write(repo_path.join("untracked.txt"), "new\n").unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let status = rooted.git_status("repo").unwrap();
        let mut files = status
            .files
            .iter()
            .map(|file| {
                (
                    file.repo_relative_path.as_str(),
                    file.status.as_str(),
                    file.category,
                )
            })
            .collect::<Vec<_>>();
        files.sort_by_key(|file| file.0);

        assert_eq!(
            files,
            [
                ("added.txt", "A", GitChangeCategory::Unstaged),
                ("both.txt", "M", GitChangeCategory::Unstaged),
                ("brief.txt", "", GitChangeCategory::Unstaged),
                ("untracked.txt", "A", GitChangeCategory::Untracked),
            ]
        );
        assert_eq!((status.additions, status.deletions), (5, 1));
    }

    #[test]
    fn working_tree_status_lists_only_the_destination_of_a_rename() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        git(repo, &["init"]);
        git(repo, &["config", "status.renames", "true"]);
        fs::create_dir(repo.join("caffold")).unwrap();
        fs::write(repo.join("caffold/old.rs"), "unchanged\n").unwrap();
        git(repo, &["add", "caffold/old.rs"]);
        commit(repo, "Add original file");

        let rooted = RootedFs::new(repo).unwrap();
        fs::rename(repo.join("caffold/old.rs"), repo.join("caffold/new.rs")).unwrap();
        git(repo, &["add", "-N", "caffold/new.rs"]);
        let status = rooted.git_status("").unwrap();
        assert_eq!(status.files.len(), 1, "{:?}", status.files);
        let file = &status.files[0];
        assert_eq!(file.repo_relative_path, "caffold/new.rs");
        assert_eq!(file.status, "R");
        assert_eq!(file.category, GitChangeCategory::Unstaged);

        git(repo, &["add", "-A"]);
        let status = rooted.git_status("").unwrap();
        assert_eq!(status.files.len(), 1, "{:?}", status.files);
        let file = &status.files[0];
        assert_eq!(file.repo_relative_path, "caffold/new.rs");
        assert_eq!(file.status, "R");
        assert_eq!(file.category, GitChangeCategory::Staged);

        fs::write(repo.join("caffold/new.rs"), "unchanged\nedit\n").unwrap();
        let status = rooted.git_status("").unwrap();
        assert_eq!(status.files.len(), 1, "{:?}", status.files);
        let file = &status.files[0];
        assert_eq!(file.repo_relative_path, "caffold/new.rs");
        assert_eq!(file.status, "R");
        assert_eq!(file.category, GitChangeCategory::Unstaged);
    }

    #[test]
    fn working_tree_keeps_the_staged_deletion_when_a_rename_splits_since_head() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir(&repo).unwrap();
        stage_rename_then_rewrite_destination(&repo);

        let rooted = RootedFs::new(temp.path()).unwrap();
        let status = rooted.git_status("repo").unwrap();
        assert_eq!(status.files.len(), 2, "{:?}", status.files);
        assert_eq!((status.additions, status.deletions), (60, 20));

        let old = status
            .files
            .iter()
            .find(|file| file.repo_relative_path == "old.txt")
            .unwrap();
        assert_eq!(old.path, "repo/old.txt");
        assert_eq!(old.status, "D");
        assert_eq!(old.category, GitChangeCategory::Staged);
        assert!(old.staged && !old.unstaged && !old.untracked);

        let new = status
            .files
            .iter()
            .find(|file| file.repo_relative_path == "new.txt")
            .unwrap();
        assert_eq!(new.status, "A");
        assert_eq!(new.category, GitChangeCategory::Unstaged);
        assert!(new.staged && new.unstaged && !new.untracked);

        let deletion = rooted.git_diff("repo", &old.path, "HEAD").unwrap();
        let addition = rooted.git_diff("repo", &new.path, "HEAD").unwrap();
        assert_eq!(
            (deletion.additions, deletion.deletions),
            (Some(0), Some(20))
        );
        assert_eq!(
            (addition.additions, addition.deletions),
            (Some(60), Some(0))
        );

        git(&repo, &["add", "new.txt"]);
        let restaged = rooted.git_status("repo").unwrap();
        assert_eq!(restaged.files.len(), 2);
        assert!(restaged.files.contains(old));
        assert!(restaged.files.iter().any(|file| file.path == new.path
            && file.status == "A"
            && file.category == GitChangeCategory::Staged));
    }

    #[test]
    fn working_tree_omits_the_source_when_head_pairs_it_with_another_destination() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        stage_rename_then_rewrite_destination(repo);
        fs::write(repo.join("other.txt"), "original\n".repeat(20)).unwrap();
        git(repo, &["add", "-N", "other.txt"]);

        let status = RootedFs::new(repo).unwrap().git_status("").unwrap();
        let mut files = status
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.status.as_str()))
            .collect::<Vec<_>>();
        files.sort_unstable();
        assert_eq!(files, [("new.txt", "A"), ("other.txt", "R")]);
    }

    #[test]
    fn working_tree_lists_a_recreated_rename_source_only_once() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path();
        stage_rename_then_rewrite_destination(repo);
        fs::write(repo.join("old.txt"), "untracked\n").unwrap();

        let status = RootedFs::new(repo).unwrap().git_status("").unwrap();
        let mut old = status.files.iter().filter(|file| file.path == "old.txt");
        assert_eq!(old.next().unwrap().category, GitChangeCategory::Untracked);
        assert!(old.next().is_none());
    }

    fn stage_rename_then_rewrite_destination(repo: &Path) {
        git(repo, &["init"]);
        git(repo, &["config", "status.renames", "true"]);
        fs::write(repo.join("old.txt"), "original\n".repeat(20)).unwrap();
        git(repo, &["add", "old.txt"]);
        commit(repo, "Add original file");
        git(repo, &["mv", "old.txt", "new.txt"]);
        fs::write(repo.join("new.txt"), "replacement\n".repeat(60)).unwrap();
    }

    #[test]
    fn lists_branch_changes_since_the_base_with_untracked_files() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init", "-b", "main"]);
        for name in ["committed.txt", "staged.txt", "unstaged.txt", "kept.txt"] {
            fs::write(repo_path.join(name), "base\n").unwrap();
        }
        fs::write(repo_path.join(".gitignore"), "ignored.log\n").unwrap();
        git(&repo_path, &["add", "."]);
        commit(&repo_path, "Add files");
        git(
            &repo_path,
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        );
        git(&repo_path, &["checkout", "-b", "feature"]);
        fs::write(repo_path.join("committed.txt"), "committed\n").unwrap();
        git(&repo_path, &["add", "committed.txt"]);
        commit(&repo_path, "Commit a change");
        fs::write(repo_path.join("staged.txt"), "staged\n").unwrap();
        git(&repo_path, &["add", "staged.txt"]);
        fs::write(repo_path.join("unstaged.txt"), "unstaged\n").unwrap();
        fs::write(repo_path.join("new.txt"), "one\ntwo\n").unwrap();
        fs::write(repo_path.join("ignored.log"), "ignored\n").unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let changes = rooted.git_branch_changes("repo", None).unwrap();
        let mut files = changes
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.status.as_str()))
            .collect::<Vec<_>>();
        files.sort();

        assert_eq!(changes.base_ref, "origin/main");
        assert_eq!(changes.head_ref, "feature");
        assert_eq!(
            files,
            [
                ("repo/committed.txt", "M"),
                ("repo/new.txt", "A"),
                ("repo/staged.txt", "M"),
                ("repo/unstaged.txt", "M"),
            ]
        );
        assert_eq!((changes.additions, changes.deletions), (5, 3));
        assert_eq!(
            rooted
                .git_branch_changes("repo", Some("main"))
                .unwrap()
                .base_ref,
            "main"
        );
    }

    #[test]
    fn names_the_language_of_an_empty_text_change_but_not_a_binary_change() {
        if !git_is_available() {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        git(temp.path(), &["init", "-b", "main"]);
        fs::write(temp.path().join("empty.rs"), "").unwrap();
        fs::write(temp.path().join("binary.bin"), [0, 1, 2]).unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        let empty = rooted.git_diff("", "empty.rs", "HEAD").unwrap();
        assert_eq!(empty.language.as_deref(), Some("Rust"));
        assert_eq!(empty.syntax_spans, None);
        let binary = rooted.git_diff("", "binary.bin", "HEAD").unwrap();
        assert_eq!(binary.language, None);
    }

    #[test]
    fn colors_each_diff_up_to_the_viewer_limit() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init", "-b", "main"]);
        fs::write(repo_path.join("sample.rs"), "fn old() {}\n").unwrap();
        git(&repo_path, &["add", "sample.rs"]);
        commit(&repo_path, "Add sample");
        git(
            &repo_path,
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        );
        git(&repo_path, &["checkout", "-b", "feature"]);
        fs::write(repo_path.join("sample.rs"), "fn new() {}\n").unwrap();
        git(&repo_path, &["add", "sample.rs"]);
        commit(&repo_path, "Rename sample");
        fs::write(repo_path.join("sample.rs"), "fn newer() {}\n").unwrap();
        let filler = "// one line of a file larger than a viewer shows\n";
        let big = filler.repeat(MAX_FILE_BYTES as usize / filler.len() + 1);
        fs::write(repo_path.join("big.rs"), big).unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let sha = rooted.git_log("repo", 1, 1).unwrap().commits[0].sha.clone();
        let diffs = [
            rooted.git_diff("repo", "repo/sample.rs", "HEAD").unwrap(),
            rooted
                .git_commit_diff("repo", &sha, "repo/sample.rs")
                .unwrap(),
            rooted
                .git_compare_diff(
                    "repo",
                    Some("origin/main"),
                    Some("feature"),
                    "repo/sample.rs",
                )
                .unwrap(),
        ];
        let big_diff = rooted.git_diff("repo", "repo/big.rs", "HEAD").unwrap();

        assert_eq!(diffs[0].language.as_deref(), Some("Rust"));
        assert_eq!(diffs[1].language, None);
        assert_eq!(diffs[2].language, None);
        assert_eq!(big_diff.language, None);
        let keyword = 1;
        for response in &diffs {
            let lines: Vec<&str> = response.diff.split('\n').collect();
            let spans = response.syntax_spans.as_ref().unwrap();
            assert_eq!(spans.len(), lines.len());
            let added = lines
                .iter()
                .position(|line| line.starts_with("+fn"))
                .unwrap();
            let removed = lines
                .iter()
                .position(|line| line.starts_with("-fn"))
                .unwrap();
            assert_eq!(spans[added].as_ref().unwrap()[0], [0, 2, keyword]);
            assert_eq!(spans[removed].as_ref().unwrap()[0], [0, 2, keyword]);
            assert_eq!(spans[0], None);
        }
        assert!(big_diff.diff.len() as u64 > MAX_FILE_BYTES);
        assert_eq!(big_diff.syntax_spans, None);
    }

    #[test]
    fn reads_git_compare_files_and_compare_diff() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join("sample.txt"), "old\n").unwrap();
        git(&repo_path, &["add", "sample.txt"]);
        commit(&repo_path, "Add sample");
        git(
            &repo_path,
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        );
        git(&repo_path, &["checkout", "-b", "feature/review"]);
        fs::write(repo_path.join("sample.txt"), "new\n").unwrap();
        fs::write(repo_path.join("added.txt"), "added\n").unwrap();
        git(&repo_path, &["add", "sample.txt", "added.txt"]);
        commit(&repo_path, "Update sample");

        let rooted = RootedFs::new(temp.path()).unwrap();
        let refs = rooted.git_refs("repo").unwrap();
        assert_eq!(refs.default_base_ref.as_deref(), Some("origin/main"));
        assert_eq!(refs.default_head_ref.as_deref(), Some("feature/review"));
        assert!(refs.refs.iter().any(|branch_ref| {
            branch_ref.name == "feature/review" && branch_ref.kind == GitRefKind::Local
        }));
        assert!(refs.refs.iter().any(|branch_ref| {
            branch_ref.name == "origin/main" && branch_ref.kind == GitRefKind::Remote
        }));

        let compare = rooted.git_compare("repo", None, None).unwrap();
        assert_eq!(compare.repository.root_path, "repo");
        assert_eq!(compare.base_ref, "origin/main");
        assert_eq!(compare.head_ref, "feature/review");
        assert_eq!(compare.files.len(), 2);
        assert_eq!(compare.additions, 2);
        assert_eq!(compare.deletions, 1);
        assert!(compare.files.iter().any(|file| {
            file.path == "repo/sample.txt"
                && file.repo_relative_path == "sample.txt"
                && file.status == "M"
        }));

        let diff = rooted
            .git_compare_diff(
                "repo",
                Some("origin/main"),
                Some("feature/review"),
                "repo/sample.txt",
            )
            .unwrap();
        assert_eq!(diff.repo_relative_path, "sample.txt");
        assert_eq!(diff.kind, "origin/main...feature/review");
        assert_eq!(diff.additions, Some(1));
        assert_eq!(diff.deletions, Some(1));
        assert!(diff.diff.contains("-old"));
        assert!(diff.diff.contains("+new"));
    }

    #[test]
    fn exposes_detached_head_as_git_ref() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join("sample.txt"), "old\n").unwrap();
        git(&repo_path, &["add", "sample.txt"]);
        commit(&repo_path, "Add sample");
        git(&repo_path, &["checkout", "--detach", "HEAD"]);

        let rooted = RootedFs::new(temp.path()).unwrap();
        let refs = rooted.git_refs("repo").unwrap();

        assert_eq!(refs.default_head_ref.as_deref(), Some("HEAD"));
        assert!(
            refs.refs
                .iter()
                .any(|branch_ref| branch_ref.name == "HEAD" && branch_ref.kind == GitRefKind::Head)
        );
    }

    #[test]
    fn rejects_parent_path_traversal() {
        let temp = tempfile::tempdir().unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(rooted.list("../"), Err(FsError::PathEscapesRoot)));
        assert!(matches!(
            rooted.read_text("../secret.txt"),
            Err(FsError::PathEscapesRoot)
        ));
    }

    #[test]
    fn rejects_absolute_path() {
        let temp = tempfile::tempdir().unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.read_text("/etc/passwd"),
            Err(FsError::PathEscapesRoot)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "nope").unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("secret.txt"),
            root.path().join("escape.txt"),
        )
        .unwrap();

        let rooted = RootedFs::new(root.path()).unwrap();

        assert!(matches!(
            rooted.read_text("escape.txt"),
            Err(FsError::PathEscapesRoot)
        ));
        assert!(
            rooted
                .list("")
                .unwrap()
                .entries
                .iter()
                .any(|entry| entry.name == "escape.txt" && !entry.supported)
        );
    }

    #[test]
    fn opens_any_regular_file_for_download() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("dist")).unwrap();
        let bytes = [
            &[0, 159, 146, 150][..],
            &vec![b'a'; MAX_FILE_BYTES as usize],
        ]
        .concat();
        fs::write(temp.path().join("dist/build.zip"), &bytes).unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();
        let mut download = rooted.open_download("dist/build.zip").unwrap();
        let mut read = Vec::new();
        download.file.read_to_end(&mut read).unwrap();

        assert_eq!(download.name, "build.zip");
        assert_eq!(download.size, bytes.len() as u64);
        assert_eq!(read, bytes);
    }

    #[test]
    fn rejects_download_of_a_directory() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("dist")).unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.open_download("dist"),
            Err(FsError::IsDirectory { .. })
        ));
    }

    #[test]
    fn rejects_download_of_anything_but_a_regular_file() {
        let temp = tempfile::tempdir().unwrap();
        let _listener =
            std::os::unix::net::UnixListener::bind(temp.path().join("agent.sock")).unwrap();

        let rooted = RootedFs::new(temp.path()).unwrap();

        assert!(matches!(
            rooted.open_download("agent.sock"),
            Err(FsError::NotFile { .. })
        ));
    }

    #[test]
    fn rejects_download_outside_the_browsing_root() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        fs::create_dir(&root).unwrap();
        fs::write(temp.path().join("secret.txt"), "secret").unwrap();
        std::os::unix::fs::symlink(temp.path().join("secret.txt"), root.join("link.txt")).unwrap();

        let rooted = RootedFs::new(&root).unwrap();

        assert!(matches!(
            rooted.open_download("../secret.txt"),
            Err(FsError::PathEscapesRoot)
        ));
        assert!(matches!(
            rooted.open_download("link.txt"),
            Err(FsError::PathEscapesRoot)
        ));
    }

    #[test]
    fn reads_the_versions_a_file_diff_compares() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join("picture.png"), "old").unwrap();
        git(&repo_path, &["add", "picture.png"]);
        commit(&repo_path, "Add picture");
        git(
            &repo_path,
            &["update-ref", "refs/remotes/origin/main", "HEAD"],
        );
        let old_id = git_output(&repo_path, &["rev-parse", "HEAD:picture.png"]);
        fs::write(repo_path.join("picture.png"), "new").unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();
        let sides = |response: &GitDiffVersionsResponse| {
            let response = serde_json::to_value(response).unwrap();
            (response["before"].clone(), response["after"].clone())
        };

        let working = rooted
            .git_diff_versions("repo", "repo/picture.png", "HEAD")
            .unwrap();
        assert_eq!(working.path, "repo/picture.png");
        assert_eq!(working.repo_relative_path, "picture.png");
        assert_eq!(working.kind, "HEAD");
        assert_eq!(
            sides(&working),
            (
                json!({ "source": "blob", "oid": old_id }),
                json!({ "source": "workingTree" })
            )
        );

        git(&repo_path, &["add", "picture.png"]);
        commit(&repo_path, "Change picture");
        let sha = git_output(&repo_path, &["rev-parse", "HEAD"]);
        let new_id = git_output(&repo_path, &["rev-parse", "HEAD:picture.png"]);
        let committed = (
            json!({ "source": "blob", "oid": old_id }),
            json!({ "source": "blob", "oid": new_id }),
        );
        let commit_versions = rooted
            .git_commit_diff_versions("repo", &sha, "repo/picture.png")
            .unwrap();
        assert_eq!(commit_versions.kind, format!("commit {}", &sha[..7]));
        assert_eq!(sides(&commit_versions), committed);
        let compare_versions = rooted
            .git_compare_diff_versions("repo", Some("origin/main"), None, "repo/picture.png")
            .unwrap();
        assert!(compare_versions.kind.starts_with("origin/main..."));
        assert_eq!(sides(&compare_versions), committed);

        assert!(matches!(
            rooted.git_diff_versions("repo", "picture.png", "HEAD"),
            Err(FsError::PathEscapesRoot)
        ));
    }

    #[test]
    fn opens_an_image_blob_by_its_id() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        fs::write(repo_path.join("picture.png"), "picture").unwrap();
        fs::write(repo_path.join("notes.txt"), "notes\n").unwrap();
        git(&repo_path, &["add", "."]);
        commit(&repo_path, "Add files");
        let picture_id = git_output(&repo_path, &["rev-parse", "HEAD:picture.png"]);
        let notes_id = git_output(&repo_path, &["rev-parse", "HEAD:notes.txt"]);
        let tree_id = git_output(&repo_path, &["rev-parse", "HEAD^{tree}"]);
        let large = repo_path.join("large.png");
        fs::File::create(&large)
            .unwrap()
            .set_len(MAX_IMAGE_BYTES + 1)
            .unwrap();
        let large_id = git_output(&repo_path, &["hash-object", "-w", "large.png"]);
        let rooted = RootedFs::new(temp.path()).unwrap();

        let image = rooted
            .open_git_image("repo", "repo/picture.png", &picture_id)
            .unwrap();
        assert_eq!(image.version(), Some(picture_id.clone()));
        assert_eq!(image.size(), 7);
        let whole = image.read().unwrap();
        assert_eq!(whole.content_type, "image/png");
        assert!(matches!(whole.body, FileBody::Read(bytes) if bytes == b"picture"));
        let part = rooted
            .open_git_image("repo", "repo/picture.png", &picture_id)
            .unwrap()
            .read_part(2, 4)
            .unwrap();
        assert!(matches!(part.body, FileBody::Read(bytes) if bytes == b"ctu"));

        assert!(matches!(
            rooted.open_git_image("repo", "repo/notes.txt", &notes_id),
            Err(FsError::UnsupportedImage { .. })
        ));
        for missing in [
            tree_id.as_str(),
            "HEAD",
            "0000000000000000000000000000000000000000",
        ] {
            assert!(
                matches!(
                    rooted.open_git_image("repo", "repo/picture.png", missing),
                    Err(FsError::NotFound { .. })
                ),
                "{missing}"
            );
        }
        assert!(matches!(
            rooted.open_git_image("repo", "repo/large.png", &large_id),
            Err(FsError::FileTooLarge { .. })
        ));
        assert!(matches!(
            rooted.open_git_image("repo", "picture.png", &picture_id),
            Err(FsError::PathEscapesRoot)
        ));
    }

    fn git_output(path: &Path, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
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
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    }

    pub(super) fn git_is_available() -> bool {
        std::process::Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    pub(super) fn git(path: &Path, args: &[&str]) {
        let output = std::process::Command::new("git")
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

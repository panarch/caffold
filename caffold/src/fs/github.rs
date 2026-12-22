use serde::Serialize;

use super::{
    DirectoryGitInfo, FsError, RootedFs, join_relative_path, normalize_relative_path,
    relative_path_string, strip_repo_root,
};
use crate::github;

impl RootedFs {
    pub fn github_status(&self, requested_path: &str) -> Result<GithubStatusResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let capability = github::capability(&repository);
        let message = match capability.as_ref() {
            Some(capability) => capability.message.clone(),
            None => Some("GitHub remote was not found.".to_string()),
        };

        Ok(GithubStatusResponse {
            repository: repository_info,
            github: capability
                .as_ref()
                .map(|capability| github_repository_info(capability.repository.clone())),
            gh_available: capability
                .as_ref()
                .map(|capability| capability.gh_available)
                .unwrap_or(false),
            authenticated: capability
                .as_ref()
                .map(|capability| capability.authenticated)
                .unwrap_or(false),
            issues_available: capability
                .as_ref()
                .map(|capability| capability.issues_available)
                .unwrap_or(false),
            pulls_available: capability
                .as_ref()
                .map(|capability| capability.pulls_available)
                .unwrap_or(false),
            message,
        })
    }

    pub fn github_issues(
        &self,
        requested_path: &str,
        state: &str,
        page: usize,
        per_page: usize,
    ) -> Result<GithubIssuesResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let capability =
            github::capability(&repository).ok_or_else(|| FsError::GithubRepositoryNotFound {
                path: requested_path.to_string(),
            })?;
        if !capability.issues_available {
            return Err(FsError::GithubUnavailable {
                action: "read issues",
                path: capability.repository.name_with_owner,
            });
        }

        let github = github_repository_info(capability.repository.clone());
        let issue_page = github::issue_page(&capability.repository, state, page, per_page)
            .ok_or_else(|| FsError::GithubCommandFailed {
                action: "read issues",
                path: github.name_with_owner.clone(),
            })?;
        let issues = issue_page
            .issues
            .into_iter()
            .map(github_issue_summary)
            .collect();

        Ok(GithubIssuesResponse {
            repository: repository_info,
            github,
            state: normalize_github_issue_state(state).to_string(),
            issues,
            page: issue_page.page,
            per_page: issue_page.per_page,
            total_issues: issue_page.total_issues,
            total_pages: issue_page.total_pages,
            has_previous: issue_page.has_previous,
            has_next: issue_page.has_next,
        })
    }

    pub fn github_issue(
        &self,
        requested_path: &str,
        number: u64,
    ) -> Result<GithubIssueResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let capability =
            github::capability(&repository).ok_or_else(|| FsError::GithubRepositoryNotFound {
                path: requested_path.to_string(),
            })?;
        if !capability.issues_available {
            return Err(FsError::GithubUnavailable {
                action: "read issue",
                path: capability.repository.name_with_owner,
            });
        }

        let github = github_repository_info(capability.repository.clone());
        let issue = github::issue_detail(&capability.repository, number)
            .ok_or_else(|| FsError::GithubCommandFailed {
                action: "read issue",
                path: format!("{}#{number}", github.name_with_owner),
            })
            .map(github_issue_detail)?;

        Ok(GithubIssueResponse {
            repository: repository_info,
            github,
            issue,
        })
    }

    pub fn github_pulls(
        &self,
        requested_path: &str,
        state: &str,
        page: usize,
        per_page: usize,
    ) -> Result<GithubPullsResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let capability =
            github::capability(&repository).ok_or_else(|| FsError::GithubRepositoryNotFound {
                path: requested_path.to_string(),
            })?;
        if !capability.pulls_available {
            return Err(FsError::GithubUnavailable {
                action: "read pull requests",
                path: capability.repository.name_with_owner,
            });
        }

        let github = github_repository_info(capability.repository.clone());
        let pull_page = github::pull_page(&capability.repository, state, page, per_page)
            .ok_or_else(|| FsError::GithubCommandFailed {
                action: "read pull requests",
                path: github.name_with_owner.clone(),
            })?;
        let pulls = pull_page
            .pulls
            .into_iter()
            .map(github_pull_summary)
            .collect();

        Ok(GithubPullsResponse {
            repository: repository_info,
            github,
            state: normalize_github_issue_state(state).to_string(),
            pulls,
            page: pull_page.page,
            per_page: pull_page.per_page,
            total_pulls: pull_page.total_pulls,
            total_pages: pull_page.total_pages,
            has_previous: pull_page.has_previous,
            has_next: pull_page.has_next,
        })
    }

    pub fn github_pull(
        &self,
        requested_path: &str,
        number: u64,
    ) -> Result<GithubPullResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let capability =
            github::capability(&repository).ok_or_else(|| FsError::GithubRepositoryNotFound {
                path: requested_path.to_string(),
            })?;
        if !capability.pulls_available {
            return Err(FsError::GithubUnavailable {
                action: "read pull request",
                path: capability.repository.name_with_owner,
            });
        }

        let github = github_repository_info(capability.repository.clone());
        let pull = github::pull_detail(&capability.repository, number)
            .ok_or_else(|| FsError::GithubCommandFailed {
                action: "read pull request",
                path: format!("{}#{number}", github.name_with_owner),
            })
            .map(github_pull_detail)?;

        Ok(GithubPullResponse {
            repository: repository_info,
            github,
            pull,
        })
    }

    pub fn prepare_github_pull_head(
        &self,
        requested_path: &str,
        number: u64,
        expected_oid: &str,
        expected_base_repository: &str,
    ) -> Result<GithubPullHeadResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let github_repository = github::repository_for(&repository).ok_or_else(|| {
            FsError::GithubRepositoryNotFound {
                path: requested_path.to_string(),
            }
        })?;
        if github_repository.name_with_owner != expected_base_repository {
            return Err(FsError::GithubPullRepositoryMismatch {
                expected: expected_base_repository.to_string(),
                actual: github_repository.name_with_owner,
            });
        }

        let github = github_repository_info(github_repository.clone());
        let path = format!("{}#{number}", github.name_with_owner);
        let head = github::prepare_pull_head(&repository, number, expected_oid)
            .map_err(|error| github_pull_head_fs_error(error, requested_path, &path))?;

        Ok(GithubPullHeadResponse {
            repository: repository_info,
            github,
            number,
            head_ref: head.reference,
            head_oid: head.oid,
        })
    }

    pub fn github_pull_files(
        &self,
        requested_path: &str,
        number: u64,
    ) -> Result<GithubPullFilesResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let capability =
            github::capability(&repository).ok_or_else(|| FsError::GithubRepositoryNotFound {
                path: requested_path.to_string(),
            })?;
        if !capability.pulls_available {
            return Err(FsError::GithubUnavailable {
                action: "read pull request files",
                path: capability.repository.name_with_owner,
            });
        }

        let github = github_repository_info(capability.repository.clone());
        let pull_files = github::pull_files(&capability.repository, number).ok_or_else(|| {
            FsError::GithubCommandFailed {
                action: "read pull request files",
                path: format!("{}#{number}", github.name_with_owner),
            }
        })?;
        let total_files = pull_files.files.len();
        let files = pull_files
            .files
            .into_iter()
            .map(|file| github_pull_file(&repository_info, file))
            .collect();

        Ok(GithubPullFilesResponse {
            repository: repository_info,
            github,
            number,
            files,
            total_files,
        })
    }

    pub fn github_pull_file(
        &self,
        requested_path: &str,
        number: u64,
        file_path: &str,
    ) -> Result<GithubPullFileResponse, FsError> {
        let repository = self.repository_for_request(requested_path)?;
        let repository_info = self.git_info_for_repository(&repository)?;
        let capability =
            github::capability(&repository).ok_or_else(|| FsError::GithubRepositoryNotFound {
                path: requested_path.to_string(),
            })?;
        if !capability.pulls_available {
            return Err(FsError::GithubUnavailable {
                action: "read pull request file",
                path: capability.repository.name_with_owner,
            });
        }

        let logical_file_path = normalize_relative_path(file_path)?;
        let logical_file_path = relative_path_string(&logical_file_path);
        let repo_relative_path = strip_repo_root(&repository_info.root_path, &logical_file_path)
            .ok_or(FsError::PathEscapesRoot)?
            .to_string();

        let github = github_repository_info(capability.repository.clone());
        let pull_files = github::pull_files(&capability.repository, number).ok_or_else(|| {
            FsError::GithubCommandFailed {
                action: "read pull request file",
                path: format!("{}#{number}", github.name_with_owner),
            }
        })?;
        let file = pull_files
            .files
            .into_iter()
            .find(|file| file.filename == repo_relative_path)
            .ok_or_else(|| FsError::GithubCommandFailed {
                action: "read pull request file",
                path: format!("{}#{number}:{repo_relative_path}", github.name_with_owner),
            })?;

        let message = if file.patch.is_some() {
            None
        } else {
            Some("GitHub did not provide a text diff for this file.".to_string())
        };
        let (additions, deletions) =
            optional_github_diff_stats(file.additions, file.deletions, message.is_none());

        Ok(GithubPullFileResponse {
            repository: repository_info,
            github,
            number,
            path: logical_file_path,
            repo_relative_path,
            status: file.status,
            kind: format!("PR #{number}"),
            additions,
            deletions,
            diff: file.patch.unwrap_or_default(),
            diff_unavailable: message.is_some(),
            message,
        })
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubStatusResponse {
    pub repository: DirectoryGitInfo,
    pub github: Option<GithubRepositoryInfo>,
    pub gh_available: bool,
    pub authenticated: bool,
    pub issues_available: bool,
    pub pulls_available: bool,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubIssuesResponse {
    pub repository: DirectoryGitInfo,
    pub github: GithubRepositoryInfo,
    pub state: String,
    pub issues: Vec<GithubIssueSummary>,
    pub page: usize,
    pub per_page: usize,
    pub total_issues: usize,
    pub total_pages: usize,
    pub has_previous: bool,
    pub has_next: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubIssueResponse {
    pub repository: DirectoryGitInfo,
    pub github: GithubRepositoryInfo,
    pub issue: GithubIssueDetail,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullsResponse {
    pub repository: DirectoryGitInfo,
    pub github: GithubRepositoryInfo,
    pub state: String,
    pub pulls: Vec<GithubPullSummary>,
    pub page: usize,
    pub per_page: usize,
    pub total_pulls: usize,
    pub total_pages: usize,
    pub has_previous: bool,
    pub has_next: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullResponse {
    pub repository: DirectoryGitInfo,
    pub github: GithubRepositoryInfo,
    pub pull: GithubPullDetail,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullHeadResponse {
    pub repository: DirectoryGitInfo,
    pub github: GithubRepositoryInfo,
    pub number: u64,
    pub head_ref: String,
    pub head_oid: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullFilesResponse {
    pub repository: DirectoryGitInfo,
    pub github: GithubRepositoryInfo,
    pub number: u64,
    pub files: Vec<GithubPullFile>,
    pub total_files: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullFileResponse {
    pub repository: DirectoryGitInfo,
    pub github: GithubRepositoryInfo,
    pub number: u64,
    pub path: String,
    pub repo_relative_path: String,
    pub status: String,
    pub kind: String,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
    pub diff: String,
    pub diff_unavailable: bool,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubRepositoryInfo {
    pub owner: String,
    pub name: String,
    pub name_with_owner: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubIssueSummary {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub author: Option<String>,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    pub comments: u64,
    pub updated_at: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubIssueDetail {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub author: Option<String>,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    pub comments: u64,
    pub body: String,
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullSummary {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub draft: bool,
    pub author: Option<String>,
    pub labels: Vec<String>,
    pub comments: u64,
    pub updated_at: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullDetail {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub draft: bool,
    pub author: Option<String>,
    pub labels: Vec<String>,
    pub comments: u64,
    pub reviews: u64,
    pub commits: u64,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    pub base_ref_name: String,
    pub base_ref_oid: String,
    pub base_repository: GithubPullRepositoryInfo,
    pub head_ref_name: String,
    pub head_ref_oid: String,
    pub head_repository: Option<GithubPullRepositoryInfo>,
    pub body: String,
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub url: String,
    pub conversation_comments: Vec<GithubPullComment>,
    pub review_comments: Vec<GithubPullReview>,
    pub commit_summaries: Vec<GithubPullCommit>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullRepositoryInfo {
    pub name_with_owner: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullComment {
    pub author: Option<String>,
    pub body: String,
    pub body_html: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullReview {
    pub author: Option<String>,
    pub state: String,
    pub body: String,
    pub body_html: Option<String>,
    pub submitted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullCommit {
    pub sha: String,
    pub short_sha: String,
    pub subject: String,
    pub author_name: Option<String>,
    pub author_email: Option<String>,
    pub authored_at: Option<String>,
    pub committed_at: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubPullFile {
    pub path: String,
    pub repo_relative_path: String,
    pub previous_path: Option<String>,
    pub previous_repo_relative_path: Option<String>,
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    pub changes: u64,
    pub patch_available: bool,
    pub blob_url: Option<String>,
    pub raw_url: Option<String>,
}

fn github_repository_info(repository: github::GithubRepository) -> GithubRepositoryInfo {
    GithubRepositoryInfo {
        owner: repository.owner,
        name: repository.name,
        name_with_owner: repository.name_with_owner,
        url: repository.url,
    }
}

fn github_issue_summary(issue: github::GithubIssueSummary) -> GithubIssueSummary {
    GithubIssueSummary {
        number: issue.number,
        title: issue.title,
        state: issue.state,
        author: issue.author,
        labels: issue.labels,
        assignees: issue.assignees,
        comments: issue.comments,
        updated_at: issue.updated_at,
        url: issue.url,
    }
}

fn normalize_github_issue_state(state: &str) -> &'static str {
    match state {
        "closed" => "closed",
        "all" => "all",
        _ => "open",
    }
}

fn github_issue_detail(issue: github::GithubIssueDetail) -> GithubIssueDetail {
    GithubIssueDetail {
        number: issue.number,
        title: issue.title,
        state: issue.state,
        author: issue.author,
        labels: issue.labels,
        assignees: issue.assignees,
        comments: issue.comments,
        body: issue.body,
        body_html: issue.body_html,
        created_at: issue.created_at,
        updated_at: issue.updated_at,
        url: issue.url,
    }
}

fn github_pull_summary(pull: github::GithubPullSummary) -> GithubPullSummary {
    GithubPullSummary {
        number: pull.number,
        title: pull.title,
        state: pull.state,
        draft: pull.draft,
        author: pull.author,
        labels: pull.labels,
        comments: pull.comments,
        updated_at: pull.updated_at,
        url: pull.url,
    }
}

fn github_pull_detail(pull: github::GithubPullDetail) -> GithubPullDetail {
    GithubPullDetail {
        number: pull.number,
        title: pull.title,
        state: pull.state,
        draft: pull.draft,
        author: pull.author,
        labels: pull.labels,
        comments: pull.comments,
        reviews: pull.reviews,
        commits: pull.commits,
        additions: pull.additions,
        deletions: pull.deletions,
        changed_files: pull.changed_files,
        base_ref_name: pull.base_ref_name,
        base_ref_oid: pull.base_ref_oid,
        base_repository: github_pull_repository_info(pull.base_repository),
        head_ref_name: pull.head_ref_name,
        head_ref_oid: pull.head_ref_oid,
        head_repository: pull.head_repository.map(github_pull_repository_info),
        body: pull.body,
        body_html: pull.body_html,
        created_at: pull.created_at,
        updated_at: pull.updated_at,
        url: pull.url,
        conversation_comments: pull
            .conversation_comments
            .into_iter()
            .map(github_pull_comment)
            .collect(),
        review_comments: pull
            .review_comments
            .into_iter()
            .map(github_pull_review)
            .collect(),
        commit_summaries: pull
            .commit_summaries
            .into_iter()
            .map(github_pull_commit)
            .collect(),
    }
}

fn github_pull_repository_info(
    repository: github::GithubPullRepository,
) -> GithubPullRepositoryInfo {
    GithubPullRepositoryInfo {
        name_with_owner: repository.name_with_owner,
        url: repository.url,
    }
}

fn github_pull_comment(comment: github::GithubPullComment) -> GithubPullComment {
    GithubPullComment {
        author: comment.author,
        body: comment.body,
        body_html: comment.body_html,
        created_at: comment.created_at,
        updated_at: comment.updated_at,
        url: comment.url,
    }
}

fn github_pull_review(review: github::GithubPullReview) -> GithubPullReview {
    GithubPullReview {
        author: review.author,
        state: review.state,
        body: review.body,
        body_html: review.body_html,
        submitted_at: review.submitted_at,
    }
}

fn github_pull_commit(commit: github::GithubPullCommit) -> GithubPullCommit {
    GithubPullCommit {
        sha: commit.sha,
        short_sha: commit.short_sha,
        subject: commit.subject,
        author_name: commit.author_name,
        author_email: commit.author_email,
        authored_at: commit.authored_at,
        committed_at: commit.committed_at,
        url: commit.url,
    }
}

fn github_pull_head_fs_error(
    error: github::GithubPullHeadError,
    requested_path: &str,
    pull_path: &str,
) -> FsError {
    match error {
        github::GithubPullHeadError::RemoteNotFound => FsError::GithubRepositoryNotFound {
            path: requested_path.to_string(),
        },
        github::GithubPullHeadError::InvalidOid(oid) => FsError::InvalidGithubPullHeadOid { oid },
        github::GithubPullHeadError::Stale { expected, actual } => {
            FsError::GithubPullHeadStale { expected, actual }
        }
        github::GithubPullHeadError::FetchFailed | github::GithubPullHeadError::PrepareFailed => {
            FsError::GithubPullHeadUnavailable {
                path: pull_path.to_string(),
            }
        }
    }
}

fn github_pull_file(repository: &DirectoryGitInfo, file: github::GithubPullFile) -> GithubPullFile {
    GithubPullFile {
        path: join_relative_path(&repository.root_path, &file.filename),
        repo_relative_path: file.filename,
        previous_path: file
            .previous_filename
            .as_deref()
            .map(|path| join_relative_path(&repository.root_path, path)),
        previous_repo_relative_path: file.previous_filename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        changes: file.changes,
        patch_available: file.patch.is_some(),
        blob_url: file.blob_url,
        raw_url: file.raw_url,
    }
}

fn optional_github_diff_stats(
    additions: u64,
    deletions: u64,
    diff_available: bool,
) -> (Option<u64>, Option<u64>) {
    let stats_available = diff_available || additions > 0 || deletions > 0;
    (
        stats_available.then_some(additions),
        stats_available.then_some(deletions),
    )
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::fs::tests::{git, git_is_available};

    #[test]
    fn github_status_rejects_a_repository_above_the_browsing_root() {
        if !git_is_available() {
            return;
        }

        let repo = tempfile::tempdir().unwrap();
        git(repo.path(), &["init"]);
        let nested = repo.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let rooted = RootedFs::new(&nested).unwrap();

        assert!(matches!(
            rooted.github_status(""),
            Err(FsError::PathEscapesRoot)
        ));
    }

    #[test]
    fn prepares_pull_heads_only_for_the_selected_matching_github_repository() {
        if !git_is_available() {
            return;
        }

        let temp = tempfile::tempdir().unwrap();
        let rooted = RootedFs::new(temp.path()).unwrap();
        let local_repo = temp.path().join("local-repo");
        fs::create_dir(&local_repo).unwrap();
        git(&local_repo, &["init"]);
        assert!(matches!(
            rooted.prepare_github_pull_head(
                "local-repo",
                97,
                "not-an-oid",
                "panarch/caffold",
            ),
            Err(FsError::GithubRepositoryNotFound { path }) if path == "local-repo"
        ));

        let repo_path = temp.path().join("repo");
        fs::create_dir(&repo_path).unwrap();
        git(&repo_path, &["init"]);
        git(
            &repo_path,
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/panarch/caffold.git",
            ],
        );
        fs::create_dir(repo_path.join("nested")).unwrap();

        let mismatch = rooted
            .prepare_github_pull_head("repo/nested", 97, "not-an-oid", "other/caffold")
            .unwrap_err();
        assert!(matches!(
            mismatch,
            FsError::GithubPullRepositoryMismatch { expected, actual }
                if expected == "other/caffold" && actual == "panarch/caffold"
        ));

        let invalid_oid = rooted
            .prepare_github_pull_head("repo/nested", 97, "not-an-oid", "panarch/caffold")
            .unwrap_err();
        assert!(matches!(
            invalid_oid,
            FsError::InvalidGithubPullHeadOid { oid } if oid == "not-an-oid"
        ));
    }

    #[test]
    fn maps_github_pull_head_preparation_failures_at_the_filesystem_owner() {
        let requested_path = "repo/nested";
        let pull_path = "panarch/caffold#97";

        assert!(matches!(
            github_pull_head_fs_error(
                github::GithubPullHeadError::RemoteNotFound,
                requested_path,
                pull_path,
            ),
            FsError::GithubRepositoryNotFound { path } if path == requested_path
        ));
        assert!(matches!(
            github_pull_head_fs_error(
                github::GithubPullHeadError::InvalidOid("invalid".to_string()),
                requested_path,
                pull_path,
            ),
            FsError::InvalidGithubPullHeadOid { oid } if oid == "invalid"
        ));
        assert!(matches!(
            github_pull_head_fs_error(
                github::GithubPullHeadError::Stale {
                    expected: "1".repeat(40),
                    actual: "2".repeat(40),
                },
                requested_path,
                pull_path,
            ),
            FsError::GithubPullHeadStale { expected, actual }
                if expected == "1".repeat(40) && actual == "2".repeat(40)
        ));
        assert!(matches!(
            github_pull_head_fs_error(
                github::GithubPullHeadError::FetchFailed,
                requested_path,
                pull_path,
            ),
            FsError::GithubPullHeadUnavailable { path } if path == pull_path
        ));
        assert!(matches!(
            github_pull_head_fs_error(
                github::GithubPullHeadError::PrepareFailed,
                requested_path,
                pull_path,
            ),
            FsError::GithubPullHeadUnavailable { path } if path == pull_path
        ));
    }

    #[test]
    fn renamed_pull_file_exposes_both_rooted_and_repo_relative_paths() {
        let repository = DirectoryGitInfo {
            root_path: "projects/repo".to_string(),
            branch: None,
            dirty: false,
        };
        let file = github::GithubPullFile {
            filename: "src/new.rs".to_string(),
            previous_filename: Some("src/old.rs".to_string()),
            status: "R".to_string(),
            additions: 0,
            deletions: 0,
            changes: 0,
            patch: None,
            blob_url: None,
            raw_url: None,
        };

        let response = github_pull_file(&repository, file);
        assert_eq!(response.path, "projects/repo/src/new.rs");
        assert_eq!(response.repo_relative_path, "src/new.rs");
        assert_eq!(
            response.previous_path.as_deref(),
            Some("projects/repo/src/old.rs")
        );
        assert_eq!(
            response.previous_repo_relative_path.as_deref(),
            Some("src/old.rs")
        );
    }

    #[test]
    fn github_diff_stats_omit_only_ambiguous_unavailable_zeroes() {
        assert_eq!(optional_github_diff_stats(0, 0, false), (None, None));
        assert_eq!(optional_github_diff_stats(7, 3, false), (Some(7), Some(3)));
        assert_eq!(optional_github_diff_stats(0, 0, true), (Some(0), Some(0)));
    }
}

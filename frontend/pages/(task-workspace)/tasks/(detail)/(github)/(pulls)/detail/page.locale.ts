import type { Messages } from "#app/localization.js";

export const copy = {
  selectPullRequestInspectIt: {
    en: "Select a pull request to inspect it.",
    ko: "살펴볼 풀 리퀘스트를 선택하세요.",
  },
  loadingPullRequestNumber: {
    en: "Loading pull request #{number}...",
    ko: "풀 리퀘스트 #{number} 불러오는 중…",
  },
  noDescription: { en: "No description.", ko: "설명이 없습니다." },
  openConversationCommentNumberOnGitHubInNewTab: {
    en: "Open conversation comment {number} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 대화 댓글 {number} 열기",
  },
  noCommentBody: { en: "No comment body.", ko: "댓글 본문이 없습니다." },
  noReviewBody: { en: "No review body.", ko: "리뷰 본문이 없습니다." },
  openCommitShortShaOnGitHubInNewTab: {
    en: "Open commit {shortSha} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 커밋 {shortSha} 열기",
  },
  startTaskForPullRequestNumber: {
    en: "Start Task for pull request #{number}",
    ko: "풀 리퀘스트 #{number} 작업 시작",
  },
  startTask: { en: "Start Task", ko: "작업 시작" },
  openFilesForPRNumber: {
    en: "Open files for PR #{number}",
    ko: "PR #{number}의 파일 열기",
  },
  files: { en: "Files", ko: "파일" },
  oneFile: { en: "{count} file", ko: "파일 {count}개" },
  fileCount: { en: "{count} files", ko: "파일 {count}개" },
  openPullRequestNumberOnGitHubInNewTab: {
    en: "Open pull request #{number} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 풀 리퀘스트 #{number} 열기",
  },
  draft: { en: "Draft", ko: "초안" },
  description: { en: "Description", ko: "설명" },
  conversation: { en: "Conversation", ko: "대화" },
  noComments: { en: "No comments.", ko: "댓글이 없습니다." },
  reviews: { en: "Reviews", ko: "리뷰" },
  noReviewSummaries: {
    en: "No review summaries.",
    ko: "리뷰 요약이 없습니다.",
  },
  commits: { en: "Commits", ko: "커밋" },
  noCommits: { en: "No commits.", ko: "커밋이 없습니다." },
  pullRequestDetails: {
    en: "Pull request details",
    ko: "풀 리퀘스트 상세 정보",
  },
  pullRequestMarkdownNumber: {
    en: "Pull request Markdown {number}",
    ko: "풀 리퀘스트 Markdown {number}",
  },
} satisfies Messages;

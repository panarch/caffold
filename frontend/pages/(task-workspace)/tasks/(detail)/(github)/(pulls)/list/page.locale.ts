import type { Messages } from "#app/localization.js";

export const copy = {
  newestPullRequestPage: {
    en: "Newest pull request page",
    ko: "가장 최근 풀 리퀘스트 페이지",
  },
  newerPullRequestPage: {
    en: "Newer pull request page",
    ko: "더 최근 풀 리퀘스트 페이지",
  },
  olderPullRequestPage: {
    en: "Older pull request page",
    ko: "더 오래된 풀 리퀘스트 페이지",
  },
  oldestPullRequestPage: {
    en: "Oldest pull request page",
    ko: "가장 오래된 풀 리퀘스트 페이지",
  },
  noTitle: { en: "(no title)", ko: "(제목 없음)" },
  loadingPullRequests: {
    en: "Loading pull requests...",
    ko: "풀 리퀘스트 불러오는 중…",
  },
  gitHubPullRequestsAreUnavailable: {
    en: "GitHub pull requests are unavailable.",
    ko: "GitHub 풀 리퀘스트를 불러올 수 없습니다.",
  },
  pullRequest: { en: "Pull request", ko: "풀 리퀘스트" },
  pullRequestPagination: {
    en: "Pull request pagination",
    ko: "풀 리퀘스트 페이지 탐색",
  },
  openPullRequestNumberTitle: {
    en: "Open pull request #{number}: {title}",
    ko: "풀 리퀘스트 #{number} 열기: {title}",
  },
  oneComment: { en: "{count} comment", ko: "댓글 {count}개" },
  commentCount: { en: "{count} comments", ko: "댓글 {count}개" },
  draft: { en: "Draft", ko: "초안" },
  noPullRequests: { en: "No pull requests.", ko: "풀 리퀘스트가 없습니다." },
  gitHubPullRequests: { en: "GitHub pull requests", ko: "GitHub 풀 리퀘스트" },
} satisfies Messages;

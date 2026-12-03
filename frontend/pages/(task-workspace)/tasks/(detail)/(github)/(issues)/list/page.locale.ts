import type { Messages } from "#app/localization.js";

export const copy = {
  newestIssuePage: { en: "Newest issue page", ko: "가장 최근 이슈 페이지" },
  newerIssuePage: { en: "Newer issue page", ko: "더 최근 이슈 페이지" },
  olderIssuePage: { en: "Older issue page", ko: "더 오래된 이슈 페이지" },
  oldestIssuePage: { en: "Oldest issue page", ko: "가장 오래된 이슈 페이지" },
  noTitle: { en: "(no title)", ko: "(제목 없음)" },
  gitHubIssuesAreUnavailable: {
    en: "GitHub issues are unavailable.",
    ko: "GitHub 이슈를 불러올 수 없습니다.",
  },
  issuePagination: { en: "Issue pagination", ko: "이슈 페이지 탐색" },
  loadingIssues: { en: "Loading issues...", ko: "이슈 불러오는 중…" },
  openIssueNumberTitle: {
    en: "Open issue #{number}: {title}",
    ko: "이슈 #{number} 열기: {title}",
  },
  oneComment: { en: "{count} comment", ko: "댓글 {count}개" },
  commentCount: { en: "{count} comments", ko: "댓글 {count}개" },
  noIssues: { en: "No issues.", ko: "이슈가 없습니다." },
  gitHubIssues: { en: "GitHub issues", ko: "GitHub 이슈" },
} satisfies Messages;

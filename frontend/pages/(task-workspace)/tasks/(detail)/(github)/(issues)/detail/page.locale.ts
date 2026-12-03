import type { Messages } from "#app/localization.js";

export const copy = {
  selectIssueInspectIt: {
    en: "Select an issue to inspect it.",
    ko: "살펴볼 이슈를 선택하세요.",
  },
  issueNumber: { en: "Issue #{number}", ko: "이슈 #{number}" },
  loadingIssueNumber: {
    en: "Loading issue #{number}...",
    ko: "이슈 #{number} 불러오는 중…",
  },
  startTaskForIssueNumber: {
    en: "Start Task for issue #{number}",
    ko: "이슈 #{number} 작업 시작",
  },
  startTask: { en: "Start Task", ko: "작업 시작" },
  openIssueNumberOnGitHubInNewTab: {
    en: "Open issue #{number} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 이슈 #{number} 열기",
  },
  oneComment: { en: "{count} comment", ko: "댓글 {count}개" },
  commentCount: { en: "{count} comments", ko: "댓글 {count}개" },
  noDescription: { en: "No description.", ko: "설명이 없습니다." },
  issueDescription: { en: "Issue description", ko: "이슈 설명" },
} satisfies Messages;

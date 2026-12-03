import type { Messages } from "#app/localization.js";

export const copy = {
  gitHubIssuesAreUnavailable: {
    en: "GitHub issues are unavailable.",
    ko: "GitHub 이슈를 불러올 수 없습니다.",
  },
  oneIssue: {
    en: "{repository} · {count} issue",
    ko: "{repository} · 이슈 {count}개",
  },
  countIssues: {
    en: "{repository} · {count} issues",
    ko: "{repository} · 이슈 {count}개",
  },
} satisfies Messages;

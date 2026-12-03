import type { Messages } from "#app/localization.js";

export const copy = {
  gitHubIssuesAreUnavailable: {
    en: "GitHub issues are unavailable.",
    ko: "GitHub 이슈를 불러올 수 없습니다.",
    ja: "GitHub の Issue を取得できません。",
  },
  oneIssue: {
    en: "{repository} · {count} issue",
    ko: "{repository} · 이슈 {count}개",
    ja: "{repository} · {count}の問題",
  },
  countIssues: {
    en: "{repository} · {count} issues",
    ko: "{repository} · 이슈 {count}개",
    ja: "{repository} · {count}の問題",
  },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  gitHubIssuesAreUnavailable: {
    en: "GitHub issues are unavailable.",
    ko: "GitHub 이슈를 불러올 수 없습니다.",
    ja: "GitHub の Issue を取得できません。",
    es: "Los issues de GitHub no están disponibles.",
    "zh-Hans": "GitHub的问题不可用。",
    "zh-Hant": "GitHub問題不可用。",
  },
  oneIssue: {
    en: "{repository} · {count} issue",
    ko: "{repository} · 이슈 {count}개",
    ja: "{repository} · {count}の問題",
    es: "Problema {repository} · {count}",
    "zh-Hans": "{repository} · {count}问题",
    "zh-Hant": "{repository} · {count}問題",
  },
  countIssues: {
    en: "{repository} · {count} issues",
    ko: "{repository} · 이슈 {count}개",
    ja: "{repository} · {count}の問題",
    es: "Problemas de {repository} · {count}",
    "zh-Hans": "{repository} · {count}问题",
    "zh-Hant": "{repository} · {count} 問題",
  },
} satisfies Messages;

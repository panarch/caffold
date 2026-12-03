import type { Messages } from "#app/localization.js";

export const copy = {
  gitHubPullRequestsAreUnavailable: {
    en: "GitHub pull requests are unavailable.",
    ko: "GitHub 풀 리퀘스트를 불러올 수 없습니다.",
    ja: "GitHubのプルリクエストは利用できません。",
    es: "Las pull requests GitHub no están disponibles.",
    "zh-Hans": "GitHub拉取请求不可用。",
    "zh-Hant": "GitHub的提取要求不可用。",
  },
  onePR: {
    en: "{repository} · {count} PR",
    ko: "{repository} · PR {count}개",
    ja: "{repository} · PR {count} 件",
    es: "{repository} · {count} PR",
    "zh-Hans": "{repository} · {count} 个拉取请求",
    "zh-Hant": "{repository} · {count} 個提取要求",
  },
  countPRs: {
    en: "{repository} · {count} PRs",
    ko: "{repository} · PR {count}개",
    ja: "{repository} · PR {count} 件",
    es: "{repository} · {count} PR",
    "zh-Hans": "{repository} · {count} 个拉取请求",
    "zh-Hant": "{repository} · {count} 個提取要求",
  },
} satisfies Messages;

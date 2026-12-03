import type { Messages } from "#app/localization.js";

export const copy = {
  gitHubPullRequestsAreUnavailable: {
    en: "GitHub pull requests are unavailable.",
    ko: "GitHub 풀 리퀘스트를 불러올 수 없습니다.",
    ja: "GitHubのプルリクエストは利用できません。",
  },
  onePR: {
    en: "{repository} · {count} PR",
    ko: "{repository} · PR {count}개",
    ja: "{repository} · PR {count} 件",
  },
  countPRs: {
    en: "{repository} · {count} PRs",
    ko: "{repository} · PR {count}개",
    ja: "{repository} · PR {count} 件",
  },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  gitHubPullRequestsAreUnavailable: {
    en: "GitHub pull requests are unavailable.",
    ko: "GitHub 풀 리퀘스트를 불러올 수 없습니다.",
  },
  onePR: { en: "{repository} · {count} PR", ko: "{repository} · PR {count}개" },
  countPRs: {
    en: "{repository} · {count} PRs",
    ko: "{repository} · PR {count}개",
  },
} satisfies Messages;

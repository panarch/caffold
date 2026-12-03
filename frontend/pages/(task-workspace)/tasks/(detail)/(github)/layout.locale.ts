import type { Messages } from "#app/localization.js";

export const copy = {
  back: { en: "Back", ko: "뒤로" },
  issue: { en: "Issue", ko: "이슈" },
  backIssues: { en: "Back to issues", ko: "이슈로 돌아가기" },
  issues: { en: "Issues", ko: "이슈" },
  backPullRequests: {
    en: "Back to pull requests",
    ko: "풀 리퀘스트로 돌아가기",
  },
  pRFiles: { en: "PR Files", ko: "PR 파일" },
  backPR: { en: "Back to PR", ko: "PR로 돌아가기" },
  pullRequests: { en: "Pull Requests", ko: "풀 리퀘스트" },
} satisfies Messages;

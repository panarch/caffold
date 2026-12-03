import type { Messages } from "#app/localization.js";

export const copy = {
  back: { en: "Back", ko: "뒤로", ja: "バック" },
  issue: { en: "Issue", ko: "이슈", ja: "Issue" },
  backIssues: { en: "Back to issues", ko: "이슈로 돌아가기", ja: "問題に戻す" },
  issues: { en: "Issues", ko: "이슈", ja: "Issue" },
  backPullRequests: {
    en: "Back to pull requests",
    ko: "풀 리퀘스트로 돌아가기",
    ja: "プルリクエストに戻ります",
  },
  pRFiles: { en: "PR Files", ko: "PR 파일", ja: "PRファイル" },
  backPR: { en: "Back to PR", ko: "PR로 돌아가기", ja: "PRに戻る" },
  pullRequests: {
    en: "Pull Requests",
    ko: "풀 리퀘스트",
    ja: "プルリクエスト",
  },
} satisfies Messages;

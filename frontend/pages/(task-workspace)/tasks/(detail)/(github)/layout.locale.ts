import type { Messages } from "#app/localization.js";

export const copy = {
  back: { en: "Back", ko: "뒤로", ja: "バック", es: "Espalda" },
  issue: { en: "Issue", ko: "이슈", ja: "Issue", es: "Issue" },
  backIssues: {
    en: "Back to issues",
    ko: "이슈로 돌아가기",
    ja: "問題に戻す",
    es: "Volver a los problemas",
  },
  issues: { en: "Issues", ko: "이슈", ja: "Issue", es: "Issues" },
  backPullRequests: {
    en: "Back to pull requests",
    ko: "풀 리퀘스트로 돌아가기",
    ja: "プルリクエストに戻ります",
    es: "Volver a las pull requests",
  },
  pRFiles: {
    en: "PR Files",
    ko: "PR 파일",
    ja: "PRファイル",
    es: "Archivos de PR",
  },
  backPR: {
    en: "Back to PR",
    ko: "PR로 돌아가기",
    ja: "PRに戻る",
    es: "Volver a RR.PP.",
  },
  pullRequests: {
    en: "Pull Requests",
    ko: "풀 리퀘스트",
    ja: "プルリクエスト",
    es: "Pull requests",
  },
} satisfies Messages;

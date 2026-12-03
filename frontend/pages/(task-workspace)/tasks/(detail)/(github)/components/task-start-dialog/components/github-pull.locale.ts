import type { Messages } from "#app/localization.js";

export const copy = {
  pullRequestHead: { en: "Pull request head", ko: "풀 리퀘스트 헤드" },
  pullRequestBaseAndHeadRelationship: {
    en: "Pull request base and head relationship",
    ko: "풀 리퀘스트의 기준 및 헤드 관계",
  },
  base: { en: "Base", ko: "기준" },
  head: { en: "Head", ko: "헤드" },
  taskStartsFromExactHeadCommitYourCurrentCheckout: {
    en: "The Task starts from this exact head commit. Your current checkout stays in place.",
    ko: "이 작업은 정확히 이 헤드 커밋에서 시작합니다. 현재 체크아웃은 그대로 유지됩니다.",
  },
  refreshing: { en: "Refreshing...", ko: "새로 고치는 중…" },
  refreshPR: { en: "Refresh PR", ko: "PR 새로고침" },
  exactPullRequestHeadUnavailableRefreshPRDetailsAnd: {
    en: "The exact pull request head is unavailable. Refresh the PR details and try again.",
    ko: "풀 리퀘스트의 정확한 헤드를 사용할 수 없습니다. PR 상세 정보를 새로 고친 뒤 다시 시도하세요.",
  },
  exactPullRequestHeadCouldNotBePrepared: {
    en: "The exact pull request head could not be prepared.",
    ko: "풀 리퀘스트의 정확한 헤드를 준비하지 못했습니다.",
  },
  exactPullRequestHeadUnavailable: {
    en: "The exact pull request head is unavailable.",
    ko: "풀 리퀘스트의 정확한 헤드를 사용할 수 없습니다.",
  },
  unavailable: { en: "Unavailable", ko: "사용 불가" },
} satisfies Messages;

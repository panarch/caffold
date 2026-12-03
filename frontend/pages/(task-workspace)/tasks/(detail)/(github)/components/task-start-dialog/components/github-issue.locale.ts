import type { Messages } from "#app/localization.js";

export const copy = {
  loadingBranches: { en: "Loading branches…", ko: "브랜치 불러오는 중…" },
  branchesUnavailable: {
    en: "Branches unavailable",
    ko: "브랜치를 불러올 수 없음",
  },
  baseBranch: { en: "Base branch", ko: "기준 브랜치" },
  chooseBaseBranch: { en: "Choose Base branch", ko: "기준 브랜치 선택" },
  newIssueBranchStartsFromRefYourCurrentCheckout: {
    en: "The new issue branch starts from this ref. Your current checkout stays in place.",
    ko: "새 이슈 브랜치는 이 참조에서 시작합니다. 현재 체크아웃은 그대로 유지됩니다.",
  },
  retry: { en: "Retry", ko: "다시 시도" },
  noBranchAvailableAsTaskBase: {
    en: "No branch is available as a Task base.",
    ko: "작업의 기준으로 쓸 수 있는 브랜치가 없습니다.",
  },
  current: { en: "Current", ko: "현재" },
  remote: { en: "Remote", ko: "원격" },
  local: { en: "Local", ko: "로컬" },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  loadingBranches: {
    en: "Loading branches…",
    ko: "브랜치 불러오는 중…",
    ja: "ブランチを読み込んでいます…",
  },
  branchesUnavailable: {
    en: "Branches unavailable",
    ko: "브랜치를 불러올 수 없음",
    ja: "ブランチ不可",
  },
  baseBranch: { en: "Base branch", ko: "기준 브랜치", ja: "ベース支店" },
  chooseBaseBranch: {
    en: "Choose Base branch",
    ko: "기준 브랜치 선택",
    ja: "ベース支店を選択する",
  },
  newIssueBranchStartsFromRefYourCurrentCheckout: {
    en: "The new issue branch starts from this ref. Your current checkout stays in place.",
    ko: "새 이슈 브랜치는 이 참조에서 시작합니다. 현재 체크아웃은 그대로 유지됩니다.",
    ja: "新しいリリースブランチはこのリファレンスから始まります。現在のチェックアウトはそのまま維持されます。",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  noBranchAvailableAsTaskBase: {
    en: "No branch is available as a Task base.",
    ko: "작업의 기준으로 쓸 수 있는 브랜치가 없습니다.",
    ja: "タスクベースとして利用可能な支店はありません。",
  },
  current: { en: "Current", ko: "현재", ja: "現在" },
  remote: { en: "Remote", ko: "원격", ja: "リモート" },
  local: { en: "Local", ko: "로컬", ja: "ローカル" },
} satisfies Messages;

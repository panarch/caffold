import type { Messages } from "#app/localization.js";

export const copy = {
  waitingForApproval: {
    en: "Waiting for approval",
    ko: "승인 대기 중",
    ja: "承認待ち",
  },
  waitingForInput: {
    en: "Waiting for input",
    ko: "입력 대기 중",
    ja: "入力待ち中",
  },
  waitingForApproval2: {
    en: "waiting for approval",
    ko: "승인 대기 중",
    ja: "承認待ち",
  },
  waitingForInput2: {
    en: "waiting for input",
    ko: "입력 대기 중",
    ja: "入力待ち",
  },
  backgroundWork: {
    en: "background work",
    ko: "백그라운드 작업",
    ja: "背景作業",
  },
  notLoaded: {
    en: "not loaded",
    ko: "불러오지 않음",
    ja: "ロードされていません",
  },
  approvalBadge: { en: "approval", ko: "승인", ja: "承認" },
  backgroundBadge: { en: "background", ko: "백그라운드", ja: "背景" },
  failedBadge: { en: "failed", ko: "실패", ja: "失敗" },
  inputBadge: { en: "input", ko: "입력", ja: "入力" },
  runningBadge: { en: "running", ko: "실행 중", ja: "実行中" },
} satisfies Messages;

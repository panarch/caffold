import type { Messages } from "#app/localization.js";

export const copy = {
  checkFailed: {
    en: "Check failed",
    ko: "확인 실패",
    ja: "チェックに失敗しました",
  },
  checking: { en: "Checking", ko: "확인 중", ja: "確認中" },
  unavailable: { en: "Unavailable", ko: "사용 불가", ja: "利用できません" },
  setupRequired: {
    en: "Setup required",
    ko: "설정 필요",
    ja: "設定が必要です",
  },
  updateRequired: {
    en: "Update required",
    ko: "업데이트 필요",
    ja: "更新が必要",
  },
  restartRequired: {
    en: "Restart required",
    ko: "재시작 필요",
    ja: "再起動が必要",
  },
  ready: { en: "Ready", ko: "준비됨", ja: "準備完了" },
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明" },
  notConnected: {
    en: "Not connected",
    ko: "연결되지 않음",
    ja: "接続されていません",
  },
  aPIKey: { en: "API key", ko: "API 키", ja: "API キー" },
  primaryLimit: { en: "Primary limit", ko: "기본 한도", ja: "主な制限" },
  secondaryLimit: { en: "Secondary limit", ko: "보조 한도", ja: "二次制限" },
  minutesMin: { en: "{minutes} min", ko: "{minutes}분", ja: "{minutes} 分" },
  availableCountAvailable: {
    en: "{availableCount} available",
    ko: "{availableCount}개 사용 가능",
    ja: "{availableCount} 件利用可能",
  },
  signInRequired: {
    en: "Sign-in required",
    ko: "로그인 필요",
    ja: "サインインが必要です",
  },
} satisfies Messages;

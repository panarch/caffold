import type { Messages } from "#app/localization.js";

export const copy = {
  checkFailed: { en: "Check failed", ko: "확인 실패" },
  checking: { en: "Checking", ko: "확인 중" },
  unavailable: { en: "Unavailable", ko: "사용 불가" },
  setupRequired: { en: "Setup required", ko: "설정 필요" },
  updateRequired: { en: "Update required", ko: "업데이트 필요" },
  restartRequired: { en: "Restart required", ko: "재시작 필요" },
  ready: { en: "Ready", ko: "준비됨" },
  unknown: { en: "Unknown", ko: "알 수 없음" },
  notConnected: { en: "Not connected", ko: "연결되지 않음" },
  aPIKey: { en: "API key", ko: "API 키" },
  primaryLimit: { en: "Primary limit", ko: "기본 한도" },
  secondaryLimit: { en: "Secondary limit", ko: "보조 한도" },
  minutesMin: { en: "{minutes} min", ko: "{minutes}분" },
  availableCountAvailable: {
    en: "{availableCount} available",
    ko: "{availableCount}개 사용 가능",
  },
  signInRequired: { en: "Sign-in required", ko: "로그인 필요" },
} satisfies Messages;

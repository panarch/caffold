import type { Messages } from "#app/localization.js";

export const copy = {
  checkFailed: {
    en: "Check failed",
    ko: "확인 실패",
    ja: "チェックに失敗しました",
    es: "Verificación fallida",
  },
  checking: { en: "Checking", ko: "확인 중", ja: "確認中", es: "Comprobando" },
  unavailable: {
    en: "Unavailable",
    ko: "사용 불가",
    ja: "利用できません",
    es: "No disponible",
  },
  setupRequired: {
    en: "Setup required",
    ko: "설정 필요",
    ja: "設定が必要です",
    es: "Configuración requerida",
  },
  updateRequired: {
    en: "Update required",
    ko: "업데이트 필요",
    ja: "更新が必要",
    es: "Se requiere una actualización",
  },
  restartRequired: {
    en: "Restart required",
    ko: "재시작 필요",
    ja: "再起動が必要",
    es: "Se requiere reiniciar",
  },
  ready: { en: "Ready", ko: "준비됨", ja: "準備完了", es: "Listo" },
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明", es: "Desconocido" },
  notConnected: {
    en: "Not connected",
    ko: "연결되지 않음",
    ja: "接続されていません",
    es: "No conectado",
  },
  aPIKey: { en: "API key", ko: "API 키", ja: "API キー", es: "Clave de API" },
  primaryLimit: {
    en: "Primary limit",
    ko: "기본 한도",
    ja: "主な制限",
    es: "Límite principal",
  },
  secondaryLimit: {
    en: "Secondary limit",
    ko: "보조 한도",
    ja: "二次制限",
    es: "Límite secundario",
  },
  minutesMin: {
    en: "{minutes} min",
    ko: "{minutes}분",
    ja: "{minutes} 分",
    es: "{minutes} min",
  },
  availableCountAvailable: {
    en: "{availableCount} available",
    ko: "{availableCount}개 사용 가능",
    ja: "{availableCount} 件利用可能",
    es: "{availableCount} disponible",
  },
  signInRequired: {
    en: "Sign-in required",
    ko: "로그인 필요",
    ja: "サインインが必要です",
    es: "Se requiere iniciar sesión",
  },
} satisfies Messages;

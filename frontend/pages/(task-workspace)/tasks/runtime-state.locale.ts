import type { Messages } from "#app/localization.js";

export const copy = {
  waitingForApproval: {
    en: "Waiting for approval",
    ko: "승인 대기 중",
    ja: "承認待ち",
    es: "En espera de aprobación",
  },
  waitingForInput: {
    en: "Waiting for input",
    ko: "입력 대기 중",
    ja: "入力待ち中",
    es: "Esperando la entrada",
  },
  waitingForApproval2: {
    en: "waiting for approval",
    ko: "승인 대기 중",
    ja: "承認待ち",
    es: "en espera de aprobación",
  },
  waitingForInput2: {
    en: "waiting for input",
    ko: "입력 대기 중",
    ja: "入力待ち",
    es: "Esperando la entrada",
  },
  backgroundWork: {
    en: "background work",
    ko: "백그라운드 작업",
    ja: "背景作業",
    es: "Trabajo de fondo",
  },
  notLoaded: {
    en: "not loaded",
    ko: "불러오지 않음",
    ja: "ロードされていません",
    es: "No cargado",
  },
  approvalBadge: { en: "approval", ko: "승인", ja: "承認", es: "aprobación" },
  backgroundBadge: {
    en: "background",
    ko: "백그라운드",
    ja: "背景",
    es: "fondo",
  },
  failedBadge: { en: "failed", ko: "실패", ja: "失敗", es: "fallida" },
  inputBadge: { en: "input", ko: "입력", ja: "入力", es: "entrada" },
  runningBadge: {
    en: "running",
    ko: "실행 중",
    ja: "実行中",
    es: "en ejecución",
  },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  copyingLabel: {
    en: "Copying {label}",
    ko: "{label} 복사 중",
    ja: "{label}をコピー中…",
    es: "Copiando {label}",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました", es: "Copiado" },
  copyFailedRetryCopyLabel: {
    en: "Copy failed. Retry copy {label}",
    ko: "복사하지 못했습니다. {label} 복사 다시 시도",
    ja: "コピーに失敗しました。{label}のコピーを再試行",
    es: "No se pudo copiar. Reintentar la copia de {label}",
  },
  copyFailed: {
    en: "Copy failed",
    ko: "복사 실패",
    ja: "コピーに失敗しました",
    es: "No se pudo copiar",
  },
  copyLabel: {
    en: "Copy {label}",
    ko: "{label} 복사",
    ja: "{label}をコピー",
    es: "Copiar {label}",
  },
  check: { en: "Check", ko: "확인", ja: "確認", es: "Comprobar" },
  copy: { en: "Copy", ko: "복사", ja: "コピー", es: "Copiar" },
} satisfies Messages;

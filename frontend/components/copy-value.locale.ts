import type { Messages } from "#app/localization.js";

export const copy = {
  copyingLabel: {
    en: "Copying {label}",
    ko: "{label} 복사 중",
    ja: "{label}をコピー中…",
    es: "Copiando {label}",
    "zh-Hans": "正在复制{label}",
    "zh-Hant": "正在複製{label}",
  },
  copied: {
    en: "Copied",
    ko: "복사됨",
    ja: "コピーしました",
    es: "Copiado",
    "zh-Hans": "已复制",
    "zh-Hant": "已複製",
  },
  copyFailedRetryCopyLabel: {
    en: "Copy failed. Retry copy {label}",
    ko: "복사하지 못했습니다. {label} 복사 다시 시도",
    ja: "コピーに失敗しました。{label}のコピーを再試行",
    es: "No se pudo copiar. Reintentar la copia de {label}",
    "zh-Hans": "复制失败。请重试复制{label}",
    "zh-Hant": "複製失敗。請重試複製{label}",
  },
  copyFailed: {
    en: "Copy failed",
    ko: "복사 실패",
    ja: "コピーに失敗しました",
    es: "No se pudo copiar",
    "zh-Hans": "复制失败",
    "zh-Hant": "複製失敗",
  },
  copyLabel: {
    en: "Copy {label}",
    ko: "{label} 복사",
    ja: "{label}をコピー",
    es: "Copiar {label}",
    "zh-Hans": "复制{label}",
    "zh-Hant": "複製{label}",
  },
} satisfies Messages;

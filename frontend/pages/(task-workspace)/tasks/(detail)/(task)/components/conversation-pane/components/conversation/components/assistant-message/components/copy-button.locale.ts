import type { Messages } from "#app/localization.js";

export const copy = {
  copyingMessage: {
    en: "Copying message",
    ko: "메시지 복사 중",
    ja: "メッセージをコピーする",
    es: "Copiando el mensaje",
    "zh-Hans": "正在复制消息",
    "zh-Hant": "正在複製訊息",
  },
  copied: {
    en: "Copied",
    ko: "복사됨",
    ja: "コピーしました",
    es: "Copiado",
    "zh-Hans": "已复制",
    "zh-Hant": "已複製",
  },
  copyFailedRetryCopyMessage: {
    en: "Copy failed. Retry copy message",
    ko: "복사하지 못했습니다. 메시지 복사 다시 시도",
    ja: "コピーに失敗しました。コピーメッセージを再試行してください。",
    es: "Copiado fallido. Intente copiar el mensaje de nuevo",
    "zh-Hans": "复制失败。重试复制消息",
    "zh-Hant": "複製失敗。重試複製訊息",
  },
  copyFailedRetry: {
    en: "Copy failed — retry",
    ko: "복사 실패 · 다시 시도",
    ja: "コピーに失敗しました。再試行してください",
    es: "No se pudo copiar. Reintentar",
    "zh-Hans": "复制失败 · 重试",
    "zh-Hant": "複製失敗 · 重試",
  },
  copyMessage: {
    en: "Copy message",
    ko: "메시지 복사",
    ja: "メッセージをコピーする",
    es: "Copiar mensaje",
    "zh-Hans": "复制消息",
    "zh-Hant": "複製訊息",
  },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  olderMessagesAreTemporarilyUnavailable: {
    en: "Older messages are temporarily unavailable.",
    ko: "일시적으로 이전 메시지를 불러올 수 없습니다.",
    ja: "古いメッセージは一時的に使用できません。",
    es: "Los mensajes anteriores no están disponibles temporalmente.",
    "zh-Hans": "旧消息暂时不可用。",
    "zh-Hant": "較舊的訊息暫時不可用。",
  },
  retryLoadingOlderMessages: {
    en: "Retry loading older messages",
    ko: "이전 메시지 다시 불러오기",
    ja: "古いメッセージの読み込みをもう一度試してください。",
    es: "Intente volver a cargar los mensajes más antiguos",
    "zh-Hans": "重试加载旧消息",
    "zh-Hant": "重試載入舊訊息",
  },
  loadingOlderMessages: {
    en: "Loading older messages...",
    ko: "이전 메시지 불러오는 중…",
    ja: "古いメッセージを読み込んでいます…",
    es: "Cargando mensajes anteriores…",
    "zh-Hans": "加载旧消息...",
    "zh-Hant": "載入舊訊息...",
  },
  loadOlderMessages: {
    en: "Load older messages",
    ko: "이전 메시지 불러오기",
    ja: "古いメッセージを読み込む",
    es: "Cargar mensajes anteriores",
    "zh-Hans": "加载旧消息",
    "zh-Hant": "載入舊訊息",
  },
} satisfies Messages;

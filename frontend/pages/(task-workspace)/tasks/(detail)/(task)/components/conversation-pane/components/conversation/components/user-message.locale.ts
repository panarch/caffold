import type { Messages } from "#app/localization.js";

export const copy = {
  uploadingPercent: {
    en: "Uploading {percent}%",
    ko: "{percent}% 업로드 중",
    ja: "{percent}%をアップロードしています",
    es: "Subiendo {percent}%",
  },
  sending: {
    en: "Sending...",
    ko: "보내는 중…",
    ja: "送信中…",
    es: "Enviando…",
  },
  acceptedSyncing: {
    en: "Accepted - syncing...",
    ko: "수락됨 · 동기화 중…",
    ja: "承認済み - 同期中…",
    es: "Aceptado - sincronizando…",
  },
  deliveryUnconfirmed: {
    en: "Delivery unconfirmed",
    ko: "전달 여부 미확인",
    ja: "配送確認なし",
    es: "Entrega no confirmada",
  },
} satisfies Messages;

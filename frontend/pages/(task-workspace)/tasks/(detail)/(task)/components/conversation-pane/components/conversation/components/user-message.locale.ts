import type { Messages } from "#app/localization.js";

export const copy = {
  uploadingPercent: {
    en: "Uploading {percent}%",
    ko: "{percent}% 업로드 중",
    ja: "{percent}%をアップロードしています",
    es: "Subiendo {percent}%",
    "zh-Hans": "上传{percent}%",
    "zh-Hant": "上傳{percent}%",
  },
  sending: {
    en: "Sending...",
    ko: "보내는 중…",
    ja: "送信中…",
    es: "Enviando…",
    "zh-Hans": "发送中...",
    "zh-Hant": "傳送中...",
  },
  acceptedSyncing: {
    en: "Accepted - syncing...",
    ko: "수락됨 · 동기화 중…",
    ja: "承認済み - 同期中…",
    es: "Aceptado - sincronizando…",
    "zh-Hans": "已接受 - 同步中...",
    "zh-Hant": "已接受 - 同步中...",
  },
  deliveryUnconfirmed: {
    en: "Delivery unconfirmed",
    ko: "전달 여부 미확인",
    ja: "配送確認なし",
    es: "Entrega no confirmada",
    "zh-Hans": "交付未确认",
    "zh-Hant": "交貨未確認",
  },
} satisfies Messages;

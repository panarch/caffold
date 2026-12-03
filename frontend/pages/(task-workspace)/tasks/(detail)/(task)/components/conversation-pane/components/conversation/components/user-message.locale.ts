import type { Messages } from "#app/localization.js";

export const copy = {
  uploadingPercent: { en: "Uploading {percent}%", ko: "{percent}% 업로드 중" },
  sending: { en: "Sending...", ko: "보내는 중…" },
  acceptedSyncing: { en: "Accepted - syncing...", ko: "수락됨 · 동기화 중…" },
  deliveryUnconfirmed: { en: "Delivery unconfirmed", ko: "전달 여부 미확인" },
} satisfies Messages;

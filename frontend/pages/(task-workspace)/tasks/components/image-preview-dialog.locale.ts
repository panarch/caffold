import type { Messages } from "#app/localization.js";

export const copy = {
  attachedImage: { en: "Attached image", ko: "첨부 이미지", ja: "添付画像" },
  imagePreview: {
    en: "Image preview",
    ko: "이미지 미리보기",
    ja: "画像プレビュー",
  },
  closeImagePreview: {
    en: "Close image preview",
    ko: "이미지 미리보기 닫기",
    ja: "画像プレビューを閉じる",
  },
  loadingImage: {
    en: "Loading image...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込み中…",
  },
  imagePreviewUnavailable: {
    en: "Image preview unavailable.",
    ko: "이미지를 미리 볼 수 없습니다.",
    ja: "画像プレビューは利用できません。",
  },
} satisfies Messages;

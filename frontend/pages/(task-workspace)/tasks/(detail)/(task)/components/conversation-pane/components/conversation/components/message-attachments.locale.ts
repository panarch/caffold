import type { Messages } from "#app/localization.js";

export const copy = {
  attachedImage: { en: "Attached image", ko: "첨부 이미지", ja: "添付画像" },
  imagePreviewUnavailable: {
    en: "Image preview unavailable",
    ko: "이미지 미리보기 불가",
    ja: "画像プレビューは利用できません",
  },
  attachedImages: { en: "Attached images", ko: "첨부 이미지", ja: "添付画像" },
  previewName: {
    en: "Preview {name}",
    ko: "{name} 미리보기",
    ja: "{name}のプレビュー",
  },
  previewImage: {
    en: "Preview image",
    ko: "이미지 미리보기",
    ja: "プレビュー画像",
  },
  previewUnavailable: {
    en: "Preview unavailable",
    ko: "미리보기 불가",
    ja: "プレビューは利用できません",
  },
  loadingImage: {
    en: "Loading image...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込み中…",
  },
} satisfies Messages;

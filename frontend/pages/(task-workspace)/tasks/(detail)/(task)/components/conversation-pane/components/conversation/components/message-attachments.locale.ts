import type { Messages } from "#app/localization.js";

export const copy = {
  attachedImage: { en: "Attached image", ko: "첨부 이미지" },
  imagePreviewUnavailable: {
    en: "Image preview unavailable",
    ko: "이미지 미리보기 불가",
  },
  attachedImages: { en: "Attached images", ko: "첨부 이미지" },
  previewName: { en: "Preview {name}", ko: "{name} 미리보기" },
  previewImage: { en: "Preview image", ko: "이미지 미리보기" },
  previewUnavailable: { en: "Preview unavailable", ko: "미리보기 불가" },
  loadingImage: { en: "Loading image...", ko: "이미지 불러오는 중…" },
} satisfies Messages;

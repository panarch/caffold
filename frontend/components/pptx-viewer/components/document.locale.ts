import type { Messages } from "#app/localization.js";

export const copy = {
  mediaNotPlayedInPreview: {
    en: "Media is not played in this preview.",
    ko: "이 미리보기에서는 미디어를 재생하지 않습니다.",
  },
  loadingDocument: { en: "Loading document...", ko: "문서 불러오는 중…" },
  documentCouldNotBeDisplayed: {
    en: "This document could not be displayed.",
    ko: "이 문서를 표시하지 못했습니다.",
  },
  goTextSlideSlide: {
    en: "Go to {text} (slide {slide})",
    ko: "{text} 열기({slide}번 슬라이드)",
  },
  goToSlide: { en: "Go to slide {slide}", ko: "{slide}번 슬라이드로 이동" },
  openTitle: { en: "Open {title}", ko: "{title} 열기" },
  goText: { en: "Go to {text}", ko: "{text}(으)로 이동" },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  embeddedHTMLContentNotShownInPreview: {
    en: "Embedded HTML content is not shown in this preview.",
    ko: "이 미리보기에서는 삽입된 HTML을 표시하지 않습니다.",
  },
  loadingDocument: { en: "Loading document...", ko: "문서 불러오는 중…" },
  documentCouldNotBeDisplayed: {
    en: "This document could not be displayed.",
    ko: "이 문서를 표시하지 못했습니다.",
  },
} satisfies Messages;

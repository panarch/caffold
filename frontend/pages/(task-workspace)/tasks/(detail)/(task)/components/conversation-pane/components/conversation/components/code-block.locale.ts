import type { Messages } from "#app/localization.js";

export const copy = {
  previewMarkdown: { en: "Preview Markdown", ko: "Markdown 미리보기" },
  previewMermaid: { en: "Preview Mermaid", ko: "Mermaid 미리보기" },
  plainText: { en: "Plain text", ko: "일반 텍스트" },
  stopWrappingCodeLines: {
    en: "Stop wrapping code lines",
    ko: "코드 줄바꿈 끄기",
  },
  wrapCodeLines: { en: "Wrap code lines", ko: "코드 줄바꿈" },
  codeBlock: { en: "Code block", ko: "코드 블록" },
  copyingCode: { en: "Copying code", ko: "코드 복사 중" },
  copied: { en: "Copied", ko: "복사됨" },
  copyFailedRetryCopyCode: {
    en: "Copy failed. Retry copy code",
    ko: "복사하지 못했습니다. 코드 복사 다시 시도",
  },
  copyFailedRetry: { en: "Copy failed — retry", ko: "복사 실패 · 다시 시도" },
  copyCode: { en: "Copy code", ko: "코드 복사" },
  check: { en: "Check", ko: "확인" },
  copy: { en: "Copy", ko: "복사" },
} satisfies Messages;

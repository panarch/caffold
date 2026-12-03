import type { Messages } from "#app/localization.js";

export const copy = {
  previewMarkdown: {
    en: "Preview Markdown",
    ko: "Markdown 미리보기",
    ja: "Markdownのプレビュー",
  },
  previewMermaid: {
    en: "Preview Mermaid",
    ko: "Mermaid 미리보기",
    ja: "プレビュー人魚",
  },
  plainText: { en: "Plain text", ko: "일반 텍스트", ja: "プレーンテキスト" },
  stopWrappingCodeLines: {
    en: "Stop wrapping code lines",
    ko: "코드 줄바꿈 끄기",
    ja: "コードの折り返しを解除",
  },
  wrapCodeLines: {
    en: "Wrap code lines",
    ko: "코드 줄바꿈",
    ja: "コードを折り返す",
  },
  codeBlock: { en: "Code block", ko: "코드 블록", ja: "コードブロック" },
  copyingCode: {
    en: "Copying code",
    ko: "코드 복사 중",
    ja: "コードをコピーする",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました" },
  copyFailedRetryCopyCode: {
    en: "Copy failed. Retry copy code",
    ko: "복사하지 못했습니다. 코드 복사 다시 시도",
    ja: "コピーに失敗しました。コピーコードをもう一度試してください。",
  },
  copyFailedRetry: {
    en: "Copy failed — retry",
    ko: "복사 실패 · 다시 시도",
    ja: "コピーに失敗しました。再試行してください",
  },
  copyCode: { en: "Copy code", ko: "코드 복사", ja: "コードをコピーする" },
  check: { en: "Check", ko: "확인", ja: "確認" },
  copy: { en: "Copy", ko: "복사", ja: "コピー" },
} satisfies Messages;

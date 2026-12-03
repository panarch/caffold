import type { Messages } from "#app/localization.js";

export const copy = {
  previewMarkdown: {
    en: "Preview Markdown",
    ko: "Markdown 미리보기",
    ja: "Markdownのプレビュー",
    es: "Vista previa Markdown",
  },
  previewMermaid: {
    en: "Preview Mermaid",
    ko: "Mermaid 미리보기",
    ja: "プレビュー人魚",
    es: "Vista previa de Sirena",
  },
  plainText: {
    en: "Plain text",
    ko: "일반 텍스트",
    ja: "プレーンテキスト",
    es: "Texto sin formato",
  },
  stopWrappingCodeLines: {
    en: "Stop wrapping code lines",
    ko: "코드 줄바꿈 끄기",
    ja: "コードの折り返しを解除",
    es: "Desactivar el ajuste de líneas de código",
  },
  wrapCodeLines: {
    en: "Wrap code lines",
    ko: "코드 줄바꿈",
    ja: "コードを折り返す",
    es: "Ajustar líneas de código",
  },
  codeBlock: {
    en: "Code block",
    ko: "코드 블록",
    ja: "コードブロック",
    es: "Bloque de código",
  },
  copyingCode: {
    en: "Copying code",
    ko: "코드 복사 중",
    ja: "コードをコピーする",
    es: "Copiando código",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました", es: "Copiado" },
  copyFailedRetryCopyCode: {
    en: "Copy failed. Retry copy code",
    ko: "복사하지 못했습니다. 코드 복사 다시 시도",
    ja: "コピーに失敗しました。コピーコードをもう一度試してください。",
    es: "La copia falló. Intente copiar el código de nuevo.",
  },
  copyFailedRetry: {
    en: "Copy failed — retry",
    ko: "복사 실패 · 다시 시도",
    ja: "コピーに失敗しました。再試行してください",
    es: "No se pudo copiar. Reintentar",
  },
  copyCode: {
    en: "Copy code",
    ko: "코드 복사",
    ja: "コードをコピーする",
    es: "Copiar código",
  },
  check: { en: "Check", ko: "확인", ja: "確認", es: "Comprobar" },
  copy: { en: "Copy", ko: "복사", ja: "コピー", es: "Copiar" },
} satisfies Messages;

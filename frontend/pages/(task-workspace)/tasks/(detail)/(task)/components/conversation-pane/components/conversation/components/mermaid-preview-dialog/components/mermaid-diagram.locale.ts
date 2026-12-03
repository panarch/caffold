import type { Messages } from "#app/localization.js";

export const copy = {
  renderingDiagram: {
    en: "Rendering diagram…",
    ko: "다이어그램 표시 중…",
    ja: "レンダリング図…",
  },
  mermaidSource: {
    en: "Mermaid source",
    ko: "Mermaid 원본",
    ja: "人魚のソース",
  },
  retryDiagram: {
    en: "Retry diagram",
    ko: "다이어그램 다시 시도",
    ja: "再試行図",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  mermaidDiagram: {
    en: "Mermaid diagram",
    ko: "Mermaid 다이어그램",
    ja: "人魚図",
  },
  diagramRenderingFailed: {
    en: "Diagram rendering failed.",
    ko: "다이어그램을 표시하지 못했습니다.",
    ja: "図面のレンダリングに失敗しました。",
  },
} satisfies Messages;

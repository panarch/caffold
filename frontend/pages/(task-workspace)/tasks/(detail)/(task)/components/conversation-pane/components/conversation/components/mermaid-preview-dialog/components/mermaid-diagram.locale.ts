import type { Messages } from "#app/localization.js";

export const copy = {
  renderingDiagram: { en: "Rendering diagram…", ko: "다이어그램 표시 중…" },
  mermaidSource: { en: "Mermaid source", ko: "Mermaid 원본" },
  retryDiagram: { en: "Retry diagram", ko: "다이어그램 다시 시도" },
  retry: { en: "Retry", ko: "다시 시도" },
  mermaidDiagram: { en: "Mermaid diagram", ko: "Mermaid 다이어그램" },
  diagramRenderingFailed: {
    en: "Diagram rendering failed.",
    ko: "다이어그램을 표시하지 못했습니다.",
  },
} satisfies Messages;

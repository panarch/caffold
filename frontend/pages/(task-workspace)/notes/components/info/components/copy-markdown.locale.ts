import type { Messages } from "#app/localization.js";

export const copy = {
  action: {
    en: "Copy Markdown",
    ko: "Markdown 복사",
    ja: "Markdown をコピー",
    es: "Copiar Markdown",
    "zh-Hans": "复制 Markdown",
    "zh-Hant": "複製 Markdown",
  },
  description: {
    en: "Copies its content as Markdown.",
    ko: "노트 본문을 Markdown으로 복사합니다.",
    ja: "ノートの内容を Markdown としてコピーします。",
    es: "Copia su contenido como Markdown.",
    "zh-Hans": "将其内容复制为Markdown。",
    "zh-Hant": "將其內容複製為Markdown。",
  },
  copied: {
    en: "Copied",
    ko: "복사됨",
    ja: "コピーしました",
    es: "Copiado",
    "zh-Hans": "已复制",
    "zh-Hant": "已複製",
  },
  failed: {
    en: "Copy failed — retry",
    ko: "복사 실패 — 다시 시도",
    ja: "コピーに失敗しました。再試行してください",
    es: "No se pudo copiar. Reintentar",
    "zh-Hans": "复制失败 · 重试",
    "zh-Hant": "複製失敗 · 重試",
  },
} satisfies Messages;

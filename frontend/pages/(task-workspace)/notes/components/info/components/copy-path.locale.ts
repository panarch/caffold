import type { Messages } from "#app/localization.js";

export const copy = {
  action: {
    en: "Copy path",
    ko: "경로 복사",
    ja: "パスをコピー",
    es: "Copiar ruta",
    "zh-Hans": "复制路径",
    "zh-Hant": "複製路徑",
  },
  description: {
    en: "Copies its folders, name, and id, for an agent.",
    ko: "에이전트에 전달할 폴더 경로, 노트 이름과 ID를 복사합니다.",
    ja: "エージェントに渡せるよう、フォルダー名、ノート名、ID をコピーします。",
    es: "Copia las carpetas, el nombre y el ID de la nota para un agente.",
    "zh-Hans": "为智能体复制其文件夹、名称和 ID。",
    "zh-Hant": "為代理程式複製其資料夾、名稱和ID。",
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

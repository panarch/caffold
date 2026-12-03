import type { Messages } from "#app/localization.js";

export const copy = {
  action: {
    en: "Copy path",
    ko: "경로 복사",
    ja: "パスをコピー",
    es: "Copiar ruta",
  },
  description: {
    en: "Copies its folders, name, and id, for an agent.",
    ko: "에이전트에 전달할 폴더 경로, 노트 이름과 ID를 복사합니다.",
    ja: "エージェントに渡せるよう、フォルダー名、ノート名、ID をコピーします。",
    es: "Copia las carpetas, el nombre y el ID de la nota para un agente.",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました", es: "Copiado" },
  failed: {
    en: "Copy failed — retry",
    ko: "복사 실패 — 다시 시도",
    ja: "コピーに失敗しました。再試行してください",
    es: "No se pudo copiar. Reintentar",
  },
} satisfies Messages;

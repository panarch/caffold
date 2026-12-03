import type { Messages } from "#app/localization.js";

export const copy = {
  working: { en: "Working", ko: "작업 중", ja: "働いている", es: "De trabajo" },
  workingForDuration: {
    en: "Working for {duration}",
    ko: "{duration} 동안 작업 중",
    ja: "{duration}のために働いています",
    es: "Trabajando para {duration}",
  },
  thinking: { en: "Thinking", ko: "생각 중", ja: "思考中", es: "Razonando" },
  runningCommand: {
    en: "Running command",
    ko: "명령 실행 중",
    ja: "実行コマンド",
    es: "Comando de ejecución",
  },
  editingFiles: {
    en: "Editing files",
    ko: "파일 편집 중",
    ja: "ファイルの編集",
    es: "Edición de archivos",
  },
  updatingPlan: {
    en: "Updating plan",
    ko: "플랜 업데이트 중",
    ja: "プランの更新",
    es: "Actualizando el plan",
  },
} satisfies Messages;

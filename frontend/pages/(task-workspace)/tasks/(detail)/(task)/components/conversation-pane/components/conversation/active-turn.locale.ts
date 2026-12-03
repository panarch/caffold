import type { Messages } from "#app/localization.js";

export const copy = {
  working: { en: "Working", ko: "작업 중" },
  workingForDuration: {
    en: "Working for {duration}",
    ko: "{duration} 동안 작업 중",
  },
  thinking: { en: "Thinking", ko: "생각 중" },
  runningCommand: { en: "Running command", ko: "명령 실행 중" },
  editingFiles: { en: "Editing files", ko: "파일 편집 중" },
  updatingPlan: { en: "Updating plan", ko: "플랜 업데이트 중" },
} satisfies Messages;

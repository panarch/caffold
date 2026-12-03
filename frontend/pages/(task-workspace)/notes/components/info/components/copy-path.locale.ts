import type { Messages } from "#app/localization.js";

export const copy = {
  action: { en: "Copy path", ko: "경로 복사" },
  description: {
    en: "Copies its folders, name, and id, for an agent.",
    ko: "에이전트에 전달할 폴더 경로, 노트 이름과 ID를 복사합니다.",
  },
  copied: { en: "Copied", ko: "복사됨" },
  failed: { en: "Copy failed — retry", ko: "복사 실패 — 다시 시도" },
} satisfies Messages;

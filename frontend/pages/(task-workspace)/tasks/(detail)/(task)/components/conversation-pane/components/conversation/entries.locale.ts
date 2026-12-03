import type { Messages } from "#app/localization.js";

export const copy = {
  plan: { en: "Plan", ko: "플랜" },
  error: { en: "Error", ko: "오류" },
  count1ChangedFile: { en: "1 changed file", ko: "변경된 파일 1개" },
  countChangedFiles: {
    en: "{count} changed files",
    ko: "변경된 파일 {count}개",
  },
  workedForDuration: {
    en: "Worked for {duration}",
    ko: "{duration} 동안 작업함",
  },
  workDetails: { en: "Work details", ko: "작업 상세 정보" },
  attachedImageNumber: {
    en: "Attached image {number}",
    ko: "첨부 이미지 {number}",
  },
  statusLabel: { en: "Status: {status}", ko: "상태: {status}" },
  generatedImageName: { en: "Generated image.png", ko: "생성된 이미지.png" },
} satisfies Messages;

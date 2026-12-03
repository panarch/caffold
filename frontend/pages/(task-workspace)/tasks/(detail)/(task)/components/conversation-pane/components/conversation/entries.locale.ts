import type { Messages } from "#app/localization.js";

export const copy = {
  plan: { en: "Plan", ko: "플랜", ja: "プラン" },
  error: { en: "Error", ko: "오류", ja: "エラー" },
  count1ChangedFile: {
    en: "1 changed file",
    ko: "변경된 파일 1개",
    ja: "1つの変更されたファイル",
  },
  countChangedFiles: {
    en: "{count} changed files",
    ko: "변경된 파일 {count}개",
    ja: "{count}はファイルを変更しました",
  },
  workedForDuration: {
    en: "Worked for {duration}",
    ko: "{duration} 동안 작업함",
    ja: "{duration}のために働きました",
  },
  workDetails: { en: "Work details", ko: "작업 상세 정보", ja: "作業の詳細" },
  attachedImageNumber: {
    en: "Attached image {number}",
    ko: "첨부 이미지 {number}",
    ja: "添付画像 {number}",
  },
  statusLabel: {
    en: "Status: {status}",
    ko: "상태: {status}",
    ja: "状態: {status}",
  },
  generatedImageName: {
    en: "Generated image.png",
    ko: "생성된 이미지.png",
    ja: "生成されたimage.png",
  },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  plan: { en: "Plan", ko: "플랜", ja: "プラン", es: "Plan" },
  error: { en: "Error", ko: "오류", ja: "エラー", es: "Error informático" },
  count1ChangedFile: {
    en: "1 changed file",
    ko: "변경된 파일 1개",
    ja: "1つの変更されたファイル",
    es: "1 archivo cambiado",
  },
  countChangedFiles: {
    en: "{count} changed files",
    ko: "변경된 파일 {count}개",
    ja: "{count}はファイルを変更しました",
    es: "{count} cambió archivos",
  },
  workedForDuration: {
    en: "Worked for {duration}",
    ko: "{duration} 동안 작업함",
    ja: "{duration}のために働きました",
    es: "Trabajé para {duration}",
  },
  workDetails: {
    en: "Work details",
    ko: "작업 상세 정보",
    ja: "作業の詳細",
    es: "Detalles del trabajo",
  },
  attachedImageNumber: {
    en: "Attached image {number}",
    ko: "첨부 이미지 {number}",
    ja: "添付画像 {number}",
    es: "Imagen adjunta {number}",
  },
  statusLabel: {
    en: "Status: {status}",
    ko: "상태: {status}",
    ja: "状態: {status}",
    es: "Estado: {status}",
  },
  generatedImageName: {
    en: "Generated image.png",
    ko: "생성된 이미지.png",
    ja: "生成されたimage.png",
    es: "Imagen generada.png",
  },
} satisfies Messages;

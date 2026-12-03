import type { Messages } from "#app/localization.js";

export const copy = {
  backFiles: { en: "Back to files", ko: "파일로 돌아가기" },
  selectFileInspectIt: {
    en: "Select a file to inspect it.",
    ko: "살펴볼 파일을 선택하세요.",
  },
  file: { en: "File", ko: "파일" },
  stopWrappingCodeLines: {
    en: "Stop wrapping code lines",
    ko: "코드 줄바꿈 끄기",
  },
  wrapCodeLines: { en: "Wrap code lines", ko: "코드 줄바꿈" },
  zoom: { en: "Zoom", ko: "확대/축소" },
  changedFiles: { en: "Changed files", ko: "변경된 파일" },
  loadingFile: { en: "Loading file...", ko: "파일 불러오는 중…" },
  titleNotice: { en: "{title} notice", ko: "{title} 알림" },
  loadingImage: { en: "Loading image...", ko: "이미지 불러오는 중…" },
  nameImage: { en: "{name} image", ko: "{name} 이미지" },
  changeView: { en: "Change view", ko: "보기 변경" },
  show: { en: "Show", ko: "표시" },
  titleSource: { en: "{title} source", ko: "{title} 원본" },
  titleDiff: { en: "{title} diff", ko: "{title} Diff" },
  titleVisual: { en: "{title} visual", ko: "{title} 이미지 보기" },
  titlePreview: { en: "{title} preview", ko: "{title} 미리보기" },
  previousFileName: { en: "Previous file {name}", ko: "이전 파일 {name}" },
  previous: { en: "Previous", ko: "이전" },
  nextFileName: { en: "Next file {name}", ko: "다음 파일 {name}" },
  next: { en: "Next", ko: "다음" },
  imagePreviewFailedLoad: {
    en: "Image preview failed to load.",
    ko: "이미지 미리보기를 불러오지 못했습니다.",
  },
} satisfies Messages;

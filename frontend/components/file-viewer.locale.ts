import type { Messages } from "#app/localization.js";

export const copy = {
  backFiles: {
    en: "Back to files",
    ko: "파일로 돌아가기",
    ja: "ファイル一覧に戻る",
  },
  selectFileInspectIt: {
    en: "Select a file to inspect it.",
    ko: "살펴볼 파일을 선택하세요.",
    ja: "確認するファイルを選択してください。",
  },
  file: { en: "File", ko: "파일", ja: "ファイル" },
  stopWrappingCodeLines: {
    en: "Stop wrapping code lines",
    ko: "코드 줄바꿈 끄기",
    ja: "コードの折り返しを解除",
  },
  wrapCodeLines: {
    en: "Wrap code lines",
    ko: "코드 줄바꿈",
    ja: "コードを折り返す",
  },
  zoom: { en: "Zoom", ko: "확대/축소", ja: "ズーム" },
  changedFiles: {
    en: "Changed files",
    ko: "변경된 파일",
    ja: "変更されたファイル",
  },
  loadingFile: {
    en: "Loading file...",
    ko: "파일 불러오는 중…",
    ja: "ファイルを読み込んでいます…",
  },
  titleNotice: {
    en: "{title} notice",
    ko: "{title} 알림",
    ja: "{title}のお知らせ",
  },
  loadingImage: {
    en: "Loading image...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込み中…",
  },
  nameImage: { en: "{name} image", ko: "{name} 이미지", ja: "{name}画像" },
  changeView: { en: "Change view", ko: "보기 변경", ja: "表示を切り替え" },
  show: { en: "Show", ko: "표시", ja: "表示" },
  titleSource: {
    en: "{title} source",
    ko: "{title} 원본",
    ja: "{title}のソース",
  },
  titleDiff: { en: "{title} diff", ko: "{title} Diff", ja: "{title}の Diff" },
  titleVisual: {
    en: "{title} visual",
    ko: "{title} 이미지 보기",
    ja: "{title}の画像",
  },
  titlePreview: {
    en: "{title} preview",
    ko: "{title} 미리보기",
    ja: "{title}のプレビュー",
  },
  previousFileName: {
    en: "Previous file {name}",
    ko: "이전 파일 {name}",
    ja: "前のファイル: {name}",
  },
  previous: { en: "Previous", ko: "이전", ja: "前の" },
  nextFileName: {
    en: "Next file {name}",
    ko: "다음 파일 {name}",
    ja: "次のファイル: {name}",
  },
  next: { en: "Next", ko: "다음", ja: "次の" },
  imagePreviewFailedLoad: {
    en: "Image preview failed to load.",
    ko: "이미지 미리보기를 불러오지 못했습니다.",
    ja: "画像プレビューの読み込みに失敗しました。",
  },
} satisfies Messages;

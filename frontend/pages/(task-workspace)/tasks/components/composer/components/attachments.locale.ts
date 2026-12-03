import type { Messages } from "#app/localization.js";

export const copy = {
  imagesSend: { en: "Images to send", ko: "전송할 이미지", ja: "送信する画像" },
  filesSend: { en: "Files to send", ko: "전송할 파일", ja: "送信するファイル" },
  previewName: {
    en: "Preview {name}",
    ko: "{name} 미리보기",
    ja: "{name}のプレビュー",
  },
  previewImage: {
    en: "Preview image",
    ko: "이미지 미리보기",
    ja: "プレビュー画像",
  },
  removeName: {
    en: "Remove {name}",
    ko: "{name} 제거",
    ja: "{name}を削除する",
  },
  removeImage: { en: "Remove image", ko: "이미지 제거", ja: "画像を削除する" },
  file: { en: "File", ko: "파일", ja: "ファイル" },
  removeFile: { en: "Remove file", ko: "파일 제거", ja: "ファイルを削除する" },
} satisfies Messages;

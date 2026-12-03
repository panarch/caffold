import type { Messages } from "#app/localization.js";

export const copy = {
  image: { en: "Image", ko: "이미지", ja: "画像" },
  visual: { en: "Visual", ko: "이미지 보기", ja: "ビジュアル" },
  diff: { en: "Diff", ko: "Diff", ja: "Diff" },
  blocked: { en: "blocked", ko: "차단됨", ja: "ブロック中" },
  dir: { en: "dir", ko: "디렉터리", ja: "ディレクトリ" },
  dirLink: {
    en: "dir link",
    ko: "디렉터리 링크",
    ja: "ディレクトリへのリンク",
  },
  file: { en: "file", ko: "파일", ja: "ファイル" },
  fileLink: { en: "file link", ko: "파일 링크", ja: "ファイルへのリンク" },
  link: { en: "link", ko: "링크", ja: "リンク" },
  other: { en: "other", ko: "기타", ja: "その他" },
  lineStats: {
    en: "{additions} additions and {deletions} deletions",
    ko: "{additions}줄 추가, {deletions}줄 삭제",
    ja: "追加 {additions} 行、削除 {deletions} 行",
  },
  avifImage: { en: "AVIF image", ko: "AVIF 이미지", ja: "AVIF画像" },
  gifImage: { en: "GIF image", ko: "GIF 이미지", ja: "GIF画像" },
  jpegImage: { en: "JPEG image", ko: "JPEG 이미지", ja: "JPEG画像" },
  pngImage: { en: "PNG image", ko: "PNG 이미지", ja: "PNG画像" },
  svgImage: { en: "SVG image", ko: "SVG 이미지", ja: "SVG画像" },
  webpImage: { en: "WebP image", ko: "WebP 이미지", ja: "WebP画像" },
} satisfies Messages;

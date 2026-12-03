import type { Messages } from "#app/localization.js";

export const copy = {
  image: { en: "Image", ko: "이미지", ja: "画像", es: "Imagen" },
  visual: { en: "Visual", ko: "이미지 보기", ja: "ビジュアル", es: "Visual" },
  diff: { en: "Diff", ko: "Diff", ja: "Diff", es: "Diff" },
  blocked: { en: "blocked", ko: "차단됨", ja: "ブロック中", es: "bloqueado" },
  dir: { en: "dir", ko: "디렉터리", ja: "ディレクトリ", es: "directorio" },
  dirLink: {
    en: "dir link",
    ko: "디렉터리 링크",
    ja: "ディレクトリへのリンク",
    es: "enlace a un directorio",
  },
  file: { en: "file", ko: "파일", ja: "ファイル", es: "archivo" },
  fileLink: {
    en: "file link",
    ko: "파일 링크",
    ja: "ファイルへのリンク",
    es: "enlace a un archivo",
  },
  link: { en: "link", ko: "링크", ja: "リンク", es: "enlace" },
  other: { en: "other", ko: "기타", ja: "その他", es: "otro" },
  lineStats: {
    en: "{additions} additions and {deletions} deletions",
    ko: "{additions}줄 추가, {deletions}줄 삭제",
    ja: "追加 {additions} 行、削除 {deletions} 行",
    es: "{additions} líneas añadidas y {deletions} eliminadas",
  },
  avifImage: {
    en: "AVIF image",
    ko: "AVIF 이미지",
    ja: "AVIF画像",
    es: "Imagen AVIF",
  },
  gifImage: {
    en: "GIF image",
    ko: "GIF 이미지",
    ja: "GIF画像",
    es: "Imagen GIF",
  },
  jpegImage: {
    en: "JPEG image",
    ko: "JPEG 이미지",
    ja: "JPEG画像",
    es: "Imagen JPEG",
  },
  pngImage: {
    en: "PNG image",
    ko: "PNG 이미지",
    ja: "PNG画像",
    es: "Imagen PNG",
  },
  svgImage: {
    en: "SVG image",
    ko: "SVG 이미지",
    ja: "SVG画像",
    es: "Imagen SVG",
  },
  webpImage: {
    en: "WebP image",
    ko: "WebP 이미지",
    ja: "WebP画像",
    es: "Imagen WebP",
  },
} satisfies Messages;

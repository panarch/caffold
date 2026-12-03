import type { Messages } from "#app/localization.js";

export const copy = {
  image: { en: "Image", ko: "이미지" },
  visual: { en: "Visual", ko: "이미지 보기" },
  diff: { en: "Diff", ko: "Diff" },
  blocked: { en: "blocked", ko: "차단됨" },
  dir: { en: "dir", ko: "디렉터리" },
  dirLink: { en: "dir link", ko: "디렉터리 링크" },
  file: { en: "file", ko: "파일" },
  fileLink: { en: "file link", ko: "파일 링크" },
  link: { en: "link", ko: "링크" },
  other: { en: "other", ko: "기타" },
  lineStats: {
    en: "{additions} additions and {deletions} deletions",
    ko: "{additions}줄 추가, {deletions}줄 삭제",
  },
  avifImage: { en: "AVIF image", ko: "AVIF 이미지" },
  gifImage: { en: "GIF image", ko: "GIF 이미지" },
  jpegImage: { en: "JPEG image", ko: "JPEG 이미지" },
  pngImage: { en: "PNG image", ko: "PNG 이미지" },
  svgImage: { en: "SVG image", ko: "SVG 이미지" },
  webpImage: { en: "WebP image", ko: "WebP 이미지" },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  attachedImage: {
    en: "Attached image",
    ko: "첨부 이미지",
    ja: "添付画像",
    es: "Imagen adjunta",
    "zh-Hans": "附件图片",
    "zh-Hant": "附件圖片",
  },
  imagePreview: {
    en: "Image preview",
    ko: "이미지 미리보기",
    ja: "画像プレビュー",
    es: "Vista previa de la imagen",
    "zh-Hans": "图像预览",
    "zh-Hant": "影象預覽",
  },
  closeImagePreview: {
    en: "Close image preview",
    ko: "이미지 미리보기 닫기",
    ja: "画像プレビューを閉じる",
    es: "Cerrar la vista previa de la imagen",
    "zh-Hans": "关闭图像预览",
    "zh-Hant": "關閉影象預覽",
  },
  loadingImage: {
    en: "Loading image...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込み中…",
    es: "Cargando imagen…",
    "zh-Hans": "加载图像...",
    "zh-Hant": "載入圖片...",
  },
  imagePreviewUnavailable: {
    en: "Image preview unavailable.",
    ko: "이미지를 미리 볼 수 없습니다.",
    ja: "画像プレビューは利用できません。",
    es: "Vista previa de la imagen no disponible.",
    "zh-Hans": "无法预览图像。",
    "zh-Hant": "無法預覽影象。",
  },
} satisfies Messages;

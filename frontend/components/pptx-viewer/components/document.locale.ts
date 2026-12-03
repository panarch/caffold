import type { Messages } from "#app/localization.js";

export const copy = {
  mediaNotPlayedInPreview: {
    en: "Media is not played in this preview.",
    ko: "이 미리보기에서는 미디어를 재생하지 않습니다.",
    ja: "このプレビューではメディアが再生されません。",
    es: "Los medios no se reproducen en esta vista previa.",
  },
  loadingDocument: {
    en: "Loading document...",
    ko: "문서 불러오는 중…",
    ja: "ドキュメントを読み込み中…",
    es: "Cargando documento…",
  },
  documentCouldNotBeDisplayed: {
    en: "This document could not be displayed.",
    ko: "이 문서를 표시하지 못했습니다.",
    ja: "このドキュメントを表示できませんでした。",
    es: "No se pudo mostrar este documento.",
  },
  goTextSlideSlide: {
    en: "Go to {text} (slide {slide})",
    ko: "{text} 열기({slide}번 슬라이드)",
    ja: "{text}（スライド {slide}）へ移動",
    es: "Ir a {text} (diapositiva {slide})",
  },
  goToSlide: {
    en: "Go to slide {slide}",
    ko: "{slide}번 슬라이드로 이동",
    ja: "スライド {slide} へ移動",
    es: "Ir a la diapositiva {slide}",
  },
  openTitle: {
    en: "Open {title}",
    ko: "{title} 열기",
    ja: "{title}を開く",
    es: "Abrir {title}",
  },
  goText: {
    en: "Go to {text}",
    ko: "{text}(으)로 이동",
    ja: "{text}に移動する",
    es: "Ve a {text}",
  },
} satisfies Messages;

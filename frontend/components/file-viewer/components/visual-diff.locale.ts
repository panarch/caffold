import type { Messages } from "#app/localization.js";

export const copy = {
  before: { en: "Before", ko: "변경 전", ja: "変更前", es: "Antes" },
  after: { en: "After", ko: "변경 후", ja: "変更後", es: "Después" },
  sideBySide: {
    en: "Side by side",
    ko: "나란히 보기",
    ja: "並べて表示",
    es: "Junto a lado",
  },
  difference: {
    en: "Difference",
    ko: "차이 이미지",
    ja: "差分",
    es: "Diferencia",
  },
  noChangeForFile: {
    en: "No change for this file.",
    ko: "이 파일의 변경 사항이 없습니다.",
    ja: "このファイルには変更はありません。",
    es: "Sin cambios para este archivo.",
  },
  loadingImages: {
    en: "Loading images...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込んでいます…",
    es: "Cargando imágenes…",
  },
  visualComparison: {
    en: "Visual comparison",
    ko: "이미지 비교",
    ja: "画像比較",
    es: "Comparación visual",
  },
  show: { en: "Show", ko: "표시", ja: "表示", es: "Mostrar" },
  visual: { en: "Visual", ko: "이미지 보기", ja: "ビジュアル", es: "Visual" },
  pictureCouldNotBeLoaded: {
    en: "This picture could not be loaded.",
    ko: "이 이미지를 불러오지 못했습니다.",
    ja: "この画像を読み込めませんでした。",
    es: "No se pudo cargar esta imagen.",
  },
  differenceNeedsBothPictures: {
    en: "Difference needs both pictures.",
    ko: "차이를 보려면 두 이미지가 모두 필요합니다.",
    ja: "差分を表示するには両方の画像が必要です。",
    es: "Se necesitan ambas imágenes para mostrar la diferencia.",
  },
  sidesCouldNotBeLoaded: {
    en: "{sides} could not be loaded.",
    ko: "{sides} 파일을 불러오지 못했습니다.",
    ja: "{sides}を読み込めませんでした。",
    es: "No se pudo cargar: {sides}.",
  },
  differenceComparesPicturesSameSize: {
    en: "Difference compares pictures of the same size.",
    ko: "크기가 같은 이미지끼리 차이를 비교할 수 있습니다.",
    ja: "同じサイズの画像の差分を表示します。",
    es: "La vista Diferencia compara imágenes del mismo tamaño.",
  },
  beforeWidthHeightAndAfterWidth3Height4SideBy: {
    en: "Before is {width} × {height} and After is {width3} × {height4}. Side by side shows both.",
    ko: "변경 전 크기는 {width} × {height}, 변경 후 크기는 {width3} × {height4}입니다. 나란히 보기에서 두 이미지를 볼 수 있습니다.",
    ja: "変更前は {width} × {height}、変更後は {width3} × {height4} です。両方を見るには「並べて表示」を選択してください。",
    es: "La imagen anterior mide {width} × {height} y la posterior, {width3} × {height4}. Usa la vista en paralelo para ver ambas.",
  },
  comparingImages: {
    en: "Comparing images...",
    ko: "이미지 비교 중…",
    ja: "画像を比較しています…",
    es: "Comparando imágenes…",
  },
  percentPixelsChanged: {
    en: "{percent} of pixels changed",
    ko: "픽셀 중 {percent} 변경됨",
    ja: "ピクセルの {percent} が変化",
    es: "{percent} de píxeles cambiados",
  },
  changed: { en: "Changed", ko: "변경됨", ja: "変更あり", es: "Cambiado" },
  changedPixels: {
    en: "Changed pixels",
    ko: "변경된 픽셀",
    ja: "変化したピクセル",
    es: "Píxeles cambiados",
  },
} satisfies Messages;

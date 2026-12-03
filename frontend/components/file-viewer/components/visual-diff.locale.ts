import type { Messages } from "#app/localization.js";

export const copy = {
  before: { en: "Before", ko: "변경 전", ja: "変更前" },
  after: { en: "After", ko: "변경 후", ja: "変更後" },
  sideBySide: { en: "Side by side", ko: "나란히 보기", ja: "並べて表示" },
  difference: { en: "Difference", ko: "차이 이미지", ja: "差分" },
  noChangeForFile: {
    en: "No change for this file.",
    ko: "이 파일의 변경 사항이 없습니다.",
    ja: "このファイルには変更はありません。",
  },
  loadingImages: {
    en: "Loading images...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込んでいます…",
  },
  visualComparison: {
    en: "Visual comparison",
    ko: "이미지 비교",
    ja: "画像比較",
  },
  show: { en: "Show", ko: "표시", ja: "表示" },
  visual: { en: "Visual", ko: "이미지 보기", ja: "ビジュアル" },
  pictureCouldNotBeLoaded: {
    en: "This picture could not be loaded.",
    ko: "이 이미지를 불러오지 못했습니다.",
    ja: "この画像を読み込めませんでした。",
  },
  differenceNeedsBothPictures: {
    en: "Difference needs both pictures.",
    ko: "차이를 보려면 두 이미지가 모두 필요합니다.",
    ja: "差分を表示するには両方の画像が必要です。",
  },
  sidesCouldNotBeLoaded: {
    en: "{sides} could not be loaded.",
    ko: "{sides} 파일을 불러오지 못했습니다.",
    ja: "{sides}を読み込めませんでした。",
  },
  differenceComparesPicturesSameSize: {
    en: "Difference compares pictures of the same size.",
    ko: "크기가 같은 이미지끼리 차이를 비교할 수 있습니다.",
    ja: "同じサイズの画像の差分を表示します。",
  },
  beforeWidthHeightAndAfterWidth3Height4SideBy: {
    en: "Before is {width} × {height} and After is {width3} × {height4}. Side by side shows both.",
    ko: "변경 전 크기는 {width} × {height}, 변경 후 크기는 {width3} × {height4}입니다. 나란히 보기에서 두 이미지를 볼 수 있습니다.",
    ja: "変更前は {width} × {height}、変更後は {width3} × {height4} です。両方を見るには「並べて表示」を選択してください。",
  },
  comparingImages: {
    en: "Comparing images...",
    ko: "이미지 비교 중…",
    ja: "画像を比較しています…",
  },
  percentPixelsChanged: {
    en: "{percent} of pixels changed",
    ko: "픽셀 중 {percent} 변경됨",
    ja: "ピクセルの {percent} が変化",
  },
  changed: { en: "Changed", ko: "변경됨", ja: "変更あり" },
  changedPixels: {
    en: "Changed pixels",
    ko: "변경된 픽셀",
    ja: "変化したピクセル",
  },
} satisfies Messages;

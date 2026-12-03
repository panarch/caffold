import type { Messages } from "#app/localization.js";

export const copy = {
  before: { en: "Before", ko: "변경 전" },
  after: { en: "After", ko: "변경 후" },
  sideBySide: { en: "Side by side", ko: "나란히 보기" },
  difference: { en: "Difference", ko: "차이 이미지" },
  noChangeForFile: {
    en: "No change for this file.",
    ko: "이 파일의 변경 사항이 없습니다.",
  },
  loadingImages: { en: "Loading images...", ko: "이미지 불러오는 중…" },
  visualComparison: { en: "Visual comparison", ko: "이미지 비교" },
  show: { en: "Show", ko: "표시" },
  visual: { en: "Visual", ko: "이미지 보기" },
  pictureCouldNotBeLoaded: {
    en: "This picture could not be loaded.",
    ko: "이 이미지를 불러오지 못했습니다.",
  },
  differenceNeedsBothPictures: {
    en: "Difference needs both pictures.",
    ko: "차이를 보려면 두 이미지가 모두 필요합니다.",
  },
  sidesCouldNotBeLoaded: {
    en: "{sides} could not be loaded.",
    ko: "{sides} 파일을 불러오지 못했습니다.",
  },
  differenceComparesPicturesSameSize: {
    en: "Difference compares pictures of the same size.",
    ko: "크기가 같은 이미지끼리 차이를 비교할 수 있습니다.",
  },
  beforeWidthHeightAndAfterWidth3Height4SideBy: {
    en: "Before is {width} × {height} and After is {width3} × {height4}. Side by side shows both.",
    ko: "변경 전 크기는 {width} × {height}, 변경 후 크기는 {width3} × {height4}입니다. 나란히 보기에서 두 이미지를 볼 수 있습니다.",
  },
  comparingImages: { en: "Comparing images...", ko: "이미지 비교 중…" },
  percentPixelsChanged: {
    en: "{percent} of pixels changed",
    ko: "픽셀 중 {percent} 변경됨",
  },
  changed: { en: "Changed", ko: "변경됨" },
  changedPixels: { en: "Changed pixels", ko: "변경된 픽셀" },
} satisfies Messages;

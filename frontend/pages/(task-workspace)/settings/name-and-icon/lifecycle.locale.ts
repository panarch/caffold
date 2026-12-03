import type { Messages } from "#app/localization.js";

export const copy = {
  caffoldCouldNotReadNameAndIcon: {
    en: "Caffold could not read its name and icon.",
    ko: "Caffold의 이름과 아이콘을 읽지 못했습니다.",
    ja: "Caffoldは名前とアイコンを読み込めませんでした。",
  },
  changeCouldNotBeSaved: {
    en: "The change could not be saved.",
    ko: "변경 사항을 저장하지 못했습니다.",
    ja: "変更を保存できませんでした。",
  },
  caffoldReturnedInvalidServerSettings: {
    en: "Caffold returned invalid server settings.",
    ko: "Caffold가 잘못된 서버 설정을 반환했습니다.",
    ja: "Caffoldは無効なサーバー設定を返しました。",
  },
} satisfies Messages;

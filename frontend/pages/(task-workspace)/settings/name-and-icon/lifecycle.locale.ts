import type { Messages } from "#app/localization.js";

export const copy = {
  caffoldCouldNotReadNameAndIcon: {
    en: "Caffold could not read its name and icon.",
    ko: "Caffold의 이름과 아이콘을 읽지 못했습니다.",
    ja: "Caffoldは名前とアイコンを読み込めませんでした。",
    es: "Caffold no pudo leer su nombre e icono.",
  },
  changeCouldNotBeSaved: {
    en: "The change could not be saved.",
    ko: "변경 사항을 저장하지 못했습니다.",
    ja: "変更を保存できませんでした。",
    es: "El cambio no se pudo guardar.",
  },
  caffoldReturnedInvalidServerSettings: {
    en: "Caffold returned invalid server settings.",
    ko: "Caffold가 잘못된 서버 설정을 반환했습니다.",
    ja: "Caffoldは無効なサーバー設定を返しました。",
    es: "Caffold devolvió configuraciones de servidor inválidas.",
  },
} satisfies Messages;

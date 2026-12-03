import type { Messages } from "#app/localization.js";

export const copy = {
  decisionModelSettingsCouldNotBeLoaded: {
    en: "Approval model settings could not be loaded.",
    ko: "권한 승인 모델 설정을 불러오지 못했습니다.",
    ja: "権限承認モデルの設定を読み込めませんでした。",
  },
  decisionModelCouldNotBeChosen: {
    en: "The approval model could not be chosen.",
    ko: "권한 승인 모델을 선택하지 못했습니다.",
    ja: "権限承認モデルを選択できませんでした。",
  },
  rulesCouldNotBeSaved: {
    en: "The rules could not be saved.",
    ko: "규칙을 저장하지 못했습니다.",
    ja: "ルールを保存できませんでした。",
  },
  aPIKeyCouldNotBeSaved: {
    en: "The API key could not be saved.",
    ko: "API 키를 저장하지 못했습니다.",
    ja: "API キーを保存できませんでした。",
  },
  aPIKeyCouldNotBeRemoved: {
    en: "The API key could not be removed.",
    ko: "API 키를 제거하지 못했습니다.",
    ja: "API キーを外すことができませんでした。",
  },
  caffoldReturnedInvalidDecisionModelSettings: {
    en: "Caffold returned invalid approval model settings.",
    ko: "Caffold가 잘못된 권한 승인 모델 설정을 반환했습니다.",
    ja: "Caffoldは無効な権限承認モデル設定を返しました。",
  },
} satisfies Messages;

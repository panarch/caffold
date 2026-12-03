import type { Messages } from "#app/localization.js";

export const copy = {
  languageCouldNotBeTurnedOnOrOff: {
    en: "The language could not be turned on or off.",
    ko: "언어 사용 여부를 변경하지 못했습니다.",
  },
  caffoldCouldNotReadLanguages: {
    en: "Caffold could not read the languages.",
    ko: "언어 목록을 읽지 못했습니다.",
  },
  languageServersCouldNotBeTurnedOff: {
    en: "The language servers could not be turned off.",
    ko: "언어 서버를 끄지 못했습니다.",
  },
  caffoldCouldNotReadRunningLanguageServers: {
    en: "Caffold could not read the running language servers.",
    ko: "실행 중인 언어 서버를 읽지 못했습니다.",
  },
  caffoldReturnedInvalidLanguageServerSettings: {
    en: "Caffold returned invalid language server settings.",
    ko: "Caffold가 잘못된 언어 서버 설정을 반환했습니다.",
  },
  caffoldReturnedInvalidRunningLanguageServers: {
    en: "Caffold returned invalid running language servers.",
    ko: "Caffold가 잘못된 실행 중 언어 서버 목록을 반환했습니다.",
  },
} satisfies Messages;

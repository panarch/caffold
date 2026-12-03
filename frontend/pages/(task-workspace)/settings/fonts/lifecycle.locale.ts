import type { Messages } from "#app/localization.js";

export const copy = {
  fontsCouldNotBeLoaded: {
    en: "Fonts could not be loaded.",
    ko: "글꼴을 불러오지 못했습니다.",
    ja: "フォントを読み込めませんでした。",
    es: "No se pudieron cargar los tipos de letra.",
  },
  fontDownloadCouldNotBeStarted: {
    en: "The font download could not be started.",
    ko: "글꼴 다운로드를 시작하지 못했습니다.",
    ja: "フォントのダウンロードを開始できませんでした。",
    es: "No se pudo iniciar la descarga de la fuente.",
  },
  fontCouldNotBeRemoved: {
    en: "The font could not be removed.",
    ko: "글꼴을 제거하지 못했습니다.",
    ja: "フォントを削除できませんでした。",
    es: "No se pudo eliminar la fuente.",
  },
  fontCouldNotBeUploaded: {
    en: "The font could not be uploaded.",
    ko: "글꼴을 업로드하지 못했습니다.",
    ja: "フォントをアップロードできませんでした。",
    es: "No se pudo cargar la fuente.",
  },
  fontsCouldNotBeRefreshed: {
    en: "Fonts could not be refreshed.",
    ko: "글꼴 목록을 새로 고치지 못했습니다.",
    ja: "フォントを更新できませんでした。",
    es: "No se pudo actualizar las fuentes.",
  },
  caffoldReturnedInvalidFontList: {
    en: "Caffold returned an invalid font list.",
    ko: "Caffold가 잘못된 글꼴 목록을 반환했습니다.",
    ja: "Caffoldは無効なフォントリストを返しました。",
    es: "Caffold devolvió una lista de fuentes inválida.",
  },
} satisfies Messages;

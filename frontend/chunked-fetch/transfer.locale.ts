import type { Messages } from "#app/localization.js";

export const copy = {
  fetchWasCanceled: {
    en: "The fetch was canceled.",
    ko: "가져오기를 취소했습니다.",
    ja: "取得をキャンセルしました。",
    es: "Se canceló la descarga.",
    "zh-Hans": "检索被取消了。",
    "zh-Hant": "檢索已被取消。",
  },
  fileRequestFailedWithStatus: {
    en: "File request failed with {status}.",
    ko: "파일 요청 실패({status}).",
    ja: "{status}でファイルリクエストに失敗しました。",
    es: "No se pudo obtener el archivo ({status}).",
    "zh-Hans": "使用{status}的文件请求失败。",
    "zh-Hant": "使用{status}的檔案請求失敗。",
  },
  fileRequestFailed: {
    en: "File request failed.",
    ko: "파일 요청 실패.",
    ja: "ファイルリクエストに失敗しました。",
    es: "No se pudo obtener el archivo.",
    "zh-Hans": "文件请求失败。",
    "zh-Hant": "檔案請求失敗。",
  },
} satisfies Messages;

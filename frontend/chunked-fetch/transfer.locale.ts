import type { Messages } from "#app/localization.js";

export const copy = {
  fetchWasCanceled: {
    en: "The fetch was canceled.",
    ko: "가져오기를 취소했습니다.",
  },
  fileRequestFailedWithStatus: {
    en: "File request failed with {status}.",
    ko: "파일 요청 실패({status}).",
  },
  fileRequestFailed: { en: "File request failed.", ko: "파일 요청 실패." },
} satisfies Messages;

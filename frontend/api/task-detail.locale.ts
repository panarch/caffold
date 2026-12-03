import type { Messages } from "#app/localization.js";

export const copy = {
  couldNotReachCaffoldUploadName: {
    en: "Could not reach Caffold to upload {name}.",
    ko: "Caffold에 연결할 수 없어 {name} 파일을 업로드하지 못했습니다.",
    ja: "Caffold に接続できないため、{name}をアップロードできませんでした。",
    es: "No se pudo conectar con Caffold para subir {name}.",
    "zh-Hans": "无法连接到Caffold上传{name}。",
    "zh-Hant": "無法連接到Caffold上傳{name}。",
  },
  uploadWasCancelled: {
    en: "The upload was cancelled.",
    ko: "업로드를 취소했습니다.",
    ja: "アップロードはキャンセルされました。",
    es: "Se canceló la carga.",
    "zh-Hans": "上传已被取消。",
    "zh-Hant": "上傳已被取消。",
  },
} satisfies Messages;

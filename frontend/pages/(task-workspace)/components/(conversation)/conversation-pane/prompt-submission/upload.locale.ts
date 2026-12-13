import type { Messages } from "#app/localization.js";

export const copy = {
  couldNotUploadNameReason: {
    en: "Could not upload {name}: {reason}",
    ko: "{name} 업로드 실패: {reason}",
    ja: "{name}をアップロードできませんでした: {reason}",
    es: "No se pudo cargar {name}: {reason}",
    "zh-Hans": "无法上传{name}：{reason}",
    "zh-Hant": "無法上傳{name}：{reason}",
    pt: "Não foi possível enviar o {name}: {reason}",
    fr: "Impossible de télécharger {name}: {reason}",
    de: "{name} konnte nicht hochgeladen werden: {reason}",
    it: "Non poteva caricare {name}: {reason}",
    ru: "Не удалось загрузить {name}: {reason}",
    ar: "لم يتمكن من تحميل {name}: {reason}",
  },
} satisfies Messages;

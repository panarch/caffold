import type { Messages } from "#app/localization.js";

export const copy = {
  ranLengthCommands: {
    en: "Ran {length} commands",
    ko: "명령 {length}개 실행",
    ja: "Ran {length}コマンドを実行する",
    es: "Ejecutó comandos {length}",
    "zh-Hans": "运行{length}命令",
    "zh-Hant": "執行{length}命令",
  },
  calledLengthTools: {
    en: "Called {length} tools",
    ko: "도구 {length}개 호출",
    ja: "{length}ツールと呼ばれています",
    es: "Herramientas llamadas {length}",
    "zh-Hans": "称为{length}工具",
    "zh-Hant": "稱為{length}工具",
  },
  failedFailed: {
    en: "{failed} failed",
    ko: "{failed}건 실패",
    ja: "{failed}に失敗しました",
    es: "{failed} falló",
    "zh-Hans": "{failed}失败",
    "zh-Hant": "{failed}失敗",
  },
  declinedDeclined: {
    en: "{declined} declined",
    ko: "{declined}건 거절",
    ja: "{declined}は拒否されました",
    es: "{declined} rechazado",
    "zh-Hans": "{declined}被拒绝了",
    "zh-Hant": "{declined}被拒絕了",
  },
} satisfies Messages;

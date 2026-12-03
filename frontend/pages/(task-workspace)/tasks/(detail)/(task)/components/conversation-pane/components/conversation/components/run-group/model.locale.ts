import type { Messages } from "#app/localization.js";

export const copy = {
  ranLengthCommands: {
    en: "Ran {length} commands",
    ko: "명령 {length}개 실행",
    ja: "Ran {length}コマンドを実行する",
    es: "Ejecutó comandos {length}",
  },
  calledLengthTools: {
    en: "Called {length} tools",
    ko: "도구 {length}개 호출",
    ja: "{length}ツールと呼ばれています",
    es: "Herramientas llamadas {length}",
  },
  failedFailed: {
    en: "{failed} failed",
    ko: "{failed}건 실패",
    ja: "{failed}に失敗しました",
    es: "{failed} falló",
  },
  declinedDeclined: {
    en: "{declined} declined",
    ko: "{declined}건 거절",
    ja: "{declined}は拒否されました",
    es: "{declined} rechazado",
  },
} satisfies Messages;

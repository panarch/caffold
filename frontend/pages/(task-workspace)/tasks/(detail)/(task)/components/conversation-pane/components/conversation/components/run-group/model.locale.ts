import type { Messages } from "#app/localization.js";

export const copy = {
  ranLengthCommands: {
    en: "Ran {length} commands",
    ko: "명령 {length}개 실행",
  },
  calledLengthTools: {
    en: "Called {length} tools",
    ko: "도구 {length}개 호출",
  },
  failedFailed: { en: "{failed} failed", ko: "{failed}건 실패" },
  declinedDeclined: { en: "{declined} declined", ko: "{declined}건 거절" },
} satisfies Messages;

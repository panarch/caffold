import type { Messages } from "#app/localization.js";

export const copy = {
  codexStillReportsThatSharedRuntimeMustBeRestarted: {
    en: "Codex still reports that the shared runtime must be restarted.",
    ko: "Codex에 따르면 공유 런타임을 재시작해야 합니다.",
  },
  codexRuntimeRestarted: {
    en: "Codex runtime restarted.",
    ko: "Codex 런타임을 재시작했습니다.",
  },
  codexRuntimeRestartedButReadinessCouldNotBeRefreshed: {
    en: "Codex runtime restarted, but readiness could not be refreshed: {detail}",
    ko: "Codex 런타임을 재시작했으나 준비 상태를 새로 고치지 못했습니다. {detail}",
  },
} satisfies Messages;

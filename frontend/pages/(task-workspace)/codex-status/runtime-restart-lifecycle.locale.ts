import type { Messages } from "#app/localization.js";

export const copy = {
  codexStillReportsThatSharedRuntimeMustBeRestarted: {
    en: "Codex still reports that the shared runtime must be restarted.",
    ko: "Codex에 따르면 공유 런타임을 재시작해야 합니다.",
    ja: "Codex では共有ランタイムの再起動が引き続き必要です。",
    es: "Codex sigue indicando que se debe reiniciar el entorno de ejecución compartido.",
  },
  codexRuntimeRestarted: {
    en: "Codex runtime restarted.",
    ko: "Codex 런타임을 재시작했습니다.",
    ja: "Codex のランタイムを再起動しました。",
    es: "Se reinició el entorno de ejecución de Codex.",
  },
  codexRuntimeRestartedButReadinessCouldNotBeRefreshed: {
    en: "Codex runtime restarted, but readiness could not be refreshed: {detail}",
    ko: "Codex 런타임을 재시작했으나 준비 상태를 새로 고치지 못했습니다. {detail}",
    ja: "Codex のランタイムを再起動しましたが、準備状況を更新できませんでした: {detail}",
    es: "Se reinició el entorno de ejecución de Codex, pero no se pudo actualizar su disponibilidad: {detail}",
  },
} satisfies Messages;

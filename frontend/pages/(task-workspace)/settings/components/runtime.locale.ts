import type { Messages } from "#app/localization.js";

export const copy = {
  runtime: {
    en: "Runtime",
    ko: "런타임",
    ja: "ランタイム",
    es: "Entorno de ejecución",
  },
  restartRuntime: {
    en: "Restart runtime",
    ko: "런타임 재시작",
    ja: "ランタイムを再起動",
    es: "Reiniciar entorno de ejecución",
  },
  restarting: {
    en: "Restarting…",
    ko: "재시작 중…",
    ja: "再起動中…",
    es: "Reiniciando…",
  },
  runner: { en: "Runner", ko: "실행기", ja: "ランナー", es: "Ejecutor" },
  unavailableValue1: {
    en: "Unavailable{value1}",
    ko: "사용 불가{value1}",
    ja: "利用不可{value1}",
    es: "No disponible{value1}",
  },
  notRunning: {
    en: "Not running",
    ko: "실행 중이 아님",
    ja: "停止中",
    es: "No corriendo",
  },
  runningPidPid: {
    en: "Running · pid {pid}",
    ko: "실행 중 · PID {pid}",
    ja: "実行中 · PID {pid}",
    es: "En ejecución · PID {pid}",
  },
  sessions: { en: "Sessions", ko: "세션", ja: "セッション", es: "Sesión" },
  runnerBuild: {
    en: "Runner build",
    ko: "실행기 빌드",
    ja: "ランナービルド",
    es: "Compilación del ejecutor",
  },
  idleTimeout: {
    en: "Idle timeout",
    ko: "유휴 제한 시간",
    ja: "アイドルタイムアウト",
    es: "Límite de inactividad",
  },
  minutesMin: {
    en: "{minutes} min",
    ko: "{minutes}분",
    ja: "{minutes} 分",
    es: "{minutes} min",
  },
  seconds: {
    en: "{seconds}s",
    ko: "{seconds}초",
    ja: "{seconds}s",
    es: "{seconds}s",
  },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  runtime: { en: "Runtime", ko: "런타임", ja: "ランタイム" },
  restartRuntime: {
    en: "Restart runtime",
    ko: "런타임 재시작",
    ja: "ランタイムを再起動",
  },
  restarting: { en: "Restarting…", ko: "재시작 중…", ja: "再起動中…" },
  runner: { en: "Runner", ko: "실행기", ja: "ランナー" },
  unavailableValue1: {
    en: "Unavailable{value1}",
    ko: "사용 불가{value1}",
    ja: "利用不可{value1}",
  },
  notRunning: { en: "Not running", ko: "실행 중이 아님", ja: "停止中" },
  runningPidPid: {
    en: "Running · pid {pid}",
    ko: "실행 중 · PID {pid}",
    ja: "実行中 · PID {pid}",
  },
  sessions: { en: "Sessions", ko: "세션", ja: "セッション" },
  runnerBuild: { en: "Runner build", ko: "실행기 빌드", ja: "ランナービルド" },
  idleTimeout: {
    en: "Idle timeout",
    ko: "유휴 제한 시간",
    ja: "アイドルタイムアウト",
  },
  minutesMin: { en: "{minutes} min", ko: "{minutes}분", ja: "{minutes} 分" },
  seconds: { en: "{seconds}s", ko: "{seconds}초", ja: "{seconds}s" },
} satisfies Messages;

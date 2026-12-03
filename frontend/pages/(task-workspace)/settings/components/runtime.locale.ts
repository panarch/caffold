import type { Messages } from "#app/localization.js";

export const copy = {
  runtime: { en: "Runtime", ko: "런타임" },
  restartRuntime: { en: "Restart runtime", ko: "런타임 재시작" },
  restarting: { en: "Restarting…", ko: "재시작 중…" },
  runner: { en: "Runner", ko: "실행기" },
  unavailableValue1: { en: "Unavailable{value1}", ko: "사용 불가{value1}" },
  notRunning: { en: "Not running", ko: "실행 중이 아님" },
  runningPidPid: { en: "Running · pid {pid}", ko: "실행 중 · PID {pid}" },
  sessions: { en: "Sessions", ko: "세션" },
  runnerBuild: { en: "Runner build", ko: "실행기 빌드" },
  idleTimeout: { en: "Idle timeout", ko: "유휴 제한 시간" },
  minutesMin: { en: "{minutes} min", ko: "{minutes}분" },
  seconds: { en: "{seconds}s", ko: "{seconds}초" },
} satisfies Messages;

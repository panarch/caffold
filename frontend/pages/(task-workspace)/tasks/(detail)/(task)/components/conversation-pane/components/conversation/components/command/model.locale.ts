import type { Messages } from "#app/localization.js";

export const copy = {
  exitExitCode: {
    en: "Exit {exitCode}",
    ko: "종료 코드 {exitCode}",
    ja: "{exitCode}から退出する",
    es: "Salir {exitCode}",
    "zh-Hans": "退出{exitCode}",
    "zh-Hant": "退出{exitCode}",
  },
  commandUnavailable: {
    en: "(command unavailable)",
    ko: "(명령을 확인할 수 없음)",
    ja: "（コマンド不可用）",
    es: "(comando no disponible)",
    "zh-Hans": "（命令不可用）",
    "zh-Hant": "（命令不可用）",
  },
  completed: {
    en: "Completed",
    ko: "완료",
    ja: "完了",
    es: "Completada",
    "zh-Hans": "已完成",
    "zh-Hant": "已完成",
  },
  failed: {
    en: "Failed",
    ko: "실패",
    ja: "失敗",
    es: "Error",
    "zh-Hans": "失败",
    "zh-Hant": "失敗",
  },
  declined: {
    en: "Declined",
    ko: "거절됨",
    ja: "拒否",
    es: "Rechazada",
    "zh-Hans": "拒绝的",
    "zh-Hant": "拒絕了",
  },
  inProgress: {
    en: "In progress",
    ko: "진행 중",
    ja: "進行中",
    es: "En curso",
    "zh-Hans": "正在进行中",
    "zh-Hant": "正在進行中",
  },
} satisfies Messages;

import type { Messages } from "#app/localization.js";

export const copy = {
  leaveTerminal: {
    en: "Leave terminal",
    ko: "터미널 나가기",
    ja: "ターミナルを出る",
    es: "Salir del terminal",
    "zh-Hans": "离开航站楼",
    "zh-Hant": "離開航站樓",
  },
  openTerminal: {
    en: "Open terminal",
    ko: "터미널 열기",
    ja: "ターミナルを開く",
    es: "Abrir terminal",
    "zh-Hans": "打开终端",
    "zh-Hant": "開啟終端",
  },
  terminal: {
    en: "Terminal",
    ko: "터미널",
    ja: "ターミナル",
    es: "Terminal",
    "zh-Hans": "终端",
    "zh-Hant": "終端機",
  },
  terminalCtrl: {
    en: "Terminal (Ctrl+`)",
    ko: "터미널(Ctrl+`)",
    ja: "ターミナル（Ctrl+`）",
    es: "Terminal (Ctrl+`)",
    "zh-Hans": "终端（Ctrl+`）",
    "zh-Hant": "終端（Ctrl+`）",
  },
  terminalOpensOnceTaskHasLoaded: {
    en: "Terminal opens once the Task has loaded",
    ko: "작업을 불러오면 터미널이 열립니다",
    ja: "タスクがロードされると、ターミナルが開きます。",
    es: "El terminal se abre una vez que la tarea se haya cargado",
    "zh-Hans": "一旦任务加载完成，终端就会打开",
    "zh-Hant": "任務載入後，終端就會開啟",
  },
} satisfies Messages;

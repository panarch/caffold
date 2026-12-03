import type { Messages } from "#app/localization.js";

export const copy = {
  leaveTerminal: {
    en: "Leave terminal",
    ko: "터미널 나가기",
    ja: "ターミナルを出る",
    es: "Salir del terminal",
  },
  openTerminal: {
    en: "Open terminal",
    ko: "터미널 열기",
    ja: "ターミナルを開く",
    es: "Abrir terminal",
  },
  terminal: { en: "Terminal", ko: "터미널", ja: "ターミナル", es: "Terminal" },
  terminalCtrl: {
    en: "Terminal (Ctrl+`)",
    ko: "터미널(Ctrl+`)",
    ja: "ターミナル（Ctrl+`）",
    es: "Terminal (Ctrl+`)",
  },
  terminalOpensOnceTaskHasLoaded: {
    en: "Terminal opens once the Task has loaded",
    ko: "작업을 불러오면 터미널이 열립니다",
    ja: "タスクがロードされると、ターミナルが開きます。",
    es: "El terminal se abre una vez que la tarea se haya cargado",
  },
} satisfies Messages;

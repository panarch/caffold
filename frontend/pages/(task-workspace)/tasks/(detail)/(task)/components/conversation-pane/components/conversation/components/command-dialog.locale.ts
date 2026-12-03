import type { Messages } from "#app/localization.js";

export const copy = {
  commandOutput: {
    en: "Command output",
    ko: "명령 출력",
    ja: "コマンド出力",
    es: "Salida del comando",
  },
  closeCommandOutput: {
    en: "Close command output",
    ko: "명령 출력 닫기",
    ja: "コマンド出力閉じる",
    es: "Cerrar la salida del comando",
  },
  commandDialog: {
    en: "Command dialog",
    ko: "명령 대화상자",
    ja: "コマンドダイアログ",
    es: "Dialog de comandos",
  },
  noOutputYet: {
    en: "(No output yet)",
    ko: "(아직 출력 없음)",
    ja: "（まだ出力はありません）",
    es: "(Sin salida aún)",
  },
  noOutput: {
    en: "(No output)",
    ko: "(출력 없음)",
    ja: "（出力なし）",
    es: "(Sin salida)",
  },
  command: { en: "Command", ko: "명령", ja: "コマンド", es: "Mando" },
  commandUnavailable: {
    en: "(command unavailable)",
    ko: "(명령을 확인할 수 없음)",
    ja: "（コマンド不可用）",
    es: "(comando no disponible)",
  },
  workingDirectory: {
    en: "Working directory",
    ko: "작업 디렉터리",
    ja: "作業ディレクトリ",
    es: "Directorio de trabajo",
  },
  status: { en: "Status", ko: "상태", ja: "状態", es: "Estado" },
  duration: { en: "Duration", ko: "소요 시간", ja: "持続", es: "Duración" },
  exitCode: {
    en: "Exit code",
    ko: "종료 코드",
    ja: "終了コード",
    es: "Código de salida",
  },
  timelineTime: {
    en: "Timeline time",
    ko: "타임라인 시각",
    ja: "タイムライン時間",
    es: "Tiempo de la línea de tiempo",
  },
  output: { en: "Output", ko: "출력", ja: "出力", es: "Salida" },
  plainText: {
    en: "Plain text",
    ko: "일반 텍스트",
    ja: "プレーンテキスト",
    es: "Texto sin formato",
  },
  completed: { en: "Completed", ko: "완료", ja: "完了", es: "Completada" },
  failed: { en: "Failed", ko: "실패", ja: "失敗", es: "Error" },
  declined: { en: "Declined", ko: "거절됨", ja: "拒否", es: "Rechazada" },
  inProgress: {
    en: "In progress",
    ko: "진행 중",
    ja: "進行中",
    es: "En curso",
  },
} satisfies Messages;

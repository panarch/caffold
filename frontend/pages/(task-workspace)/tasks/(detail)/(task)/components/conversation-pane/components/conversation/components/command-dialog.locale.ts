import type { Messages } from "#app/localization.js";

export const copy = {
  commandOutput: { en: "Command output", ko: "명령 출력", ja: "コマンド出力" },
  closeCommandOutput: {
    en: "Close command output",
    ko: "명령 출력 닫기",
    ja: "コマンド出力閉じる",
  },
  commandDialog: {
    en: "Command dialog",
    ko: "명령 대화상자",
    ja: "コマンドダイアログ",
  },
  noOutputYet: {
    en: "(No output yet)",
    ko: "(아직 출력 없음)",
    ja: "（まだ出力はありません）",
  },
  noOutput: { en: "(No output)", ko: "(출력 없음)", ja: "（出力なし）" },
  command: { en: "Command", ko: "명령", ja: "コマンド" },
  commandUnavailable: {
    en: "(command unavailable)",
    ko: "(명령을 확인할 수 없음)",
    ja: "（コマンド不可用）",
  },
  workingDirectory: {
    en: "Working directory",
    ko: "작업 디렉터리",
    ja: "作業ディレクトリ",
  },
  status: { en: "Status", ko: "상태", ja: "状態" },
  duration: { en: "Duration", ko: "소요 시간", ja: "持続" },
  exitCode: { en: "Exit code", ko: "종료 코드", ja: "終了コード" },
  timelineTime: {
    en: "Timeline time",
    ko: "타임라인 시각",
    ja: "タイムライン時間",
  },
  output: { en: "Output", ko: "출력", ja: "出力" },
  plainText: { en: "Plain text", ko: "일반 텍스트", ja: "プレーンテキスト" },
  completed: { en: "Completed", ko: "완료", ja: "完了" },
  failed: { en: "Failed", ko: "실패", ja: "失敗" },
  declined: { en: "Declined", ko: "거절됨", ja: "拒否" },
  inProgress: { en: "In progress", ko: "진행 중", ja: "進行中" },
} satisfies Messages;

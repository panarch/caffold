import type { Messages } from "#app/localization.js";

export const copy = {
  closeToolCallDetails: {
    en: "Close tool call details",
    ko: "도구 호출 상세 정보 닫기",
    ja: "ツールコール詳細を閉じる",
  },
  toolCallDetails: {
    en: "Tool call details",
    ko: "도구 호출 상세 정보",
    ja: "ツールコール詳細",
  },
  tool: { en: "Tool", ko: "도구", ja: "ツール" },
  toolCall: { en: "Tool call", ko: "도구 호출", ja: "ツールコール" },
  server: { en: "Server", ko: "서버", ja: "サーバー" },
  status: { en: "Status", ko: "상태", ja: "状態" },
  duration: { en: "Duration", ko: "소요 시간", ja: "持続" },
  timelineTime: {
    en: "Timeline time",
    ko: "타임라인 시각",
    ja: "タイムライン時間",
  },
  input: { en: "Input", ko: "입력", ja: "入力" },
  toolCallInput: {
    en: "Tool call input",
    ko: "도구 호출 입력",
    ja: "ツール呼び出し入力",
  },
  noInput: { en: "(No input)", ko: "(입력 없음)", ja: "（入力なし）" },
  result: { en: "Result", ko: "결과", ja: "結果" },
  toolCallResultNumber: {
    en: "Tool call result {number}",
    ko: "도구 호출 결과 {number}",
    ja: "ツールコール結果{number}",
  },
  mediaTypeNotShown: {
    en: "({mediaType} not shown)",
    ko: "({mediaType} 표시 생략)",
    ja: "({mediaType}は表示されません)",
  },
  binaryContentNotShown: {
    en: "(Binary content not shown)",
    ko: "(바이너리 내용 생략)",
    ja: "（バイナリコンテンツは表示されません）",
  },
  plainText: { en: "Plain text", ko: "일반 텍스트", ja: "プレーンテキスト" },
  noResultYet: {
    en: "(No result yet)",
    ko: "(아직 결과 없음)",
    ja: "（まだ結果はありません）",
  },
  noResult: { en: "(No result)", ko: "(결과 없음)", ja: "（結果なし）" },
  completed: { en: "Completed", ko: "완료", ja: "完了" },
  failed: { en: "Failed", ko: "실패", ja: "失敗" },
  declined: { en: "Declined", ko: "거절됨", ja: "拒否" },
  inProgress: { en: "In progress", ko: "진행 중", ja: "進行中" },
} satisfies Messages;

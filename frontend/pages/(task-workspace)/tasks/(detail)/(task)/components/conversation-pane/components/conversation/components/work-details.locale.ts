import type { Messages } from "#app/localization.js";

export const copy = {
  workDetails: { en: "Work details", ko: "작업 상세 정보", ja: "作業の詳細" },
  collapse: { en: "Collapse", ko: "접기", ja: "折りたたむ" },
  expand: { en: "Expand", ko: "펼치기", ja: "展開" },
  collapsed: { en: "Collapsed", ko: "접힘", ja: "崩壊した" },
  expanded: { en: "Expanded", ko: "펼쳐짐", ja: "拡大された" },
  count1Update: { en: "1 update", ko: "업데이트 1개", ja: "1 アップデート" },
  countUpdates: {
    en: "{count} updates",
    ko: "업데이트 {count}개",
    ja: "{count}のアップデート",
  },
  labelOutputOutput: {
    en: "{label} output {output}",
    ko: "{label} 출력 {output}",
    ja: "{label}出力{output}",
  },
  filesChanged: {
    en: "Files changed",
    ko: "변경된 파일",
    ja: "ファイルが変更されました",
  },
  thinking: { en: "Thinking", ko: "생각 중", ja: "思考中" },
  plan: { en: "Plan", ko: "플랜", ja: "プラン" },
  error: { en: "Error", ko: "오류", ja: "エラー" },
  latestStatusStatus: {
    en: "Latest status: {status}",
    ko: "최근 상태: {status}",
    ja: "最新状況：{status}",
  },
  count1FileChangeUpdate: {
    en: "1 file change update",
    ko: "파일 변경 업데이트 1개",
    ja: "1つのファイルの変更更新",
  },
  lengthFileChangeUpdates: {
    en: "{length} file change updates",
    ko: "파일 변경 업데이트 {length}개",
    ja: "{length}ファイルの変更更新",
  },
  latestChangedFile: {
    en: "Latest: 1 changed file",
    ko: "최근 변경된 파일 1개",
    ja: "最新：1件のファイルが変更されました",
  },
  latestChangedFiles: {
    en: "Latest: {count} changed files",
    ko: "최근 변경된 파일 {count}개",
    ja: "最新：{count}はファイルを変更しました",
  },
} satisfies Messages;

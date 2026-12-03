import type { Messages } from "#app/localization.js";

export const copy = {
  workDetails: { en: "Work details", ko: "작업 상세 정보" },
  collapse: { en: "Collapse", ko: "접기" },
  expand: { en: "Expand", ko: "펼치기" },
  collapsed: { en: "Collapsed", ko: "접힘" },
  expanded: { en: "Expanded", ko: "펼쳐짐" },
  count1Update: { en: "1 update", ko: "업데이트 1개" },
  countUpdates: { en: "{count} updates", ko: "업데이트 {count}개" },
  labelOutputOutput: {
    en: "{label} output {output}",
    ko: "{label} 출력 {output}",
  },
  filesChanged: { en: "Files changed", ko: "변경된 파일" },
  thinking: { en: "Thinking", ko: "생각 중" },
  plan: { en: "Plan", ko: "플랜" },
  error: { en: "Error", ko: "오류" },
  latestStatusStatus: {
    en: "Latest status: {status}",
    ko: "최근 상태: {status}",
  },
  count1FileChangeUpdate: {
    en: "1 file change update",
    ko: "파일 변경 업데이트 1개",
  },
  lengthFileChangeUpdates: {
    en: "{length} file change updates",
    ko: "파일 변경 업데이트 {length}개",
  },
  latestChangedFile: {
    en: "Latest: 1 changed file",
    ko: "최근 변경된 파일 1개",
  },
  latestChangedFiles: {
    en: "Latest: {count} changed files",
    ko: "최근 변경된 파일 {count}개",
  },
} satisfies Messages;

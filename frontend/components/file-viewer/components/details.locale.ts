import type { Messages } from "#app/localization.js";

export const copy = {
  showDetailsForName: {
    en: "Show details for {name}",
    ko: "{name} 상세 정보 표시",
  },
  hidePaths: { en: "Hide paths", ko: "경로 숨기기" },
  showPaths: { en: "Show paths", ko: "경로 표시" },
  showDetails: { en: "Show details", ko: "상세 정보 표시" },
  fileDetails: { en: "File details", ko: "파일 상세 정보" },
  path: { en: "path", ko: "경로" },
  repositoryPath: { en: "repository path", ko: "저장소 경로" },
  unknown: { en: "Unknown", ko: "알 수 없음" },
  download: { en: "Download", ko: "다운로드" },
  savesFileDevice: {
    en: "Saves the file to this device.",
    ko: "이 기기에 파일을 저장합니다.",
  },
  loading: { en: "Loading…", ko: "불러오는 중…" },
} satisfies Messages;

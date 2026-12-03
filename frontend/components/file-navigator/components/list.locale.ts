import type { Messages } from "#app/localization.js";

export const copy = {
  loadingFiles: {
    en: "Loading files...",
    ko: "파일 불러오는 중…",
    ja: "ファイルを読み込んでいます…",
    es: "Cargando archivos…",
  },
  files: { en: "Files", ko: "파일", ja: "ファイル", es: "Archivos" },
  oneEntry: {
    en: "{count} entry",
    ko: "항목 {count}개",
    ja: "{count}エントリー",
    es: "{count} entrada",
  },
  entryCount: {
    en: "{count} entries",
    ko: "항목 {count}개",
    ja: "{count}エントリー",
    es: "{count} entradas",
  },
  liveUpdatesUnavailableRefreshManually: {
    en: "Live updates unavailable. Refresh manually.",
    ko: "실시간 업데이트를 사용할 수 없습니다. 직접 새로 고치세요.",
    ja: "リアルタイム更新を利用できません。手動で更新してください。",
    es: "Las actualizaciones en tiempo real no están disponibles. Actualiza manualmente.",
  },
  refreshFiles: {
    en: "Refresh files",
    ko: "파일 새로고침",
    ja: "ファイルを更新する",
    es: "Actualizar archivos",
  },
  detached: {
    en: "detached",
    ko: "분리된 HEAD",
    ja: "detached HEAD",
    es: "HEAD separado",
  },
  gitBranchChanges: {
    en: "Git {branch}, changes",
    ko: "Git {branch}, 변경 사항 있음",
    ja: "Git {branch}、変更あり",
    es: "Git {branch}, cambios",
  },
  gitBranchClean: {
    en: "Git {branch}, clean",
    ko: "Git {branch}, 변경 사항 없음",
    ja: "Git {branch}、変更なし",
    es: "Git {branch}, limpio",
  },
  loadingRepository: {
    en: "Loading repository...",
    ko: "저장소 불러오는 중…",
    ja: "リポジトリを読み込んでいます…",
    es: "Cargando el repositorio…",
  },
  ignoredByGit: {
    en: " ignored by Git",
    ko: " Git에서 무시됨",
    ja: "（Git の追跡対象外）",
    es: " (ignorado por Git)",
  },
  goParentDirectory: {
    en: "Go to parent directory",
    ko: "상위 디렉터리로 이동",
    ja: "親ディレクトリに移動する",
    es: "Ir al directorio superior",
  },
  parentDirectory: {
    en: "Parent directory",
    ko: "상위 디렉터리",
    ja: "親ディレクトリ",
    es: "Directorio superior",
  },
  pathResolvesOutsideRoot: {
    en: "This path resolves outside the root",
    ko: "이 경로는 루트 밖을 가리킵니다",
    ja: "このパスはルートの外を指しています",
    es: "Esta ruta apunta fuera del directorio raíz",
  },
  ignoredByGit2: {
    en: "Ignored by Git",
    ko: "Git에서 무시됨",
    ja: "Git の追跡対象外",
    es: "Ignorado por Git",
  },
} satisfies Messages;

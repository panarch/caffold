import type { Messages } from "#app/localization.js";

export const copy = {
  interfaceFont: { en: "Interface font", ko: "인터페이스 글꼴" },
  interfaceTextAndConversations: {
    en: "Interface text and conversations.",
    ko: "인터페이스와 대화의 글자에 적용됩니다.",
  },
  interface: { en: "the interface", ko: "인터페이스" },
  codeFont: { en: "Code font", ko: "코드 글꼴" },
  codeDiffsTerminalsAndCommandOutput: {
    en: "Code, diffs, terminals, and command output.",
    ko: "코드, Diff, 터미널 및 명령 출력에 적용됩니다.",
  },
  interface2: { en: "Interface", ko: "인터페이스" },
  bold700File: { en: "Bold (700) file", ko: "굵게(700) 파일" },
  addBoldFile: { en: "Add Bold file", ko: "굵게 파일 추가" },
  regular400File: { en: "Regular (400) file", ko: "보통(400) 파일" },
  addRegularFile: { en: "Add Regular file", ko: "보통 파일 추가" },
  download: { en: "Download", ko: "다운로드" },
  cancel: { en: "Cancel", ko: "취소" },
  delete: { en: "Delete", ko: "삭제" },
  chooseFontsBrowserUsesGeistBuiltInOtherFonts: {
    en: "Choose the fonts this browser uses. Geist is built in. Other fonts are downloaded to this host or uploaded to it, and every browser that opens this host can use them.",
    ko: "이 브라우저에서 쓸 글꼴을 선택하세요. Geist는 내장되어 있습니다. 이 호스트에 다운로드하거나 업로드한 글꼴은 연결된 모든 브라우저에서 사용할 수 있습니다.",
  },
  retryLoadingFonts: { en: "Retry loading fonts", ko: "글꼴 다시 불러오기" },
  retry: { en: "Retry", ko: "다시 시도" },
  browser: { en: "This browser", ko: "이 브라우저" },
  eachMenuListsBuiltInFontsAndFontsOn: {
    en: "Each menu lists the built-in fonts and the fonts on this host that can be used for it.",
    ko: "각 목록에는 해당 용도로 쓸 수 있는 내장 글꼴과 이 호스트의 글꼴이 표시됩니다.",
  },
  soDrawnTextUsesFallback: {
    en: "so {drawnText} uses {fallback}",
    ko: "{drawnText}에 {fallback} 사용",
  },
  nameIsnTOnHostInsteadUntilItDownloaded: {
    en: "{name} isn't on this host, {instead} until it is downloaded.",
    ko: "이 호스트에 {name} 글꼴이 없어 다운로드할 때까지 {instead}.",
  },
  nameNeedsFileInstead: {
    en: "{name} needs its {file}, {instead}.",
    ko: "{name} 글꼴에는 {file} 파일이 필요하므로 {instead}.",
  },
  chosenFontIsnTOnHostInstead: {
    en: "The chosen font isn't on this host, {instead}.",
    ko: "선택한 글꼴이 호스트에 없어 {instead}.",
  },
  browserCanTReadNameInstead: {
    en: "This browser can't read {name}, {instead}.",
    ko: "이 브라우저에서 {name} 글꼴을 읽을 수 없어 {instead}.",
  },
  chooseLowerLabelCurrentName: {
    en: "Choose {lowerLabel} (current {name})",
    ko: "{lowerLabel} 선택(현재 {name})",
  },
  resetLowerLabel: { en: "Reset {lowerLabel}", ko: "{lowerLabel} 초기화" },
  fontPreview: { en: "Font preview", ko: "글꼴 미리보기" },
  availableDownloadSizeOnHost: {
    en: "Available to download · {size} on this host",
    ko: "다운로드 가능 · 이 호스트에 {size}",
  },
  availableDownload: { en: "Available to download", ko: "다운로드 가능" },
  downloadInstallsFontOnHostFromProjectListedBelow: {
    en: "Download installs a font on this host from the project listed below.",
    ko: "아래 프로젝트에서 글꼴을 다운로드해 이 호스트에 설치합니다.",
  },
  downloadingPercentSize: {
    en: "Downloading {percent}% of {size}",
    ko: "{size} 중 {percent}% 다운로드 중",
  },
  downloaded: { en: "Downloaded", ko: "다운로드됨" },
  uploadedSize: { en: "Uploaded · {size}", ko: "업로드됨 · {size}" },
  uploaded: { en: "Uploaded", ko: "업로드됨" },
  uploadFonts: { en: "Upload fonts", ko: "글꼴 업로드" },
  uploading: { en: "Uploading…", ko: "업로드 중…" },
  tTFOrOTFFilesUp100MBCaffoldReads: {
    en: "TTF or OTF files up to 100 MB. Caffold reads each file to see where it can be used:",
    ko: "최대 100MB의 TTF 또는 OTF 파일을 지원합니다. Caffold가 파일을 읽어 사용할 수 있는 용도를 확인합니다.",
  },
  variableFontCoveringWeights400700: {
    en: ": a variable font covering weights 400 to 700.",
    ko: ": 굵기 400부터 700까지 지원하는 가변 글꼴을 사용하세요.",
  },
  monospacedFontAsOneVariableFileOrRegular400: {
    en: ": a monospaced font, as one variable file or a Regular (400) and a Bold (700) file.",
    ko: ": 고정폭 가변 글꼴 한 파일 또는 보통(400)과 굵게(700) 두 파일을 사용하세요.",
  },
  filesOneFamilyAreKeptTogetherAsOneFont: {
    en: "Files of one family are kept together as one font.",
    ko: "같은 글꼴 패밀리의 파일은 하나의 글꼴로 묶입니다.",
  },
  none: { en: "None.", ko: "없음" },
  regularAndBold: { en: "Regular and Bold", ko: "보통 및 굵게" },
  variable: { en: "Variable", ko: "가변" },
  fileNeeded: { en: "{file} needed", ko: "{file} 필요" },
  fontsSettings: { en: "Fonts settings", ko: "글꼴 설정" },
  downloadName: { en: "Download {name}", ko: "{name} 다운로드" },
  cancelDownloadingName: {
    en: "Cancel downloading {name}",
    ko: "{name} 다운로드 취소",
  },
  deleteName: { en: "Delete {name}", ko: "{name} 삭제" },
  forName: { en: "for {name}", ko: "{name}용" },
  unavailableFont: { en: "Unavailable font", ko: "사용할 수 없는 글꼴" },
  code: { en: "Code", ko: "코드" },
  codeText: { en: "code", ko: "코드" },
} satisfies Messages;

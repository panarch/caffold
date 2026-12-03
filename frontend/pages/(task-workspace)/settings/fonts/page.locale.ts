import type { Messages } from "#app/localization.js";

export const copy = {
  interfaceFont: {
    en: "Interface font",
    ko: "인터페이스 글꼴",
    ja: "インターフェイスフォント",
  },
  interfaceTextAndConversations: {
    en: "Interface text and conversations.",
    ko: "인터페이스와 대화의 글자에 적용됩니다.",
    ja: "インターフェースのテキストと会話。",
  },
  interface: { en: "the interface", ko: "인터페이스", ja: "インターフェイス" },
  codeFont: { en: "Code font", ko: "코드 글꼴", ja: "コードフォント" },
  codeDiffsTerminalsAndCommandOutput: {
    en: "Code, diffs, terminals, and command output.",
    ko: "코드, Diff, 터미널 및 명령 출력에 적용됩니다.",
    ja: "コード、Diff、端末、およびコマンド出力。",
  },
  interface2: { en: "Interface", ko: "인터페이스", ja: "インターフェース" },
  bold700File: {
    en: "Bold (700) file",
    ko: "굵게(700) 파일",
    ja: "太字（700）ファイル",
  },
  addBoldFile: {
    en: "Add Bold file",
    ko: "굵게 파일 추가",
    ja: "太字ファイルを追加する",
  },
  regular400File: {
    en: "Regular (400) file",
    ko: "보통(400) 파일",
    ja: "通常の（400）ファイル",
  },
  addRegularFile: {
    en: "Add Regular file",
    ko: "보통 파일 추가",
    ja: "通常のファイルを追加する",
  },
  download: { en: "Download", ko: "다운로드", ja: "ダウンロード" },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル" },
  delete: { en: "Delete", ko: "삭제", ja: "削除" },
  chooseFontsBrowserUsesGeistBuiltInOtherFonts: {
    en: "Choose the fonts this browser uses. Geist is built in. Other fonts are downloaded to this host or uploaded to it, and every browser that opens this host can use them.",
    ko: "이 브라우저에서 쓸 글꼴을 선택하세요. Geist는 내장되어 있습니다. 이 호스트에 다운로드하거나 업로드한 글꼴은 연결된 모든 브라우저에서 사용할 수 있습니다.",
    ja: "このブラウザで使用するフォントを選択します。Geistは組み込まれています。他のフォントは、このホストにダウンロードするか、ホストにアップロードされ、このホストを開くすべてのブラウザで使用できます。",
  },
  retryLoadingFonts: {
    en: "Retry loading fonts",
    ko: "글꼴 다시 불러오기",
    ja: "フォントの読み込みをもう一度試してください",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  browser: { en: "This browser", ko: "이 브라우저", ja: "このブラウザ" },
  eachMenuListsBuiltInFontsAndFontsOn: {
    en: "Each menu lists the built-in fonts and the fonts on this host that can be used for it.",
    ko: "각 목록에는 해당 용도로 쓸 수 있는 내장 글꼴과 이 호스트의 글꼴이 표시됩니다.",
    ja: "各メニューには、組み込みフォントと、このホストで使用できるフォントがリストされています。",
  },
  soDrawnTextUsesFallback: {
    en: "so {drawnText} uses {fallback}",
    ko: "{drawnText}에 {fallback} 사용",
    ja: "だから{drawnText}は{fallback}を使用します",
  },
  nameIsnTOnHostInsteadUntilItDownloaded: {
    en: "{name} isn't on this host, {instead} until it is downloaded.",
    ko: "이 호스트에 {name} 글꼴이 없어 다운로드할 때까지 {instead}.",
    ja: "このホストに {name} がありません。ダウンロードするまでは {instead} を使用します。",
  },
  nameNeedsFileInstead: {
    en: "{name} needs its {file}, {instead}.",
    ko: "{name} 글꼴에는 {file} 파일이 필요하므로 {instead}.",
    ja: "{name}は{file}、{instead}を必要としています。",
  },
  chosenFontIsnTOnHostInstead: {
    en: "The chosen font isn't on this host, {instead}.",
    ko: "선택한 글꼴이 호스트에 없어 {instead}.",
    ja: "選択したフォントはこのホスト、{instead}にはありません。",
  },
  browserCanTReadNameInstead: {
    en: "This browser can't read {name}, {instead}.",
    ko: "이 브라우저에서 {name} 글꼴을 읽을 수 없어 {instead}.",
    ja: "このブラウザは{name}、{instead}を読み込めません。",
  },
  chooseLowerLabelCurrentName: {
    en: "Choose {lowerLabel} (current {name})",
    ko: "{lowerLabel} 선택(현재 {name})",
    ja: "{lowerLabel}（現在の{name}）を選択してください",
  },
  resetLowerLabel: {
    en: "Reset {lowerLabel}",
    ko: "{lowerLabel} 초기화",
    ja: "{lowerLabel}をリセットする",
  },
  fontPreview: {
    en: "Font preview",
    ko: "글꼴 미리보기",
    ja: "フォントプレビュー",
  },
  availableDownloadSizeOnHost: {
    en: "Available to download · {size} on this host",
    ko: "다운로드 가능 · 이 호스트에 {size}",
    ja: "ダウンロード可能 · ホスト上で {size}",
  },
  availableDownload: {
    en: "Available to download",
    ko: "다운로드 가능",
    ja: "ダウンロード可能",
  },
  downloadInstallsFontOnHostFromProjectListedBelow: {
    en: "Download installs a font on this host from the project listed below.",
    ko: "아래 프로젝트에서 글꼴을 다운로드해 이 호스트에 설치합니다.",
    ja: "ダウンロードは、以下のプロジェクトからこのホストにフォントをインストールします。",
  },
  downloadingPercentSize: {
    en: "Downloading {percent}% of {size}",
    ko: "{size} 중 {percent}% 다운로드 중",
    ja: "{size}の{percent}%をダウンロードしています",
  },
  downloaded: { en: "Downloaded", ko: "다운로드됨", ja: "ダウンロード済み" },
  uploadedSize: {
    en: "Uploaded · {size}",
    ko: "업로드됨 · {size}",
    ja: "アップロード済み · {size}",
  },
  uploaded: { en: "Uploaded", ko: "업로드됨", ja: "アップロードされた" },
  uploadFonts: {
    en: "Upload fonts",
    ko: "글꼴 업로드",
    ja: "フォントをアップロードする",
  },
  uploading: { en: "Uploading…", ko: "업로드 중…", ja: "アップロード中…" },
  tTFOrOTFFilesUp100MBCaffoldReads: {
    en: "TTF or OTF files up to 100 MB. Caffold reads each file to see where it can be used:",
    ko: "최대 100MB의 TTF 또는 OTF 파일을 지원합니다. Caffold가 파일을 읽어 사용할 수 있는 용도를 확인합니다.",
    ja: "TTFまたはOTFファイルは最大100MBまでです。Caffoldは各ファイルを読み込み、どこで使用できるかを確認します。",
  },
  variableFontCoveringWeights400700: {
    en: ": a variable font covering weights 400 to 700.",
    ko: ": 굵기 400부터 700까지 지원하는 가변 글꼴을 사용하세요.",
    ja: "：ウェイト400から700までの可変フォント。",
  },
  monospacedFontAsOneVariableFileOrRegular400: {
    en: ": a monospaced font, as one variable file or a Regular (400) and a Bold (700) file.",
    ko: ": 고정폭 가변 글꼴 한 파일 또는 보통(400)과 굵게(700) 두 파일을 사용하세요.",
    ja: "：単一スペースフォント、1つの変数ファイルまたは正規（400）ファイルと太字（700）ファイルとして。",
  },
  filesOneFamilyAreKeptTogetherAsOneFont: {
    en: "Files of one family are kept together as one font.",
    ko: "같은 글꼴 패밀리의 파일은 하나의 글꼴로 묶입니다.",
    ja: "一つのファミリのファイルは、一つのフォントとして一緒に保存されます。",
  },
  none: { en: "None.", ko: "없음", ja: "なし。" },
  regularAndBold: {
    en: "Regular and Bold",
    ko: "보통 및 굵게",
    ja: "通常のフォントと太字フォント",
  },
  variable: { en: "Variable", ko: "가변", ja: "変数" },
  fileNeeded: { en: "{file} needed", ko: "{file} 필요", ja: "{file}が必要" },
  fontsSettings: { en: "Fonts settings", ko: "글꼴 설정", ja: "フォント設定" },
  downloadName: {
    en: "Download {name}",
    ko: "{name} 다운로드",
    ja: "{name}をダウンロードする",
  },
  cancelDownloadingName: {
    en: "Cancel downloading {name}",
    ko: "{name} 다운로드 취소",
    ja: "{name}のダウンロードをキャンセルする",
  },
  deleteName: {
    en: "Delete {name}",
    ko: "{name} 삭제",
    ja: "{name}を削除する",
  },
  forName: { en: "for {name}", ko: "{name}용", ja: "{name}用" },
  unavailableFont: {
    en: "Unavailable font",
    ko: "사용할 수 없는 글꼴",
    ja: "使用できないフォント",
  },
  code: { en: "Code", ko: "코드", ja: "コード" },
  codeText: { en: "code", ko: "코드", ja: "コード" },
} satisfies Messages;

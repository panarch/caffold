import type { Messages } from "#app/localization.js";

export const copy = {
  availableWhenTaskIdle: {
    en: "Available when the Task is idle.",
    ko: "작업이 대기 중일 때 사용할 수 있습니다.",
    ja: "タスクがアイドル状態のときに使用できます。",
  },
  unavailableWhileTaskArchiving: {
    en: "Unavailable while the Task is archiving.",
    ko: "작업을 보관하는 동안에는 사용할 수 없습니다.",
    ja: "タスクがアーカイブされている間は使用できません。",
  },
  unpinTask: {
    en: "Unpin task",
    ko: "작업 고정 해제",
    ja: "タスクをピン留め解除する",
  },
  pinTask: { en: "Pin task", ko: "작업 고정", ja: "ピンタスク" },
  returnItSection: {
    en: "Return it to its Section.",
    ko: "원래 섹션으로 돌려보냅니다.",
    ja: "元のセクションに戻します。",
  },
  keepItAtTopTaskList: {
    en: "Keep it at the top of the Task list.",
    ko: "작업 목록 맨 위에 고정합니다.",
    ja: "タスク一覧の上部に固定します。",
  },
  turningOffLanguageServers: {
    en: "Turning off language servers...",
    ko: "언어 서버 끄는 중…",
    ja: "言語サーバーを無効化中…",
  },
  startingLanguageServers: {
    en: "Starting language servers...",
    ko: "언어 서버 시작 중…",
    ja: "言語サーバーの開始中…",
  },
  goDefinitionAndFindReferences: {
    en: "Go to definition and Find references.",
    ko: "정의로 이동 및 참조 찾기",
    ja: "定義に移動し、参照を探します。",
  },
  askAgentInstallServerName: {
    en: "Ask an agent to install {serverName}",
    ko: "에이전트에 {serverName} 설치 요청",
    ja: "エージェントに{serverName}をインストールするよう依頼する",
  },
  askAgentInstallLengthServers: {
    en: "Ask an agent to install {length} servers",
    ko: "에이전트에 서버 {length}개 설치 요청",
    ja: "エージェントに{length}サーバーのインストールを依頼する",
  },
  unpinning: { en: "Unpinning...", ko: "고정 해제 중…", ja: "ピン解除中…" },
  pinning: { en: "Pinning...", ko: "고정 중…", ja: "ピン留め中…" },
  languageServers: {
    en: "Language servers",
    ko: "언어 서버",
    ja: "言語サーバー",
  },
  turnOffLanguageServers: {
    en: "Turn off language servers",
    ko: "언어 서버 끄기",
    ja: "言語サーバーをオフにする",
  },
  turnOnLanguageServers: {
    en: "Turn on language servers",
    ko: "언어 서버 켜기",
    ja: "言語サーバーをオンにする",
  },
  forkTask: { en: "Fork task", ko: "작업 복제", ja: "タスクを複製" },
  copiesConversationNotFilesIntoNewTask: {
    en: "Copies the conversation, not the files, into a new Task.",
    ko: "대화 기록만 복제해 새 작업을 만듭니다.",
    ja: "ファイルではなく、会話の内容を新しいタスクにコピーします。",
  },
  archiveTask: {
    en: "Archive task",
    ko: "작업 보관",
    ja: "タスクをアーカイブ",
  },
  archiving: { en: "Archiving...", ko: "보관 중…", ja: "アーカイブ中…" },
  removesWorktreeAndKeepsBranch: {
    en: "Removes its worktree and keeps the branch.",
    ko: "워크트리를 제거하고 브랜치는 유지합니다.",
    ja: "そのワークツリーを削除し、ブランチを維持します。",
  },
  removesItFromActiveList: {
    en: "Removes it from the active list.",
    ko: "활성 목록에서 제거합니다.",
    ja: "アクティブなタスク一覧から取り除きます。",
  },
  discardChangesAndArchive: {
    en: "Discard changes and archive",
    ko: "변경 사항을 버리고 보관",
    ja: "変更を破棄してアーカイブ",
  },
  nameGettingReadyProgress: {
    en: "{name}: getting ready · {progress}",
    ko: "{name}: 준비 중 · {progress}",
    ja: "{name}：準備中 · {progress}",
  },
  nameGettingReady: {
    en: "{name}: getting ready",
    ko: "{name}: 준비 중",
    ja: "{name}：準備中",
  },
  nameReady: {
    en: "{name}: ready",
    ko: "{name}: 준비됨",
    ja: "{name}：準備完了",
  },
  nameSleeping: {
    en: "{name}: sleeping",
    ko: "{name}: 휴면 상태",
    ja: "{name}：寝ている",
  },
  nameServerNameNotInstalledForToolchainToolchain: {
    en: "{name}: {serverName} is not installed for the {toolchain} toolchain.",
    ko: "{name}: {toolchain} 도구 체인에 {serverName} 미설치",
    ja: "{name}：{serverName}は{toolchain}ツールチェーンにはインストールされていません。",
  },
  nameServerNameNotInstalled: {
    en: "{name}: {serverName} is not installed.",
    ko: "{name}: {serverName} 미설치",
    ja: "{name}：{serverName}がインストールされていません。",
  },
  nameServerNameStopped: {
    en: "{name}: {serverName} stopped.",
    ko: "{name}: {serverName} 중지됨",
    ja: "{name}：{serverName}が停止しました。",
  },
  nameServerNameCouldNotStart: {
    en: "{name}: {serverName} could not start.",
    ko: "{name}: {serverName} 시작 실패",
    ja: "{name}：{serverName}が起動できませんでした。",
  },
  availableOnceTaskDetailsLoad: {
    en: "Available once Task details load.",
    ko: "작업 상세 정보를 불러오면 사용할 수 있습니다.",
    ja: "タスクの詳細が読み込まれると利用可能になります。",
  },
  unavailableWhileTaskConnectionInterrupted: {
    en: "Unavailable while the Task connection is interrupted.",
    ko: "작업 연결이 끊긴 동안에는 사용할 수 없습니다.",
    ja: "タスク接続が中断されている間は使用できません。",
  },
} satisfies Messages;

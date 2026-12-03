import type { Messages } from "#app/localization.js";

export const copy = {
  unavailable: { en: "Unavailable", ko: "사용 불가", ja: "利用できません" },
  chooseApprovalMode: {
    en: "Choose approval mode",
    ko: "승인 모드 선택",
    ja: "承認モードを選択する",
  },
  permissionOptions: {
    en: "Permission options",
    ko: "권한 옵션",
    ja: "許可オプション",
  },
  approvalModes: { en: "Approval modes", ko: "승인 모드", ja: "承認モード" },
  permissions: { en: "Permissions", ko: "권한", ja: "権限" },
  approvalModeCanBeChangedAfterActiveTurnFinishes: {
    en: "Approval mode can be changed after the active turn finishes.",
    ko: "활성 턴이 끝나면 승인 모드를 바꿀 수 있습니다.",
    ja: "承認モードは、アクティブターンが終了した後で変更できます。",
  },
  loadingPermissionModes: {
    en: "Loading permission modes",
    ko: "권한 모드 불러오는 중",
    ja: "許可モードの読み込み中",
  },
  permissionModesCouldNotBeLoadedError: {
    en: "Permission modes could not be loaded. {error}",
    ko: "권한 모드를 불러오지 못했습니다. {error}",
    ja: "許可モードを読み込めませんでした。{error}",
  },
  noApprovalModeAvailableHere: {
    en: "No approval mode is available here.",
    ko: "여기서 사용할 수 있는 승인 모드가 없습니다.",
    ja: "ここでは承認モードが使用できません。",
  },
  fullAccessRemovesSandboxRestrictionsAndApprovalPromptsFor: {
    en: "Full access removes sandbox restrictions and approval prompts for subsequent turns. Continue?",
    ko: "전체 접근을 선택하면 이후 턴의 샌드박스 제한과 승인 요청이 해제됩니다. 계속할까요?",
    ja: "フルアクセスにより、サンドボックスの制限とその後のターンへの承認プロンプトが解除されます。続行しますか？",
  },
  loadingPermissionModes2: {
    en: "Loading permission modes...",
    ko: "권한 모드 불러오는 중…",
    ja: "許可モードの読み込み中…",
  },
  permissionModesCouldNotBeLoadedErrorReloadPage: {
    en: "Permission modes could not be loaded. {error} Reload the page to try again.",
    ko: "권한 모드를 불러오지 못했습니다. {error} 다시 시도하려면 페이지를 새로고침하세요.",
    ja: "許可モードを読み込めませんでした。{error}ページを再読み込みしてもう一度お試しください。",
  },
  askApproval: { en: "Ask approval", ko: "승인 요청", ja: "承認を求める" },
  autoReview: { en: "Auto review", ko: "자동 리뷰", ja: "自動レビュー" },
  fullAccess: { en: "Full access", ko: "전체 접근", ja: "フルアクセス" },
  grokFixesPermissionModeWhenConversationStartsStartNew: {
    en: "Grok fixes the permission mode when the conversation starts; start a new Task to change it.",
    ko: "Grok은 대화를 시작할 때 권한 모드를 고정합니다. 변경하려면 새 작업을 시작하세요.",
    ja: "Grokは、会話が始まったときに許可モードを修正します。それを変更するには、新しいタスクを開始します。",
  },
  askForApproval: {
    en: "Ask for approval",
    ko: "승인 요청",
    ja: "承認を求める",
  },
  askForApprovalDescription: {
    en: "Work in the workspace and ask before crossing its boundary.",
    ko: "워크스페이스 안에서 작업하고 범위를 벗어나기 전에 승인을 요청합니다.",
    ja: "ワークスペース内で作業し、その境界を越える前に尋ねる。",
  },
  approveForMe: {
    en: "Approve for me",
    ko: "자동 승인 검토",
    ja: "私のために承認してください",
  },
  approveForMeDescription: {
    en: "Keep the workspace boundary and review eligible requests automatically.",
    ko: "워크스페이스 경계를 유지하고 자동 검토 대상인 요청을 검토합니다.",
    ja: "ワークスペースの境界を維持し、対象となるリクエストを自動的にレビューします。",
  },
  fullAccessDescription: {
    en: "Run without sandbox restrictions or approval prompts.",
    ko: "샌드박스 제한이나 승인 요청 없이 실행합니다.",
    ja: "サンドボックス制限や承認プロンプトなしで実行します。",
  },
  automatic: { en: "Automatic", ko: "자동", ja: "自動の" },
  automaticDescription: {
    en: "The model decides what needs asking about, and asks only for that.",
    ko: "모델이 무엇을 물어봐야 할지 판단하고 필요한 경우에만 승인을 요청합니다.",
    ja: "モデルは、何が尋ねられるべきかを決定し、それだけを尋ねます。",
  },
  askEachTime: {
    en: "Ask each time",
    ko: "매번 묻기",
    ja: "毎回聞いてください",
  },
  askEachTimeDescription: {
    en: "Stops for permission before every tool call it is not sure about.",
    ko: "확신할 수 없는 도구 호출은 실행 전에 멈추고 승인을 요청합니다.",
    ja: "不明なツール呼び出しの前に、許可を得るために停止します。",
  },
  acceptEdits: {
    en: "Accept edits",
    ko: "파일 편집 허용",
    ja: "編集を受け入れる",
  },
  acceptEditsDescription: {
    en: "Edits files without asking. Still stops for commands and anything reaching outside the workspace.",
    ko: "파일은 바로 편집하고, 명령을 실행하거나 워크스페이스 밖에 접근할 때는 승인을 요청합니다.",
    ja: "要求なしでファイルを編集します。 コマンドやワークスペースの外に到達するものはまだ停止します。",
  },
  planOnly: { en: "Plan only", ko: "계획만 작성", ja: "プランのみ" },
  planOnlyDescription: {
    en: "Reads and reasons, and changes nothing until you accept a plan.",
    ko: "읽고 분석한 뒤 계획을 제안합니다. 계획을 승인해야 변경을 시작합니다.",
    ja: "読み取りと推論を行い、プランを受け入れるまで何も変更しません。",
  },
  claudeFullAccessDescription: {
    en: "Never asks. Every tool call runs, including ones that reach outside the workspace.",
    ko: "워크스페이스 밖에 접근하는 경우를 포함해 모든 도구 호출을 승인 요청 없이 실행합니다.",
    ja: "決して尋ねません。ワークスペースの外にも届くツールを含む、すべてのツール呼び出しが実行されます。",
  },
  askFirst: { en: "Ask first", ko: "먼저 묻기", ja: "まず聞いてください" },
  askFirstDescription: {
    en: "Grok asks before anything its own policy does not already allow.",
    ko: "Grok 정책에서 미리 허용하지 않은 작업은 먼저 승인을 요청합니다.",
    ja: "Grokは、何事も前に、自分のポリシーがまだ許可していないことを尋ねます。",
  },
  grokDecides: {
    en: "Grok decides",
    ko: "Grok이 결정",
    ja: "Grokが決定します",
  },
  grokDecidesDescription: {
    en: "Grok decides what to allow, and asks nobody.",
    ko: "Grok이 허용할 작업을 직접 결정하며 승인을 요청하지 않습니다.",
    ja: "Grokは何を許可するかを決め、誰も聞かない。",
  },
  grokAllowAll: { en: "Allow all", ko: "모두 허용", ja: "すべてを許可する" },
  grokAllowAllDescription: {
    en: "Every tool call runs. Grok does not ask.",
    ko: "Grok이 승인 요청 없이 모든 도구 호출을 실행합니다.",
    ja: "すべてのツール呼び出しは実行されます。Grokは尋ねません。",
  },
  manual: { en: "Manual", ko: "수동", ja: "マニュアル" },
  manualDescription: {
    en: "Ask when Copilot needs permission.",
    ko: "Copilot이 권한을 필요로 할 때 승인을 요청합니다.",
    ja: "Copilotが許可が必要な場合は、尋ねます。",
  },
  assisted: { en: "Assisted", ko: "승인 지원", ja: "援助の" },
  assistedDescription: {
    en: "Let Copilot assess tool requests.",
    ko: "Copilot이 도구 요청을 검토합니다.",
    ja: "Copilotがツールリクエストを評価させてください。",
  },
  copilotAllowAllDescription: {
    en: "Allow all tool requests.",
    ko: "모든 도구 요청을 허용합니다.",
    ja: "すべてのツールリクエストを許可します。",
  },
  bypassPermissions: {
    en: "Bypass permissions",
    ko: "권한 확인 건너뛰기",
    ja: "権限をバイパスする",
  },
  bypassPermissionsDescription: {
    en: "Skip all native permission prompts. Restarts the idle CLI session when changed.",
    ko: "모든 기본 권한 확인을 건너뜁니다. 변경하면 대기 중인 CLI 세션이 재시작됩니다.",
    ja: "ネイティブの許可プロンプトをすべてスキップします。変更すると、非アクティブなCLIセッションを再起動します。",
  },
  caffoldDecides: {
    en: "Caffold decides",
    ko: "Caffold가 결정",
    ja: "Caffold が判断",
  },
  reviewedDescription: {
    en: "Asks about everything. {reviewer} allows the routine ones.",
    ko: "모든 작업에 승인을 요청합니다. 일상적인 요청은 {reviewer} 모델이 승인합니다.",
    ja: "すべてについて尋ねます。{reviewer}は、日常的なものを許可します。",
  },
  needsApprovalKey: {
    en: "Add a key in Settings → Approval Model.",
    ko: "설정 → 권한 승인 모델에서 키를 추가하세요.",
    ja: "「設定」→「権限承認モデル」でキーを追加します。",
  },
  profileUnavailable: {
    en: "The permission profile this needs is not allowed here.",
    ko: "여기서는 이 모드에 필요한 권한 프로필을 사용할 수 없습니다.",
    ja: "これに必要な許可プロファイルは、ここでは許可されていません。",
  },
  modelUnavailable: {
    en: "This model cannot decide permissions for itself.",
    ko: "이 모델은 권한을 스스로 결정할 수 없습니다.",
    ja: "このモデルは、自分自身に対する権限を決定することはできません。",
  },
  copilotPolicy: {
    en: "Disabled by Copilot policy.",
    ko: "Copilot 정책에 따라 사용할 수 없습니다.",
    ja: "Copilotポリシーにより無効になっています。",
  },
  notAvailableHere: {
    en: "This is not available here.",
    ko: "여기서는 사용할 수 없습니다.",
    ja: "これはここでは利用できません。",
  },
} satisfies Messages;

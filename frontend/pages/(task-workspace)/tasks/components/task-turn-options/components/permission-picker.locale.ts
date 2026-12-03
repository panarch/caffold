import type { Messages } from "#app/localization.js";

export const copy = {
  unavailable: { en: "Unavailable", ko: "사용 불가" },
  chooseApprovalMode: { en: "Choose approval mode", ko: "승인 모드 선택" },
  permissionOptions: { en: "Permission options", ko: "권한 옵션" },
  approvalModes: { en: "Approval modes", ko: "승인 모드" },
  permissions: { en: "Permissions", ko: "권한" },
  approvalModeCanBeChangedAfterActiveTurnFinishes: {
    en: "Approval mode can be changed after the active turn finishes.",
    ko: "활성 턴이 끝나면 승인 모드를 바꿀 수 있습니다.",
  },
  loadingPermissionModes: {
    en: "Loading permission modes",
    ko: "권한 모드 불러오는 중",
  },
  permissionModesCouldNotBeLoadedError: {
    en: "Permission modes could not be loaded. {error}",
    ko: "권한 모드를 불러오지 못했습니다. {error}",
  },
  noApprovalModeAvailableHere: {
    en: "No approval mode is available here.",
    ko: "여기서 사용할 수 있는 승인 모드가 없습니다.",
  },
  fullAccessRemovesSandboxRestrictionsAndApprovalPromptsFor: {
    en: "Full access removes sandbox restrictions and approval prompts for subsequent turns. Continue?",
    ko: "전체 접근을 선택하면 이후 턴의 샌드박스 제한과 승인 요청이 해제됩니다. 계속할까요?",
  },
  loadingPermissionModes2: {
    en: "Loading permission modes...",
    ko: "권한 모드 불러오는 중…",
  },
  permissionModesCouldNotBeLoadedErrorReloadPage: {
    en: "Permission modes could not be loaded. {error} Reload the page to try again.",
    ko: "권한 모드를 불러오지 못했습니다. {error} 다시 시도하려면 페이지를 새로고침하세요.",
  },
  askApproval: { en: "Ask approval", ko: "승인 요청" },
  autoReview: { en: "Auto review", ko: "자동 리뷰" },
  fullAccess: { en: "Full access", ko: "전체 접근" },
  grokFixesPermissionModeWhenConversationStartsStartNew: {
    en: "Grok fixes the permission mode when the conversation starts; start a new Task to change it.",
    ko: "Grok은 대화를 시작할 때 권한 모드를 고정합니다. 변경하려면 새 작업을 시작하세요.",
  },
  askForApproval: { en: "Ask for approval", ko: "승인 요청" },
  askForApprovalDescription: {
    en: "Work in the workspace and ask before crossing its boundary.",
    ko: "워크스페이스 안에서 작업하고 범위를 벗어나기 전에 승인을 요청합니다.",
  },
  approveForMe: { en: "Approve for me", ko: "자동 승인 검토" },
  approveForMeDescription: {
    en: "Keep the workspace boundary and review eligible requests automatically.",
    ko: "워크스페이스 경계를 유지하고 자동 검토 대상인 요청을 검토합니다.",
  },
  fullAccessDescription: {
    en: "Run without sandbox restrictions or approval prompts.",
    ko: "샌드박스 제한이나 승인 요청 없이 실행합니다.",
  },
  automatic: { en: "Automatic", ko: "자동" },
  automaticDescription: {
    en: "The model decides what needs asking about, and asks only for that.",
    ko: "모델이 무엇을 물어봐야 할지 판단하고 필요한 경우에만 승인을 요청합니다.",
  },
  askEachTime: { en: "Ask each time", ko: "매번 묻기" },
  askEachTimeDescription: {
    en: "Stops for permission before every tool call it is not sure about.",
    ko: "확신할 수 없는 도구 호출은 실행 전에 멈추고 승인을 요청합니다.",
  },
  acceptEdits: { en: "Accept edits", ko: "파일 편집 허용" },
  acceptEditsDescription: {
    en: "Edits files without asking. Still stops for commands and anything reaching outside the workspace.",
    ko: "파일은 바로 편집하고, 명령을 실행하거나 워크스페이스 밖에 접근할 때는 승인을 요청합니다.",
  },
  planOnly: { en: "Plan only", ko: "계획만 작성" },
  planOnlyDescription: {
    en: "Reads and reasons, and changes nothing until you accept a plan.",
    ko: "읽고 분석한 뒤 계획을 제안합니다. 계획을 승인해야 변경을 시작합니다.",
  },
  claudeFullAccessDescription: {
    en: "Never asks. Every tool call runs, including ones that reach outside the workspace.",
    ko: "워크스페이스 밖에 접근하는 경우를 포함해 모든 도구 호출을 승인 요청 없이 실행합니다.",
  },
  askFirst: { en: "Ask first", ko: "먼저 묻기" },
  askFirstDescription: {
    en: "Grok asks before anything its own policy does not already allow.",
    ko: "Grok 정책에서 미리 허용하지 않은 작업은 먼저 승인을 요청합니다.",
  },
  grokDecides: { en: "Grok decides", ko: "Grok이 결정" },
  grokDecidesDescription: {
    en: "Grok decides what to allow, and asks nobody.",
    ko: "Grok이 허용할 작업을 직접 결정하며 승인을 요청하지 않습니다.",
  },
  grokAllowAll: { en: "Allow all", ko: "모두 허용" },
  grokAllowAllDescription: {
    en: "Every tool call runs. Grok does not ask.",
    ko: "Grok이 승인 요청 없이 모든 도구 호출을 실행합니다.",
  },
  manual: { en: "Manual", ko: "수동" },
  manualDescription: {
    en: "Ask when Copilot needs permission.",
    ko: "Copilot이 권한을 필요로 할 때 승인을 요청합니다.",
  },
  assisted: { en: "Assisted", ko: "승인 지원" },
  assistedDescription: {
    en: "Let Copilot assess tool requests.",
    ko: "Copilot이 도구 요청을 검토합니다.",
  },
  copilotAllowAllDescription: {
    en: "Allow all tool requests.",
    ko: "모든 도구 요청을 허용합니다.",
  },
  bypassPermissions: { en: "Bypass permissions", ko: "권한 확인 건너뛰기" },
  bypassPermissionsDescription: {
    en: "Skip all native permission prompts. Restarts the idle CLI session when changed.",
    ko: "모든 기본 권한 확인을 건너뜁니다. 변경하면 대기 중인 CLI 세션이 재시작됩니다.",
  },
  caffoldDecides: { en: "Caffold decides", ko: "Caffold가 결정" },
  reviewedDescription: {
    en: "Asks about everything. {reviewer} allows the routine ones.",
    ko: "모든 작업에 승인을 요청합니다. 일상적인 요청은 {reviewer} 모델이 승인합니다.",
  },
  needsApprovalKey: {
    en: "Add a key in Settings → Approval Model.",
    ko: "설정 → 권한 승인 모델에서 키를 추가하세요.",
  },
  profileUnavailable: {
    en: "The permission profile this needs is not allowed here.",
    ko: "여기서는 이 모드에 필요한 권한 프로필을 사용할 수 없습니다.",
  },
  modelUnavailable: {
    en: "This model cannot decide permissions for itself.",
    ko: "이 모델은 권한을 스스로 결정할 수 없습니다.",
  },
  copilotPolicy: {
    en: "Disabled by Copilot policy.",
    ko: "Copilot 정책에 따라 사용할 수 없습니다.",
  },
  notAvailableHere: {
    en: "This is not available here.",
    ko: "여기서는 사용할 수 없습니다.",
  },
} satisfies Messages;

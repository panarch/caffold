import type { Messages } from "#app/localization.js";

export const copy = {
  sendsEachPermissionRequestTypeSafeWithAPIKeySaved: {
    en: "Sends each permission request to TypeSafe with the API key saved here.",
    ko: "여기에 저장된 API 키를 사용해 각 권한 요청을 TypeSafe에 보냅니다.",
    ja: "保存されたAPIキーとともに、各許可リクエストをTypeSafeに送信します。",
  },
  sendsEachPermissionRequestOpenAIWithAPIKeySaved: {
    en: "Sends each permission request to OpenAI with the API key saved here.",
    ko: "여기에 저장된 API 키를 사용해 각 권한 요청을 OpenAI에 보냅니다.",
    ja: "保存されたAPIキーとともに、各許可リクエストをOpenAIに送信します。",
  },
  modelChosenHereAnswersRoutinePermissionRequestsTaskWhose: {
    en: "The model chosen here answers the routine permission requests of a Task whose composer chooses Caffold decides, so only the rest reach you.",
    ko: "작업 작성기에서 ‘Caffold가 결정’을 선택하면 이 모델이 일상적인 권한 요청에 답합니다. 추가 확인이 필요한 요청만 사용자에게 전달됩니다.",
    ja: "作成画面で「Caffold が判断」を選んだタスクでは、ここで選んだモデルが定型的な権限リクエストを判断します。人の判断が必要なものだけがあなたに届きます。",
  },
  underThatModeEachRequestSentChosenModelS: {
    en: "Under that mode each request is sent to the chosen model's provider with these rules. Under every other mode nothing leaves this host.",
    ko: "이 모드에서는 각 요청과 이 규칙을 선택한 모델의 제공자에게 전송합니다. 다른 모드에서는 호스트 밖으로 보내지 않습니다.",
    ja: "そのモードでは、各リクエストはこれらのルールに従って選択されたモデルのプロバイダに送信されます。他のすべてのモードでは、このホストから何も出ません。",
  },
  retryLoadingDecisionModelSettings: {
    en: "Retry loading Approval Model settings",
    ko: "권한 승인 모델 설정 다시 불러오기",
    ja: "権限承認モデル設定の読み込みをもう一度試してください。",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  approvalModel: {
    en: "Approval Model",
    ko: "권한 승인 모델",
    ja: "権限承認モデル",
  },
  useLabelForPermissionDecisions: {
    en: "Use {label} for permission decisions",
    ko: "권한 판단에 {label} 사용",
    ja: "権限の判断に {label} を使う",
  },
  replaceAPIKey: {
    en: "Replace API key",
    ko: "API 키 교체",
    ja: "APIキーを交換する",
  },
  aPIKey: { en: "API key", ko: "API 키", ja: "API キー" },
  focusLabelAPIKey: {
    en: "Focus {label} API key",
    ko: "{label} API 키 입력란으로 이동",
    ja: "Focus {label} APIキー",
  },
  enterNewKeyReplaceSavedOne: {
    en: "Enter a new key to replace the saved one",
    ko: "저장된 키를 바꾸려면 새 키를 입력하세요",
    ja: "保存したキーを交換するために新しいキーを入力してください。",
  },
  saveLabelAPIKey: {
    en: "Save the {label} API key",
    ko: "{label} API 키 저장",
    ja: "{label} APIのキーを保存する",
  },
  saveKey: { en: "Save key", ko: "키 저장", ja: "キーを保存する" },
  removeLabelAPIKey: {
    en: "Remove the {label} API key",
    ko: "{label} API 키 제거",
    ja: "{label} API キーを取り外す",
  },
  removeKey: { en: "Remove key", ko: "키 제거", ja: "キーを外す" },
  extraRules: { en: "Extra rules", ko: "추가 규칙", ja: "追加ルール" },
  optionalChosenModelAlreadyJudgesStandardCodingAgentS: {
    en: "Optional. The chosen model already judges to the standard of a coding agent's automatic permission mode. Write here only what you want to add to that, or take away from it.",
    ko: "선택 사항입니다. 선택한 모델은 기본적으로 코딩 에이전트의 자동 권한 모드 기준에 따라 판단합니다. 추가하거나 제외할 기준만 적으세요.",
    ja: "任意です。選択したモデルはコーディングエージェントの自動承認モードと同じ基準で判断します。この基準への追加や例外がある場合に入力してください。",
  },
  focusExtraRules: {
    en: "Focus Extra rules",
    ko: "추가 규칙 입력란으로 이동",
    ja: "フォーカスエクストラルール",
  },
  saveExtraRules: {
    en: "Save the extra rules",
    ko: "추가 규칙 저장",
    ja: "余分なルールを保存する",
  },
  saveExtraRules2: {
    en: "Save extra rules",
    ko: "추가 규칙 저장",
    ja: "追加のルールを保存する",
  },
  decisionModelSettings: {
    en: "Approval Model settings",
    ko: "권한 승인 모델 설정",
    ja: "権限承認モデル設定",
  },
  saved: { en: "Saved", ko: "저장됨", ja: "保存された" },
  notSaved: { en: "Not saved", ko: "저장되지 않음", ja: "保存されていません" },
  lastCheck: { en: "Last check", ko: "마지막 확인", ja: "最後のチェック" },
  noKeyCheck: {
    en: "No key to check",
    ko: "확인할 키가 없음",
    ja: "チェックするキーはありません",
  },
  notCheckedSinceCaffoldStarted: {
    en: "Not checked since Caffold started",
    ko: "Caffold 시작 후 확인하지 않음",
    ja: "Caffoldが始まって以来チェックされていません",
  },
  answeredByLabel: {
    en: "Answered by {label}",
    ko: "{label} 응답",
    ja: "{label}によって回答されました",
  },
  keyDidNotWork: {
    en: "The key did not work.",
    ko: "이 키를 사용할 수 없습니다.",
    ja: "鍵が効きませんでした。",
  },
} satisfies Messages;

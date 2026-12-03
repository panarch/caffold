import type { Messages } from "#app/localization.js";

export const copy = {
  transcribesOnHostAfterOneTimeModelDownload: {
    en: "Transcribes on this host after a one-time model download.",
    ko: "모델을 한 번 다운로드한 뒤 이 호스트에서 음성을 텍스트로 변환합니다.",
    ja: "モデルを一度ダウンロードすれば、このホストで文字起こしできます。",
  },
  sendsEachRecordingOpenAIWithAPIKeySavedHere: {
    en: "Sends each recording to OpenAI with the API key saved here.",
    ko: "여기에 저장된 API 키를 사용해 각 녹음을 OpenAI에 보냅니다.",
    ja: "各録音をOpenAIに送信し、ここに保存されたAPIキーを使用します。",
  },
  sendsEachRecordingGoogleGeminiWithAPIKeySaved: {
    en: "Sends each recording to Google Gemini with the API key saved here.",
    ko: "여기에 저장된 API 키를 사용해 각 녹음을 Google Gemini에 보냅니다.",
    ja: "各録音をGoogle Geminiに送信し、ここに保存されたAPIキーを使用します。",
  },
  sendsEachRecordingGrokWithAPIKeySavedHere: {
    en: "Sends each recording to Grok with the API key saved here.",
    ko: "여기에 저장된 API 키를 사용해 각 녹음을 Grok에 보냅니다.",
    ja: "各録音をGrokに送信し、ここに保存されたAPIキーを使用します。",
  },
  model: { en: "Model", ko: "모델", ja: "モデル" },
  revision: { en: "Revision", ko: "리비전", ja: "修正" },
  status: { en: "Status", ko: "상태", ja: "状態" },
  chooseHowVoiceInputFromTaskComposerBecomesText: {
    en: "Choose how voice input from the Task composer becomes text.",
    ko: "작업 작성기에서 음성을 텍스트로 변환할 방식을 선택하세요.",
    ja: "Task Composer からの音声入力をテキストに変換する方法を選択します。",
  },
  whisperRunsOnHostOpenAIGeminiAndGrokReceive: {
    en: "Whisper runs on this host. OpenAI, Gemini, and Grok receive each recording from this Caffold server.",
    ko: "Whisper는 이 호스트에서 실행됩니다. OpenAI, Gemini, Grok을 선택하면 이 Caffold 서버에서 각 녹음을 해당 제공자에게 보냅니다.",
    ja: "Whisperはこのホストで実行されます。OpenAI、Gemini、およびGrokは、このCaffoldサーバーから各録音を受け取ります。",
  },
  onIPhoneOrIPadSafariKeepsAskingForMicrophone: {
    en: "On an iPhone or iPad, Safari keeps asking for the microphone unless you choose Allow under Apps → Safari → Microphone in the Settings app, which allows it for every website.",
    ko: "iPhone 또는 iPad에서 Safari가 매번 마이크 권한을 묻지 않도록 하려면 설정 앱의 앱 → Safari → 마이크에서 ‘허용’을 선택하세요. 모든 웹사이트에 적용됩니다.",
    ja: "iPhone または iPad で、Safari は、設定アプリの「アプリ」→「Safari」→「マイク」で「許可」を選択しない限り、マイクを要求し続けます。この設定により、すべての Web サイトでマイクを使用できるようになります。",
  },
  retryLoadingVoiceSettings: {
    en: "Retry loading voice settings",
    ko: "음성 설정 다시 불러오기",
    ja: "音声設定の読み込みをもう一度試してください。",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  speechTextProvider: {
    en: "Speech-to-text provider",
    ko: "음성 인식 제공자",
    ja: "音声認識テキスト変換サービス",
  },
  useLabelForVoiceInput: {
    en: "Use {label} for voice input",
    ko: "음성 입력에 {label} 사용",
    ja: "音声入力には{label}を使用してください",
  },
  downloadWhisperModel: {
    en: "Download the Whisper model",
    ko: "Whisper 모델 다운로드",
    ja: "Whisperモデルをダウンロードする",
  },
  download: { en: "Download", ko: "다운로드", ja: "ダウンロード" },
  cancelWhisperDownload: {
    en: "Cancel the Whisper download",
    ko: "Whisper 다운로드 취소",
    ja: "Whisperのダウンロードをキャンセルする",
  },
  cancelDownload: {
    en: "Cancel download",
    ko: "다운로드 취소",
    ja: "ダウンロードをキャンセルする",
  },
  deleteWhisperModel: {
    en: "Delete the Whisper model",
    ko: "Whisper 모델 삭제",
    ja: "Whisperモデルを削除する",
  },
  deleteModel: { en: "Delete model", ko: "모델 삭제", ja: "モデルを削除する" },
  voiceInputSettings: {
    en: "Voice Input settings",
    ko: "음성 입력 설정",
    ja: "音声入力設定",
  },
  aPIKey: { en: "API key", ko: "API 키", ja: "API キー" },
  saved: { en: "Saved", ko: "저장됨", ja: "保存された" },
  notSaved: { en: "Not saved", ko: "저장되지 않음", ja: "保存されていません" },
  enterNewKeyReplaceSavedOne: {
    en: "Enter a new key to replace the saved one",
    ko: "저장된 키를 바꾸려면 새 키를 입력하세요",
    ja: "保存したキーを交換するために新しいキーを入力してください。",
  },
  replaceAPIKey: {
    en: "Replace API key",
    ko: "API 키 교체",
    ja: "APIキーを交換する",
  },
  focusNameAPIKey: {
    en: "Focus {name} API key",
    ko: "{name} API 키 입력란으로 이동",
    ja: "Focus {name} APIキー",
  },
  saveNameAPIKey: {
    en: "Save the {name} API key",
    ko: "{name} API 키 저장",
    ja: "{name} APIのキーを保存する",
  },
  saveKey: { en: "Save key", ko: "키 저장", ja: "キーを保存する" },
  removeNameAPIKey: {
    en: "Remove the {name} API key",
    ko: "{name} API 키 제거",
    ja: "{name} API キーを取り外す",
  },
  removeKey: { en: "Remove key", ko: "키 제거", ja: "キーを外す" },
  downloadingSize: {
    en: "Downloading ({size})",
    ko: "다운로드 중({size})",
    ja: "ダウンロード中（{size}）",
  },
  notDownloadedSize: {
    en: "Not downloaded ({size})",
    ko: "다운로드되지 않음({size})",
    ja: "ダウンロードされていません（{size}）",
  },
  loadedInMemory: {
    en: "Loaded in memory",
    ko: "메모리에 로드됨",
    ja: "メモリにロードされた",
  },
  downloaded: { en: "Downloaded", ko: "다운로드됨", ja: "ダウンロード済み" },
} satisfies Messages;

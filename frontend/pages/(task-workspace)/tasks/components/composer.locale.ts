import type { Messages } from "#app/localization.js";

export const copy = {
  attachUpMAXATTACHMENTSFiles: {
    en: "Attach up to {MAX_ATTACHMENTS} files.",
    ko: "파일을 최대 {MAX_ATTACHMENTS}개까지 첨부할 수 있습니다.",
    ja: "最大{MAX_ATTACHMENTS}ファイルを添付してください。",
  },
  taskPrompt: {
    en: "Task prompt",
    ko: "작업 프롬프트",
    ja: "タスクのプロンプト",
  },
  sendPrompt: {
    en: "Send prompt",
    ko: "프롬프트 보내기",
    ja: "プロンプトを送信する",
  },
  caffoldServerReconnecting: {
    en: "Caffold server is reconnecting.",
    ko: "Caffold 서버에 다시 연결하고 있습니다.",
    ja: "Caffoldサーバーが再接続しています。",
  },
  sendingPrompt: {
    en: "Sending prompt",
    ko: "프롬프트 전송 중",
    ja: "プロンプトを送信中",
  },
  stopCurrentTurn: {
    en: "Stop current turn",
    ko: "현재 턴 중지",
    ja: "現在のターン停止",
  },
  finishVoiceInputAndSend: {
    en: "Finish voice input and send",
    ko: "음성 입력을 마치고 보내기",
    ja: "音声入力を完了して送信します。",
  },
  cancelUpload: {
    en: "Cancel upload",
    ko: "업로드 취소",
    ja: "アップロードをキャンセルする",
  },
  stoppingCurrentTurn: {
    en: "Stopping current turn",
    ko: "현재 턴 중지 중",
    ja: "現在の回転を停止する",
  },
  editNewTaskPrompt: {
    en: "Edit new task prompt",
    ko: "새 작업 프롬프트 편집",
    ja: "新しいタスクプロンプトを編集する",
  },
  editFollowUpPrompt: {
    en: "Edit follow-up prompt",
    ko: "후속 프롬프트 편집",
    ja: "フォローアッププロンプトを編集する",
  },
  startingTask: {
    en: "Starting the task...",
    ko: "작업 시작 중…",
    ja: "タスクを開始中…",
  },
  attachFiles: {
    en: "Attach files",
    ko: "파일 첨부",
    ja: "ファイルを添付する",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル" },
  recordingDurationDuration: {
    en: "Recording duration {duration}",
    ko: "녹음 시간 {duration}",
    ja: "録音期間{duration}",
  },
  cancelVoiceInput: {
    en: "Cancel voice input",
    ko: "음성 입력 취소",
    ja: "音声入力をキャンセルする",
  },
  foldersCannotBeAttached: {
    en: "Folders cannot be attached.",
    ko: "폴더는 첨부할 수 없습니다.",
    ja: "フォルダは添付できません。",
  },
  nameLargerThan5GB: {
    en: "{name} is larger than 5 GB.",
    ko: "{name} 파일이 5GB를 초과합니다.",
    ja: "{name}は5 GB以上です。",
  },
  couldNotReadName: {
    en: "Could not read {name}.",
    ko: "{name} 파일을 읽지 못했습니다.",
    ja: "{name}を読み込めませんでした。",
  },
  stopRecording: {
    en: "Stop recording",
    ko: "녹음 중지",
    ja: "録音を停止する",
  },
  transcribingRecording: {
    en: "Transcribing recording",
    ko: "녹음을 텍스트로 변환하는 중",
    ja: "録音の転写",
  },
  waitingForMicrophoneAccess: {
    en: "Waiting for microphone access",
    ko: "마이크 접근 대기 중",
    ja: "マイクへのアクセスが待機中です。",
  },
  checkingVoiceInput: {
    en: "Checking voice input",
    ko: "음성 입력 확인 중",
    ja: "音声入力の確認",
  },
  voiceInputUnavailable: {
    en: "Voice input unavailable",
    ko: "음성 입력을 사용할 수 없음",
    ja: "音声入力不可",
  },
  startVoiceInput: {
    en: "Start voice input",
    ko: "음성 입력 시작",
    ja: "音声入力を開始する",
  },
  setUpVoiceInput: {
    en: "Set up voice input",
    ko: "음성 입력 설정",
    ja: "音声入力設定",
  },
  voiceInputUnavailable2: {
    en: "Voice input is unavailable.",
    ko: "음성 입력을 사용할 수 없습니다.",
    ja: "音声入力は使用できません。",
  },
  couldNotReadImage: {
    en: "Could not read image",
    ko: "이미지를 읽지 못했습니다",
    ja: "画像を読み込めませんでした",
  },
  unnamedFileLargerThan5GB: {
    en: "A file is larger than 5 GB.",
    ko: "파일 하나가 5GB를 초과합니다.",
    ja: "ファイルのサイズが 5 GB を超えています。",
  },
} satisfies Messages;

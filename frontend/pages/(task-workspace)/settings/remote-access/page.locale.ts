import type { Messages } from "#app/localization.js";

export const copy = {
  tailscaleNotInstalled: {
    en: "Tailscale is not installed",
    ko: "Tailscale이 설치되지 않음",
  },
  installTailscaleOnHostSetUpOptionalAccessFrom: {
    en: "Install Tailscale on this host to set up optional access from another device. Localhost remains fully available without it.",
    ko: "다른 기기에서 접속하려면 이 호스트에 Tailscale을 설치하세요. 로컬 접속은 Tailscale 없이도 사용할 수 있습니다.",
  },
  tailscaleDisconnected: {
    en: "Tailscale is disconnected",
    ko: "Tailscale 연결 끊김",
  },
  connectHostTailnetBeforeEnablingCaffoldServe: {
    en: "Connect this host to a tailnet before enabling Caffold Serve.",
    ko: "Caffold Serve를 켜기 전에 이 호스트를 테일넷에 연결하세요.",
  },
  readyEnable: { en: "Ready to enable", ko: "켤 준비가 됨" },
  tailscaleConnectedEnableCaffoldSPrivateTailnetOnlyServe: {
    en: "Tailscale is connected. Enable Caffold’s private, tailnet-only Serve mapping when you want access from another device.",
    ko: "Tailscale이 연결되어 있습니다. 다른 기기에서 접속하려면 Caffold의 테일넷 전용 비공개 Serve 매핑을 켜세요.",
  },
  configuringPrivateAccess: {
    en: "Configuring private access",
    ko: "비공개 접속 설정 중",
  },
  caffoldEnablingTailscaleServeMapping: {
    en: "Caffold is enabling its Tailscale Serve mapping.",
    ko: "Caffold의 Tailscale Serve 매핑을 설정하고 있습니다.",
  },
  turningPrivateAccessOff: {
    en: "Turning private access off",
    ko: "비공개 접속 끄는 중",
  },
  caffoldDisablingTailscaleServeMapping: {
    en: "Caffold is disabling its Tailscale Serve mapping.",
    ko: "Caffold의 Tailscale Serve 매핑을 해제하고 있습니다.",
  },
  privateAccessReady: {
    en: "Private access is ready",
    ko: "비공개 접속 준비됨",
  },
  caffoldAvailablePermittedDevicesOnTailnet: {
    en: "Caffold is available to permitted devices on this tailnet.",
    ko: "이 테일넷에서 허용된 기기는 Caffold에 접속할 수 있습니다.",
  },
  remoteAccessUnavailable: {
    en: "Remote access is unavailable",
    ko: "원격 접속 불가",
  },
  caffoldCannotUseTailscaleServeRightNowAnotherTarget: {
    en: "Caffold cannot use Tailscale Serve right now. Another target may already own the private HTTPS mapping.",
    ko: "지금 Tailscale Serve를 사용할 수 없습니다. 다른 대상이 이미 비공개 HTTPS 매핑을 사용 중일 수 있습니다.",
  },
  remoteAccessSetupFailed: {
    en: "Remote access setup failed",
    ko: "원격 접속 설정 실패",
  },
  latestTailscaleStatusCheckOrServeOperationDidNot: {
    en: "The latest Tailscale status check or Serve operation did not complete. Check Tailscale and retry.",
    ko: "최근 Tailscale 상태 확인 또는 Serve 작업이 완료되지 않았습니다. Tailscale을 확인한 뒤 다시 시도하세요.",
  },
  remoteAccessStatusUnavailable: {
    en: "Remote access status is unavailable",
    ko: "원격 접속 상태를 확인할 수 없음",
  },
  caffoldCouldNotReadCurrentTailscaleStatusRetryWhen: {
    en: "Caffold could not read the current Tailscale status. Retry when the host is reachable.",
    ko: "현재 Tailscale 상태를 읽지 못했습니다. 호스트에 연결되면 다시 시도하세요.",
  },
  checkingRemoteAccess: {
    en: "Checking remote access",
    ko: "원격 접속 확인 중",
  },
  readingTailscaleStatusFromCaffoldServer: {
    en: "Reading Tailscale status from the Caffold server.",
    ko: "Caffold 서버에서 Tailscale 상태를 읽고 있습니다.",
  },
  copied: { en: "Copied", ko: "복사됨" },
  copyLink: { en: "Copy link", ko: "링크 복사" },
  linkCouldNotBeCopiedSelectAddressAndCopy: {
    en: "The link could not be copied. Select the address and copy it manually.",
    ko: "링크를 복사하지 못했습니다. 주소를 선택해 직접 복사하세요.",
  },
  privateAccessAddressCopied: {
    en: "Private access address copied.",
    ko: "비공개 접속 주소를 복사했습니다.",
  },
  useTailscaleServeReachCaffoldServerPrivatelyFromAnother: {
    en: "Use Tailscale Serve to reach this Caffold server privately from another device.",
    ko: "Tailscale Serve로 다른 기기에서 이 Caffold 서버에 비공개로 접속합니다.",
  },
  remoteAccessOptionalCaffoldContinuesWorkLocallyOnHost: {
    en: "Remote access is optional. Caffold continues to work locally on this host without Tailscale.",
    ko: "원격 접속은 선택 사항입니다. Tailscale 없이도 이 호스트에서 Caffold를 쓸 수 있습니다.",
  },
  refresh: { en: "Refresh", ko: "새로고침" },
  enable: { en: "Enable", ko: "켜기" },
  disable: { en: "Disable", ko: "끄기" },
  retry: { en: "Retry", ko: "다시 시도" },
  serveSettingsAreReadOnlyFromDeviceChangeThem: {
    en: "Serve settings are read-only at this address. To change them, open Caffold on the host using its localhost address.",
    ko: "이 주소에서는 Serve 설정을 변경할 수 없습니다. 호스트에서 localhost 주소로 Caffold를 여세요.",
  },
  privateAccessAddress: {
    en: "Private access address",
    ko: "비공개 접속 주소",
  },
  tailnetURLPrivateDevicesAndUsersPermittedOnSame: {
    en: "This Tailnet URL is private to devices and users permitted on the same tailnet.",
    ko: "이 테일넷 URL은 같은 테일넷에서 허용된 기기와 사용자만 이용할 수 있습니다.",
  },
  openPrivateAccessAddressInNewTab: {
    en: "Open private access address in a new tab",
    ko: "새 탭에서 비공개 접속 주소 열기",
  },
  openLink: { en: "Open link", ko: "링크 열기" },
  onOtherDevice: { en: "On the other device", ko: "다른 기기에서" },
  installTailscaleThenSignInAccountPermittedOnSame: {
    en: "Install Tailscale, then sign in to an account permitted on the same tailnet before scanning or opening this address.",
    ko: "이 주소를 열거나 스캔하기 전에 Tailscale을 설치하고 같은 테일넷에서 허용된 계정으로 로그인하세요.",
  },
  qRCodeForPrivateAccessAddress: {
    en: "QR code for the private access address",
    ko: "비공개 접속 주소 QR 코드",
  },
  scanExactPrivateAccessAddressShownHere: {
    en: "Scan the exact private access address shown here.",
    ko: "여기에 표시된 비공개 접속 주소를 스캔하세요.",
  },
  remoteAccessSettings: { en: "Remote access settings", ko: "원격 접속 설정" },
} satisfies Messages;

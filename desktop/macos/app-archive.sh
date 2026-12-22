#!/bin/bash
# Shared by install-local and the standalone update worker (embedded at build
# time). Run in a separate shell so every verification failure stops retirement.
set -euo pipefail

retire_app() {
  local action="$1" app="${2%.zip}"
  local archive="$app.zip" name="${app##*/}"
  local parent="${app%/*}"
  local backups="${CAFFOLD_SERVER_BACKUP_DIR:-${HOME:-}/Library/Application Support/Caffold/install-backups}"
  case "${app}" in
    */caffold-updates/attempts/*/backup/*.app|*/caffold-updates/attempts/*/failed/*.app)
      local attempt="${app%/*/*}"
      [[ "${attempt##*/}" =~ ^[0-9]{8}T[0-9]{6}(\.[0-9]{3})?Z(-[0-9]+)?$ ]] || fail "Invalid update attempt"
      [[ "${attempt%/*}" == */caffold-updates/attempts ]] || fail "Unsafe bundle or archive path"
      [[ ! -L "${attempt}" && ! -L "${attempt%/*}" && ! -L "${attempt%/*/*}" ]] || fail "Unsafe bundle or archive path"
      ;;
    *)
      [[ "${parent}" == "${backups}" || "${parent}" == "${backups%/*}/install-failures" ]] || fail "Unexpected backup directory"
      [[ "${name}" =~ ^Caffold\ Server-[0-9]{8}-[0-9]{6}-([0-9]{3}-)?([0-9a-f]{8}(-dirty)?|unknown)\.app$ ]] || fail "Unsafe bundle or archive path"
      ;;
  esac
  [[ "${app}" != *'/../'* && "${app}" != *'/./'* ]] || fail "Unexpected path component"
  [[ ! -L "${app}" && ! -L "${parent}" && ! -L "${archive}" ]] || fail "Unsafe bundle or archive path"

  if [[ "${action}" == --discard && -e "${archive}" ]]; then
    # A pending app and an existing ZIP may conflict. Leave both for review.
    [[ "$2" == "${archive}" && -f "${archive}" && ! -e "${app}" ]] || fail "Check the app and ZIP together"
    require_idle "${archive}"
    rm -- "${archive}"
    return
  fi

  [[ "$2" == "${app}" && -d "${app}" ]] || fail "Expected an app directory"
  # Caffold ships ordinary files and directories. Refuse links and devices.
  local unusual
  unusual="$(find "${app}" ! -type d ! -type f -print)"
  [[ -z "${unusual}" ]] || fail "Unexpected link or special file in bundle"
  [[ "$(plutil -extract CFBundleIdentifier raw -o - "${app}/Contents/Info.plist")" == io.panarch.caffold.server ]] || fail "Unexpected bundle identifier"

  if [[ "${action}" == --discard ]]; then
    require_idle "${app}"
    rm -rf -- "${app}"
    return
  fi

  work="$(mktemp -d "${parent}/.archive.XXXXXX")"
  trap 'rm -rf -- "${work}"' EXIT
  local staged="${work}/bundle.zip" restored="${work}/restore/${name}"
  if [[ -e "${archive}" ]]; then
    # An interruption after publication leaves both copies. Never overwrite a
    # conflicting ZIP or accept it on the strength of its name.
    [[ -f "${archive}" ]] || fail "Unsafe bundle or archive path"
    unzip -Z1 "${archive}" | awk '
      /^\// || /(^|\/)\.\.(\/|$)/ { exit 1 }
    ' || fail "Invalid archive member path"
    unzip -Z -l "${archive}" | awk '/^l/ { exit 1 }' || fail "Unexpected archive link"
    staged="${archive}"
  else
    ditto -c -k --sequesterRsrc --keepParent "${app}" "${staged}"
  fi

  mkdir "${work}/restore"
  ditto -x -k "${staged}" "${work}/restore"
  unusual="$(find "${restored}" ! -type d ! -type f -print)"
  [[ -z "${unusual}" ]] || fail "Unexpected link or special file in bundle"
  diff -qr "${app}" "${restored}"
  for executable in MacOS/CaffoldServer Resources/caffold Resources/caffold-runner; do
    [[ -x "${restored}/Contents/${executable}" ]] || fail "Missing executable ${executable}"
  done
  codesign --verify --deep --strict "${restored}"

  require_idle "${app}"
  if [[ "${staged}" != "${archive}" ]]; then
    ln "${staged}" "${archive}"
    [[ "${staged}" -ef "${archive}" ]] || fail "Could not publish the archive"
  fi
  # A same-directory rename makes interruption during removal recoverable.
  mv -- "${app}" "${work}/retired"
  echo "archived: ${archive}"
}

require_idle() {
  local app="$1" references status=0
  # ps catches arguments naming a future adapter executable. lsof also sees
  # mapped binaries after a rename, when argv still names the installed app.
  if ! ps -axww -o pid=,command= | BUNDLE_PATH="${app}/" awk '
    index($0, ENVIRON["BUNDLE_PATH"]) { found = 1 }
    END { exit found }
  '; then
    fail "Cannot exclude a process reference to ${app}."
  fi

  if [[ -d "${app}" ]]; then
    references="$(lsof -nP -Fp +D "${app}" 2>&1)" || status=$?
  else
    references="$(lsof -nP -Fp "${app}" 2>&1)" || status=$?
  fi
  # lsof returns 1 with no output for an empty selection.
  if [[ "${status}" != 1 || -n "${references}" ]]; then
    echo "Cannot confirm ${app} is idle (lsof ${status}): ${references}" >&2
    return 1
  fi
}

fail() {
  echo "$1" >&2
  exit 1
}

if [[ $# != 2 || ( "$1" != --retire && "$1" != --discard ) ]]; then
  echo "Usage: bash app-archive.sh {--retire|--discard} <retired Caffold copy>" >&2
  exit 2
fi
retire_app "$1" "$2"

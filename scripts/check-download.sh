#!/bin/bash
# Proves on a clean Mac that a downloaded copy installs and opens: with the mark of a download, and with Gatekeeper on. Needs no tools and no checkout.
# Take this file, native-check.mjs and the .dmg to a virtual machine or a new user account, and run it in Terminal there:
#
#   ./check-download.sh Fishball-Desktop-<version>-mac-arm64.dmg
#
# It opens the .dmg in the Finder, and waits until you have dragged the app to Applications there, as everybody does.
# It needs a network, as the app downloads Fishball at its first start. It stops where there is a Fishball already. That Apple's answer is
# attached shows on a Mac without a network: the app opens there too, and its window says that there is no connection.
set -euo pipefail

dmg=${1:?usage: check-download.sh <dmg>}
here=$(cd "$(dirname "$0")" && pwd)
volume='/Volumes/Fishball Desktop'
app='/Applications/Fishball Desktop.app'
data="$HOME/Library/Application Support/fishball-desktop"
ok() { printf 'ok    %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; exit 1; }

[ "$(uname -s) $(uname -m)" = 'Darwin arm64' ] || fail 'this is no Mac with Apple silicon'
[ -f "$dmg" ] || fail "there is no $dmg"
[ ! -e "$volume" ] || fail "$volume is there already. Eject it first"
[ ! -e "$app" ] || fail "$app is there already. This check is for a clean Mac"
[ ! -e "$data" ] || fail 'there is data of a Fishball already. This check is for a clean Mac'
spctl --status 2>&1 | grep -q 'assessments enabled' || fail 'Gatekeeper is off, so nothing would be proved. Turn it on: sudo spctl --global-enable'
ok 'a clean Mac with Gatekeeper on'

signed() { # a file or an app: by the owner, and not changed since
  codesign --verify --deep --strict "$1" || fail "the signature of $1 is broken"
  signature=$(codesign -dvvv "$1" 2>&1)
  grep -q '^Authority=Developer ID Application: ' <<< "$signature" || fail "$1 has no Developer ID signature"
}
accepted() { # the same, and how it is opened
  answer=$(spctl --assess "${@:2}" --verbose=2 "$1" 2>&1) || fail "Gatekeeper refuses $1: $answer"
  grep -q 'source=Notarized Developer ID' <<< "$answer" || fail "Gatekeeper lets $1 in for another reason: $answer"
}

# As Safari leaves it. What a browser has downloaded here has the mark already.
xattr -p com.apple.quarantine "$dmg" > /dev/null 2>&1 || xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;$(uuidgen)" "$dmg"
signed "$dmg"
accepted "$dmg" --type open --context context:primary-signature
ok 'the .dmg has the mark of a download, is signed, and Gatekeeper accepts it as checked by Apple'

open "$dmg"
for _ in $(seq 120); do [ -d "$volume/Fishball Desktop.app" ] && break; sleep 1; done
[ -d "$volume/Fishball Desktop.app" ] || fail 'the .dmg did not open within 2 minutes'
echo '      Look at the window: the picture, both icons on it, no bar at the side. Then drag Fishball Desktop onto Applications. This goes on by itself.'
for _ in $(seq 1800); do codesign --verify --deep --strict "$app" 2> /dev/null && break; sleep 2; done
codesign --verify --deep --strict "$app" || fail 'there is no whole copy in Applications after an hour'
sleep 3
xattr -p com.apple.quarantine "$app" > /dev/null || fail 'the Finder did not pass on the mark of a download, so nothing would be proved'
ok 'dragged to Applications, with the mark of a download'
for _ in $(seq 10); do diskutil eject "$volume" > /dev/null 2>&1 && break; sleep 2; done
[ ! -e "$volume" ] || fail 'the .dmg cannot be ejected'
ok 'ejected'

signed "$app"
grep -Eq '^CodeDirectory .*flags=.*runtime' <<< "$signature" || fail 'the app has no hardened runtime'
ok 'the app is signed with a Developer ID and the hardened runtime'
[ -f "$app/Contents/CodeResources" ] || fail "Apple's answer is not attached to the app"
ok "Apple's answer is attached to it"
accepted "$app" --type execute
ok 'Gatekeeper accepts it as checked by Apple'

open "$app"
echo '      macOS asks once whether to open an app from the internet. Press Open. Any other question is a failure: take a picture of it.'
port=
for _ in $(seq 1200); do
  [ -s "$data/port" ] && port=$(cat "$data/port") && curl -s -o /dev/null "http://127.0.0.1:$port/" && break
  port=; sleep 1
done
[ -n "$port" ] || fail "Fishball did not answer within 20 minutes. Its log is in $data/logs"
ok 'opened, and the Fishball that it has downloaded answers'

if [ -f "$here/native-check.mjs" ]; then
  kernel=$(dirname "$(ls "$data"/runtimes/*/runtime.json | head -1)")
  ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/Fishball Desktop" "$here/native-check.mjs" "$app" "$kernel" || fail 'something native does not work'
else
  fail 'native-check.mjs is not next to this file'
fi
echo 'All passed. Look at the window yourself, then quit the app.'

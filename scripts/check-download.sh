#!/bin/bash
# Proves on a clean Mac that a downloaded copy opens: with the mark of a download, and with Gatekeeper on. Needs no tools and no checkout.
# Take this file, native-check.mjs and the zip to a virtual machine or a new user account, and run it in Terminal there:
#
#   ./check-download.sh Fishball-Desktop-<version>-mac-arm64.zip
#
# It needs a network, as the app downloads Fishball at its first start. It stops where there is a Fishball already. That Apple's answer is
# attached shows on a Mac without a network: the app opens there too, and its window says that there is no connection.
set -euo pipefail

zip=${1:?usage: check-download.sh <zip>}
here=$(cd "$(dirname "$0")" && pwd)
app='/Applications/Fishball Desktop.app'
data="$HOME/Library/Application Support/fishball-desktop"
ok() { printf 'ok    %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; exit 1; }

[ "$(uname -s) $(uname -m)" = 'Darwin arm64' ] || fail 'this is no Mac with Apple silicon'
[ -f "$zip" ] || fail "there is no $zip"
[ ! -e "$app" ] || fail "$app is there already. This check is for a clean Mac"
[ ! -e "$data" ] || fail 'there is data of a Fishball already. This check is for a clean Mac'
spctl --status 2>&1 | grep -q 'assessments enabled' || fail 'Gatekeeper is off, so nothing would be proved. Turn it on: sudo spctl --global-enable'
ok 'a clean Mac with Gatekeeper on'

temp=$(mktemp -d /tmp/fishball-download-XXXXXX)
ditto -x -k "$zip" "$temp"
copy="$temp/Fishball Desktop.app"
[ -d "$copy" ] || fail 'the app is not in the zip'
# As Safari and the Finder leave it.
xattr -r -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;$(uuidgen)" "$copy"
xattr -p com.apple.quarantine "$copy" > /dev/null || fail 'the mark of a download could not be set'
ok 'unpacked, with the mark of a download'

codesign --verify --deep --strict "$copy" || fail 'the signature is broken'
signature=$(codesign -dvvv "$copy" 2>&1)
grep -q '^Authority=Developer ID Application: ' <<< "$signature" || fail 'it has no Developer ID signature'
grep -Eq '^CodeDirectory .*flags=.*runtime' <<< "$signature" || fail 'it has no hardened runtime'
ok 'signed with a Developer ID and the hardened runtime'
[ -f "$copy/Contents/CodeResources" ] || fail "Apple's answer is not attached"
ok "Apple's answer is attached"
answer=$(spctl --assess --type execute --verbose=2 "$copy" 2>&1) || fail "Gatekeeper refuses it: $answer"
grep -q 'source=Notarized Developer ID' <<< "$answer" || fail "Gatekeeper lets it in for another reason: $answer"
ok 'Gatekeeper accepts it as checked by Apple'

mv "$copy" "$app"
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
rmdir "$temp"
echo 'All passed. Look at the window yourself, then quit the app.'

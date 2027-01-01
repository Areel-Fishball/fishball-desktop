# Signing the Mac app

A copy that others download must be signed with the owner's Developer ID and checked by Apple ("notarized"). Otherwise macOS refuses it. The scripts here do
that on the owner's Mac. They publish nothing.

## What the owner does once

The certificate's key and Apple's password stay in the keychain of this Mac. **Never put them into the repository, a shared folder, a log or a chat**, and never
send the `.p12` or `.p8` of one.

1. **Look for the tools:** `xcrun --find notarytool && xcrun --find stapler` prints two paths. If not, install Xcode from the App Store.
2. **Ask for a certificate:** in Keychain Access, menu Keychain Access > Certificate Assistant > Request a Certificate From a Certificate Authority. Enter your
   email address, leave the CA address empty, choose **Saved to disk**. This also makes the key.
3. **Get it:** on developer.apple.com/account, Certificates, **+**, **Developer ID Application** (not Installer, not one for the App Store), upload that file,
   download the certificate and open it with a double click. `security find-identity -v -p codesigning` then lists one "Developer ID Application".
   If it lists none, Apple's intermediate certificate "Developer ID - G2" is missing: get it from apple.com/certificateauthority and open it too.
4. **Let Apple's service know you:** on account.apple.com, Sign-In and Security, App-Specific Passwords, make one named `fishball-notary`. Then, in Terminal, with your own
   address and the 10-character Team ID from the membership page:

   ```bash
   xcrun notarytool store-credentials fishball-notary --apple-id <address> --team-id <team>
   ```

   It asks for that password without showing it, checks it with Apple and keeps it in the keychain. Do not add it to the command.

Everyone can read the name on the certificate in the signature of the app. For an individual account that is the owner's legal name.

## Each release

```bash
npm ci && npm run package:kernel && npm run package:mac
npm run sign:mac                 # the first time macOS asks for the key: enter the Mac's password and choose Always Allow
npm run smoke:app && npm run test:upgrade      # with windows, best in the virtual machine
npm run notarize:mac             # sends about 140 MB to Apple, waits, and attaches the answer to the app. Then it makes dist/mac-update
npm run package:dmg              # puts that app into the .dmg for the download page, and signs it. No window opens
npm run notarize:mac -- --dmg    # the same check by Apple for the .dmg
```

**For the release there are three files:** the .dmg for people, and both files in `dist/mac-update` for the apps that are out: the same app as a .zip, and the list that leads to it. An app replaces itself only with one
of the same team, so a change of the certificate's team ends that, and everyone needs the .dmg once more.

Apple checks both, the app first: so the copy that a person drags out has the answer itself, and opens without a network even at the first time.

While `fishball-core` and `dsh-agent-connector` of this version are not on npm, plain `npm ci` fails. Then use `node scripts/with-packages.mjs <folder with their .tgz files> npm ci`.

The first time, Apple took about 23 minutes. If the wait is cut off, do not send the app again: `npm run notarize:mac -- --id <submission>`, with the id that it printed, goes on (`-- --dmg --id <submission>` for the .dmg). Until then leave
`dist` as it is.

These commands run with the Node in `node_modules`. The Mac's own Node only starts `npm ci`: a warning there that it is too old changes nothing in the app.

`fishball-core` and the kernel must be on npm before the app is given to anyone, see `docs/KERNEL.md`.

Then take `scripts/check-download.sh`, `scripts/native-check.mjs` and the .dmg to a clean Mac, and run `./check-download.sh <dmg>` in Terminal there. It gives the .dmg the mark of
a download, wants Gatekeeper to accept it as "Notarized Developer ID", opens it in the Finder and waits until you have dragged the app to Applications. Then it wants the same of that copy,
opens it, waits until the Fishball that it downloads answers, and uses everything native in it. Before the first public release, also open the app on another
clean one **without a network**: macOS must let it in, and its window say that there is no connection. That proves that Apple's answer is attached. A copy of the machine is quickest.

**The window of the .dmg.** `scripts/lib/disk-image.mjs` writes its layout, without the Finder, so no script needs a screen for it. The picture is in `apps/desktop/assets/disk-image`. The Finder
writes the names of the icons in black there, in dark mode as well, so everything below them must be light. Look at the window in light and dark mode on the clean Mac.
The .dmg is made with `hdiutil`, which macOS 27 calls deprecated: once it goes, `diskutil image` takes its place.

A build that is changed after signing, even by one file, is blocked. So never edit the app; start again at `package:mac`.

## A trial without a certificate

`npm run sign:mac -- --trial` signs with the same runtime and rights but for nobody, so that all of this can be tried before there is a certificate:

```bash
npm run package:kernel && npm run package:mac && npm run sign:mac -- --trial && npm run smoke:app && npm run test:upgrade
```

It cannot show whether macOS really lets Chromium's helpers load the app's framework, as nothing has a common team in a trial and they get one more right. In its place
`smoke:app` looks at what they load, which must be only what is in `Contents/Frameworks`, and a release is held to one team there. Nor can it show what Gatekeeper and Apple say.

## What the first real signature must show

In this order, as each one rests on the one before it. None of it can be seen without the certificate.

**Shown so far**, by the first signature for release, of 1.5.0 on 2026-12-29: 1, 2 and 3. For 1 the app was started directly on the Mac that signed it, and its window worked; `smoke:app` has not run on a copy
signed for release. macOS also accepts a copy there with the mark of a download, as "Notarized Developer ID". **Still open:** 4 to 8.

1. **Chromium's helpers start.** They get `allow-jit` and nothing else, so macOS lets them load the app's framework only when both have the owner's team. The trial could not show this. If
   it fails, the window stays empty or the app ends at once. `sign:mac` stops when a part of `Contents/Frameworks` has another team; then `smoke:app`.
2. **The app loads the kernel**, whose libraries are signed by nobody or by others, with the hardened runtime on: `sign:mac` ends with `native-check.mjs`, which uses each of
   them, the terminal, the text search, an Office file and the tools.
3. **Apple accepts the app:** `notarize:mac`. In it are Electron, npm's and pnpm's few programs, and nothing of the kernel.
4. **A downloaded copy opens on a clean Mac with Gatekeeper on**, downloads its kernel and runs it, with no question but "downloaded from the Internet": `check-download.sh`.
5. **Without a network the same copy opens** and says so.
6. **An update of the kernel** in that copy, and a plugin and an MCP server from npm.
7. **The app replaces itself** with a newer one, see "The app itself" in `docs/KERNEL.md`. It needs two signed versions: install the older one in Applications, put the files of the newer one where it looks, and press
   Download Update and then Restart to Apply Update. Afterwards `codesign --verify --deep --strict` accepts the app, and the About window has the new version.
8. **What a session's command asks macOS for:** the microphone, the camera, control of another app. Expected: refused, and nothing ends.

## What the hardened runtime changes

Read from the code and from the signatures in the packages on 2026-12-25, and again on 2026-12-30 with DSH 0.4.0-rc.2: the app has 15 programs and libraries, 14 of Electron and one of pnpm. The kernel has 16 for
Apple silicon. All are signed, two of them for release by DeepSeek (computer use, which stays off) and the others by nobody.

| What | Without a change | What we do |
|---|---|---|
| **The kernel**, which is downloaded | Its native libraries are signed by nobody, and macOS lets a hardened app load only its own. DSH fails at the first one that it needs | The app's main program gets `disable-library-validation`. DSH, plugins and MCP servers all run in that program |
| **Native libraries in the app** | Apple refuses the whole app for one that nobody signed. Below `Resources` only pnpm's own are left | Each is signed |
| **V8, WebAssembly** | No code can be made while running, so the app ends at the start | `allow-jit` for the main program and Chromium's helpers |
| **`node`, `npm`, `npx`, `pnpm`** | Nothing. They are scripts that start the main program | |
| **Programs of a downloaded kernel** (`rg`, `spawn-helper`, `dsoffice`) | Nothing. macOS asks Gatekeeper only about files with the mark of a download, and the app's own downloads have none | |

That last row is what macOS 27 does. Apple says in its forums that such checks look at files with that mark, but promises it for no later macOS.

So the kernel can be updated apart from the shell, and needs neither the owner's certificate nor Apple's check. **The price:** macOS no longer stops foreign code from
being loaded into the app. And Apple's check covers the shell alone, not Fishball or DSH. What a kernel may
contain rests on npm's hashes, and on who can publish `fishball-desktop-kernel` and `fishball-core`, see `docs/KERNEL.md`.

Not given, because nothing of ours needs them: the camera, the microphone (the app refuses both to the page), and control of other apps by Apple events. A command
in a session that wants one of those is probably refused by macOS; that was not tried.

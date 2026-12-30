# Fishball Desktop

Fishball as an app of its own, for Windows, Linux and Mac. [中文](README.zh-CN.md)

Fishball is an assistant that keeps many AI sessions in order, so that you do not have to. The app is built on
[DeepSeek Harness (DSH)](https://www.npmjs.com/package/@deepseek-ai/dsh) and [Fishball](https://github.com/Arrosam/dsh-fishball), works with any model provider, and also shows the sessions of
the coding agents on your computer (Claude Code, Codex, DSH and Antigravity), read-only.

## Download

From this repository's [Releases](../../releases) page.

| System | File | State |
|---|---|---|
| Windows 10 and 11, 64-bit | `Fishball-Desktop-<version>-test-setup.exe` | Test version, not signed |
| Ubuntu 24.04 and similar, 64-bit | `Fishball-Desktop-<version>-amd64.deb` | |
| Mac with Apple silicon | `Fishball-Desktop-<version>-mac-arm64.dmg` | Signed, checked by Apple |

**What has been tested:** people have used this app only on macOS. The versions for Windows and Linux have passed automated tests only.

The first start downloads Fishball itself from npm, about 200 MB, and takes some minutes. It needs about 1.4 GB of free space. After that the app opens without a network.

### Windows warns about the test version

It is not signed yet, so Windows does not know who made it. Download it only from this repository. Then:

1. Edge may say that the file "isn't commonly downloaded". In the list of downloads choose **…** beside it, **Keep**, **Show more**, **Keep anyway**.
2. Open the file. If a blue window says "Windows protected your PC", choose **More info**, then **Run anyway**.

If **Smart App Control** is on (Windows Security > App & browser control), Windows 11 blocks this version, and there is no way to allow a single app.
Please do not turn that protection off for it: the app cannot be used on such a computer yet.

### Mac

Open the file and drag Fishball Desktop onto Applications. Then open it from there.

### Linux

```bash
sudo apt install ./Fishball-Desktop-<version>-amd64.deb
```

### Remove it

Windows: Settings > Apps > Installed apps. Linux: `sudo apt remove fishball-desktop`. Mac: move the app to the Bin. Your conversations and settings stay; they are in

- Windows: `%LOCALAPPDATA%\fishball-desktop`
- Linux: `~/.local/share/fishball-desktop`
- Mac: `~/Library/Application Support/fishball-desktop`

Delete that folder to remove them too.

## Build it

```bash
npm ci
npm run build
npm test
npm run package:kernel     # what the app downloads
npm run package:linux      # needs dpkg-deb
npm run package:windows    # needs makensis (NSIS 3), also on Linux
npm run package:mac        # on a Mac
```

How it is made: `AGENTS.md` and `docs/KERNEL.md`. More on using the Mac app: `docs/USE.md`.

## Code signing policy

Who signs the Windows version, what is signed, and what the app sends to others: [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).

## License

[MIT](LICENSE). What the app brings along (Electron, Chromium, npm, pnpm) and downloads has its own licenses, which come with it.

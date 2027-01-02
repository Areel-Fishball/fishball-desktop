# Fishball Desktop

Fishball as an app of its own, for Windows, Linux and Mac. [中文](README.zh-CN.md)

Fishball is an assistant that keeps many AI sessions in order, so that you do not have to. The app is built on
[DeepSeek Harness (DSH)](https://www.npmjs.com/package/@deepseek-ai/dsh) and [Fishball](https://github.com/Areel-Fishball/dsh-fishball), and works with any model provider.

## Download

From this repository's [Releases](../../releases) page.

| System | File | State |
|---|---|---|
| Windows 10 and 11, 64-bit | `Fishball-Desktop-<version>-setup.exe` | Not signed |
| Ubuntu 24.04 and similar, 64-bit | `Fishball-Desktop-<version>-amd64.deb` | |
| Mac with Apple silicon | `Fishball-Desktop-<version>-mac-arm64.dmg` | Signed, checked by Apple |

The first start downloads Fishball itself from npm, about 200 MB, and takes some minutes. It needs about 1.4 GB of free space. After that the app opens without a network.

From version 1.6.0 on the app finds newer versions of Fishball and of itself. If you have an older one, download the app once more by hand.

### Windows warns about the installer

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

## Test versions

For trying what comes next, before it is released. Switch on **Developer Options** in Settings > General, or in the menu under Fishball, and restart when the app says that the version is ready. Switch it off to go back.

- **Conversations and tasks from a test version may be lost when you go back to the release, and you may not be able to get them back.** The app warns you before you switch it on and before you go back, and you can only agree after 5 seconds.
- Your data goes along. The app first keeps a copy. If you go back to a release that is older than the test version, you get your data as it was before. What the test version had is kept, and only a test version can use it.
- New builds come by themselves, as updates do. The name of the window and a tag beside the logo say that a test version runs.
- If a test version does not start, the message has a button that brings back the release.
- When the app itself has changed, it offers its own test version. The [files](../../releases/tag/staging-build) for Linux and Windows are not signed.

These versions are built from the branch `staging` and can be broken.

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

## The Fishball family

Everything is at [github.com/Areel-Fishball](https://github.com/Areel-Fishball).

| Repository | What it is | Who needs it |
| --- | --- | --- |
| [fishball-desktop](https://github.com/Areel-Fishball/fishball-desktop) | Fishball as an app for Windows, Linux and Mac | You want Fishball and have no DSH |
| [dsh-fishball](https://github.com/Areel-Fishball/dsh-fishball) | Fishball as a plugin for DeepSeek Harness (DSH) | You already work in DSH |
| [dsh-agent-connector](https://github.com/Areel-Fishball/dsh-agent-connector) | A DSH plugin that lets other agents and your phone manage its sessions over MCP | You want to drive a DSH from outside, with or without Fishball |

## License

[MIT](LICENSE). What the app brings along (Electron, Chromium, npm, pnpm) and downloads has its own licenses, which come with it.

# Using and fixing the Mac app

A Mac app with Fishball and a read-only viewer for the coding-agent sessions on this computer: Claude Code, Codex, DSH and
Antigravity. It is built on DeepSeek Harness (DSH) and `fishball-core`, and works with any model provider.

Development: `../AGENTS.md`. What is downloaded, and how: `KERNEL.md`. Upgrades: `UPGRADE.md`.

## Open it on another Mac

No copy so far is signed by a known developer or checked by Apple, so macOS blocks it at first. `SIGNING.md` is the way to one that is. Do this only with a copy from
someone you trust. It needs a Mac with Apple silicon.

1. Move `Fishball Desktop.app` to the Applications folder.
2. Open it. macOS refuses; close that message.
3. System Settings > Privacy & Security: scroll to the message about Fishball Desktop, choose **Open Anyway** and confirm.

Or, instead of steps 2 and 3, run this in Terminal and open the app:

```bash
xattr -dr com.apple.quarantine "/Applications/Fishball Desktop.app"
```

The first start needs a network: the app downloads the newest Fishball with its DSH from npm, about 200 MB, and checks it. It takes about 0.7 GB on the disk, and 1.4 GB should be
free. If it is cut short, the next start goes on where it was. After that the app opens without a network.

Not tested: none of this was tried on another Mac, and the wording in System Settings can differ between macOS versions.

## Updates

Some seconds after each start, and once a day while it runs, the app asks npm for a newer Fishball. It uses your Mac's proxy setting,
except for SOCKS proxies. If there is one, it is downloaded and checked in the
background (only what has changed). A small notice then offers **Restart to Apply Update**. You
can ignore it: the update is used from the next start on. **Check for Updates…** in the app menu shows the versions and tries
again. You need no Node, npm or other tools.

- If the new version cannot be opened, the app opens it without your plugins and says so. Turn off or uninstall the one that causes trouble on the Plugins page, then restart.
- If that does not help either, a message offers the log and **Download Again**, which also takes a newer version once there is one. Your data stays as it is.
- **Download Fishball Again…** in the app menu replaces a Fishball that is damaged. Your data is not touched.
- "New Fishball version requires a newer Fishball Desktop app" means that this app cannot run it. Get a newer app.
- The app itself is only updated with a new app. Our four plugins come with Fishball.

How it works, and what it cannot protect: `KERNEL.md`.

## Plugins

Our plugins (`fishball-generic`, `fishball-local-agents`, `fishball-notifications`, `fishball-local-dsh`) can each be switched off on the
Plugins page, and on again there. Both survive a restart and an upgrade.

Uninstalling one cannot be undone on that page. To get it back, quit the app and run this in Terminal:

```bash
plutil -remove fishballDesktop "$HOME/Library/Application Support/fishball-desktop/dsh/profiles/fishball/package.json"
```

The next start brings back every plugin that comes with Fishball, including those that were only switched off. Settings are kept.

## Built-in tools

Plugins, their install scripts, MCP servers and Fishball's own commands need `node`, `npm`, `npx` and `pnpm`. The app brings
them, so you need not install any. It runs them on its own Node.

- If you have your own `node`, `npm` or `npx` where the app can find it, that one is used. An app opened from the Finder only looks
  in macOS's folders, which excludes Homebrew's.
- Plugins are always installed with the app's pnpm. If an older version of this app installed some with another pnpm, they are
  installed again once, at the next start with a network.
- What `npm install --global` adds goes to `~/Library/Application Support/fishball-desktop/npm`.
- pnpm refuses versions that were published less than a day ago.
- Not included: git, compilers and Python. A plugin from a Git address needs git. Without Apple's command line tools (`xcode-select --install`), what needs them fails with a
  message that says so. A plugin with compiled parts works if it brings them ready made for Node-API or Electron.
- A proxy set in Terminal does not reach an app opened from the Finder. Put it into `~/.npmrc` for npm.

Licences: `npm` (Artistic-2.0) and `pnpm` (MIT) are in the app under `Contents/Resources/app/lib`, with their licence files and
those of the packages they contain.

## Known limitations

- **No computer use.** Fishball cannot read or control other Mac apps. The app switches DSH's computer use off at every start,
  in every profile, in `kernel/overlay.patch.yml`. Earlier builds had it on and left a helper in
  `~/Library/Application Support/DeepSeek Harness/Computer Use/`. Your own DSH may use that folder, so do not delete it.
- **Notifications.** macOS asks once, at the first Fishball card. If you decline or quit before answering, they stay off until
  you allow them in System Settings. The app cannot tell that they are off.
- **Not signed by a known developer**, so macOS blocks a copy on another Mac at first: see "Open it on another Mac".
- **Plugins that must be compiled**, and MCP servers in Python, need tools that the app does not bring: see "Built-in tools".
- **Local Agents** shows sessions and cannot write to them. DSH sessions are read in every compressed format up to v4, not in
  the uncompressed form that DSH can be configured to write.

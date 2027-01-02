# Shell and kernel

The app has three parts with versions of their own:

| | Shell | Kernel | Fishball |
|---|---|---|---|
| What | Electron, the window, the download and the checks, `node`, `npm`, `npx`, `pnpm` | Our three plugins, the connector for the [local DSH](LOCAL-DSH.md), the host script, and the exact DSH with all that it needs | `fishball-core`, the same one that people install into their own DSH, with its amenities inside |
| Reaches the user as | `Fishball Desktop.app`, about 0.3 GB, in a .dmg of about 140 MB | the npm package `fishball-desktop-kernel`, about 3 MB, and the packages in its list: on an M-series Mac about 200 MB to download and 0.7 GB on disk | the npm package `fishball-core`, about 4 MB |
| Version | `version` in `apps/desktop/package.json` | `kernel` in `versions.json` | its own |
| New one needed when | Electron, the shell or the interface below changes | DSH or a plugin of ours changes, or Fishball gets a new major version | Fishball changes. It needs no new kernel |

**The app brings neither.** Its first start downloads the newest kernel that it can use, and the newest `fishball-core` for it. So both must be on npm before an app is given to
anyone: until then that app opens nothing.

Below, a kernel on the user's computer always means the two together.

## The package

`npm run package:kernel` makes `dist/kernel/fishball-desktop-kernel-<version>.tgz`, installs it with the app's own code and the
`fishball-core` of this checkout, and checks both. It publishes nothing.

- `kernel/`: the host script, the profile, the patches and `titlebar.css`, from `kernel/` in this repository.
- `node_modules/`: our plugins and `dsh-agent-connector` (`bundleDependencies`). `scripts/lib/connector.mjs` says why the connector is complete in here.
- `kernel-lock.json`: every other package but `fishball-core` with its version, address on registry.npmjs.org and SHA-512 hash, as in the repository's own lockfile, so it is what the
  tests have used. Nothing is chosen on the user's computer.
- `package.json`: `engines.fishball-desktop` is the number of the interface, `engines.node` the Node that DSH needs, `engines.fishball-core` which
  Fishball it goes with (that of this checkout and later ones of the same major version), and `fishballDesktop.sizes` how much
  each system downloads, for the progress bar and the look at the disk.

It stops when the versions do not fit together: `dsh-agent-connector` has the version of `fishball-core`, and the kernel that version or a later patch of it. So first
publish `fishball-core` and `dsh-agent-connector`, then run `npm run sync:upstream`, and only then make the kernel.

A push to `main` with a new `kernel` in `versions.json` publishes it, see [RELEASING.md](RELEASING.md). Run `test:upgrade` before. To take a bad one back, `npm deprecate` it and publish a higher
version: apps never offer a deprecated kernel, but do not leave one that already runs.

## Which two go together

Both sides say it in their `package.json`, and `goTogether` in `versions.mjs` decides. All of it must be true:

- the kernel's `engines.fishball-core` covers the version of the core;
- the core's `engines.dsh` covers the kernel's exact DSH, by the rule that DSH itself uses for a plugin;
- the core's `engines.node`, if it has one, covers the app's Node;
- the core's `engines.fishball-desktop-kernel`, if it has one, covers the kernel. A core that needs something new of the kernel says so there, and the app waits for that kernel and
  then takes both at once.

The app takes the newest kernel that fits it, and for that the newest core that goes with it. Neither may be older than the one that runs, or than the one that last wrote the user's data.

**On the disk they are one.** They are downloaded into one new folder, checked there as one, and get their place as `runtimes/<core>_<kernel>` in one step; then `current.json` names that folder. So a
download that ends in the middle, a bad core or a bad kernel leaves what runs as it was, and no two that were not checked together ever run. What has not changed comes from `downloads`: a new
core is one download of about 4 MB.

**Hashes.** The core is not in `kernel-lock.json`. Its hash is the SHA-512 that npm gives with the version, as for the kernel package itself. All that the core needs beside DSH must be inside its package
(`bundleDependencies`: its shared code, the amenities and an MCP client); a core that needs anything else is refused, so nothing without a hash is ever fetched.

**What this asks of a new `fishball-core`:** it reaches the users of the app as soon as it is on npm, without anything of this repository in between. So before it is published, run the tests here with it and with
the kernel that is on npm, see [UPGRADE.md](UPGRADE.md).

A kernel from before 1.5.0 has its core inside and is in `runtimes/<version>`. It still starts, and the next update replaces it.

## Interface 1

What the shell gives and expects. **A kernel may use only what is here, and a shell must keep all of it.** What breaks this list gets the next number: in
`INTERFACE` in `apps/desktop/src/versions.mjs`, and in `preload.cjs`. An app only takes kernels with its own number, and tells the user when the newest one has a higher
number. Additions keep the number: a kernel first looks whether they are there, and the shell ignores what it does not know.

**The process.** `<app's binary> <kernel>/kernel/host.mjs --no-open --host 127.0.0.1 --port <n>`, where port 0 means any, with `DSH_HOME` as working folder. In the environment:

- `ELECTRON_RUN_AS_NODE=1`, `DSH_HOME`, `FISHBALL_INTERFACE`
- `FISHBALL_NODE`: the binary that runs as Node; `FISHBALL_PNPM`: the script that starts the app's pnpm; and the app's tools on `PATH`

The host prints one line on its standard output with `http://127.0.0.1:<port>/?token=<…>` once it answers, within 180 s. That address sets a login cookie and leads to
the page. The host keeps an IPC channel to the app and ends when it closes, or at SIGTERM. Windows has no such signal, so there the app sends the message `fishball-stop`.

**The check.** With `FISHBALL_CHECK=1` the kernel first looks whether its profile composes, and if not sends `{ problems: string[] }` and ends. Once it runs, it
answers the message `fishball-check` with `{ problems, route, page }`: `route` is an address of its own that needs the login, and `page` is what the page must load. The app looks
at both itself, and that no computer-use program runs. The kernel starts in a temporary home there.

**A start after an update.** The app sends `fishball-works` to a host that is up, and the host answers `{ works: string[] }` within 60 s: why Fishball cannot be used although its page loads,
or nothing. With `FISHBALL_WITHOUT_PLUGINS=1` the host leaves out the user's plugins for that one start, see `kernel/without-plugins.mjs`. The kernel notes in the profile's
`package.json`, in `fishballDesktop.seen`, which bundles it brings: every other one is the user's.

**The page.** It has an attribute on `<html>` whose name begins with `data-fishball` once Fishball is there, and `theme-color` is its background. The app adds `kernel/titlebar.css` to it. It finds
`window.fishballDesktop` with `interface`, `notifyCard({ id, projectId, title, body })` and `onNotificationClick(listener)`.

**Test versions.** `window.fishballDesktop.testVersion`, in an app from 1.6.0 on, has `state(action?)` and `onChange(listener)`. The state says whether the user wants test versions (`isOn`), whether one runs
(`isTest`), which Fishball and DSH run (`version`) and what the last search for newer ones has led to (`text`), the same for the app itself (`app`, with `version` and `text`), and what the user can do now, if
anything (`step`, with `action` and `label`). The actions are `on`, `off` and that of the step. `fishball-generic` shows it in Settings > General. See "Test versions" and "The app itself" below.

**The guide.** After a download the app's own page still lies over Fishball's, which is loaded with `#cover=1`. A kernel with a first-run guide sets `data-fishball-guide="cover"` on `<html>` and waits. The app
always sends the window event `fishball:uncover` when it takes its page away, with `detail: { x, y, size }`, the middle and the width of its mark in CSS pixels, or `null` when it does
not know them. The guide draws its fish there, or in the middle of the window. If nobody has read `#cover=1` by then, the app takes it out of the address. The kernel does not rely on
the event: once the page has drawn frames for five seconds, it is not covered any more.

**The data.** The profile is called `fishball`. The profile's `package.json` lists `fishball-core` in `dsh.profile.bundles` unless the user has switched it off.

## The first start

`setup.mjs` shows `setup.html` in a view over the window's page (`cover.mjs`), and `update-worker.mjs` does the work in a process of its own, in the mode `first`.

1. It asks npm for the versions of both and takes the newest two that go together, with a kernel that has the app's interface number, never one above npm's `latest`, a prerelease or a deprecated one.
2. It downloads the two packages, and looks at the disk: what is to come, and 0.5 GB more. If that is not there, the page says how much is needed and how much is free.
3. It installs the packages in the list with npm's own library, bundled into the app. Each must be from registry.npmjs.org with a SHA-512 hash in the list. No install script
   runs, and git, file and other addresses are refused. Afterwards what is on the disk is compared with the list.
4. It checks the kernel, as above. Only then does the kernel get its place in `runtimes/<core>_<kernel>`.

| What happens | What the user sees |
|---|---|
| Quit in the middle | The next start goes on. Packages that are finished are kept in `downloads`; the one that was on its way begins again |
| No network | The page says so and goes on by itself once there is one |
| npm cannot be reached | "Try Again" |
| The newest two do not pass their check | The same kernel with the core before it is tried, then the kernel before it, but never one older than what last wrote the user's data. If that fails too, the page offers the log and "Try Again" |
| The newest kernel needs a newer app | An older one that fits is taken. If there is none, the page says so and opens the download page |

**No mirror.** Where npm cannot be reached, as from some networks in China, the app cannot be used yet. A mirror would be safe if it passed on npm's signatures, which cover name, version and
hash of a package: the app could check them with npm's public key. Whether registry.npmmirror.com does that is not known, so there is no button for it.

**Download Fishball Again…** in the app menu, and **Download Again** in the message that Fishball could not run, starts the app anew and downloads the kernel again, for one that is damaged. The one that
is there stays until the new copy has passed its checks, and the page offers to keep it.

## Updates

5 s after a start, and once a day while the app runs, `updates.mjs` looks for a newer kernel or a newer core in the mode `update`. The user
sees one update, named by the version of the core, and by that of the kernel where it is another. The search goes through the proxy that macOS is set to use, unless the environment names
another one. SOCKS proxies are not supported. Only npm's newest fitting two are taken, only what has changed since the last one is downloaded, and it is used from the next start on.

**Starting.** `boot.mjs` starts the kernel in `runtimes/current.json`; the head of `runtimes.mjs` lists the files. It is open when the host answers and the page shows Fishball, and after an update also when
the host says that it works. If the host ends before that, or is not up within 180 s, or its page not within 120 s more, the start has failed.

- **After an update** the app then starts the same kernel once more without the user's plugins. If that opens it, a notice says so. The user turns off the plugin at fault on the Plugins page and starts
  again. Until a start with all plugins has worked, every start does both.
- **If that fails too**, Fishball stays closed. The message offers to quit, to show the log and to download Fishball again, and nothing happens by itself.
- **Long after an update** a start that fails is not repeated. "Download Again" counts as an update.

**No way back to an older kernel.** Test versions have one, see below. Otherwise, once a new kernel was started, no older one gets the data: DSH 0.3 cannot read the list of conversations that 0.4 has written, and Fishball then opens without them. The app
keeps no copy of the data either. A download that fails or does not pass its checks changes nothing: the kernel that is there goes on.

So a kernel that cannot be opened by anyone needs a **higher** version on npm, of the kernel or of `fishball-core`, whichever is at fault. "Download Again" then takes that one. Deprecating it alone does not help who already has it: the app takes no kernel older than the data.

Only the kernel that runs stays on the disk. If `current.json` is lost, the newest checked kernel on the disk starts, also without a network. A new app forgets which kernels did not pass their checks
(`build` in its `package.json`).

Only the shell looks for updates. Nothing in a kernel looks for a newer version of itself: `fishball-core` and the connector have no such search, and DSH's Plugins page asks npm only about
plugins that the user has added. Keep it so.

## The app itself

A kernel never brings a new shell. So at the same times as above `app-update.mjs` also looks whether there is a newer app. It reads one small file on the page of the latest release,
`app-<system>-<processor>.json`, and with test versions on also that of the prerelease `staging-build`. It has the version, and the name, size and SHA-512 of the installer. `scripts/list-app.mjs` makes it, see
[RELEASING.md](RELEASING.md). These are ordinary downloads and no calls of GitHub's API, whose limit is soon reached where many share an address.

- **What counts:** a higher number. Of a test build also that the app in it is another one (`build`), as most pushes change only what the kernel brings. A release without the file of this system is no news there.
- **What the user does:** **Download Update** in the notice, the menu or the settings, and when it is there, **Restart to Apply Update**. They are two steps because the app ends with the second, and a
  download takes minutes. Nothing is downloaded before the first, which reads the list once more, as a test release may have been replaced since the notice. A notice that is put off comes again after a week, and the menu always tells.
  While the page has a dialog open (`role="dialog"` with `aria-modal="true"`, such as the settings), the notice is hidden, and it is there again once that is closed.
- **One notice for both.** With a newer Fishball that is ready and a newer app there is one notice that names both, and the restart after the app's update uses both. A kernel that needs a newer app leads to that
  update, and to the download page where there is none.
- **Trouble** with the network or GitHub is silent, and named when the user has asked.

| System | How it is installed | What is checked |
|---|---|---|
| macOS | Electron's own updater (Squirrel.Mac) takes a .zip with the same signed app, replaces the app and starts it. It reads the same file, for its `url`. A .dmg would need a copy by hand | The updater takes only an app whose signature meets the requirement of the one that runs: the same name and the same team. That covers every byte, so the SHA-512 is not looked at again |
| Windows | The setup is opened, as if the user had downloaded it. It asks the app to quit, replaces it and offers to start it | SHA-512, after the download and again before it is opened |
| Linux | `pkexec apt-get install` with the .deb. The system asks for the password | The same |

Where the app is not in the place that its installer uses (`/opt`, `%LOCALAPPDATA%\Programs`), or there is no `pkexec`, the button is **Open Download Page**. So it is after a download or an installation that failed, and
for a Mac app without the owner's signature. Electron's updater for Windows would need another kind of installer, and there is none for Linux; `electron-updater` would be one more
package with its own ones, its own files beside each release and its own way to pack, for what are a few lines here.

Who can write to this repository's releases can give everyone with Linux or Windows another app, as with a kernel. On a Mac it needs the owner's certificate as well.

## Test versions

With **Developer Options** on, in Settings > General and in the app's menu, the app takes `fishball-core` and the kernel from the prerelease `staging-build` of their repositories on GitHub in place of npm. DSH and the
connector for the local DSH come with the kernel, as always. It is off for everyone who has not switched it on, and then GitHub is only asked for a newer app. The menu has the switch too because a kernel from before 1.6.0 does not show it, and
a broken one cannot.

Like an update, the other version is downloaded and checked while the user goes on working, and used from the next start on. `test-builds.mjs` reads `staging.json` of both repositories, and each file must have the SHA-512 hash
that stands there. Everything in the kernel's list still comes from npm. There is only ever one test version, and another one than the one that runs is the update, as a change can also be taken back. A test version is
`<number>-staging.<time>.<commits>`; where the two sides say what goes together, it counts as the release of its number.

**The data.** A test version goes on with the user's data. Going back is the difficult part, and the numbers in the files do not help: Fishball 1.6 writes new things into a Task Board that still calls itself version 2, and
DSH's stores take a record with a higher number for one that is not there. So the versions decide (`test-version.mjs`):

| The user goes | What happens to the data |
|---|---|
| to a test version | The app first copies the whole DSH home to `data-copies/before-<time>`. On a Mac this takes no space until something changes. The same before a test version with a higher number than the last one |
| back to a release that came out meanwhile, with at least the test version's number | It goes on. The copy is removed once the release runs |
| back to the release from before, or to one with a lower number | The copy takes its place again, and what the test version had moves to `data-copies/test-<time>`. The app says so, with the day and the time, before the user restarts |
| to a test version once more | The warning below also asks which data to use, if there is some from a test version. The other one is kept |

Only the user removes a `test-` copy. Nothing outside the DSH home is copied, such as the project folders that sessions work in. A change of homes that is cut short is finished by the next start.

**The warning** (`test-warning.mjs`) comes before both ways, wherever they begin: the switch in the settings and in the menu, the download page, and the message that a test version does not start. It says that what was done with the
test version may be lost for good after the way back, and its button works only after 5 seconds. Until the user agrees nothing changes. It says "may": the data is kept as the table says, but a release cannot always read it.

**A test version that does not start** is treated as any update: once more without the user's plugins, then Fishball stays closed. The message has one more button, which, after the warning, switches the option off and downloads the
release. So has the download page.

**One that needs a newer app** leads to the app's own test version, see "The app itself".

**What a newer DSH or Fishball changes in the data** (read from DSH 0.3.0-rc.5 and fishball-core 1.3.1; for 1.4.0 only the Task Board was read again):

- Conversations: when one is opened, DSH writes it again in its newest format beside the old file, and an older DSH then refuses it.
- The Task Board: a board in the format before v4 is copied into a new file, and its old file stays. Fishball 1.4.0 marks the board of 1.3.1 as version 2 in the same file, with a copy (`.bak`) beside it. Fishball 1.3.1 does not know version 2.
- Other stores: an older version ignores or refuses a record with a newer version number.
- `credentials`, the profile's `package.json` and `cordis.patch.yml` can be rewritten in place.

**What stays unsafe:**

- A kernel that damages the data, or cannot read what the one before it wrote, is not undone. The checks run in an empty home and do not find it.
- `fishball-works` looks at DSH's conversations and at `fishball-core`. Trouble elsewhere, such as in the Task Board's own data, is not found.
- A plugin that the user added stays in the profile, but a new DSH skips it if its `engines.dsh` does not fit.
- The checks do not open a page or ask a model. A kernel that only breaks in use is not found.
- Who can publish `fishball-desktop-kernel` or `fishball-core` on npm can run code on every computer with this app, and so can who can push to `main` here or in Fishball's repository. Apple's check covers neither. So
  the npm and GitHub accounts need two-factor sign-in.

**DSH's own updates.** DSH has no updater of itself. Its Plugins page can update plugins from npm, but refuses the linked ones, which are ours and `fishball-core`, and DSH takes packages of the
kernel before those of the profile. So there is no conflict.

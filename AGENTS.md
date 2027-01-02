# Fishball Desktop

An npm overlay on DSH, not a fork: pinned `@deepseek-ai/dsh` and `fishball-core`, three plugins of ours, and a thin
Electron shell. Pins: `versions.json`. Upgrades: `docs/UPGRADE.md`.
The app has no Fishball or DSH in it: it downloads two npm packages, `fishball-core` and the kernel with DSH. `docs/KERNEL.md` has the interface between them; read it before you
change `kernel` or `apps/desktop/src`.

## Commands

```bash
npm ci
npm run build      # type-check, then bundle the plugins into packages/*/lib
npm test
node scripts/ui-style.mjs  # the look of our own pages comes from shared variables and classes; `npm test` runs it, too
npm run smoke      # needs a build; boots DSH in temporary homes
npm run test:browser  # needs a build and Google Chrome, or CHROME_PATH; about 2 minutes
npm run package:kernel  # makes, installs and checks the kernel package; needs npm's registry the first time. It publishes nothing
npm run package:mac   # builds "dist/Fishball Desktop-darwin-arm64/Fishball Desktop.app"
npm run sign:mac      # needs package:mac and the owner's certificate, or `-- --trial` without one; docs/SIGNING.md
npm run package:dmg   # needs a signed app with Apple's answer, or `-- --trial` with any; the file for the download page. No window opens
npm run smoke:app     # needs package:mac and package:kernel; starts the app several times, then runs test/app
npm run test:upgrade  # the same; the first download and updates inside the app, one file after the other
node test/upgrade/next-fishball.mjs <package of an earlier kernel>  # an update from a real earlier kernel, and clicks on notifications; read its head first
npm run test:local-dsh   # needs a build; the local DSH with a real DSH and a stand-in model, docs/LOCAL-DSH.md
node test/platform/kernel-trial.mjs <unpacked Electron> <results>  # Linux and Windows: the shell downloads the kernel; needs package:kernel
node test/platform/test-version-trial.mjs <results>  # Linux: the developer option in the packaged app; needs package:linux, package:kernel and a display
node test/platform/app-update-trial.mjs <results>  # Linux, as root on a computer that is thrown away: the app installs a newer app; needs the same
npm run sync:upstream -- --check  # are the pins current? Without --check it raises them
npm run dev        # builds and runs the profile in .dev/dsh
npm run profile -- --dsh-home <dir>
npm run icon       # redraw the app icon from the official logo, see apps/desktop/assets/README.md
npm run fixtures   # regenerate the synthetic transcripts
```

npm scripts use the pinned Node 24.24.0 from `node_modules/.bin`. Your system Node may be too old for DSH, so
do not call the scripts with it.

One check runs by hand:

- `node_modules/.bin/node packages/fishball-notifications/test/real-cards.mjs answered`: notifications in the packaged app. macOS
  asks about notifications once, and quitting before the answer leaves them denied. So run it only on a Mac where that question
  has been answered; without `answered` it refuses. The other tests file no card, so they never cause the question.

## Windows and Linux

- `npm run package:linux` makes the .deb (needs `dpkg-deb`), `npm run package:windows` the installer for Windows (needs `makensis`, also on Linux). Both need no kernel.
- What differs between systems is in `apps/desktop/src/platform.mjs`, the process list in `processes.mjs`, the tools' folders in `tools.mjs`, and the installers in
  `apps/desktop/installer`.
- The installer for Windows is not signed yet. A build of the branch `staging` says in its title that it is a test version, and so does its app. A signed installer is made in two steps, see
  `scripts/package-windows.mjs` and `.github/workflows/release.yml`. SignPath signs what that workflow has built from this repository: `CODE_SIGNING_POLICY.md`.
- `test/platform/installer-trial.mjs` installs, starts, updates and uninstalls the real thing. It uses the real system, so only on a computer that is thrown away.
- `.github/workflows/publish.yml` publishes the kernel to npm, see `docs/RELEASING.md`. It builds no installer.
- `.github/workflows/staging.yml` puts a test version of the kernel and the installers on GitHub at each push to `staging`.
- `.github/workflows/windows-trial.yml` builds and tries both on GitHub's machines. It starts only by hand and must stay within GitHub's free minutes. GitHub's Windows is a
  Server, so Smart App Control and SmartScreen are not tested there.

## Hard rules

- Never edit or patch files of DSH or fishball-core.
- Never write to `~/.dsh`, `~/.claude`, `~/.codex`, `~/.gemini` or Orca's data, and never run DSH against the real home.
- Never open a SQLite database in an agent folder, not even read-only.
- Never put real transcript content in the repo, logs or reports. Fixtures are synthetic.
- Route errors carry no path.
- No telemetry, licensing, export or sharing.
- Do not weaken or skip a check to make it pass.
- Never print, log or copy a key, token or password. Check only whether it is there.

## Language

- Write to the owner in Chinese only: messages, questions, reports and reviews. Write to task and work sessions in English only.

## Git and releases

- Commit logical units on local branches, unsigned, with the author and committer of the existing commits. Name no AI tool: no author, `Co-Authored-By` or "Generated by" line, also not in pull requests and comments.
- **Every push needs the owner's own yes for that one push, feature branches included.** So does each merge to `staging` or `main`, tag, release and deletion. An earlier yes never carries over.
- This repository is public. Anything pushed is visible to everyone: look for keys, private paths and private content first, and tell the owner what becomes public.
- Never rewrite published history, and never move or delete a tag.
- A push to `main` publishes the kernel to every user when its version is new, see `docs/RELEASING.md`. Every version goes to `staging` first, which makes the public test build. The owner tries that very build by hand; only their OK to it allows the one merge to `main`. They give the version number and the date.
- Release the kernel together with Fishball. Sign and notarise only by `docs/SIGNING.md`, with the owner's yes each time.

## Tests and review

- While working, run only the tests that the change touches. The long suites run once, after the owner has tried the test build and before the merge to `main`.
- Ask before a test opens windows or uses the owner's accounts or quota. Use no paid GitHub minutes, and keep the free ones for Windows.
- Show real output or a picture as proof. Never fake a state, such as page visibility, to make a test pass.
- The writer is never the only reviewer: a second, independent session reviews, on another model where possible.
- In ordinary work, High is mended, a Medium goes to the owner, a Low is dropped. "What is not a problem" comes before any rating. Test a serious claim that was only read in the code before you report it.
- For a version, build and join all features first and mend nothing on the way. Then give the owner one list of findings; they decide on each.

## What a person sees

- Before you change anything a person sees, read `.agents/skills/ui-development/SKILL.md` in the [dsh-fishball repository, branch `staging`](https://github.com/Areel-Fishball/dsh-fishball/tree/staging).
- Every text exists in Chinese and English. New texts of a version are shown to the owner together before the release.
- One page has one style, also beside DSH's own parts.
- Write "Fishball Desktop", without a hyphen, wherever a person sees the name.

## Design principles

- A new feature starts with a short design that the owner confirms, then code.
- Read the code, its callers and DSH's own API first. Never invent behaviour: ask when a requirement is missing.
- Keep it simple. Breaking changes are acceptable: no migration or compatibility code for our own old versions, beyond the interface in `docs/KERNEL.md`. Keep fallbacks where DSH's behaviour is not verified.
- Use what DSH has and change as little of it as possible. Mend only problems that Fishball causes, and take our own logic out once DSH does the same.
- The program drives; models only judge.
- No special case by an agent's or a model's name, and no judging on the user's behalf.
- Releases are tested before they go out: design nothing for broken releases of ours.
- Make small, exact changes, with no unrelated refactors.

## What is not a problem

Do not mend or report:
- unlikely edge cases: rare combinations, a crash in the right millisecond, hand-edited files, DSH's own limits, rare leftovers of an old version;
- what follows from how someone uses it, and an awkward flow: the owner designs the better one;
- a model's wrong judgement in a step that is there for judgement. Where the program should drive and a model does, mend it;
- credentials in a user's own files. Propose no masking or filters for them.

Always worth mending: wrong or too many questions to the user, buttons out of reach, update faults, wrong texts, anything that stops work silently.

## Public texts

For READMEs, the website, release notes, app texts, posts and issues:
- The owner says yes to the full text of each. Posts they publish themselves.
- Never write that Fishball supports a vendor's subscription, or that a vendor allows its agent to run here. Say that the agent's own terms and account rules apply. No vendor's logo or a look-alike without written permission.
- Never "the first" or "only we". Say what was tested and what was not.
- Our project's name says "DSH", never DeepSeek's full product name.
- No e-mail address, path, conversation or other private detail of the owner.
- Recommend no plugins. The install button for DSH-NTR is the one exception.

## Who owns what

| Area | Files |
|---|---|
| Shell and release | `apps/desktop`, `scripts`, `versions.json`, root `package.json` and lockfile |
| Branding and onboarding | `packages/generic` |
| Notifications | `packages/fishball-notifications`, `apps/desktop/src/{notifications.mjs,preload.cjs}` |
| The local DSH | `packages/local-dsh`, `kernel/local-dsh*`, `test/local-dsh` |
| Built-in tools | `apps/desktop/{bin,bin-no-xcode}`, `apps/desktop/src/tools.mjs`, `kernel/{repair,package-manager}.mjs`, `scripts/lib/tools.mjs` |
| The kernel package | `kernel`, `scripts/package-kernel.mjs`, `scripts/lib/kernel*.mjs` |
| Its download and updates in the app | `apps/desktop/src/{boot,check,cover,installer,runtimes,setup,signatures,state,update-worker,updates,versions,worker}.mjs`, `test/upgrade` |
| Updates of the app itself | `apps/desktop/src/app-update.mjs`, `scripts/list-app.mjs` |
| Test versions | `apps/desktop/src/{developer-options,test-builds,test-version,test-warning}.mjs`, `packages/generic/src/client/{DeveloperOptions.tsx,test-version.ts}`, `scripts/{pack-staging,staging-release}.mjs`, `.github/workflows/staging.yml` |
| Tests of everything together | `test`, with the shared home, host and browser setup in `test/browser/host.mjs` |
| The synthetic home that tests start in | `packages/contract` |

Put each area's tests in its own file under the package's `test` folder.

## Look

- What the app draws itself (`apps/desktop/src/*.html` and the notice in `updates.mjs`) takes its colours, letters, distances and buttons from `apps/desktop/src/look.css`. What our plugins draw
  inside DSH takes them from DSH's variables and `packages/generic/src/client/look.ts`. Add a missing step or class there, never in the page.
- `scripts/ui-style.mjs` is the check of the `fishball` repository. Mend it there first, then here; only the list of whole copies differs.

## Notes

- A test or script that starts a process calls `track` from `scripts/lib/cleanup.mjs`, so that nothing stays on the Mac even when
  the run is killed. End processes only by PIDs you started, never by a name.
- `playwright-core` is pinned once, in the root `package.json`. The browser tests use the installed Chrome.
- A new plugin goes into `kernel/profile.json` and the lists in `scripts/build.mjs` and `scripts/lib/upstream.mjs`.
- Shell and kernel meet only through the interface in `docs/KERNEL.md`: `apps/desktop/src` imports nothing from `kernel` or a DSH package, and `kernel` nothing from
  `apps/desktop`. A kernel that is out must run in an app that is out, so what breaks that list needs a new number.
- Tests that start the app set `FISHBALL_REGISTRY` (only a loopback address counts), so that none downloads a kernel by the way. They link the kernel from
  `package:kernel` into their home, so run that again after a change in `kernel`, a plugin or `fishball-core`.
- `npm` and `pnpm` are development dependencies because `scripts/build.mjs` copies them into `apps/desktop/lib`, from where the app
  ships them. `src/tools.mjs` puts them on the host's PATH. Stay on pnpm 11: 12 is a native program with an install script. A
  new major needs a new store, which `kernel/repair.mjs` takes care of. DSH and fishball-core rely on pnpm's messages.
- The host and its helpers need `ELECTRON_RUN_AS_NODE`, so it stays in the host's environment. `bin/lib` takes it out for a session's commands
  (through `BASH_ENV`) and for scripts of npm and pnpm; otherwise no Electron program would open there. MCP servers still get it.
- `apps/desktop/bin-no-xcode` is on PATH only without Apple's command line tools, before `/usr/bin`: macOS has programs of the same
  names there that open an install window.
- With the hardened runtime macOS loads code by its signature, and `scripts/entitlements` has the exceptions. A new DSH can bring new programs:
  `scripts/native-check.mjs` uses all that is native in a kernel with the rights of the app. Add a new kind there.
- `apps/desktop/lib` also has npm's installer library, bundled by `scripts/build.mjs`.
- `fishball-core` stays last in the profile's bundles. Its patch only reaches rows from earlier bundles.
- A patch's `config` replaces the row's whole config, so restate the keys you keep.
- The `overrides` in `package.json` exist because fishball-core's `*` peers do not match prerelease versions. Update them
  with the DSH pin; a test checks this.
- `entry "dsh-instance" not found` on start is expected. Any other missing entry fails the smoke test.
- `kernel/overlay.patch.yml` is given to DSH with `--patch` at every start, in the app and in the scripts. DSH applies it
  after the bundles, the profile and the user's own patch. Put there only what must hold whatever the user switches off.
- It switches off computer use, and withdraws its instructions from old conversations (`computer-use-off.mjs`). Otherwise DSH
  starts a detached helper (`dsh-cua-native`, sockets in `/tmp/dsh-cua-<uid>`) some seconds after start, which copies itself
  to the real `~/Library/Application Support/DeepSeek Harness/Computer Use/`. A DSH that a developer uses themselves has the same paths: never
  delete them, and tell processes apart by path. `test/app/computer-use.test.mjs` checks this.
- The quit checks still look for that helper. All hosts share one, so another host's helper is not a leftover: see
  `withoutClients` in `apps/desktop/src/processes.mjs`.

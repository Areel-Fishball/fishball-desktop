# Releasing

Two things go out from here, each with a version of its own:

| | Kernel | App |
|---|---|---|
| What | the npm package `fishball-desktop-kernel` | the installers on the Releases page |
| Version | `kernel` in `versions.json` | `version` in `apps/desktop/package.json` |
| How | **a push to `main` publishes it** when that version is not on npm yet, `.github/workflows/publish.yml` | by hand, `.github/workflows/release.yml`, and `docs/SIGNING.md` for the Mac |
| Tag | `kernel-v<version>`, set by the workflow | `v<version>`, with the Release |

Nobody is asked before the kernel goes out: merging to `main` is the decision to publish. **Every app downloads a new kernel by itself** within a day, so nothing gets to `main` that
was not tested on `staging`.

When npm has the version, nothing is published, and the run compares the kernel of this commit with the one on npm. If nothing or only text differs (READMEs, licences, notices, what a `package.json`
says about its package), it is green, so a corrected README or a change of the app alone can go to `main` at any time. If code of the kernel differs, it is red and says "raise the version", because the change would
reach nobody.

## A kernel

1. Work on a branch, and merge what is ready into `staging`. Every push there builds the kernel, installs and checks it as the app does and runs `npm test` and `npm run smoke`, and
   publishes nothing. While `fishball-core` or the connector that it needs is not on npm, it only says so: use `scripts/with-packages.mjs` as in `docs/UPGRADE.md`.
2. Do the steps in `docs/UPGRADE.md` with `staging`, and raise `kernel` in `versions.json`. The kernel that the run has made is its artifact `kernel`, and its SHA-256 is in the summary.
3. `fishball-core` and `dsh-agent-connector` are on npm, from their own repositories. If not, the run on `main` stops before it builds.
4. Merge `staging` into `main` once and push. The run builds and tests the kernel again and publishes the very file that it has tested. On Linux the same files make the same package, so its SHA-256 is
   the one from `staging`, as long as nothing else has changed.
5. If the app needs that kernel, or has changed itself, build and try the installers with `release.yml` once the kernel is on npm. It takes everything from there.

The run stops before anything is out when the version is older than npm's `latest`. On `staging`, "raise the version" is only a note. `x.y.z` goes out as `latest`. An app takes no prerelease, but one can be published: `x.y.z-alpha.n` as `alpha`, any other as `next`.

**When a run stops,** choose "Re-run failed jobs". It goes on with the package of that run, does not publish twice, and sets the tag. If a newer kernel is out by now, leave
the old run alone: it publishes nothing more, because that would make the older one `latest`. A version that is out cannot be replaced, so a bad one needs a higher one, see
`docs/KERNEL.md`.

## The app

Apps look for a newer app by themselves, see "The app itself" in `docs/KERNEL.md`. So the Release on GitHub needs more than the files that people download:

1. The version is `version` in `apps/desktop/package.json`, which `sync:upstream` keeps equal to that of Fishball, and the tag is `v` with that version. The apps build the address from it.
2. `release.yml` puts the files for Linux and Windows into its artifact `release`, each with its `app-*.json`. Add **all** of them to the Release.
3. From the owner's Mac come the .dmg and the two files in `dist/mac-update`, the .zip and `app-darwin-arm64.json`, see `docs/SIGNING.md`.
4. Upload the installers first and the `app-*.json` last, or publish the Release only when all are there. An app that looks in between finds no file, or one that it refuses.
5. Mark it as the latest release. The apps look only there, and never at a prerelease.

If a release has no new file for a system, add that system's `app-*.json` from the release before. It names its own version and leads to that release, so that older apps there still find it. Without it they are told
nothing.

Users of the app 1.5.0 or older have to download the new app by hand once, because theirs does not look. **Say so in the notes of 1.6.0**, for example:

> Please download this version once by hand, also if you have Fishball Desktop already. From now on the app finds newer versions of itself.
>
> 已经装了 Fishball Desktop 的用户，这一次请手动下载安装。从这个版本起，应用会自己检查外壳的更新。

## The test release

Every push to `staging` also starts `.github/workflows/staging.yml`. It builds a kernel with the `fishball-core` and the connector from those repositories' own test releases, installs and checks it as
the app does, makes the installers for Linux and Windows, and replaces the files of the public prerelease `staging-build`: these three, the two `app-*.json` by which apps find the newer app, and `staging.json` with their hashes. Nothing goes to npm, and no app
takes it unless its user has switched on Developer Options. So a version is finished on `staging`, tried there by hand, and only then merged to `main`. Every Fishball repository has such a test release,
made by the same `scripts/staging-release.mjs`.

- **Push in this order** when more than one has changed: `dsh-agent-connector`, `dsh-fishball`, this one, each once the run before it is green. When only the first two have
  changed, start "Test release" by hand on `staging`; GitHub offers that once the file is on `main`.
- **Its number** comes from `fishball-core`'s test release, so raise it there first. The app uses it to tell whether a release can read the data of a test version.
- **Its version** is a prerelease such as `1.6.0-staging.<time>.<commit>-<connector's commit>`. It goes with every test `fishball-core` of its number.
- The checkout of that run takes other versions than `package.json` says. To make one by hand, use a clone of its own; the steps are at the head of `scripts/pack-staging.mjs`.

**The Mac app is not in it.** macOS opens an app from the internet only with the owner's signature and Apple's answer, and those are made on the owner's Mac. Without them the user would have to allow each build in
System Settings > Privacy & Security. It is rarely needed: the Developer Options of the released app bring every change of Fishball, DSH and the plugins. Only when the app itself has changed (`apps/desktop`,
Electron) build it there once, signed as for a release (`docs/SIGNING.md`), from the commit on `staging` and with the name of a test build: in a clone of its own do the first four steps at the head of
`scripts/pack-staging.mjs`, then `npm run package:kernel`, then `node scripts/pack-staging.mjs app`, and go on with `package:mac`. Add the files by hand, which later runs leave alone. The list goes last:

```bash
gh release upload staging-build dist/Fishball-Desktop-<version>-mac-arm64.dmg dist/mac-update/Fishball-Desktop-mac-arm64.zip --clobber
gh release upload staging-build dist/mac-update/app-darwin-arm64.json --clobber
```

Apps on a Mac with Developer Options on then offer it. Without the .zip and the list they say nothing of it.

## Setup, once

1. On GitHub, Settings → Environments: make `npm-publish`. Under "Deployment branches and tags" choose "Selected branches and tags" and add the branch `main`, and no other rule: npm does not look at the branch, so
   this keeps a changed `publish.yml` elsewhere from publishing. Leave required reviewers off, or every release waits for a click.
2. On npmjs.com, `fishball-desktop-kernel` → Settings → Trusted publishing: add GitHub Actions with the owner of this repository, repository `fishball-desktop`, workflow `publish.yml` and environment
   `npm-publish`, and allow `npm publish`. npm checks nothing when you save, and drops a new entry that has not published within 2 days: add it just before a new kernel.

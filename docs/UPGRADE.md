# Upgrading

Fishball Desktop has no version of its own. It follows `fishball-core`, and `fishball-core` says which DSH it accepts
(`engines.dsh`). `versions.json` holds the result.

A new `fishball-core` reaches the users by itself, as soon as it is on npm: their app downloads it and keeps its kernel. A new **kernel** is only needed for a new DSH, a change in our own
plugins or a new major version of `fishball-core`. A new app is only needed when Electron, the shell or the interface between the two changes. `docs/KERNEL.md` says what belongs to
which, and how the app takes them.

The rule for both: no `fishball-core` and no kernel is published before the tests here pass with it.

## Before a `fishball-core` is published

Nothing stands between npm and the users, so try it first, on the commit of the kernel that is on npm now. With the packed core and its connector in a folder, as below: `sync:upstream`, `npm ci`,
`npm run package:kernel`, `npm run smoke` and `npm run test:upgrade`. Publish nothing of it. The kernel that this makes is the public one but for its version and the connector, as long as
`sync:upstream` has not changed DSH. If it has, or if the core needs something else that this kernel does not have, a new kernel is needed: the core names it in its
`engines.fishball-desktop-kernel`, and both are published.

## Steps for a new kernel

```bash
npm ci
npm run sync:upstream -- --check   # 0: current, 1: behind, 2: a check failed
npm run sync:upstream              # writes the pins, manifests and lockfile
npm ci
npm run build && npm test && npm run smoke
npm run test:browser               # required, see below
# for a second kernel with the same fishball-core, raise the patch of `kernel` in versions.json by hand: it must be higher than the one on npm
npm run package:kernel             # makes the package, downloads what it lists, and checks it
npm run package:mac && npm run smoke:app
npm run test:upgrade               # the first download and updates inside the app
node_modules/.bin/node packages/fishball-notifications/test/real-cards.mjs answered   # read below first
```

Before a fishball-core and its connector are on npm, all of this works with their packed files in a folder: put `node scripts/with-packages.mjs <folder>` before
`npm run sync:upstream` and `npm ci`. The lockfile is then the one from after the release, as long as the very same files are published. If they are not, `npm ci` says so: run `sync:upstream` again.

Any failure means no release. All of this happens on `staging`. Then the connector, `fishball-core` and the kernel go out in this order, each by a merge to `main` of its repository, see `docs/RELEASING.md`. A new app comes after the kernel that it needs. Three checks cover things of ours that rest on DSH internals, which can change without a
version telling us, so never leave them out:

- `npm run test:browser`: `fishball-generic` wraps a private method of DSH's locale service.
- `real-cards.mjs`: a click on a notification presses `fishball-core`'s buttons, found by their `data-fishball-*`
  attributes. It sends real notifications. Run it only on a Mac where macOS has already asked whether
  Fishball Desktop may send them and got an answer; otherwise it leaves them denied there.
- The titlebar part of `npm run smoke:app`: `kernel/titlebar.css` places DSH's top row by its `data-`
  attributes. The check fails when a control ends up under the drag area or the window buttons. Look at the app in
  fullscreen too; the check does not cover that.

Then compare `packages/generic/README.md` with the new DSH: rows can be renamed, and
new ones can appear that talk to a DeepSeek service.

## What `sync:upstream` does

1. Reads `fishball-core@latest` and its `engines.dsh` from npm.
2. Picks the highest published `@deepseek-ai/dsh` in that range. Prereleases count and dist-tags do not, because
   `latest` can be behind. DSH applies the same rule when it checks a plugin.
3. Checks that DSH's `engines.node` accepts both the pinned Node and the Node inside the pinned Electron. If not, it
   stops. It does not fall back to an older DSH. Raise `node` or `electron` first, in `versions.json` and in
   `package.json` or `apps/desktop/package.json`, then run `npm install`.
4. Updates `versions.json`, the exact pins, the overrides, our plugins' `engines.dsh`, the product version, the
   kernel's version if it no longer fits, and the lockfile.
5. Checks in the new lockfile that npm followed every override.

It works in a temporary copy and writes the repository last, so a failure changes nothing.

It also moves `allowScripts` to the new versions of packages that were already approved. A package that has an install
script for the first time is only listed. Read its script before adding it.

## What an app upgrade does to a user's profile

The profile is in `~/Library/Application Support/fishball-desktop/dsh/profiles/fishball`. On every start the kernel points
it at its own packages, so it can be moved or replaced. The user's settings, extra bundles and
`cordis.patch.yml` are not touched.

`fishballDesktop.seen` in the profile's `package.json` lists the shipped bundles this profile has had. A shipped bundle
is switched on only when it is not in that list. So a bundle the user disabled or removed stays off, and a bundle that
is new in a release is switched on once. A bundle in the list that the new kernel no longer brings leaves the profile at the
next start, with its link and its place in the list.

Earlier builds wrote the folder's name as `Fishball-desktop`. On a normal Mac volume both names reach the same folder. On a
case-sensitive volume the app goes on using the old folder where only that one has data.

## The built-in tools

`npm` and `pnpm` in the root `package.json` are what the app ships. `sync:upstream` does not raise them. To do that, change the
version, run `npm install`, and then `npm run package:mac` and `npm run smoke:app`, whose `tools.test.mjs` uses them as a plugin does.
They belong to the shell, so a new kernel does not change them. The shell tells every kernel where they are.

## npm audit

`npm audit` on 2026-12-30, with DSH 0.4.0-rc.2 and fishball-core 1.5.0, reports 43 entries (9 high, 34 moderate). They
come from eight packages; the others are listed because they depend on one of them. Four are in DSH and are in the table. We
cannot fix those without changing DSH's own dependencies. All four were read from the code of
DSH 0.3.0-rc.5; for 0.4.0-rc.2 only which packages ask for them was looked at, and that is the same. None was attacked.

The other places are inside the `npm` that the app ships: its own `tar` 7.5.22, `promzard`, `glob`, `minimatch` and
`postcss-selector-parser`. The newest npm, 12.2.3, still asks for `tar` 7. They were not read from the code. `npx` unpacks what the
user's plugin or MCP server names, and such a package can run its own code anyway.

| Package | Severity | Reachable in the app? |
|---|---|---|
| `tar` <= 8.0.1 | high | **Not with what we ship.** `dsh-upstream-skills` is loaded, but it only downloads for a plugin that registers with it, and no shipped plugin does. A user could install one. It reads a pinned GitHub commit, never extracts to disk through `tar`, and checks a digest, which leaves the denial-of-service advisories |
| `@modelcontextprotocol/server` 2.0.0 - 2.2.0 | high | **No.** Only `dsh-cua-mcp` uses it, for a separate `cua-mcp` profile that we never start. It uses stdio, and the advisories are about HTTP servers |
| `@modelcontextprotocol/client` 2.0.0 - 2.2.0 | moderate | **Only if the user adds an HTTP MCP server with their own headers.** That server could redirect a request, headers included, to another site. Servers with OAuth sign-in are safe: DSH refuses redirects there. `fishball-core` has its own copy, 2.4.0, which is not affected |
| `fflate` 0.8.0 - 0.8.2 | moderate | **Yes, by opening a crafted Office file.** Conversion runs in a worker with a 120 s limit. The editor reads the file in the host process, so there it could hang the host until the app is quit |

Check this table again after each upgrade.

/** Puts test/platform/installer-trial.mjs, an installer and two kernels with their fishball-core into `dist/trial-<system>`. Needs `package:kernel` and the installer, or on a Mac the app itself. The kernel to update from is the package of an earlier one, see `trialKernels`. */
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { APP_BUNDLE, downloadFile } from './lib/app.mjs'
import { ROOT } from './lib/dsh.mjs'
import { trialKernels, writePackages } from './lib/kernel-registry.mjs'

const [system, earlier] = process.argv.slice(2)
const installer = { linux: downloadFile('amd64.deb'), windows: downloadFile('test-setup.exe'), mac: APP_BUNDLE }[system]
if (!installer || !existsSync(installer)) throw new Error('usage: bundle-installer-trial.mjs linux|windows|mac [package of an earlier kernel], after `npm run package:linux`, `package:windows` or `package:mac`')
const target = join(ROOT, `dist/trial-${system}`)
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
// Its signature covers the links in it, which only ditto keeps.
if (system === 'mac') execFileSync('/usr/bin/ditto', [APP_BUNDLE, join(target, basename(installer))])
else copyFileSync(installer, join(target, basename(installer)))
writePackages(target, trialKernels(earlier && resolve(earlier)))
await build({ entryPoints: [join(ROOT, 'test/platform/installer-trial.mjs')], outfile: join(target, 'installer-trial.mjs'), bundle: true, platform: 'node', target: 'node24', format: 'esm', logLevel: 'warning',
  banner: { js: `import { createRequire as fishballRequire } from 'node:module'; const require = fishballRequire(import.meta.url);` } })
console.log(target)

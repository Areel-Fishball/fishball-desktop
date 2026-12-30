/**
 * Builds `dist/Fishball Desktop-darwin-arm64/Fishball Desktop.app`: the shell with its tools. Fishball and DSH are not in it: the
 * app downloads them as the kernel package at its first start, see docs/KERNEL.md. The app is not signed with a developer identity. macOS on Apple silicon refuses
 * code without any signature, so it gets an ad hoc one. Run through `npm run package:mac`, which builds first.
 */
import { execFileSync } from 'node:child_process'
import { closeSync, cpSync, globSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { APP_BUNDLE, APP_ID, packageElectron, SHELL_PACKAGES, shellVersion } from './lib/app.mjs'
import { ROOT } from './lib/dsh.mjs'

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('package:mac needs a Mac with Apple silicon')

/** Whether a file is a Mach-O program or library for one kind of processor. */
function isProgram(path) {
  const file = openSync(path)
  try {
    const magic = Buffer.alloc(4)
    return readSync(file, magic, 0, 4, 0) === 4 && magic.readUInt32LE() === 0xfeedfacf
  } finally { closeSync(file) }
}

await packageElectron({
  platform: 'darwin',
  arch: 'arm64',
  appBundleId: APP_ID,
  appCategoryType: 'public.app-category.productivity',
  icon: join(ROOT, 'apps/desktop/assets/icon.icns'),
})

const app = join(APP_BUNDLE, 'Contents/Resources/app')
// Not through the packager: it leaves out some names and turns links into copies.
execFileSync('/bin/cp', ['-Rc', ...['lib', 'bin', 'bin-no-xcode'].map((name) => join(ROOT, 'apps/desktop', name)), app])
const modules = join(app, 'node_modules')
for (const name of SHELL_PACKAGES) cpSync(join(ROOT, 'node_modules', name), join(modules, name), { recursive: true })

// --deep covers Electron's frameworks and helper apps. Everything under Resources is only sealed, so the programs of the
// bundled tools keep their own signatures. Apple silicon runs no others, and
// macOS says so only when one is started, so look now.
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', APP_BUNDLE], { stdio: 'pipe' })
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', APP_BUNDLE], { stdio: 'inherit' })
for (const file of globSync('lib/**/*', { cwd: app, withFileTypes: true })) {
  const path = join(file.parentPath, file.name)
  if (file.isFile() && isProgram(path)) execFileSync('/usr/bin/codesign', ['--verify', '--strict', path], { stdio: 'inherit' })
}
console.log(`${APP_BUNDLE}\nversion ${shellVersion()}`)

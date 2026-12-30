/** What goes into the packaged app, and where it is. The same for each system, except for the tools' folders. */
import { packager } from '@electron/packager'
import { createHash } from 'node:crypto'
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP_NAME, PRODUCT_NAME } from '../../apps/desktop/src/paths.mjs'
import { ROOT } from './dsh.mjs'
import { copyTools } from './tools.mjs'

export const APP_BUNDLE = join(ROOT, `dist/${PRODUCT_NAME}-darwin-arm64/${PRODUCT_NAME}.app`)
export const MAC_PROGRAM = join(APP_BUNDLE, 'Contents/MacOS', PRODUCT_NAME)
export const APP_ID = 'app.fishball.desktop'
/** On Linux and Windows the app is a folder, which its installer puts in place. */
export const appFolder = (platform, arch = 'x64') => join(ROOT, `dist/${APP_NAME}-${platform}-${arch}`)
/** For the download page, so without a space: `rest` says which system, and what kind of file. */
export const downloadFile = (rest) => join(ROOT, `dist/Fishball-Desktop-${shellVersion()}-${rest}`)

/** What the shell itself needs at run time. Fishball, DSH and all of theirs come with the kernel. */
export const SHELL_PACKAGES = ['semver']
const TOOLS = { darwin: ['bin', 'bin-no-xcode'], linux: ['bin'], win32: ['bin-windows'] }

const readJson = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'))
export const shellVersion = () => readJson('apps/desktop/package.json').version

/** Names what decides whether a downloaded kernel works: the shell with its tools, and Electron. See `setFailed` in runtimes.mjs. */
export function buildId(platform) {
  const hash = createHash('sha256').update(readJson('versions.json').electron)
  const files = [`apps/desktop/{${['src', ...TOOLS[platform]].join(',')}}/**/*`, 'apps/desktop/lib/**/*']
  for (const file of globSync(files, { cwd: ROOT }).sort()) {
    if (statSync(join(ROOT, file)).isFile()) hash.update(`\0${file}\0`).update(readFileSync(join(ROOT, file)))
  }
  return hash.digest('hex').slice(0, 16)
}

/**
 * Electron with the shell's own code in it, in `dist`. What `addShellFiles` brings is still missing.
 * With `test` the app calls itself a test version, as one must that Windows does not know the publisher of.
 */
export async function packageElectron({ test = false, ...options }) {
  const staging = mkdtempSync(join(tmpdir(), 'fishball-package-'))
  try {
    cpSync(join(ROOT, 'apps/desktop/src'), join(staging, 'src'), { recursive: true })
    cpSync(join(ROOT, 'LICENSE'), join(staging, 'LICENSE'))
    const { name, productName, desktopName, version, type, main } = readJson('apps/desktop/package.json')
    writeFileSync(join(staging, 'package.json'), JSON.stringify({ name, productName, desktopName, version, type, main, build: buildId(options.platform), ...test && { test } }, null, 2) + '\n')
    await packager({
      dir: staging,
      // The Mac's app has the name that people see. Elsewhere this is a folder and a program.
      name: options.platform === 'darwin' ? PRODUCT_NAME : APP_NAME,
      out: join(ROOT, 'dist'),
      overwrite: true,
      electronVersion: readJson('versions.json').electron,
      asar: false, // npm, pnpm and the shell scripts are run from here
      prune: false,
      quiet: true,
      ...options,
    })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** For Linux and Windows, on any system. The Mac copies the same with links and clones of its own. */
export function addShellFiles(app, system) {
  const desktop = join(ROOT, 'apps/desktop')
  for (const name of ['lib', ...TOOLS[system.platform]]) cpSync(join(desktop, name), join(app, name), { recursive: true, verbatimSymlinks: true })
  // Again, as the build has made them for the system that it ran on.
  copyTools(join(ROOT, 'node_modules'), join(app, 'lib'), system)
  for (const name of SHELL_PACKAGES) cpSync(join(ROOT, 'node_modules', name), join(app, 'node_modules', name), { recursive: true })
  cpSync(join(desktop, 'assets/icon.png'), join(app, 'icon.png'))
}

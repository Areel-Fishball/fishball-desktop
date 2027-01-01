/**
 * Builds the installer for Windows. It works on Linux too. The kernel is not in it, see docs/KERNEL.md. Needs `makensis` (NSIS 3). Run through
 * `npm run package:windows`, which builds first.
 *
 * Without arguments: `dist/Fishball-Desktop-<version>-setup.exe`, not signed. A build of the branch `staging` calls itself a test version, by its version.
 * A signed one, with the same name, takes two steps, as what is in the installer is signed before it:
 *   `-- --parts`          the program and the uninstaller, to be signed, in `dist/windows-parts`
 *   `-- --signed <dir>`   `dist/Fishball-Desktop-<version>-setup.exe` with the signed ones from that folder. It is to be signed as well.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, globSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { addShellFiles, APP_ID, appFolder, downloadFile, packageElectron, shellVersion } from './lib/app.mjs'
import { ROOT } from './lib/dsh.mjs'
import { APP_NAME, PRODUCT_NAME } from '../apps/desktop/src/paths.mjs'
import { isTestVersion } from '../apps/desktop/src/versions.mjs'

const system = { platform: 'win32', arch: 'x64' }
const version = shellVersion()
const icon = join(ROOT, 'apps/desktop/assets/icon.ico')
const { parts, signed } = parseArgs({ options: { parts: { type: 'boolean', default: false }, signed: { type: 'string' } } }).values
const partsFolder = join(ROOT, 'dist/windows-parts')
const program = `${APP_NAME}.exe`
const uninstaller = 'Uninstall.exe'
const file = parts ? join(ROOT, 'dist/unsigned-setup.exe') : downloadFile('setup.exe')

// Windows wants numbers only for a program's version.
await packageElectron({ ...system, icon, appVersion: version.split('-')[0], appCopyright: 'Copyright 2026 Arrosin', win32metadata: { CompanyName: 'Arrosin', FileDescription: PRODUCT_NAME, ProductName: PRODUCT_NAME, InternalName: APP_NAME, OriginalFilename: program } })
const built = appFolder(system.platform)
const shell = join(built, 'resources/app/package.json')
writeFileSync(shell, JSON.stringify({ ...JSON.parse(readFileSync(shell, 'utf8')), version }, null, 2) + '\n')
addShellFiles(join(built, 'resources/app'), system)

const files = globSync('**/*', { cwd: built }).map((path) => ({ path, info: lstatSync(join(built, path)) }))
const links = files.filter(({ info }) => info.isSymbolicLink()).map(({ path }) => path)
if (links.length > 0) throw new Error(`Windows users cannot make links: ${links.slice(0, 5).join(', ')}`)
const bytes = files.reduce((sum, { info }) => sum + (info.isFile() ? info.size : 0), 0)
if (signed) {
  for (const name of [program, uninstaller]) if (!existsSync(join(signed, name))) throw new Error(`${name} is not in ${signed}`)
  cpSync(join(signed, program), join(built, program))
}
if (parts) {
  rmSync(partsFolder, { recursive: true, force: true })
  mkdirSync(partsFolder, { recursive: true })
}
const define = { NAME: PRODUCT_NAME, PROGRAM: APP_NAME, VERSION: version, NUMBERS: `${version.split('-')[0]}.0`, APP_ID, APP: built, ICON: icon, SIZE: Math.ceil(bytes / 1024), OUT: file, ...isTestVersion(version) && { TEST: 1 }, ...parts && { KEEP_UNINSTALLER: join(partsFolder, uninstaller) }, ...signed && { UNINSTALLER: resolve(signed, uninstaller) } }
execFileSync('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', ...Object.entries(define).map(([name, value]) => `-D${name}=${value}`), join(ROOT, 'apps/desktop/installer/windows/installer.nsi')], { stdio: 'inherit' })
if (parts) {
  cpSync(join(built, program), join(partsFolder, program))
  rmSync(file)
  console.log(partsFolder)
} else console.log(`${file}\n${Math.round(statSync(file).size / 1e6)} MB, ${Math.round(bytes / 1e6)} MB on disk`)

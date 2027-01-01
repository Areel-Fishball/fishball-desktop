/**
 * Builds the .deb for Debian, Ubuntu and what comes from them: `dist/Fishball-Desktop-<version>-amd64.deb`. The shell goes to /opt; the
 * kernel is downloaded at the first start, see docs/KERNEL.md. Needs `dpkg-deb`. Run through `npm run package:linux`, which builds first.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, globSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addShellFiles, appFolder, downloadFile, packageElectron, shellVersion } from './lib/app.mjs'
import { ROOT } from './lib/dsh.mjs'
import { APP_NAME as NAME } from '../apps/desktop/src/paths.mjs'

const system = { platform: 'linux', arch: 'x64' }
const version = shellVersion()
const file = downloadFile('amd64.deb')
/** What Electron itself links to or starts. Where a newer system has another name for a package, that one also answers to the old name. */
const DEPENDS = ['libc6 (>= 2.32)', 'libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'libgbm1', 'libasound2t64 | libasound2']

await packageElectron(system)
const built = appFolder(system.platform)
addShellFiles(join(built, 'resources/app'), system)

const root = join(ROOT, 'dist/deb')
rmSync(root, { recursive: true, force: true })
const installer = join(ROOT, 'apps/desktop/installer/linux')
const place = (from, to) => { mkdirSync(join(root, to, '..'), { recursive: true }); cpSync(from, join(root, to), { recursive: true, verbatimSymlinks: true }) }
place(built, `opt/${NAME}`)
mkdirSync(join(root, 'usr/bin'), { recursive: true })
symlinkSync(`/opt/${NAME}/${NAME}`, join(root, 'usr/bin', NAME))
place(join(installer, `${NAME}.desktop`), `usr/share/applications/${NAME}.desktop`)
place(join(ROOT, 'apps/desktop/assets/icon.png'), `usr/share/icons/hicolor/512x512/apps/${NAME}.png`)
place(join(installer, 'apparmor'), `opt/${NAME}/resources/apparmor`)
place(join(installer, 'copyright'), `usr/share/doc/${NAME}/copyright`)
for (const script of ['postinst', 'postrm']) place(join(installer, script), `DEBIAN/${script}`)

// The same rights whatever the umask here was: all may read, and run what is a program.
for (const path of globSync('**/*', { cwd: root })) {
  const full = join(root, path)
  const info = lstatSync(full)
  if (!info.isSymbolicLink()) chmodSync(full, info.isDirectory() || info.mode & 0o100 ? 0o755 : 0o644)
}
// Chromium's own way to a sandbox where ordinary users may not make namespaces.
chmodSync(join(root, `opt/${NAME}/chrome-sandbox`), 0o4755)

const bytes = globSync('{opt,usr}/**/*', { cwd: root }).reduce((sum, path) => { const info = lstatSync(join(root, path)); return sum + (info.isFile() ? info.size : 0) }, 0)
const { author } = JSON.parse(readFileSync(join(ROOT, 'node_modules/fishball-core/package.json'), 'utf8'))
// With ~ a test version is older than its release for Debian too, so that the release can take its place.
writeFileSync(join(root, 'DEBIAN/control'), `Package: ${NAME}
Version: ${version.replace('-', '~')}
Architecture: amd64
Maintainer: ${typeof author === 'string' ? author : author?.name ?? 'Arrosin'} <https://github.com/Areel-Fishball/dsh-fishball>
Installed-Size: ${Math.ceil(bytes / 1024)}
Depends: ${DEPENDS.join(', ')}
Recommends: bubblewrap
Section: devel
Priority: optional
Homepage: https://github.com/Areel-Fishball/dsh-fishball
Description: Fishball as an app of its own
 Fishball keeps many agent sessions in order. At its first start the app
 downloads the newest Fishball with its DSH into the user's home folder.
`)
rmSync(file, { force: true })
execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', root, file], { stdio: 'inherit' })
rmSync(root, { recursive: true, force: true })
console.log(`${file}\n${Math.round(statSync(file).size / 1e6)} MB, ${Math.round(bytes / 1e6)} MB on disk`)

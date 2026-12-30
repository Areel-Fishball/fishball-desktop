/**
 * Puts the finished app into a .dmg whose window shows where to drag it, and signs that. Needs `npm run sign:mac` and `npm run notarize:mac` first: the app
 * goes in as it is, with Apple's answer attached. No window opens, and nothing is sent anywhere. Then: `npm run notarize:mac -- --dmg`.
 *
 *   npm run package:dmg
 *   npm run package:dmg -- --trial   from any packaged app and without a signature, to look at the window. Not for others
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { PRODUCT_NAME } from '../apps/desktop/src/paths.mjs'
import { APP_BUNDLE, APP_ID, downloadFile } from './lib/app.mjs'
import { contentsOf, windowLayout } from './lib/disk-image.mjs'
import { ROOT } from './lib/dsh.mjs'
import { findIdentity, readSignature } from './lib/signing.mjs'

const { values: { trial } } = parseArgs({ options: { trial: { type: 'boolean', default: false } } })
if (process.platform !== 'darwin') throw new Error('package:dmg needs a Mac')
if (!existsSync(APP_BUNDLE)) throw new Error('There is no packaged app. Run `npm run package:mac` first.')

const CODESIGN = '/usr/bin/codesign'
const PICTURE = '.background.tiff'
const VOLUME = `/Volumes/${PRODUCT_NAME}`
const app = basename(APP_BUNDLE)
const run = (tool, ...args) => execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const signatureOf = (path) => readSignature(spawnSync(CODESIGN, ['-dvvv', path], { encoding: 'utf8' }).stderr)

if (!trial) {
  run(CODESIGN, '--verify', '--deep', '--strict', APP_BUNDLE)
  if (spawnSync('/usr/bin/xcrun', ['stapler', 'validate', APP_BUNDLE]).status !== 0) throw new Error("Apple's answer is not attached to the app. Run `npm run notarize:mac` first.")
}
// It would get another name then, and the window looks for its picture by name.
if (existsSync(VOLUME)) throw new Error(`${VOLUME} is there already. Eject it first.`)

let mounted
/** Out of the Finder's sight. */
function mount(image, ...options) {
  const answer = run('/usr/bin/hdiutil', 'attach', image, '-nobrowse', '-noautoopen', '-plist', ...options)
  mounted = /<key>mount-point<\/key>\s*<string>([^<]*)<\/string>/.exec(answer)?.[1]
  if (mounted !== VOLUME) throw new Error(`the image is at ${mounted} and not at ${VOLUME}`)
}
async function eject() {
  // Something of macOS often still looks at a new volume.
  for (let tried = 1; tried < 8; tried++) {
    if (spawnSync('/usr/bin/hdiutil', ['detach', mounted]).status === 0) return mounted = undefined
    await sleep(tried * 1000)
  }
  run('/usr/bin/hdiutil', 'detach', mounted, '-force')
  mounted = undefined
}
const born = (path) => statSync(path, { bigint: true }).birthtimeNs
/** What the layout says about the volume and the picture has to be true for the finished image too. */
const facts = () => {
  const picture = join(VOLUME, PICTURE)
  return [{ name: PRODUCT_NAME, path: VOLUME, created: born(VOLUME) }, { name: PICTURE, folder: statSync(VOLUME).ino, id: statSync(picture).ino, created: born(picture) }]
}

const file = downloadFile('mac-arm64.dmg')
const temp = mkdtempSync(join(tmpdir(), 'fishball-dmg-'))
const draft = join(temp, 'draft.dmg')
try {
  const folder = join(temp, 'volume')
  mkdirSync(folder)
  run('/usr/bin/ditto', APP_BUNDLE, join(folder, app))
  symlinkSync('/Applications', join(folder, 'Applications'))
  const pictures = ['background.png', 'background@2x.png'].map((name) => join(ROOT, 'apps/desktop/assets/disk-image', name))
  // One file with the picture for either kind of screen.
  run('/usr/bin/tiffutil', '-cathidpicheck', ...pictures, '-out', join(folder, PICTURE))

  const megabytes = Math.ceil(Number(run('/usr/bin/du', '-sk', folder).split('\t')[0]) / 1024) + 100
  run('/usr/bin/hdiutil', 'create', '-srcfolder', folder, '-volname', PRODUCT_NAME, '-fs', 'APFS', '-format', 'UDRW', '-size', `${megabytes}m`, draft)
  mount(draft, '-readwrite')
  writeFileSync(join(VOLUME, '.DS_Store'), windowLayout(...facts(), app))
  run('/bin/sync')
  await eject()

  for (const old of [file, `${file}.sha256`]) rmSync(old, { force: true })
  run('/usr/bin/hdiutil', 'convert', draft, '-format', 'UDZO', '-imagekey', 'zlib-level=9', '-o', file)

  mount(file, '-readonly')
  const expected = ['.DS_Store', PICTURE, 'Applications', app]
  // `.fseventsd` and the like are macOS's own, and hidden.
  const found = readdirSync(VOLUME).filter((name) => expected.includes(name) || !name.startsWith('.'))
  if (found.sort().join() !== expected.sort().join()) throw new Error(`the image has other things in it: ${found.join(', ')}`)
  if (!windowLayout(...facts(), app).equals(readFileSync(join(VOLUME, '.DS_Store')))) throw new Error('the layout does not fit the finished image')
  const [ours, inside] = [APP_BUNDLE, join(VOLUME, app)].map((path) => contentsOf(path))
  if (ours.join('\n') !== inside.join('\n')) throw new Error(`the app in the image is another one: ${inside.find((line, index) => line !== ours[index]) ?? 'something is missing'}`)
  if (!trial) run(CODESIGN, '--verify', '--deep', '--strict', join(VOLUME, app))
  console.log(`the app in the image is the one in dist: ${ours.length} files, folders and links`)
  await eject()
} finally {
  if (mounted) await eject()
  rmSync(temp, { recursive: true, force: true })
}

if (!trial) {
  const { fingerprint } = findIdentity(run('/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning'), process.env.FISHBALL_SIGN_IDENTITY)
  for (let tried = 1; ; tried++) {
    const { status, stderr } = spawnSync(CODESIGN, ['--force', '--sign', fingerprint, '--timestamp', '--identifier', `${APP_ID}.dmg`, file], { encoding: 'utf8' })
    if (status === 0) break
    // Apple's time server is not always there.
    if (tried === 4 || !/timestamp/i.test(stderr)) throw new Error(`the image was not signed: ${stderr.trim()}`)
    await sleep(tried * 5_000)
  }
  run(CODESIGN, '--verify', '--strict', file)
  const [image, content] = [file, APP_BUNDLE].map(signatureOf)
  if (!image.developer || !image.timestamp || image.team !== content.team) throw new Error(`the image is not signed as it should be: ${JSON.stringify(image)}`)
}
console.log(`${file}\n${Math.round(statSync(file).size / 1e6)} MB${trial ? ', not signed. This copy is not for others' : ', signed. Next: npm run notarize:mac -- --dmg'}`)

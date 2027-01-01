/**
 * Has Apple check the signed app, or the .dmg with it, and attaches the answer. Needs `npm run sign:mac` or `npm run package:dmg` first, and Apple's sign-in
 * for this in the keychain, see docs/SIGNING.md. This sends the app or the .dmg to Apple. It publishes nothing.
 *
 *   npm run notarize:mac                        the app, which then goes into the .dmg with its own answer: it opens without a network as well.
 *                                               Also the files with which older apps update themselves, in `dist/mac-update`
 *   npm run notarize:mac -- --dmg               the file for the download page
 *   npm run notarize:mac -- [--dmg] --id <submission>   goes on waiting for one that was sent before
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { APP_BUNDLE, downloadFile } from './lib/app.mjs'
import { listApps } from './list-app.mjs'
import { isRelease, notaryIssues, readSignature } from './lib/signing.mjs'

const { values: { id: sentBefore, dmg } } = parseArgs({ options: { id: { type: 'string' }, dmg: { type: 'boolean', default: false } } })
if (process.platform !== 'darwin') throw new Error('notarize:mac needs a Mac')
const file = dmg ? downloadFile('mac-arm64.dmg') : APP_BUNDLE
if (!existsSync(file)) throw new Error(dmg ? 'There is no .dmg. Run `npm run package:dmg` first.' : 'There is no packaged app. Run `npm run package:mac` first.')

const PROFILE = process.env.FISHBALL_NOTARY_PROFILE ?? 'fishball-notary'
const dist = dirname(APP_BUNDLE)
/** notarytool explains itself on either stream, and never prints what is in the keychain. */
function notary(...args) {
  const { status, stdout, stderr } = spawnSync('/usr/bin/xcrun', ['notarytool', ...args, '--keychain-profile', PROFILE, '--output-format', 'json'], { encoding: 'utf8', maxBuffer: 1e8 })
  try { return JSON.parse(stdout) } catch { throw new Error(`notarytool ${args[0]} ended with ${status}: ${stderr.trim() || stdout.trim()}`) }
}

const signature = readSignature(spawnSync('/usr/bin/codesign', ['-dvvv', file], { encoding: 'utf8' }).stderr)
// Only a program has the hardened runtime.
if (!isRelease({ ...signature, hardened: dmg || signature.hardened })) {
  throw new Error(dmg ? 'The .dmg is not signed for release. Run `npm run package:dmg` first, without --trial.' : 'The app is not signed for release. Run `npm run sign:mac` first, without --trial.')
}
execFileSync('/usr/bin/codesign', ['--verify', ...dmg ? [] : ['--deep'], '--strict', file], { stdio: 'inherit' })

let id = sentBefore
if (!id) {
  // Apple takes no folder, which an app is.
  const upload = dmg ? file : join(dist, 'for-apple.zip')
  if (!dmg) { rmSync(upload, { force: true }); execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', file, upload]) }
  console.log(`sending ${Math.round(statSync(upload).size / 1e6)} MB to Apple`)
  const sent = notary('submit', upload)
  if (!sent.id) throw new Error(`Apple did not take it: ${JSON.stringify(sent)}`)
  id = sent.id
  if (!dmg) rmSync(upload)
}
console.log(`submission ${id}. Most take some minutes. If this is cut short: npm run notarize:mac -- ${dmg ? '--dmg ' : ''}--id ${id}`)
const { status } = notary('wait', id)
const logFile = join(dist, dmg ? 'notary-log-dmg.json' : 'notary-log.json')
// The log itself is JSON already, and goes into a file.
execFileSync('/usr/bin/xcrun', ['notarytool', 'log', id, '--keychain-profile', PROFILE, logFile], { stdio: 'ignore' })
for (const line of notaryIssues(JSON.parse(readFileSync(logFile, 'utf8')))) console.log(line)
if (status !== 'Accepted') throw new Error(`Apple's answer is ${status}. The reasons are above and in ${logFile}`)

execFileSync('/usr/bin/xcrun', ['stapler', 'staple', file], { stdio: 'inherit' })
execFileSync('/usr/bin/xcrun', ['stapler', 'validate', file], { stdio: 'inherit' })
execFileSync('/usr/sbin/spctl', ['--assess', ...dmg ? ['--type', 'open', '--context', 'context:primary-signature'] : ['--type', 'execute'], '--verbose=2', file], { stdio: 'inherit' })

if (dmg) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  writeFileSync(`${file}.sha256`, `${hash.digest('hex')}  ${basename(file)}\n`)
  console.log(`${file}\nNext: scripts/check-download.sh with this file, on a clean Mac. Nothing is published.`)
} else {
  // For the apps that are out: they take no .dmg. The name stays the same, so that a newer one on the same page takes its place.
  const folder = join(dist, 'mac-update')
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder)
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', file, join(folder, 'Fishball-Desktop-mac-arm64.zip')])
  console.log(`Apple's answer is attached to the app. In ${folder}, for the release as well: the same app for those who have an older one, and ${listApps(folder).join()}\nNext: npm run package:dmg`)
}

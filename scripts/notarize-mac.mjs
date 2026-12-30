/**
 * Has Apple check the signed app, attaches the answer to it, and packs the file for the download page. Needs `npm run sign:mac` first, and Apple's sign-in
 * for this in the keychain, see docs/SIGNING.md. This sends the app to Apple. It publishes nothing.
 *
 *   npm run notarize:mac
 *   npm run notarize:mac -- --id <submission>   goes on waiting for one that was sent before
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { APP_BUNDLE, downloadFile } from './lib/app.mjs'
import { isRelease, notaryIssues, readSignature } from './lib/signing.mjs'

const { values: { id: sentBefore } } = parseArgs({ options: { id: { type: 'string' } } })
if (process.platform !== 'darwin') throw new Error('notarize:mac needs a Mac')
if (!existsSync(APP_BUNDLE)) throw new Error('There is no packaged app. Run `npm run package:mac` first.')

const PROFILE = process.env.FISHBALL_NOTARY_PROFILE ?? 'fishball-notary'
const dist = dirname(APP_BUNDLE)
const pack = (file) => { rmSync(file, { force: true }); execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', APP_BUNDLE, file]) }
/** notarytool explains itself on either stream, and never prints what is in the keychain. */
function notary(...args) {
  const { status, stdout, stderr } = spawnSync('/usr/bin/xcrun', ['notarytool', ...args, '--keychain-profile', PROFILE, '--output-format', 'json'], { encoding: 'utf8', maxBuffer: 1e8 })
  try { return JSON.parse(stdout) } catch { throw new Error(`notarytool ${args[0]} ended with ${status}: ${stderr.trim() || stdout.trim()}`) }
}

if (!isRelease(readSignature(spawnSync('/usr/bin/codesign', ['-dvvv', APP_BUNDLE], { encoding: 'utf8' }).stderr))) {
  throw new Error('The app is not signed for release. Run `npm run sign:mac` first, without --trial.')
}
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', APP_BUNDLE], { stdio: 'inherit' })

const upload = join(dist, 'for-apple.zip')
let id = sentBefore
if (!id) {
  pack(upload)
  console.log(`sending ${Math.round(statSync(upload).size / 1e6)} MB to Apple`)
  const sent = notary('submit', upload)
  if (!sent.id) throw new Error(`Apple did not take it: ${JSON.stringify(sent)}`)
  id = sent.id
  rmSync(upload)
}
console.log(`submission ${id}. Most take some minutes. If this is cut short: npm run notarize:mac -- --id ${id}`)
const { status } = notary('wait', id)
const logFile = join(dist, 'notary-log.json')
// The log itself is JSON already, and goes into a file.
execFileSync('/usr/bin/xcrun', ['notarytool', 'log', id, '--keychain-profile', PROFILE, logFile], { stdio: 'ignore' })
for (const line of notaryIssues(JSON.parse(readFileSync(logFile, 'utf8')))) console.log(line)
if (status !== 'Accepted') throw new Error(`Apple's answer is ${status}. The reasons are above and in ${logFile}`)

execFileSync('/usr/bin/xcrun', ['stapler', 'staple', APP_BUNDLE], { stdio: 'inherit' })
execFileSync('/usr/bin/xcrun', ['stapler', 'validate', APP_BUNDLE], { stdio: 'inherit' })
execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', APP_BUNDLE], { stdio: 'inherit' })

const file = downloadFile('mac-arm64.zip')
pack(file)
const hash = createHash('sha256')
for await (const chunk of createReadStream(file)) hash.update(chunk)
writeFileSync(`${file}.sha256`, `${hash.digest('hex')}  ${basename(file)}\n`)
console.log(`${file}\nNext: scripts/check-download.sh with this file, on a clean Mac. Nothing is published.`)

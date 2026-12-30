/**
 * Signs the packaged app with the owner's Developer ID and the hardened runtime, as Apple's notary service wants it, and then lets it use everything
 * native in a kernel. Needs `npm run package:mac` and `npm run package:kernel` first. The key stays in the keychain: `codesign` asks macOS for it, and this script never sees it.
 *
 *   npm run sign:mac
 *   npm run sign:mac -- --trial   without a certificate: the same rights and runtime, to see whether the app can live with them. Not for others
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs, promisify } from 'node:util'
import { APP_BUNDLE, MAC_PROGRAM } from './lib/app.mjs'
import { ROOT } from './lib/dsh.mjs'
import { installedKernel, pinnedKernel } from './lib/kernel-registry.mjs'
import { findIdentity, findPrograms, isRelease, MAIN, readSignature, signingPlan } from './lib/signing.mjs'

const { values: { trial } } = parseArgs({ options: { trial: { type: 'boolean', default: false } } })
if (process.platform !== 'darwin') throw new Error('sign:mac needs a Mac')
if (!existsSync(APP_BUNDLE)) throw new Error('There is no packaged app. Run `npm run package:mac` first.')

const CODESIGN = '/usr/bin/codesign'
/** Apple's time server is not always there. */
const TRIES = 4
const run = promisify(execFile)
const signatureOf = async (path) => readSignature(await run(CODESIGN, ['-dvvv', path]).then(({ stderr }) => stderr, () => ''))
const inside = (path) => relative(APP_BUNDLE, path) || 'the app'

const identity = trial ? { fingerprint: '-' } : findIdentity(execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }), process.env.FISHBALL_SIGN_IDENTITY)

const programs = findPrograms(APP_BUNDLE)
const signatures = new Map()
for (const { path } of programs) signatures.set(path, await signatureOf(path))
/** Of another maker. What we signed at an earlier run is signed again. */
const isReleased = (path) => { const signature = signatures.get(path); return isRelease(signature) && signature.team !== identity.team }
const plan = signingPlan(APP_BUNDLE, programs, isReleased)
console.log(`${programs.length} programs and libraries, ${programs.filter(({ path }) => isReleased(path)).length} keep the signature of their maker`)

for (const { path, entitlements } of plan) {
  // Without a certificate no two parts have a common team, so each program needs the right to load the others. `smoke:app` shows that the helpers
  // load nothing else, and below a release is held to one team. Together that stands in for the right that a trial cannot take away.
  const rights = trial && entitlements ? MAIN : entitlements
  const args = ['--force', '--sign', identity.fingerprint, '--options', 'runtime', trial ? '--timestamp=none' : '--timestamp', ...rights ? ['--entitlements', rights] : [], path]
  for (let tried = 1; ; tried++) {
    const { status, stderr } = spawnSync(CODESIGN, args, { encoding: 'utf8' })
    if (status === 0) break
    if (tried === TRIES || !/timestamp/i.test(stderr)) throw new Error(`${inside(path)} was not signed: ${stderr.trim()}\nThe app is only partly signed now. Run package:mac before the next try.`)
    await sleep(tried * 5_000)
  }
}

const team = trial ? undefined : (await signatureOf(APP_BUNDLE)).team
execFileSync(CODESIGN, ['--verify', '--deep', '--strict', APP_BUNDLE], { stdio: 'inherit' })
for (const { path } of [...programs, { path: APP_BUNDLE }]) {
  const signature = await signatureOf(path)
  if (trial ? !signature.hardened : !isRelease(signature)) throw new Error(`${inside(path)} is not signed as it should be: ${JSON.stringify(signature)}`)
  // Otherwise macOS would not let the helpers load it.
  if (!trial && path.startsWith(join(APP_BUNDLE, 'Contents/Frameworks')) && signature.team !== team) throw new Error(`${inside(path)} is signed by another team than the app.`)
}
console.log(`signed ${plan.length} parts${trial ? ' for a trial. This copy is not for others' : ''}`)

execFileSync(MAC_PROGRAM, [join(ROOT, 'scripts/native-check.mjs'), APP_BUNDLE, await installedKernel(pinnedKernel())], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
console.log(trial ? 'Next: npm run smoke:app' : 'Next: npm run smoke:app, then npm run notarize:mac')

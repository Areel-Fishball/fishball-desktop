/** What gets signed, in which order and with which rights. Apple's own tools are not used here, so this runs anywhere. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { after, test } from 'node:test'
import { findIdentity, findPrograms, isRelease, JIT, machOType, MAIN, notaryIssues, readSignature, signingPlan } from '../lib/signing.mjs'

const temp = mkdtempSync(join(tmpdir(), 'fishball-signing-'))
after(() => rmSync(temp, { recursive: true, force: true }))
const app = join(temp, 'Fishball Desktop.app')

const put = (path, content) => { const file = join(app, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); return file }
/** The head of a Mach-O file: 2 is a program, 6 a library, 8 a plugin. */
const machO = (type, more = '') => { const head = Buffer.alloc(64); head.writeUInt32LE(0xfeedfacf, 0); head.writeUInt32LE(0x0100000c, 4); head.writeUInt32LE(type, 12); return Buffer.concat([head, Buffer.from(more)]) }
const universal = (type) => { const head = Buffer.alloc(4096); head.writeUInt32BE(0xcafebabe, 0); head.writeUInt32BE(1, 4); head.writeUInt32BE(4096, 16); return Buffer.concat([head, machO(type)]) }

const MODULES = 'Contents/Resources/app/node_modules'
const FRAMEWORK = 'Contents/Frameworks/Electron Framework.framework/Versions/A'
put('Contents/MacOS/Fishball Desktop', machO(2))
put(`${FRAMEWORK}/Electron Framework`, machO(6))
put(`${FRAMEWORK}/Helpers/chrome_crashpad_handler`, machO(2))
put('Contents/Frameworks/Fishball Desktop Helper (Renderer).app/Contents/MacOS/Fishball Desktop Helper (Renderer)', machO(2))
put(`${MODULES}/koffi/koffi.node`, machO(8))
put(`${MODULES}/both/both.node`, universal(6))
put(`${MODULES}/@deepseek-ai/libreoffice-kit-darwin-arm64/bin/dsoffice`, machO(2))
put(`${MODULES}/@deepseek-ai/dsh-cua-macos/Computer Use.app/Contents/MacOS/cua`, machO(2, '<key>com.apple.security.cs.allow-jit</key>'))
put(`${MODULES}/java/Some.class`, Buffer.concat([Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x41]), Buffer.alloc(64)]))
put(`${MODULES}/text/index.js`, 'export default 1')
put(`${MODULES}/text/empty`, '')

// As in a real framework: what is below a link is there already.
symlinkSync('A', join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/Current'))
symlinkSync('Versions/Current/Helpers', join(app, 'Contents/Frameworks/Electron Framework.framework/Helpers'))

const isReleased = (path) => path.includes('Computer Use.app')
const names = (plan) => plan.map(({ path }) => relative(app, path))

test('only programs and libraries are found, and each once', () => {
  const found = findPrograms(app)
  assert.equal(found.length, 8)
  assert.equal(machOType(join(app, MODULES, 'both/both.node')), 6)
  assert.equal(machOType(join(app, MODULES, 'java/Some.class')), undefined)
})

test('every part is signed before what contains it, and the app last', () => {
  const plan = names(signingPlan(app, findPrograms(app), isReleased))
  const at = (name) => { const index = plan.indexOf(name); assert.ok(index >= 0, `${name} is signed`); return index }
  assert.ok(at(`${FRAMEWORK}/Helpers/chrome_crashpad_handler`) < at(FRAMEWORK))
  at(`${MODULES}/koffi/koffi.node`)
  at(`${MODULES}/both/both.node`)
  assert.equal(plan.at(-1), '')
  assert.equal(new Set(plan).size, plan.length)
  assert.ok(!plan.some((name) => name.includes('Computer Use.app')), 'the maker\'s own signature stays')
  assert.ok(!plan.some((name) => name.endsWith('MacOS/Fishball Desktop')), 'signed with its bundle')
})

test('only the app may load the libraries of others, and only who makes code may make it', () => {
  const rights = Object.fromEntries(signingPlan(app, findPrograms(app), isReleased).filter(({ entitlements }) => entitlements).map(({ path, entitlements }) => [relative(app, path), entitlements]))
  assert.deepEqual(rights, {
    '': MAIN,
    'Contents/Frameworks/Fishball Desktop Helper (Renderer).app': JIT,
    [`${MODULES}/@deepseek-ai/libreoffice-kit-darwin-arm64/bin/dsoffice`]: JIT,
  })
  const keys = (file) => [...readFileSync(file, 'utf8').matchAll(/<key>com\.apple\.security\.cs\.([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1])
  assert.deepEqual(keys(MAIN), ['allow-jit', 'disable-library-validation'])
  assert.deepEqual(keys(JIT), ['allow-jit'])
})

test('a new program that comes with rights is not signed without a decision', () => {
  assert.throws(() => signingPlan(app, findPrograms(app), () => false), /Computer Use\.app.* came with rights of its own/)
})

test('a packaged app without its main program is refused', () => {
  assert.throws(() => signingPlan(app, findPrograms(app).filter(({ path }) => !path.endsWith('MacOS/Fishball Desktop')), isReleased), /MacOS\/Fishball Desktop is missing/)
})

const SIGNED = `Executable=/x
CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded
Authority=Developer ID Application: Test Person (ABCDE12345)
Authority=Developer ID Certification Authority
Timestamp=25 Dec 2026 at 12:00:00
TeamIdentifier=ABCDE12345`

test('a signature counts for release only when it has all that Apple asks for', () => {
  assert.equal(isRelease(readSignature(SIGNED)), true)
  assert.equal(isRelease(readSignature(SIGNED.replace('0x10000(runtime)', '0x0(none)'))), false)
  assert.equal(isRelease(readSignature(SIGNED.replace(/^Timestamp=/m, 'Signed Time='))), false)
  const trial = readSignature(SIGNED.replace(/^Authority=.*\n/gm, '').replace('0x10000(runtime)', '0x10002(adhoc,runtime)').replace('=ABCDE12345', '=not set'))
  assert.deepEqual(trial, { developer: false, team: undefined, hardened: true, timestamp: true })
  assert.equal(isRelease(readSignature('')), false)
})

test('the certificate is found, and a guess between two is not made', () => {
  const line = (number, letter, kind = 'Developer ID Application') => `  ${number}) ${letter.repeat(40)} "${kind}: Test Person (ABCDE12345)"\n`
  const one = { fingerprint: 'A'.repeat(40), team: 'ABCDE12345' }
  assert.deepEqual(findIdentity(line(1, 'A') + line(2, 'B', 'Apple Development')), one)
  assert.deepEqual(findIdentity(line(1, 'A') + line(2, 'A')), one)
  assert.throws(() => findIdentity(line(1, 'A') + line(2, 'C')), /There are 2/)
  assert.deepEqual(findIdentity(line(1, 'A') + line(2, 'C'), 'a'.repeat(40)), one)
  assert.throws(() => findIdentity('     0 valid identities found\n'), /docs\/SIGNING\.md/)
})

test('Apple\'s reasons are told', () => {
  assert.deepEqual(notaryIssues({ issues: [{ severity: 'error', path: 'a/b', message: 'not signed', architecture: 'x86_64' }] }), ['error: a/b (x86_64): not signed'])
  assert.deepEqual(notaryIssues({ issues: null }), [])
})

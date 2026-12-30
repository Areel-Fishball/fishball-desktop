/**
 * Uses everything native in a kernel that was downloaded, as DSH does, with the rights of the packaged app that runs it. Run it with the app's own binary as Node, on a Mac with or without tools:
 *
 *   ELECTRON_RUN_AS_NODE=1 "<app>/Contents/MacOS/Fishball Desktop" native-check.mjs <app> <kernel>
 *
 * macOS checks signatures and rights only when code is loaded, so a wrong one is not seen before that. Imports nothing from this repository,
 * because `check-download.sh` takes it to a Mac without a checkout.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, globSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [app, kernel] = process.argv.slice(2)
if (!kernel) { console.error('usage: native-check.mjs <app> <kernel>'); process.exit(2) }
const shell = realpathSync(join(app, 'Contents/Resources/app'))
const folder = realpathSync(kernel)
const { resolve } = createRequire(join(folder, 'package.json'))
const load = async (name) => { const module = await import(pathToFileURL(resolve(name)).href); return module.default ?? module }
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-native-')))
/** A Word file with one word. */
const DOCUMENT = 'UEsDBBQAAAAIAM4wmV26d6ScywAAAFMBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQvVLDQAyEX+XmWiYnQ0HB2E4BtEDBC2jOsn3D/c1JCeHtkRNIQUcp7Wq/HfX7U4rmSI1DyYO9dZ3dj/37VyU2qmQe7CpSHwDYr5SQXamUVZlLSyg6tgUq+g9cCO667h58yUJZdrJl2LF/ohkPUczzSdcXSqPI1jxejBtrsFhrDB5FdTjm6Q9l90Nwenn28Boq36jBwti/av0WJjJv2OQFk8bBZ2kTTMUfkiLcZvwXr8xz8HS939JqK56YQ15SdFclYci/PeD8tvEbUEsDBBQAAAAIAM4wmV3O/WAUkgAAAAQBAAALAAAAX3JlbHMvLnJlbHONzzsOwjAQBNCrWHsAr6GgQHbS0NAiLmA5mzgi/mhtfrfHBQVBFJQ7M3rS6v4RFnEjLnOKBjZSQd/pEy22tqD4ORfRFrEY8LXmPWJxnoItMmWKrRkTB1vbyRNm6y52ItwqtUP+NGBtiuNggEGcn5n+gdM4zo4OyV0DxfrD/1o02fJE1cA98YDDO5aNBew0rv7rXlBLAwQUAAAACADOMJldRRSiiIAAAACrAAAAEQAAAHdvcmQvZG9jdW1lbnQueG1sRc5RDsIgDAbgqywcYEUffCCMXcILTMCNZFDSMtHbC/PBl69t/qapnt9xH16eOGCaxGWUYja6Kof2iD6VocWJVZ3EVkpWAGw3HxceMfvUsidSXEobaYWK5DKh9cwhrXGHq5Q3iEtIop98oPv0mjvUKebuuWjoXZdO8+lvG/6fmC9QSwECFAMUAAAACADOMJlduneknMsAAABTAQAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIAM4wmV3O/WAUkgAAAAQBAAALAAAAAAAAAAAAAACAAfwAAABfcmVscy8ucmVsc1BLAQIUAxQAAAAIAM4wmV1FFKKIgAAAAKsAAAARAAAAAAAAAAAAAACAAbcBAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAwADALkAAABmAgAAAAA='

/** From the head of a library. The kinds for Linux are there to try this file on it. */
const isForThisComputer = (head) => process.platform === 'darwin'
  ? head.readUInt32BE(0) === 0xcafebabe || (head.readUInt32LE(0) === 0xfeedfacf && head.readUInt32LE(4) === { arm64: 0x0100000c, x64: 0x01000007 }[process.arch])
  : head.readUInt32BE(0) === 0x7f454c46 && head.readUInt16LE(18) === { arm64: 183, x64: 62 }[process.arch]

const checks = {
  async 'code that is made while it runs'() {
    // A module with one function that returns 42.
    const { instance } = await WebAssembly.instantiate(Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11]))
    assert.equal(instance.exports.f(), 42)
    let sum = 0
    for (let index = 0; index < 5e7; index++) sum = (sum + index) | 0
    assert.equal(typeof sum, 'number')
  },
  async 'every native library'() {
    const files = [[folder, 'node_modules'], [shell, 'lib']].flatMap(([root, name]) => globSync(`${name}/**/*.node`, { cwd: root }).map((file) => join(root, file)))
      .filter((file) => !file.includes('musl') && isForThisComputer(readFileSync(file).subarray(0, 20)))
    assert.ok(files.length > 0, 'there are some')
    for (const file of files) {
      try { process.dlopen({ exports: {} }, file) } catch (error) { throw new Error(`${file}: ${error.message}`) }
    }
    return `${files.length} loaded`
  },
  /** Like those of a plugin that a user installs: signed by nobody we know. */
  async 'a library from somewhere else'() {
    const [source] = globSync('node_modules/@koromix/koffi-*/*/koffi.node', { cwd: folder }).filter((file) => file.includes(`${process.platform}_${process.arch}`))
    assert.ok(source, 'koffi is there')
    const copy = join(temp, 'elsewhere.node')
    copyFileSync(join(folder, source), copy)
    if (process.platform === 'darwin') execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', copy], { stdio: 'pipe' })
    process.dlopen({ exports: {} }, copy)
  },
  async 'a terminal'() {
    const { spawn } = await load('node-pty')
    const terminal = spawn('/bin/sh', ['-c', 'echo from-the-terminal'], { cwd: temp })
    let output = ''
    terminal.onData((data) => { output += data })
    await new Promise((done) => terminal.onExit(done))
    assert.match(output, /from-the-terminal/)
  },
  async 'text search'() {
    const { rgPath } = await load('@vscode/ripgrep')
    assert.match(execFileSync(rgPath, ['--version'], { encoding: 'utf8' }), /^ripgrep /)
  },
  async 'an Office file'() {
    const { createConverter } = await import(pathToFileURL(resolve('@deepseek-ai/libreoffice-kit')).href)
    const [input, output] = [join(temp, 'test.docx'), join(temp, 'test.pdf')]
    writeFileSync(input, Buffer.from(DOCUMENT, 'base64'))
    const converter = await createConverter({ timeoutMs: 120_000 })
    try { await converter.convert({ inputPath: input, outputPath: output }) } finally { await converter.dispose() }
    assert.ok(statSync(output).size > 500)
  },
  async 'the tools'() {
    const run = (name) => execFileSync(join(shell, 'bin', name), ['--version'], { encoding: 'utf8', cwd: temp, env: { PATH: '/usr/bin:/bin', HOME: temp, TMPDIR: temp } }).trim()
    return ['node', 'npm', 'pnpm'].map((name) => `${name} ${run(name)}`).join(', ')
  },
}

let failed = 0
try {
  for (const [name, check] of Object.entries(checks)) {
    try { const detail = await check(); console.log(`ok    ${name}${detail ? `: ${detail}` : ''}`) } catch (error) { failed++; console.log(`FAIL  ${name}: ${error.message}`) }
  }
} finally { rmSync(temp, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)

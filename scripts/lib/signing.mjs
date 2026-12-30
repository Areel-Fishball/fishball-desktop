/** What to sign in the app, in which order and with which rights. Reads files only; `sign-mac.mjs` runs Apple's tools. */
import { closeSync, openSync, readdirSync, readSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { ROOT } from './dsh.mjs'

const rights = (name) => join(ROOT, 'scripts/entitlements', name)
/**
 * The app itself also runs as Node for DSH, plugins and MCP servers. It loads libraries that others have signed, or nobody: those of a kernel
 * and of plugins that are downloaded later. Without `disable-library-validation` macOS refuses every one of them.
 */
export const MAIN = rights('main.plist')
/** For programs that write machine code while they run: Chromium's helpers, and the LibreOffice in DSH for its own bridges. */
export const JIT = rights('jit.plist')

const EXECUTE = 2
const ENTITLEMENTS = Buffer.from('<key>com.apple.security.')

/** The kind of a Mach-O file, for one processor or several: 2 is a program. Undefined for any other file. */
export function machOType(path) {
  const file = openSync(path, 'r')
  try {
    const head = Buffer.alloc(4096)
    const length = readSync(file, head, 0, head.length, 0)
    if (length < 32) return undefined
    const magic = head.readUInt32BE(0)
    let start = 0
    // A Java class starts with the same four bytes, and has its version where the number of processors is.
    if ((magic === 0xcafebabe || magic === 0xcafebabf) && head.readUInt32BE(4) < 20) start = magic === 0xcafebabe ? head.readUInt32BE(16) : Number(head.readBigUInt64BE(16))
    const part = Buffer.alloc(16)
    if (readSync(file, part, 0, 16, start) < 16) return undefined
    return [0xfeedfacf, 0xfeedface].includes(part.readUInt32LE(0)) ? part.readUInt32LE(12) : undefined
  } finally { closeSync(file) }
}

/** Not Node's own recursion: that one follows links to folders, and a framework is full of them. */
const filesIn = (folder) => readdirSync(folder, { withFileTypes: true }).flatMap((item) => {
  const path = join(folder, item.name)
  return item.isDirectory() ? filesIn(path) : item.isFile() ? [path] : []
})

/** Every Mach-O file below a folder, without following links. */
export const findPrograms = (folder) => filesIn(folder).map((path) => ({ path, type: machOType(path) })).filter(({ type }) => type !== undefined)

/** The bundles that macOS takes as one piece of code each: the app, and what is in its Frameworks folder. */
function bundlesOf(app) {
  const frameworks = join(app, 'Contents/Frameworks')
  return [...readdirSync(frameworks).filter((name) => /\.(app|framework)$/.test(name))
    .map((name) => name.endsWith('.app') ? join(frameworks, name) : join(frameworks, name, 'Versions/A')), app]
}
const mainProgram = (bundle) => bundle.endsWith('.app') ? join(bundle, 'Contents/MacOS', basename(bundle, '.app')) : join(bundle, basename(dirname(dirname(bundle)), '.framework'))

/**
 * From the inside out, because a signature covers what is below it.
 * @param {string} app
 * @param {{ path: string, type: number }[]} programs
 * @param {(path: string) => boolean} isReleased whether its maker has signed it for release. That signature stays: it also covers the bundle around it
 * @returns {{ path: string, entitlements?: string }[]}
 */
export function signingPlan(app, programs, isReleased) {
  const bundles = bundlesOf(app)
  const mains = new Set(bundles.map(mainProgram))
  for (const main of mains) if (!programs.some(({ path }) => path === main)) throw new Error(`${relative(app, main)} is missing, or is no program`)
  const loose = programs.filter(({ path }) => !mains.has(path) && !isReleased(path)).map(({ path, type }) => {
    const isOffice = basename(path) === 'dsoffice' && path.includes(`${sep}@deepseek-ai${sep}libreoffice-kit-`)
    // Signing again drops the rights that a program came with, and it would then fail only in use.
    if (type === EXECUTE && !isOffice && !path.startsWith(join(app, 'Contents/Frameworks')) && readFileSync(path).includes(ENTITLEMENTS)) {
      throw new Error(`${relative(app, path)} came with rights of its own. Decide in scripts/lib/signing.mjs which it keeps.`)
    }
    return { path, entitlements: isOffice ? JIT : undefined }
  }).sort((a, b) => b.path.split(sep).length - a.path.split(sep).length)
  return [...loose, ...bundles.map((path) => ({ path, entitlements: path === app ? MAIN : path.endsWith('.app') ? JIT : undefined }))]
}

/** From `codesign -dvvv`, which prints to stderr. */
export function readSignature(text) {
  const value = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]
  const team = value('TeamIdentifier')
  return {
    developer: /^Authority=Developer ID Application: /m.test(text),
    team: team === 'not set' ? undefined : team,
    hardened: /^CodeDirectory .*flags=0x[0-9a-f]+\(([^)]*,)?runtime(,[^)]*)?\)/m.test(text),
    // `Signed Time` is this computer's own clock, and does not count.
    timestamp: value('Timestamp') !== undefined,
  }
}
/** Good enough for Apple's notary service. */
export const isRelease = ({ developer, team, hardened, timestamp }) => developer && team !== undefined && hardened && timestamp

/**
 * The one identity to sign with, from `security find-identity -v -p codesigning`.
 * @param {string} [wanted] its fingerprint, when there are several
 * @returns {{ fingerprint: string, team?: string }}
 */
export function findIdentity(text, wanted) {
  // The same certificate is listed once for each keychain that has it.
  const found = new Map([...text.matchAll(/^\s*\d+\) ([0-9A-F]{40}) "Developer ID Application: .*?(?:\(([A-Z0-9]{10})\))?"$/gm)].map(([, fingerprint, team]) => [fingerprint, team]))
  const chosen = [...found.keys()].filter((item) => !wanted || item === wanted.toUpperCase())
  if (chosen.length === 1) return { fingerprint: chosen[0], team: found.get(chosen[0]) }
  if (chosen.length > 1) throw new Error(`There are ${chosen.length} Developer ID Application certificates. Set FISHBALL_SIGN_IDENTITY to the fingerprint of one: ${chosen.join(', ')}`)
  throw new Error(wanted ? 'FISHBALL_SIGN_IDENTITY names no valid Developer ID Application certificate.'
    : 'This Mac has no valid Developer ID Application certificate with its key. See docs/SIGNING.md.')
}

/** Apple's answer to a submission as lines for a person. Its log lists warnings even when it accepts. */
export const notaryIssues = (log) => (log.issues ?? []).map(({ severity, path, message, architecture }) => `${severity}: ${path}${architecture ? ` (${architecture})` : ''}: ${message}`)

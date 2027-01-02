/**
 * The look of every page comes from shared variables and shared classes (.agents/skills/ui-development/SKILL.md, "Look"). This check
 * reads the CSS that the client code carries as text and says what breaks that, with the way to mend it.
 *
 * `node scripts/ui-style.mjs` checks; `--update` lowers the counts of `ui-style.json` after a clean-up, and lets a moved file keep
 * them. `falseAlarms` names the single styles that only look like a breach, each with the reason: a part of DSH that is never shown, a shape and no area. What stood before the check existed is counted there by file and rule: a count may only fall, so new code is clean and old
 * code gets cleaner. Where more has to be allowed, for example because the check sees more than before, `raised` says how much and why.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Files that a script writes as a whole copy of another. This repository has none. */
const WHOLE_COPIES = Object.freeze([])
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG = join(ROOT, 'scripts', 'ui-style.json')
const ENCODING = 'utf8'

export const RULE = Object.freeze({ color: 'raw-color', size: 'raw-size', edge: 'border-on-fill', motion: 'no-transition', own: 'own-style', repeat: 'repeated-style' })
const MEND = Object.freeze({
  [RULE.color]: 'Use a colour variable, for example var(--dsw-alias-label-secondary). If none fits, add one where the variables are defined, never here.',
  [RULE.size]: 'Use a variable: var(--dsw-font-*) for text, var(--dsw-radius-*) for corners, a spacing variable for margin, padding and gap. If none fits, add one where the variables are defined, never here.',
  [RULE.edge]: 'An area with a background has no border. Take the border away, or the background.',
  [RULE.motion]: 'What appears or disappears does so with a transition. Use the shared show/hide class, or give this class a transition.',
  [RULE.own]: 'No style for one element: no #id selector and no inline style with fixed values. Use a shared class.',
  [RULE.repeat]: 'The same declarations stand in another rule already. Use that class instead of a copy.',
})

const SIZED = /^(font|font-size|border-radius|line-height|letter-spacing|margin|padding|gap|row-gap|column-gap|inset|(margin|padding|inset)-[a-z-]+|border-[a-z-]+-radius)$/
const COLOUR = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch)\(/i
const NAMED = '(?:(?:light|dark|medium|pale|deep|dim|hot|sky|royal|navy|steel|slate|ghost|antique|floral|forest|spring|sea|lawn)*(?:black|white|red|green|blue|gr[ae]y|yellow|orange|purple|pink|brown|cyan|aqua|teal|navy|magenta|fuchsia|gold|silver|lime|maroon|olive|violet|indigo|crimson|coral|salmon|tomato|beige|ivory|khaki|orchid|turquoise))(?![\\w-])'
const COLOURED = /^(color|background(-color|-image)?|border(-[a-z]+)*|outline(-color)?|fill|stroke|(box|text)-shadow|(caret|accent|text-decoration|column-rule)-color)$/
const NAMED_COLOUR = new RegExp(`(?<![\\w-])${NAMED}`, 'i')
const QUOTED = /url\([^)]*\)|"[^"]*"|'[^']*'/g
const LENGTH = /(?<![\w.-])-?(\d*\.)?\d+(px|r?em|pt)\b/g
const DECLARATION = /^\s*(-{0,2}[a-z][a-z0-9-]*)\s*:\s*([\s\S]+)$/
const BLOCK = /([^{};`]*)\{([^{}]*)\}/g
const INLINE = /style(?:=\{|:\s*)\{([^{}]*)\}/g
/** A style set from a script: one property, or a whole text of declarations. */
const SET = /\.style(?:\.(?!cssText\b)\w+|\[[^\]]+\])\s*=(?!=)\s*(['"`][^'"`]*)|\.setProperty\(\s*['"`](?!--)[^'"`]+['"`]\s*,\s*(['"`][^'"`]*)/g
const SET_TEXT = /(?:\.cssText\s*=|setAttribute\(\s*['"`]style['"`]\s*,|\bstyle=)\s*(['"`])((?:(?!\1).)*)/g
const FIXED = new RegExp(`^['"\`](?:[^'"\`]*\\d(?:px|r?em)|#|${NAMED})`, 'i')
const isFixed = (value) => FIXED.test(value) || (/^['"`]/.test(value) && COLOUR.test(withoutVariables(value)))
const HIDES = /^(display:none|visibility:hidden|opacity:0)$/
/** An attribute, or a second class on the same element. */
const STATE = /\[|:not\(|:has\(|\.[\w-]+\.[\w-]/
const MOVES = /^(transition|animation)/
const FILLED = /^(?!none$|transparent$|inherit$|unset$|initial$)/
const EDGE = /^border(-(top|right|bottom|left|(inline|block)(-(start|end))?))?$/
const EDGED = /^(?!0$|none$|0 |inherit$|unset$|.*\btransparent$)/
const LEAST_REPEATED = 3

/** A value without what is taken from variables. */
const withoutVariables = (value) => {
  let left = value
  for (let before; before !== left;) { before = left; left = left.replace(/var\([^()]*\)/g, '') }
  return left
}
/** What `${…}` puts in is not known here: each expression becomes a word of its own, so that the rule around it is read. */
const INSERTED = /\$\{[^{}]*\}/g
const WORD = /_i(\d+)_/g
function withWords(text) {
  const words = []
  const put = (found) => {
    if (!words.includes(found)) words.push(found)
    return `_i${words.indexOf(found)}_${'\n'.repeat(found.split('\n').length - 1)}`
  }
  let left = text
  for (let before; before !== left;) { before = left; left = left.replace(INSERTED, put) }
  const written = (told) => { let back = told; for (let before; before !== back;) { before = back; back = back.replace(WORD, (word, at) => words[at] ?? word) } return back }
  return { left, written }
}
const isZero = (length) => Number.parseFloat(length) === 0

/** `[[name, value]]` of a rule's body, or undefined when the braces hold no CSS. */
function declarationsIn(body) {
  const parts = body.replace(/\/\*[\s\S]*?\*\//g, '').split(';').map((part) => part.replace(/^(\s*_i\d+_)+/, '')).filter((part) => part.trim() !== '').map((part) => DECLARATION.exec(part))
  if (parts.length === 0 || parts.includes(null)) return undefined
  const found = parts.map(([, name, value]) => [name, value.trim().replace(/\s+/g, ' ').replace(/\s*!important$/, '')])
  // An object literal reads like one declaration whose value is quoted or holds a comma and a colon.
  return found.some(([, value]) => /^['"`]/.test(value) || /,\s*[\w'"]+\s*:/.test(value)) ? undefined : found
}

const problemsInStyle = (body) => (declarationsIn(body) ?? []).some(([name, value]) => !name.startsWith('--') && (COLOUR.test(withoutVariables(value)) || (COLOURED.test(name) && NAMED_COLOUR.test(value)) || [...withoutVariables(value).matchAll(LENGTH)].some(([length]) => !isZero(length))))

/** @returns `[{rule, line, text}]` of one file's text; `seen` holds the bodies of the files before it. */
export function problemsIn(source, seen = new Map()) {
  const problems = []
  const { left: text, written } = withWords(source)
  const lineAt = (index) => text.slice(0, index).split('\n').length
  const blocks = []
  for (const match of text.matchAll(BLOCK)) {
    const declarations = declarationsIn(match[2])
    if (declarations !== undefined) blocks.push({ selector: match[1].trim().split('\n').at(-1).trim(), declarations, line: lineAt(match.index + match[1].length) })
  }
  const moving = blocks.filter(({ declarations }) => declarations.some(([name]) => MOVES.test(name))).map(({ selector }) => selector)
  for (const { selector, declarations, line } of blocks) {
    const add = (rule, told) => problems.push({ rule, line, text: written(`${selector} { ${told} }`) })
    for (const [name, value] of declarations) {
      if (name.startsWith('--')) continue
      const own = withoutVariables(value)
      if (COLOUR.test(own) || (COLOURED.test(name) && NAMED_COLOUR.test(own.replace(QUOTED, '')))) add(RULE.color, `${name}: ${value}`)
      if (SIZED.test(name) && [...own.matchAll(LENGTH)].some(([length]) => !isZero(length))) add(RULE.size, `${name}: ${value}`)
    }
    const valueOf = (pattern) => declarations.find(([name]) => pattern.test(name))?.[1]
    const edge = declarations.find(([name, value]) => EDGE.test(name) && EDGED.test(value))
    const fill = valueOf(/^background(-color)?$/)
    if (edge !== undefined && fill !== undefined && FILLED.test(fill)) add(RULE.edge, `${edge.join(': ')}; background: ${fill}`)
    const hides = declarations.find(([name, value]) => HIDES.test(`${name}:${value}`))
    const names = selector.match(/\.[\w$-]+/g) ?? []
    if (hides && STATE.test(selector) && !moving.some((other) => other === selector || names.some((name) => other.includes(name)))) add(RULE.motion, hides.join(': '))
    if (/(^|[\s,>+~])#[a-z]/i.test(selector)) add(RULE.own, declarations[0].join(': '))
    if (declarations.length >= LEAST_REPEATED) {
      const body = declarations.map((one) => one.join(':')).toSorted().join(';')
      if (seen.has(body)) add(RULE.repeat, `as ${seen.get(body)}`)
      else seen.set(body, written(selector))
    }
  }
  const set = (match) => problems.push({ rule: RULE.own, line: lineAt(match.index), text: written(match[0]).slice(0, 120) })
  for (const match of text.matchAll(INLINE)) if (match[1].split(':').slice(1).some((value) => /^\s*-?\d*[1-9]/.test(value) || isFixed(value.trim()))) set(match)
  for (const match of text.matchAll(SET)) if (isFixed(match[1] ?? match[2])) set(match)
  for (const match of text.matchAll(SET_TEXT)) if (problemsInStyle(match[2])) set(match)
  return problems
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: ENCODING }).split('\n').filter(Boolean)
/** `{files, except, raised, falseAlarms, known}` of ui-style.json. */
export const readConfig = () => JSON.parse(readFileSync(CONFIG, ENCODING))
/** Whether this check reads the file. */
export const isPage = (file, { files, except } = readConfig()) => new RegExp(files).test(file) && !new RegExp(except).test(file)
/** A source is read before its copies, so that a breach is told where it is mended. */
const SOURCE = /\/src\//
const filesOf = (config) => git('ls-files', '--cached', '--others', '--exclude-standard').filter((file) => isPage(file, config)).toSorted((one, other) => SOURCE.test(other) - SOURCE.test(one) || (one < other ? -1 : 1))

const totalOf = ({ known }, rule) => Object.values(known).reduce((sum, rules) => sum + (rules[rule] ?? 0), 0)
/** What is wrong with the counts against an earlier state of them: more is allowed than before, and `raised` does not say why. */
export function raisedUnsaid(before, now) {
  const more = Object.values(RULE).reduce((sum, rule) => sum + Math.max(0, totalOf(now, rule) - totalOf(before, rule)), 0)
  const old = (before.raised ?? []).map((one) => JSON.stringify(one))
  const said = (now.raised ?? []).filter((one) => !old.includes(JSON.stringify(one)) && one.why).reduce((sum, { by }) => sum + by, 0)
  return more > said ? [`scripts/ui-style.json allows ${more} more than before, and \`raised\` explains ${said}. Mend the new styles and take the old counts back. Only where the owner agreed: add {"by": ${more - said}, "why": "…"} to \`raised\`.`] : []
}
/** The newest committed states of the counts; a raise is told until it is said, also after its commit. */
const STATES = 20
const earlier = () => git('log', `-${STATES}`, '--format=%H', '--diff-filter=AM', '--', 'scripts/ui-style.json').map((commit) => JSON.parse(execFileSync('git', ['show', `${commit}:scripts/ui-style.json`], { cwd: ROOT, encoding: ENCODING })))

const COPIED_REGION = /^([ \t]*)\/\/ #region (\S+)\n[\s\S]*?^[ \t]*\/\/ #endregion \2$/gm
/**
 * `text` without what is a copy of a text that is read in another file: a breach there is one breach, and it is mended there. `copies` are
 * the whole files that a script writes and a test compares with their sources; `regions` holds the parts of the files
 * before it. Blank lines stay, so that each line keeps its number.
 */
export function withoutCopies(text, file, { copies = WHOLE_COPIES, regions = new Map() } = {}) {
  const blank = (copy) => copy.replace(/[^\n]+/g, '')
  if (copies.includes(file)) return blank(text)
  return text.replace(COPIED_REGION, (region, indent, name) => {
    const body = region.split('\n').map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line)).join('\n')
    const key = `${name}\n${body}`
    if (regions.has(key)) return blank(region)
    regions.set(key, true)
    return region
  })
}

/** @returns `{told, known}`: what is wrong in words, and the counts as they are now */
export function check(config = readConfig(), read = (file) => readFileSync(join(ROOT, file), ENCODING), files = filesOf(config), states = []) {
  const seen = new Map()
  const regions = new Map()
  const known = {}
  const told = []
  const alarms = config.falseAlarms ?? []
  const met = new Set()
  /** A style that looks like a breach and is none; each is named with its reason, and one that is no longer there has to go. */
  const isFalse = (file, { rule, text }) => {
    const alarm = alarms.find((one) => one.file === file && one.rule === rule && one.why && text.startsWith(`${one.selector} {`))
    if (alarm) met.add(alarm)
    return alarm !== undefined
  }
  for (const file of files) {
    const found = Map.groupBy(problemsIn(withoutCopies(read(file), file, { regions }), seen), ({ rule }) => rule)
    for (const rule of Object.values(RULE)) {
      const problems = (found.get(rule) ?? []).filter((problem) => !isFalse(file, problem))
      const before = config.known[file]?.[rule] ?? 0
      if (problems.length > 0) (known[file] ??= {})[rule] = problems.length
      if (problems.length > before) told.push([`${file}: ${rule}: ${problems.length}, at most ${before}. ${MEND[rule]}`, ...problems.map(({ line, text }) => `  ${file}:${line}  ${text}`)].join('\n'))
      if (problems.length < before) told.push(`${file}: ${rule}: only ${problems.length} left of ${before}. Run \`node scripts/ui-style.mjs --update\` and commit scripts/ui-style.json.`)
    }
  }
  for (const file of Object.keys(config.known)) if (!files.includes(file)) told.push(`${file} is gone. Run \`node scripts/ui-style.mjs --update\`, which lets a moved file keep its counts, and commit scripts/ui-style.json.`)
  for (const alarm of alarms) if (!met.has(alarm)) told.push(`scripts/ui-style.json: no ${alarm.rule} at ${alarm.file}: ${alarm.selector}. Take it out of \`falseAlarms\`.`)
  told.push(...new Set(states.flatMap((state) => raisedUnsaid(state, config))))
  return { told, known }
}

/** The check of this repository as it stands. */
export const checkRepository = () => check(undefined, undefined, undefined, earlier())

/**
 * The counts after a clean-up or a move. None is higher than before, but a new file may take over what the others lost, so that a file can
 * be moved, renamed or split. Which of two equal rules counts as the repeated one changes with the order of the files, so that moves freely.
 */
export function lowered(before, now) {
  const after = {}
  const spare = {}
  const files = new Set([...Object.keys(before), ...Object.keys(now)])
  const each = (act) => { for (const file of files) for (const rule of Object.values(RULE)) act(file, rule, before[file]?.[rule] ?? 0, now[file]?.[rule] ?? 0) }
  const put = (file, rule, count) => { if (count > 0) (after[file] ??= {})[rule] = count }
  each((file, rule, was, is) => { spare[rule] = (spare[rule] ?? 0) + Math.max(0, was - is); put(file, rule, Math.min(was, is)) })
  each((file, rule, was, is) => {
    if (is <= was || (Object.hasOwn(before, file) && rule !== RULE.repeat)) return
    const taken = Math.min(is - was, spare[rule])
    spare[rule] -= taken
    put(file, rule, was + taken)
  })
  return Object.fromEntries(Object.entries(after).toSorted(([one], [other]) => (one < other ? -1 : 1)))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--update')) {
    const config = readConfig()
    config.known = lowered(config.known, check(config).known)
    writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`)
  }
  const { told } = checkRepository()
  if (told.length > 0) {
    console.error(told.join('\n'))
    process.exitCode = 1
  }
}

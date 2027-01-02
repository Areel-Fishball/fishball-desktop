/** The check of the shared look (scripts/ui-style.mjs): each rule, what it lets through, counts that only fall, which files it reads, and the repository itself. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ROOT } from '../lib/dsh.mjs'
import { check, checkRepository, isPage, lowered, problemsIn, raisedUnsaid, RULE, withoutCopies } from '../ui-style.mjs'

const { color, size, edge, motion, own, repeat } = RULE

test('the repository keeps to the look, also against the earlier states of its counts', () => assert.deepEqual(checkRepository().told, []))

test('the pages, their sheets and the notice are read, and nothing else', () => {
  for (const file of [
    'apps/desktop/src/setup.html', 'apps/desktop/src/starting.html', 'apps/desktop/src/test-warning.html', 'apps/desktop/src/look.css', 'apps/desktop/src/updates.mjs', 'kernel/titlebar.css',
    'packages/local-dsh/src/client/LocalDshPage.tsx', 'packages/generic/src/client/look.ts', 'packages/generic/src/fish.ts',
  ]) assert.equal(isPage(file), true, file)
  for (const file of [
    'apps/desktop/test/updates.test.mjs', 'packages/generic/test/branding.test.ts', 'packages/generic/test/browser/generic.test.mjs', 'scripts/test/ui-style.test.mjs',
    'packages/local-dsh/src/host/child.ts', 'packages/local-dsh/src/host/copy.ts',
  ]) assert.equal(isPage(file), false, file)
})

/** What is told when `line` is put behind the first `after` of a real file, and the number of that line. */
function withLine(file, after, line) {
  const source = readFileSync(join(ROOT, file), 'utf8')
  const at = source.indexOf(after) + after.length
  assert.ok(at >= after.length, `${file} has no ${after}`)
  const { told } = check({ known: {} }, () => `${source.slice(0, at)}\n${line}${source.slice(at)}`, [file])
  return { told: told.join('\n'), place: `${file}:${source.slice(0, at).split('\n').length + 1}  ` }
}
for (const [what, rule, css] of [
  ['a raw colour', color, '.new { color: #123456 }'], ['a raw size', size, '.new { padding: 5px }'], ['a border on a filled area', edge, '.new { border: 1px solid var(--edge); background: var(--fill) }'],
]) test(`${what} in the style of a page is told with its file and line`, () => {
  for (const file of ['apps/desktop/src/setup.html', 'apps/desktop/src/test-warning.html']) {
    const { told, place } = withLine(file, '<style>', css)
    assert.ok(told.includes(`${file}: ${rule}: 1, at most 0`), told)
    assert.ok(told.includes(`${place}.new {`), told)
  }
})
for (const [what, style] of [
  ['a raw colour', "color: '#123456'"], ['a named colour', "color: 'red'"], ['a colour function', "color: 'rgb(0 0 0 / .1)'"], ['a raw size', 'padding: 5'], ['a raw size as text', "padding: '5px'"],
  ['a border on a filled area', "border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-base)'"],
]) test(`${what} in an inline style of a component is told with its file and line`, () => {
  const { told, place } = withLine('packages/local-dsh/src/client/LocalDshPage.tsx', '<div className={LOOK.line}>', `<p style={{ ${style} }} />`)
  assert.ok(told.includes(`${place}style={{`), told || 'nothing was told')
})

for (const [what, css, found] of [
  ['a colour by hand', '.a{color:#fff}', [color]], ['a colour function', '.a{background:rgb(0 0 0 / .1)}', [color]], ['a named colour', '.a{color:red}', [color]],
  ['a colour inside a mix of variables', '.a{color:light-dark(#000,var(--ink))}', [color]], ['a colour variable', '.a{color:var(--ink)}', []],
  ['a fallback inside a variable', '.a{color:var(--ink,#000)}', []], ['where a variable is defined', '.a{--ink:#000;--gap:4px}', []],
  ['a word that is no colour', '.a{color:transparent;background:url(red.png);animation-name:red}', []], ['a name in a variable', '.a{color:var(--red-strong)}', []],
  ['a text size', '.a{font-size:14px}', [size]], ['a corner', '.a{border-radius:.5rem}', [size]], ['a distance', '.a{margin:0 auto 1px}', [size]], ['a line height', '.a{line-height:20px}', [size]],
  ['no distance', '.a{margin:0 auto;padding:0px}', []], ['a distance from a variable', '.a{padding:calc(var(--gap) * 2)}', []], ['a width', '.a{width:20px}', []],
  ['a border on a filled area', '.a{border:1px solid var(--line);background:var(--fill)}', [edge]], ['a border on one side of it', '.a{border-left:2px solid var(--line);background:var(--fill)}', [edge]],
  ['a border alone', '.a{border:1px solid var(--line);background:none}', []], ['a filled area alone', '.a{border:0;background:var(--fill)}', []],
  ['a border nobody sees', '.a{border:1px solid transparent;background:var(--fill)}', []],
  ['hidden at once', '.a[data-shut]{display:none}', [motion]], ['hidden at once by a second class', '.a.shut{display:none}', [motion]], ['never shown', '.a{display:none}', []],
  ['hidden with a transition of its class', '.a{transition:var(--soft)} .a[data-shut]{opacity:0}', []],
  ['a style for one element', '#one{color:var(--ink)}', [own]], ['an inline style with a value', 'style={{ width: 20 }}', [own]], ['an inline style from data', 'style={{ width }}', []],
  ['a style set from a script', "row.style.padding = '4px'", [own]], ['a style text from a script', "row.style.cssText = 'top:0;color:#fff'", [own]], ['a style attribute', '<p style="color:red">', [own]],
  ['a script that sets a variable, measures or compares', "row.style.setProperty('--at', '4px'); row.style.height = `${high}px`; if (row.style.width === '4px') go()", []],
  ['the same rule twice', '.a{top:0;left:0;color:var(--ink)} .b{left:0;color:var(--ink);top:0}', [repeat]], ['two small ones alike', '.a{top:0;left:0} .b{top:0;left:0}', []],
  ['an inserted value', '`.a{color:${INK};padding:${gap(4)}}`', []], ['beside an inserted value', '`.a{color:${INK};padding:4px}`', [size]],
  ['an inserted class that moves', '`.${C.a}{transition:var(--soft)} .${C.a}[data-shut]{opacity:0}`', []],
  ['code that is no CSS', "const a = { color: '#fff', padding: '4px' }; if (a) { run: 1 }", []],
]) test(`the look: ${what}`, () => assert.deepEqual(problemsIn(css).map(({ rule }) => rule), found))

test('what is told names an insertion as it is written, on its own line', () => {
  assert.deepEqual(problemsIn('`.${C.a}{\ncolor:${x(\n1)}}\n.${C.b}{gap:${n} 4px}`'), [{ rule: size, line: 4, text: '.${C.b} { gap: ${n} 4px }' }])
})

const read = () => '.a{color:#fff}.b{color:#000}'
test('a count may stay, but not rise, and one that fell or whose file is gone has to be lowered', () => {
  const told = (known) => check({ known }, read, ['f']).told
  assert.deepEqual(told({ f: { [color]: 2 } }), [])
  const risen = told({ f: { [color]: 1 } })
  assert.equal(risen.length, 1)
  assert.match(risen[0], /2, at most 1\. Use a colour variable[\s\S]*f:1 {2}\.a/)
  assert.match(told({ f: { [color]: 3 } })[0], /--update/)
  assert.match(told({ f: { [color]: 2 }, g: {} })[0], /g is gone/)
})

test('a false alarm is named by its file, rule and selector with a reason, and one that is gone has to go', () => {
  const alarm = { file: 'a.js', rule: size, selector: '.a', why: 'a shape' }
  const told = (falseAlarms, css = '.a{gap:4px}.ab{gap:5px}') => check({ known: {}, falseAlarms }, () => css, ['a.js']).told.join('\n')
  assert.doesNotMatch(told([alarm]), /gap: 4px/)
  assert.match(told([alarm]), /gap: 5px/, 'only that selector')
  for (const wrong of [{ why: '' }, { file: 'b.js' }, { rule: color }, { selector: '.b' }]) assert.match(told([{ ...alarm, ...wrong }]), /gap: 4px[\s\S]*falseAlarms/, JSON.stringify(wrong))
  assert.match(told([alarm], '.ab{gap:5px}'), /no raw-size at a\.js: \.a\./)
})

/** Line 2 to 4 of a file: the region `look` with one breach. */
const region = (indent = '', value = '4px') => ['before', '// #region look', `.a{gap:${value}}`, '// #endregion look', 'after'].map((line) => indent + line).join('\n')
test('a copy is left out and keeps its lines, and a changed copy is read', () => {
  assert.equal(withoutCopies(region(), 'b.js', { copies: ['b.js'] }), '\n'.repeat(4))
  assert.equal(withoutCopies(region(), 'c.js', { copies: ['b.js'] }), region())
  const regions = new Map()
  const left = [region(), region('  '), region('  ', '5px')].map((text) => withoutCopies(text, 'a.js', { regions }))
  assert.deepEqual(left, [region(), '  before\n\n\n\n  after', region('  ', '5px')])
  const texts = { 'src/a.js': region(), 'b.js': region('  '), 'c.js': region('  ', '5px') }
  const { told, known } = check({ known: {} }, (file) => texts[file], Object.keys(texts))
  assert.deepEqual(known, { 'src/a.js': { [size]: 1 }, 'c.js': { [size]: 1 } })
  assert.match(told.join('\n'), /src\/a\.js:3[\s\S]*c\.js:3/)
})

test('--update never raises a count, and lets a file be moved or split with its counts', () => {
  assert.deepEqual(lowered({ f: { [size]: 2, [color]: 2 } }, { f: { [size]: 2, [color]: 3 }, g: { [size]: 1 } }), { f: { [size]: 2, [color]: 2 } })
  assert.deepEqual(lowered({ f: { [size]: 2 }, g: { [size]: 1 } }, { f: {}, g: { [size]: 3 } }), { g: { [size]: 1 } }, 'a clean-up pays for nothing new in another old file')
  assert.deepEqual(lowered({ f: { [size]: 3 } }, { f: { [size]: 1 }, part: { [size]: 2 } }), { f: { [size]: 1 }, part: { [size]: 2 } })
  assert.deepEqual(lowered({ f: { [size]: 3 } }, { moved: { [size]: 4, [color]: 1 } }), { moved: { [size]: 3 } })
})

test('a count raised by hand is refused until `raised` says how much and why', () => {
  const before = { known: { f: { [size]: 2 } }, raised: [{ by: 9, why: 'long ago' }] }
  const now = (...raised) => raisedUnsaid(before, { known: { f: { [size]: 4 } }, raised: [...before.raised, ...raised] })
  assert.match(now()[0], /allows 2 more than before, and `raised` explains 0/)
  assert.equal(now({ by: 1, why: 'agreed' }).length, 1)
  assert.equal(now({ by: 2 }).length, 1, 'without a reason')
  assert.deepEqual(now({ by: 2, why: 'agreed' }), [])
  assert.match(check({ known: { f: { [color]: 2 } } }, read, ['f'], [{ known: { f: { [color]: 1 } } }]).told[0], /allows 1 more than before/)
})

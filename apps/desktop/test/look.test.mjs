/** The look of what the app draws itself: its pages, the notice of an update and the room for the window controls. Read as text, without Electron. */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { appPaths } from '../src/paths.mjs'
import { pageFor } from '../src/setup.mjs'
import { createUpdates } from '../src/updates.mjs'

const SRC = new URL('../src/', import.meta.url)
const read = (url) => readFileSync(url, 'utf8')
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '')
const LOOK = read(new URL('look.css', SRC))
const PAGES = ['setup.html', 'starting.html', 'test-warning.html'].map((name) => ({ name, text: withoutComments(read(new URL(name, SRC))) }))

const found = (text, pattern) => [...new Set([...text.matchAll(pattern)].map(([, name]) => name))]
const variablesUsed = (text) => found(text, /var\(\s*(--[\w-]+)/g)
const variablesIn = (css) => found(withoutComments(css), /(?<![\w-])(--[\w-]+)\s*:/g)
const classesIn = (css) => found([...withoutComments(css).matchAll(/([^{};]+)\{/g)].map(([, selector]) => selector).join('\n'), /\.([a-z][\w-]*)/gi)
const classesNamed = (html) => found(html, /\sclass="([^"]*)"/g).flatMap((names) => names.split(/\s+/))
const unknown = (names, known) => names.filter((name) => !known.includes(name))
/** The directives of the page's one policy. */
function policyOf(html) {
  const policies = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/g)]
  assert.equal(policies.length, 1)
  return Object.fromEntries(policies[0][1].split(';').map((part) => part.trim().split(/\s+/)).map(([name, ...sources]) => [name, sources]))
}

for (const { name, text } of PAGES) test(`${name} has the shared look, and may load nothing else`, () => {
  const sheets = [...text.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(([link]) => /href="([^"]*)"/.exec(link)[1])
  assert.equal(sheets.length, 1)
  assert.doesNotMatch(sheets[0], /^(\/|[a-z]+:)/i, 'a relative link')
  assert.equal(new URL(sheets[0], new URL(name, SRC)).href, new URL('look.css', SRC).href)
  const policy = policyOf(text)
  assert.deepEqual(policy['default-src'], ["'none'"])
  assert.deepEqual(policy['script-src'], ["'unsafe-inline'"])
  assert.ok(policy['style-src'].includes("'self'"))
  assert.deepEqual(unknown(policy['style-src'], ["'self'", "'unsafe-inline'"]), [])
})

test('every variable of the pages and of their sheet is defined', () => {
  assert.deepEqual(unknown(variablesUsed(LOOK), variablesIn(LOOK)), [])
  for (const { name, text } of PAGES) {
    const styles = [...text.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(([, css]) => css).join('\n')
    assert.deepEqual(unknown(variablesUsed(text), [...variablesIn(LOOK), ...variablesIn(styles)]), [], name)
  }
})

const KINDS = ['preparing', 'downloading', 'checking', 'error', 'offline', 'unfit', 'package', 'space', 'folder', 'none', 'unread', 'shell', 'done']
test('every class of the pages and their buttons is in the shared sheet', () => {
  for (const { name, text } of PAGES) {
    assert.ok(classesNamed(text).length > 0, name)
    assert.deepEqual(unknown(classesNamed(text), classesIn(LOOK)), [], name)
  }
  // The download page gets its kinds of buttons from setup.mjs.
  const pages = KINDS.flatMap((kind) => [true, false].flatMap((test) => [true, false].map((canKeep) => pageFor({ kind, test, version: '1.5.0', done: 0, total: 1 }, { language: 'en', canKeep }))))
  const kinds = [...new Set(pages.flatMap(({ buttons }) => buttons.map(({ kind }) => kind)))].filter(Boolean)
  assert.ok(kinds.includes('main'))
  assert.deepEqual(unknown(kinds, classesIn(LOOK)), [])
})

test('every class that the script of the download page sets is in the shared sheet or, for its own change of text, on the page', () => {
  const names = found(PAGES[0].text, /className\s*[:=]\s*['"`]([^'"`$]*)/g).flatMap((text) => text.split(/\s+/)).filter(Boolean)
  assert.ok(names.includes('button'))
  assert.deepEqual(unknown(names, [...classesIn(LOOK), ...classesIn(PAGES[0].text)]), [])
})

test('every button of the pages has the shared class', () => {
  for (const { name, text } of PAGES) for (const [tag] of text.matchAll(/<(?:button|a)\b[^>]*>/g)) assert.ok(classesNamed(tag).includes('button'), `${name}: ${tag}`)
  const made = PAGES[0].text.split('\n').filter((line) => /createElement\(['"](a|button)['"]\)/.test(line))
  assert.ok(made.length > 0)
  for (const line of made) assert.match(line, /className: ['"`]button[ '"`]/)
})

test('the values of the window controls are defined in the page\'s own rule', () => {
  const css = withoutComments(read(new URL('../../../kernel/titlebar.css', import.meta.url)))
  const used = variablesUsed(css).filter((name) => name.startsWith('--shell-'))
  assert.ok(used.length > 0)
  assert.deepEqual(unknown(used, variablesIn(/(?:^|\})\s*html\s*(\{[^}]*\})/.exec(css)[1])), [])
})

/** The notices of an app that finds a newer one and cannot save it, as their pages. */
async function notices(t, folder) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-look-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = { ...appPaths({ HOME: home }, undefined, 'linux') }
  // macOS takes an app from any place with this name, and Electron's own updater brings the file.
  const appFolder = join(home, 'x.app/Contents/').replaceAll('\\', '/')
  mkdirSync(join(appFolder, 'src'), { recursive: true })
  mkdirSync(paths.root, { recursive: true })
  writeFileSync(join(appFolder, 'src/update-worker.mjs'), "process.send({ kind: 'current' }, () => process.exit(0))")
  const urls = []
  class WebContentsView {
    webContents = Object.assign(new EventEmitter(), { loadURL: async (url) => { urls.push(url) }, close() {} })
    setVisible() {}
    setBackgroundColor() {}
    setBounds() {}
  }
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, getContentBounds: () => ({ width: 1000 }), contentView: { addChildView() {}, removeChildView() {} }, webContents: { executeJavaScript: async () => 'en' } })
  const autoUpdater = Object.assign(new EventEmitter(), { setFeedURL() {}, checkForUpdates() { this.emit('error', Object.assign(new Error('refused'), { code: 'EACCES', syscall: 'mkdir', path: folder })) } })
  const list = { format: 1, version: '1.7.0', build: 'b'.repeat(16), file: 'x.zip', integrity: 'sha512-eA==', size: 1 }
  const electron = {
    app: { getVersion: () => '1.6.0', getLocale: () => 'en' }, autoUpdater, WebContentsView,
    session: { defaultSession: { fetch: async () => Response.json(list), resolveProxy: async () => 'DIRECT' } },
  }
  t.mock.method(console, 'error', () => {})
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' })
  let updates
  try { updates = createUpdates({ electron, paths, appFolder, build: 'a'.repeat(16), builds: 'http://127.0.0.1:1/', getWindow: () => window }) } finally { Object.defineProperty(process, 'platform', platform) }
  t.after(() => updates.stop())
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  await updates.begin({ id: '1.6.0_1.6.0', dsh: '0.4.0' }, undefined, Promise.resolve())
  t.mock.timers.tick(5_000)
  for (let i = 0; urls.length === 0 && i < 400_000; i++) await new Promise(setImmediate)
  paths.root = folder
  await updates.steps.download()
  return urls
}
const START = 'data:text/html;charset=utf-8,'
const buttonsOf = (html) => [...html.matchAll(/<a href="fishball-notice:(\w+)" class="([^"]*)">([^<]*)<\/a>/g)].map(([, ...button]) => button)
/** The one element inside the notice's body, which may have no tag of its own. */
function boxOf(html) {
  const body = /<\/style>\s*(?:<\/head>\s*)?(?:<body\b[^>]*>)?([\s\S]*?)(?:<\/body>\s*(?:<\/html>)?)?\s*$/.exec(html)[1].trim()
  const [, tag, attributes, content] = /^<([a-z]+)\b([^>]*)>([\s\S]*)<\/\1>$/.exec(body) ?? assert.fail(`not one element: ${body}`)
  // With a second element of the same name the first one's end would be inside what was read.
  assert.doesNotMatch(content, new RegExp(`</?${tag}\\b`), 'one element')
  return { tag, attributes, content }
}
/** The fills and corners that the page's sheet gives an element with this tag and these classes. */
function boxStylesOf(html, tag, classes) {
  const css = withoutComments(/<style>([\s\S]*?)<\/style>/.exec(html)[1])
  const names = [tag, '*', ...(tag === 'html' ? [':root'] : []), ...classes.map((name) => `.${name}`)]
  const meant = (selector) => { const parts = selector.trim().split(/[\s>+~]+/).at(-1).match(/[.:]?[\w-]+|\*/g) ?? []; return parts.length > 0 && parts.every((part) => names.includes(part)) }
  return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(([, selectors]) => selectors.split(',').some(meant))
    .flatMap(([, , rules]) => rules.split(';')).map((rule) => rule.trim()).filter((rule) => /^(background|border(-\w+)*-radius)[\w-]*\s*:/.test(rule))
}

test('the notice of an update is a page that loads nothing, with the shared look in it', async (t) => {
  const folder = '/a<b onclick="x">&amp;</b><script>'
  const urls = await notices(t, folder)
  assert.equal(urls.length, 3, 'a newer app, its download, and what went wrong')
  const pages = urls.map((url) => { assert.ok(url.startsWith(START)); return decodeURIComponent(url.slice(START.length)) })
  for (const html of pages) {
    assert.ok(html.includes(LOOK), 'the text of look.css')
    assert.doesNotMatch(html, /<(script|link|img|iframe|object|embed)\b|\ssrc=|@import|url\(|\son\w+="/i)
    const policy = policyOf(html)
    assert.deepEqual(policy['default-src'], ["'none'"])
    assert.deepEqual(policy['style-src'], ["'unsafe-inline'"])
    assert.deepEqual(Object.keys(policy).toSorted(), ['default-src', 'style-src'], 'nothing else is allowed, and no script')
    assert.deepEqual(unknown(classesNamed(html), classesIn(LOOK)), [])
    assert.deepEqual(unknown(variablesUsed(html), variablesIn(LOOK)), [])
    assert.doesNotMatch(html, /\sstyle=/, 'every style is in the sheet')
    for (const tag of ['html', 'body']) {
      const own = classesNamed(new RegExp(`<${tag}\\b[^>]*>`).exec(html)?.[0] ?? '')
      assert.ok(!own.includes('fades'), `${tag} does not fade`)
      assert.deepEqual(boxStylesOf(html, tag, own), [], `${tag} is no box, as its fill would cover the whole view, square corners too`)
    }
    const { tag, attributes, content } = boxOf(html)
    assert.ok(classesNamed(attributes).includes('fades'))
    assert.deepEqual(boxStylesOf(html, tag, classesNamed(attributes)).toSorted(), ['background: var(--fill)', 'border-radius: var(--radius)'])
    assert.equal(content.match(/role="status"/g)?.length, 1, 'the text is in the box')
    assert.equal(buttonsOf(content).length, buttonsOf(html).length, 'and so are the buttons')
    assert.equal(buttonsOf(html).length, html.match(/<(a|button)\b/g).length, 'every button only tells the app')
  }
  // What `fades` does when a page appears.
  assert.match(LOOK, /^\.fades \{ transition: var\(--fade\) \}$/m)
  assert.match(LOOK, /@starting-style \{ \.fades \{ opacity: 0 \} \}/)
  assert.deepEqual(pages.map(buttonsOf), [
    [['close', 'button', 'Later'], ['download', 'button main', 'Download Update']],
    [['close', 'button', 'Close']],
    [['close', 'button', 'Later'], ['page', 'button main', 'Open Download Page']],
  ])
  const text = /role="status">(.*?)<\/div>/.exec(pages[2])[1]
  assert.doesNotMatch(text, /[<>"]/)
  assert.equal(text.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code)), `Fishball Desktop: Cannot write to ${folder}`)
})

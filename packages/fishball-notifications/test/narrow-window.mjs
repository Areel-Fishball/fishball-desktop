/**
 * The head of a chat in the smallest window, and in full screen: no control may lie on another or under the window's buttons. One window.
 * Runs in packages/fishball-notifications/test of a checkout with the packaged app and its kernel.
 *
 *   node_modules/.bin/node packages/fishball-notifications/test/narrow-window.mjs <folder for the pictures>
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { startApp, waitFor } from './real-app.mjs'

const [folder] = process.argv.slice(2)
if (!folder) { console.error('usage: narrow-window.mjs <folder for the pictures>'); process.exit(2) }
mkdirSync(folder, { recursive: true })
const mac = process.platform === 'darwin'
const app = await startApp()
const window = 'const window = electron.BrowserWindow.getAllWindows()[0]; '

/** Every control in the top 60 px that is drawn, whether something else lies on its middle, and which boxes meet. */
const head = () => app.inPage(`
  const items = [...document.querySelectorAll('button, a[href], [role=button], [role=tab]')].map((element) => ({ element, box: element.getBoundingClientRect() }))
    .filter(({ element, box }) => box.width > 0 && box.height > 0 && box.top < 60 && box.bottom > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
  const label = (element) => (element.getAttribute('aria-label') || element.title || element.textContent || element.localName).trim().slice(0, 40)
  const covered = items.filter(({ element, box }) => { const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2); return !hit || !(element.contains(hit) || hit.contains(element)) }).map(({ element }) => label(element))
  const meet = items.flatMap((a, at) => items.slice(at + 1).filter((b) => !a.element.contains(b.element) && !b.element.contains(a.element)
    && Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 2 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 2).map((b) => label(a.element) + ' and ' + label(b.element)))
  return { width: innerWidth, opener: !!document.querySelector('[data-shell-leading] [data-sidebar-opener]')?.getClientRects().length, covered, meet, items: items.map(({ element, box }) => ({ label: label(element), left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top) })) }`)

let failed = false
async function look(name, underButtons) {
  await sleep(1_500)
  const picture = await app.inMain(`${window}return (await window.webContents.capturePage()).toPNG().toString('base64')`)
  if (picture) writeFileSync(join(folder, `${name}.png`), Buffer.from(picture, 'base64'))
  const { width, opener, covered, meet, items } = await head()
  const under = underButtons ? items.filter(({ left, top }) => left < 76 && top < 34).map(({ label }) => label) : []
  const problems = [...covered.map((item) => `${item} is covered`), ...meet.map((item) => `${item} lie on each other`), ...under.map((item) => `${item} is under the window's buttons`)]
  if (problems.length > 0) failed = true
  console.log(`${problems.length > 0 ? 'FAIL' : 'ok  '} ${name}: ${width} px, ${items.length} controls, opener ${opener ? 'shown' : 'not shown'}${problems.map((item) => `\n     ${item}`).join('')}`)
  console.log(`     ${items.map(({ label, left, right }) => `${label} ${left}-${right}`).join(' | ')}`)
}

try {
  await (await app.connect()).ready()
  await app.say()
  await waitFor('the head of the chat', async () => (await head()).items.length > 1, 30_000)
  await look('wide', mac)
  await app.inMain(`${window}const [width, height] = window.getMinimumSize(); window.setSize(width, height)`)
  await waitFor('the narrow window', async () => (await head()).opener, 15_000)
  await look('narrow', mac)
  await app.inMain(`${window}window.setFullScreen(true)`)
  await sleep(3_000)
  await look('full-screen', false)
  await app.inMain(`${window}window.setFullScreen(false)`)
  await sleep(3_000)
} finally { await app.stop() }
assert.ok(!failed, 'controls lie on each other')

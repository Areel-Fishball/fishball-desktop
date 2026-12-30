/** The packaged app's window: which links leave it, and what happens when its page ends. Needs `npm run package:mac`. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { startApp, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'

/** A page in the side browser that tries to open a tab all the time, and hides that it does so. */
const GREEDY = `<body style="margin:0"><a href="https://frame.example/clicked" target="_blank" style="display:block;height:100vh">link</a>
  <script>setInterval(() => window.open('https://frame.example/unasked', '_blank', Math.random() < .5 ? 'noreferrer' : ''), 100)</script>`

test('a web page in a frame opens no link that nobody pressed, and a page that ended comes back', async (t) => {
  const site = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(GREEDY) })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  t.after(() => { site.closeAllConnections(); site.close() })
  const app = await startApp()
  t.after(() => app.stop())
  await (await app.connect()).ready()
  await app.inMain('globalThis.opened = []; electron.shell.openExternal = async (url) => { opened.push(url) }')
  const opened = () => app.inMain('return opened.splice(0)')
  const send = (...events) => app.inMain(`const { webContents } = electron.BrowserWindow.getAllWindows()[0]; webContents.focus(); for (const event of ${JSON.stringify(events)}) webContents.sendInputEvent(event)`)
  const click = async (x, y) => {
    await send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    // As a finger does. The page moves its focus meanwhile.
    await sleep(80)
    await send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  }

  // Fishball's page with the side browser's kind of frame.
  await app.inPage(`document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:200px auto auto 400px;z-index:99999;background:white">'
    + '<a id="own-link" href="https://own.example/link" target="_blank" rel="noopener noreferrer" style="display:block;width:200px;height:40px">own</a>'
    + '<button id="own-button" style="display:block;width:200px;height:40px">own</button>'
    + '<iframe id="site" style="border:0;width:200px;height:100px" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms" src="http://localhost:${site.address().port}/"></iframe></div>');
    document.getElementById('own-button').onclick = () => window.open('https://own.example/button', '_blank', 'noopener,noreferrer')`)
  await sleep(1_500)
  assert.deepEqual(await opened(), [], 'nothing was pressed')

  await app.inPage(`document.querySelector('[data-composer-input]').focus()`)
  for (const keyCode of 'hello') {
    await send({ type: 'keyDown', keyCode }, { type: 'char', keyCode }, { type: 'keyUp', keyCode })
    await sleep(300)
  }
  assert.match(await app.inPage(`return document.querySelector('[data-composer-input]').textContent + (document.querySelector('[data-composer-input]').value ?? '')`), /hello/)
  assert.deepEqual(await opened(), [], 'the user typed into Fishball')

  await click(500, 220)
  await sleep(500)
  assert.deepEqual(await opened(), ['https://own.example/link'])
  await click(500, 260)
  await sleep(500)
  assert.deepEqual(await opened(), ['https://own.example/button'])
  // Electron does not report a click in a frame that has a process of its own, so nothing opens there. In one of Fishball's origin it does.
  await app.inPage(`const page = new Blob(['<a href="https://preview.example/link" target="_blank" style="display:block;height:100vh">link</a>'], { type: 'text/html' });
    const frame = document.getElementById('site'); frame.id = 'preview'; frame.src = URL.createObjectURL(page)`)
  await sleep(500)
  await click(500, 330)
  await sleep(500)
  assert.deepEqual(await opened(), ['https://preview.example/link'])

  await app.inMain('electron.BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer()')
  await waitFor('the page has ended', () => /the page ended: /.test(app.log()))
  await waitFor('the page is back', () => app.inMain('return !electron.BrowserWindow.getAllWindows()[0].webContents.isCrashed()'))
  await sleep(500)
  await (await app.connect()).ready()
})

/** The first start of the packaged app, without a kernel: what its window says, and its buttons. Needs `npm run package:mac` and `npm run package:kernel`. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { startApp, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'
import { kernelRegistry, packedKernel, packedPair, pinnedId, pinnedKernel } from '../../scripts/lib/kernel-registry.mjs'

/** Set to a folder to keep pictures of each page. */
const { SCREENSHOTS } = process.env
if (SCREENSHOTS) mkdirSync(SCREENSHOTS, { recursive: true })
const version = pinnedKernel()

test('a download that breaks, a second try, and a kernel that is downloaded again', async (t) => {
  const registry = await kernelRegistry(packedPair())
  t.after(() => registry.close())
  let app
  t.after(() => app?.stop())
  const open = async (home) => {
    app = await startApp({ home, kernel: false, language: 'zh-CN', env: { FISHBALL_REGISTRY: registry.url } })
    await app.connectMain()
  }
  // The app's own page lies over the window's until Fishball is there.
  const COVER = 'electron.BrowserWindow.getAllWindows()[0]?.contentView.children.find((view) => view.webContents)'
  const inPage = (source) => app.inMain(`return await ${COVER}?.webContents.executeJavaScript(${JSON.stringify(source)})`)
  const isGone = () => waitFor('the download page is gone', () => app.inMain(`return ${COVER} === undefined`))
  const text = () => inPage('document.body.innerText').catch(() => '')
  const says = (pattern, timeout) => waitFor(String(pattern), async () => pattern.test(await text() ?? ''), timeout)
  const press = (label) => inPage(`[...document.querySelectorAll('button, a')].find((item) => item.innerText.trim() === ${JSON.stringify(label)}).click()`)
  const picture = async (name) => {
    if (SCREENSHOTS) writeFileSync(join(SCREENSHOTS, `first-start-${name}.png`), Buffer.from(await app.inMain(`return (await ${COVER}.webContents.capturePage()).toPNG().toString('base64')`), 'base64'))
  }

  registry.hang = 'half'
  await open()
  await says(/下载暂停[^]*重试/, 120_000)
  await picture('error')
  assert.ok(!existsSync(app.paths.currentFile))
  registry.hang = undefined
  registry.speed = 4e6
  await press('重试')
  await says(/正在下载 Fishball[^]*\d+ \/ \d+ MB/, 60_000)
  await picture('downloading')
  registry.speed = undefined
  await says(/正在安装和检查/, 300_000)
  await picture('checking')
  await says(/下载好了/, 120_000)
  await isGone()
  await (await app.connect()).ready()
  assert.equal(JSON.parse(readFileSync(app.paths.currentFile, 'utf8')).current, pinnedId())
  const { home, paths } = app
  await app.stop({ keep: true })

  // As the menu item leaves it. The one that is there can still be used.
  writeFileSync(paths.againFile, '{}')
  registry.speed = 1e6
  registry.kernels[version] = packedKernel(version)
  await open(home)
  await says(/继续用现有的/, 60_000)
  await picture('again')
  await press('继续用现有的')
  await isGone()
  await (await app.connect()).ready()
  assert.ok(!existsSync(paths.againFile))
  assert.deepEqual(readdirSync(paths.runtimes).filter((name) => /^\d/.test(name)), [pinnedId()])
})

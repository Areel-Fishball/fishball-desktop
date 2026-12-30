/**
 * The first download of a kernel and its updates in the packaged app, against a registry on this computer.
 * Needs `npm run package:mac` and `npm run package:kernel`. Each chain goes through several starts of one home, so that nothing is installed twice.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { board, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'
import { attach, chain, expectIntact, readJson, running, STAGE_TIMEOUT_MS, work } from './harness.mjs'
import { OLD, packRegistry } from './registry.mjs'

const SHELL_NOTICE = /New Fishball version requires a newer Fishball Desktop app/
const isKernel = (name) => /^\d/.test(name)
/** The search after the start has had its answer, and time to act on it. Call `start` with it. */
async function searched(registry) {
  await waitFor('a search', () => registry.asked > 0, 60_000)
  await sleep(3_000)
}
let packed

describe('kernel updates in the packaged app', { concurrency: 3 }, () => {
  before(() => { packed = packRegistry() })
  after(() => packed.close())

  test('the first download, an upgrade, a restart, and a version that only starts without the user\'s plugins', async (t) => {
    const registry = await packed.serve()
    const updated = `2.0.0_${OLD.kernel}`
    await chain(t, async (home, start) => {
      let app = await start(registry)
      let report = await running(home, app.since)
      assert.deepEqual([report.core, report.kernel], [OLD.core, OLD.kernel])
      t.diagnostic(`the first start with its download: page in ${app.seconds.toFixed(1)} s`)
      await app.quit()
      registry.offer('core')
      const downloads = registry.files.length
      app = await start(registry)
      t.diagnostic(`the second start: page in ${app.seconds.toFixed(1)} s`)
      await work(app, 'First project')
      // Every page made from here on, which is the notice.
      await app.inMain(`globalThis.focused = 0; electron.app.on('web-contents-created', (_event, contents) => contents.on('focus', () => { focused++ }))`)
      const notice = await waitFor('the update is ready', app.notice, STAGE_TIMEOUT_MS)
      t.diagnostic(`found, installed and checked ${((Date.now() - app.since) / 1000).toFixed(0)} s after the start`)
      assert.match(notice, /Fishball 2\.0\.0 \(kernel [\d.]+\) is ready[^]*Later[^]*Restart to Apply Update/)
      assert.deepEqual(registry.files.slice(downloads), ['fishball-core/-/fishball-core-2.0.0.tgz'], 'a new core needs no other download')
      assert.equal(await app.inMain('return focused'), 0, 'the notice takes no focus')
      const dialog = await app.checkForUpdates()
      assert.match(dialog.message, new RegExp(`^Fishball ${OLD.core}, DSH ${report.dsh}, app `))
      assert.match(dialog.detail, /2\.0\.0 \(kernel [\d.]+\) is ready/)
      assert.deepEqual(dialog.buttons, ['Restart to Apply Update', 'Later'])
      assert.equal((await running(home, app.since)).core, OLD.core, 'nothing changes before the restart')

      rmSync(join(app.paths.userData, 'DevToolsActivePort'))
      const restarted = Date.now()
      await app.clickNotice('a.main')
      app.main.close() // an app that is being debugged does not end
      await waitFor('the app has quit', () => app.child.exitCode !== null, 30_000)
      const page = await attach(home)
      try {
        await waitFor('Fishball is ready', () => page.inPage(`return document.documentElement.hasAttribute('data-fishball-session') && !!document.querySelector('[data-composer-input]')`), 60_000)
        t.diagnostic(`from the click to the new version: ${((Date.now() - restarted) / 1000).toFixed(1)} s`)
        report = await running(home, restarted)
        assert.deepEqual([report.core, report.kernel], ['2.0.0', OLD.kernel])
        await expectIntact(home, page, [], report)
        // The app looks at the page five times a second. Quitting before it has seen it would be a start that was cut short.
        await waitFor('the app sees that it is ready', () => readJson(app.paths.currentFile).ready, 10_000)
      } finally { await page.quit() }
      await app.quit() // ends the watch, which also looks at every program that ran
      assert.deepEqual(readJson(app.paths.currentFile), { current: updated, ready: true, data: updated })

      app = await start(registry)
      const { paths } = app
      report = await running(home, app.since)
      assert.equal(report.core, '2.0.0')
      await expectIntact(home, app, ['First project'], report)
      await work(app, 'Second project')
      await waitFor('only the new kernel is left', () => readdirSync(paths.runtimes).filter(isKernel).join() === updated)
      await app.quit()
      const files = registry.files.length

      // The state is lost: what is there is used again, without a download and without a network.
      writeFileSync(paths.currentFile, '{"current": "2.0')
      app = await start()
      assert.equal((await running(home, app.since)).core, '2.0.0')
      assert.equal(registry.files.length, files)
      await expectIntact(home, app, ['First project', 'Second project'], await running(home, app.since))
      await app.quit()

      // Then both are new. This core passes its checks, and breaks with what the user has added.
      registry.offer('breaksWithPlugins')
      app = await start(registry)
      await waitFor('the update is ready', app.notice, STAGE_TIMEOUT_MS)
      await app.quit()
      app = await start(registry)
      t.diagnostic(`a start without the user's plugins: page in ${app.seconds.toFixed(1)} s`)
      assert.match(await waitFor('a notice', app.notice), /Third-party plugins disabled/)
      assert.deepEqual(readJson(paths.currentFile), { current: '2.0.1_2.0.0', ready: false, data: '2.0.1_2.0.0' })
      const names = (await board(app)).projects.map(({ name }) => name)
      assert.ok(['First project', 'Second project'].every((name) => names.includes(name)), 'the data is kept')
      await app.quit()
    })
  })

  test('versions that this app must refuse, and a download that is cut short', async (t) => {
    const registry = await packed.serve()
    await chain(t, async (home, start) => {
      let app = await start(registry)
      await app.quit()
      registry.offer('needsNewerApp')
      registry.files.length = 0
      app = await start(registry)
      const { paths } = app
      const kernels = () => readdirSync(paths.runtimes).filter((name) => (isKernel(name) && name !== OLD.id) || name.startsWith('.'))
      const next = (pattern) => waitFor(String(pattern), async () => pattern.test(await app.notice() ?? ''), STAGE_TIMEOUT_MS)
      await next(SHELL_NOTICE) // it needs a newer app
      assert.equal(registry.files.length, 0, 'nothing is downloaded')
      assert.match((await app.checkForUpdates()).detail, SHELL_NOTICE)
      await app.clickNotice('a')

      registry.offer('damaged')
      assert.match((await app.checkForUpdates()).detail, /2\.0\.3 .*is being downloaded/)
      await next(/2\.0\.3 .*was not installed: its download did not pass the checks/)
      assert.equal(readJson(paths.failedFile)[`2.0.3_${OLD.kernel}`].reason, 'package')
      await app.clickNotice('a')

      registry.offer('computerUse') // switches computer use on again
      await app.checkForUpdates()
      await next(SHELL_NOTICE)
      assert.equal(readJson(paths.failedFile)[`2.0.2_${OLD.kernel}`].reason, 'unfit')
      assert.match(readFileSync(paths.updateLog, 'utf8'), /computer use has another row: synthetic-renamed/)

      registry.offer('missingPart') // DSH would start it without its Task Board
      await app.checkForUpdates()
      await waitFor('the check fails', () => readJson(paths.failedFile)[`2.0.4_${OLD.kernel}`], STAGE_TIMEOUT_MS)
      assert.match(readFileSync(paths.updateLog, 'utf8'), /DSH switched off .*fishball-taskboard/)
      await waitFor('the partial folder is removed', () => kernels().length === 0)
      assert.equal((await running(home, app.since)).core, OLD.core)
      await app.quit()

      const files = registry.files.length
      app = await start(registry)
      await searched(registry)
      assert.equal(await app.notice(), undefined, 'told once')
      assert.equal(registry.files.length, files, 'not downloaded again')

      registry.offer('kernel')
      registry.hang = 'files'
      await app.checkForUpdates()
      await waitFor('the download has begun', () => registry.files.length > files, 120_000)
      const { seconds } = await app.quit()
      assert.ok(seconds < 15, `quits during a download in ${seconds} s`)
      assert.equal(kernels().length, 1, 'a partial folder')
      assert.equal(readJson(paths.currentFile).current, OLD.id)
      registry.offer()
      app = await start(registry)
      assert.equal((await running(home, app.since)).core, OLD.core)
      await waitFor('the partial folder is removed', () => kernels().length === 0)
      await app.quit()
    })
  })

  test('starts at once while the registry hangs or is offline', async (t) => {
    const registry = await packed.serve()
    await chain(t, async (home, start) => {
      let app = await start(registry, { language: 'zh-CN' })
      await app.quit()
      registry.hang = 'metadata'
      app = await start(registry, { language: 'zh-CN' })
      t.diagnostic(`with a registry that hangs: page in ${app.seconds.toFixed(1)} s`)
      assert.equal((await running(home, app.since)).core, OLD.core)
      await sleep(6_000) // the search has begun
      await app.quit()
      app = await start(undefined, { language: 'zh-CN' })
      t.diagnostic(`offline: page in ${app.seconds.toFixed(1)} s`)
      await sleep(8_000)
      assert.equal(await app.notice(), undefined, 'no notice about the network')
      const { message, detail } = await app.checkForUpdates()
      assert.match(message, new RegExp(`^Fishball ${OLD.core}，DSH `))
      assert.match(detail, /更新未完成/)
      await app.quit()
    })
  })
})

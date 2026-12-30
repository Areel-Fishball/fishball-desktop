/**
 * Computer use stays off in the packaged app, in new and old profiles, with and without fishball-generic, and Fishball
 * still chats. Looks only at the app's own processes: another DSH on this Mac may use the same folders.
 * Needs `npm run package:mac`.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createProject, startApp, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'
import { detachedFrom, listProcesses, ownFolders, treeOf } from '../../apps/desktop/src/processes.mjs'
import { ROOT } from '../../scripts/lib/dsh.mjs'
import { installedKernel, pinnedKernel } from '../../scripts/lib/kernel-registry.mjs'

/** DSH's helper used to start about 8 seconds after the app. */
const WATCH_MS = 65_000
const folders = ownFolders(join(await installedKernel(pinnedKernel()), 'node_modules'))
/** The helper, its sockets and locks, and the folder it copies itself to. */
const TRACE = /dsh-cua-native|\/dsh-cua-\d+\/|DeepSeek Harness\/Computer Use/
/** What DSH tells a model about computer use, and its tool. */
const INSTRUCTIONS = /\bcua(?![a-z])/i

const { dsh, ...manifest } = JSON.parse(readFileSync(join(ROOT, 'kernel/profile.json'), 'utf8'))
const shipped = dsh.profile.bundles
/** The manifest that an earlier build left behind. */
const older = (bundles) => ({ ...manifest, dsh: { profile: { bundles } }, fishballDesktop: { seen: shipped } })
const withoutGeneric = shipped.filter((name) => name !== 'fishball-generic')
/** Even a user who asked for it: DSH reads this patch after those of the plugins. */
const ASKED_FOR = '- { id: ui-cua, disabled: false }\n- { id: cua-runtime, disabled: false }\n'

/** Paths of the files and sockets that these processes have open. */
const openFiles = (pids) => new Promise((done) => {
  // lsof also exits with 1 when one of the processes has just ended.
  execFile('/usr/sbin/lsof', ['-nP', '-F', 'n', '-p', pids.join()], { maxBuffer: 64 * 1024 * 1024 }, (_error, stdout) => done(stdout.split('\n').filter((line) => line[0] === 'n')))
})

const scenarios = {
  'new profile, fishball-generic on': { product: 'Fishball Desktop' },
  'old profile that asks for it, fishball-generic on': { bundles: older(shipped), patch: ASKED_FOR, product: 'Fishball Desktop' },
  'new profile, fishball-generic taken out': { bundles: older(withoutGeneric), product: 'DeepSeek Harness' },
  'old profile that asks for it, fishball-generic taken out': { bundles: older(withoutGeneric), patch: ASKED_FOR, product: 'DeepSeek Harness' },
}

describe('computer use is off', { concurrency: 2 }, () => {
  for (const [name, { product, ...options }] of Object.entries(scenarios)) {
    test(name, async (t) => {
      const since = Math.floor(Date.now() / 1000) * 1000
      const app = await startApp(options)
      t.after(() => app.stop())
      const traces = new Set()
      let looks = 0
      let stop = false
      const watching = (async () => {
        while (!stop) {
          const processes = await listProcesses()
          const ours = [...treeOf(processes, app.child.pid), ...detachedFrom(processes, folders, since)]
          for (const { path } of ours) if (TRACE.test(path)) traces.add(path)
          const files = await openFiles(ours.map(({ pid }) => pid))
          assert.ok(files.length > 0, 'the open files are readable')
          for (const file of files) if (TRACE.test(file)) traces.add(file)
          looks++
          await sleep(500)
        }
      })()
      try {
        await (await app.connect()).ready()
        const started = Date.now()
        await waitFor('the name in the title', () => app.inPage(`return document.title.endsWith(${JSON.stringify(product)})`))
        await sleep(started + WATCH_MS - Date.now())
        const { result } = await app.say(createProject('Synthetic'))
        assert.match(await result(), /Synthetic/, "Fishball's own tools work")
        await waitFor('a reply', () => app.inPage(`return document.body.innerText.includes('Synthetic reply.')`))
      } finally {
        stop = true
        await watching
      }
      const { requests } = app.model
      assert.ok(requests.some((text) => text.includes('taskboard_project_message')), 'the model was asked as Fishball')
      const told = [...new Set(requests.flatMap((text) => text.match(new RegExp(INSTRUCTIONS, 'gi')) ?? []))]
      assert.deepEqual({ traces: [...traces], told }, { traces: [], told: [] })
      t.diagnostic(`looked ${looks} times in more than ${WATCH_MS / 1000} s; ${requests.length} model requests`)
    })
  }

  test('a conversation from an earlier build is told that the instructions no longer apply', async (t) => {
    const SECTION = 'computer-use:dsh-cua'
    // Stands in for DSH's plugin, which would start the helper. It registers late, because the latest section wins.
    const old = await startApp({ patch: `- insert:
    - { id: synthetic-cua, name: ./synthetic-cua.mjs }
`, files: { 'synthetic-cua.mjs': `export const inject = ['systemPrompt']
const text = 'Use cua to observe.'
export const apply = (ctx) => { setTimeout(() => {
  ctx.systemPrompt.section({ name: '${SECTION}', order: 3000, text })
  // Fishball 1.4.0 empties that section in its own sessions, which older ones did not.
  ctx.on('system-prompt/assemble', async (_assembly, _options, next) => { const prompt = await next(); return { ...prompt, sections: prompt.sections.map((item) => (item.name === '${SECTION}' ? { ...item, text } : item)) } }, { prepend: true })
}, 500) }
` } })
    const ask = async (app) => {
      const before = app.model.requests.length
      await app.say()
      await waitFor('the request', () => app.model.requests.slice(before).some((text) => text.includes('taskboard_project_message')))
      await sleep(1_500) // the reply is stored
      return app.model.requests.slice(before).find((text) => text.includes('taskboard_project_message'))
    }
    try {
      await (await old.connect()).ready()
      assert.match(await ask(old), /Use cua to observe/)
    } catch (error) {
      await old.stop()
      throw error
    }
    await old.stop({ keep: true })

    const app = await startApp({ home: old.home })
    t.after(() => app.stop()) // removes the home too
    await (await app.connect()).ready()
    for (const time of ['first', 'second']) {
      const texts = JSON.parse(await ask(app)).messages.map(({ content }) => JSON.stringify(content))
      const notices = texts.flatMap((text, index) => (text.includes('earlier instructions about it (cua) no longer apply') ? [index] : []))
      assert.equal(notices.length, 1, `one notice, ${time} message`)
      assert.ok(notices[0] > texts.findLastIndex((text) => text.includes('Use cua to observe')), 'after the old instructions')
    }
  })
})

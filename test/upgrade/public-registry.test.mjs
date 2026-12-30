/** The first start with the kernel and the fishball-core that are on npm. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CORE, KERNEL, NPM, pairId } from '../../apps/desktop/src/versions.mjs'
import { chain, expectIntact, readJson, running } from './harness.mjs'

test('a real first start from the public registry', async (t) => {
  for (const name of [KERNEL, CORE]) if ((await fetch(NPM + name, { method: 'HEAD' })).status === 404) return t.skip(`${name} is not on npm yet`)
  await chain(t, async (home, start) => {
    // An override that is not on this computer is ignored.
    const app = await start({ url: 'https://registry.example.test' })
    t.diagnostic(`downloaded, installed, checked and opened in ${app.seconds.toFixed(0)} s`)
    const report = await running(home, app.since)
    assert.equal(pairId(report.core, report.kernel), readJson(app.paths.currentFile).current)
    await app.say()
    await expectIntact(home, app, [], report)
    t.diagnostic(`runs kernel ${report.kernel}: Fishball ${report.core} with DSH ${report.dsh}`)
    await app.quit()
  })
})

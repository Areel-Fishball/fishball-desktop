import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const root = new URL('../../../', import.meta.url)
const read = (path: string) => readFileSync(new URL(path, root), 'utf8')

test('every plugin of ours is in the profile and in each script that lists them', () => {
  const profile = JSON.parse(read('kernel/profile.json'))
  const { bundles } = profile.dsh.profile
  assert.equal(bundles.at(-1), 'fishball-core')
  const plugins = readdirSync(new URL('packages/', root))
    .map((folder) => ({ folder, manifest: JSON.parse(read(`packages/${folder}/package.json`)) }))
    .filter(({ manifest }) => manifest.dsh)
  assert.ok(plugins.length >= 3)
  const { engines } = plugins[0]!.manifest
  for (const { folder, manifest } of plugins) {
    assert.ok(bundles.includes(manifest.name), manifest.name)
    assert.equal(profile.dependencies[manifest.name], manifest.version)
    assert.equal(manifest.engines.dsh, engines.dsh, manifest.name)
    for (const script of ['scripts/build.mjs', 'scripts/lib/upstream.mjs']) {
      assert.match(read(script), new RegExp(`'packages/${folder}['/]`), `${folder} in ${script}`)
    }
  }
})

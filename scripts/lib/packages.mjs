/** Packed npm packages. Imports nothing from node_modules, because `with-packages.mjs` runs before `npm ci`. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const NPM = 'https://registry.npmjs.org/'

export const integrityOf = (data) => `sha512-${createHash('sha512').update(data).digest('base64')}`

export const manifestIn = (file) => JSON.parse(execFileSync('tar', ['-xzOf', file, 'package/package.json'], { encoding: 'utf8' }))

/** What stands in for npm while a fishball-core and a connector are not on it: it has the packages in `folder` (.tgz) and sends all other questions on to npm. */
export async function packagesRegistry(folder) {
  const packages = Object.fromEntries(readdirSync(folder).filter((name) => name.endsWith('.tgz')).map((name) => {
    const file = join(folder, name)
    const manifest = manifestIn(file)
    return [manifest.name, { manifest, data: readFileSync(file) }]
  }))
  const server = createServer((request, response) => {
    const [name, tail] = decodeURIComponent(request.url.slice(1)).split('/-/')
    const found = packages[name]
    if (!found) { response.writeHead(302, { location: NPM + request.url.slice(1) }); return response.end() }
    const { manifest, data } = found
    const file = `${name}-${manifest.version}.tgz`
    if (tail) { response.writeHead(tail === file ? 200 : 404); return response.end(tail === file ? data : '') }
    // With the address that it will have, so that the lockfile is the one from after the release. npm asks us in place of npm for it.
    const versions = { [manifest.version]: { ...manifest, dist: { tarball: `${NPM}${name}/-/${file}`, integrity: integrityOf(data) } } }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ name, 'dist-tags': { latest: manifest.version }, versions }))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close() } }
}

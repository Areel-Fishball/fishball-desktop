/**
 * Runs a command of npm with packages that are not on npm yet, such as a fishball-core and a connector before their release. Everything else comes from npm.
 * The lockfile gets the addresses that they will have, so until they are there `npm ci` needs this too.
 *
 *   node scripts/with-packages.mjs <folder with their .tgz files> npm run sync:upstream
 *   node scripts/with-packages.mjs <folder with their .tgz files> npm ci
 */
import { spawn } from 'node:child_process'
import { packagesRegistry } from './lib/packages.mjs'

const [folder, command, ...args] = process.argv.slice(2)
if (!command) { console.error('usage: with-packages.mjs <folder with .tgz files> <command> [arguments]'); process.exit(2) }
const registry = await packagesRegistry(folder)
const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, npm_config_registry: registry.url } })
child.on('error', (error) => { console.error(error.message); process.exit(1) })
child.on('exit', (code) => { registry.close(); process.exitCode = code ?? 1 })

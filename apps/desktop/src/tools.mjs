/**
 * The command line tools that come with the app, so that nobody has to install any: `bin` has node, npm, npx and pnpm, all run
 * by the app's own binary. Plugins, their install scripts, sessions and MCP servers find them by PATH, as they would the user's.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { APP_NAME } from './paths.mjs'

/**
 * Where the app's npm puts global packages. By itself it would put them next to its Node, which is inside the app. The build
 * writes this into npm's own settings, which can name variables of the environment.
 */
export const npmGlobals = (platform = process.platform) => ({
  darwin: `\${HOME}/Library/Application Support/${APP_NAME}/npm`,
  win32: `\${LOCALAPPDATA}\\${APP_NAME}\\npm`,
}[platform] ?? `\${HOME}/.local/share/${APP_NAME}/npm`)

/** macOS has placeholders for git, python3, make and the compilers here. */
const PLACEHOLDERS = '/usr/bin'

/**
 * Whether git and the compilers in /usr/bin work. Without Apple's command line tools they are placeholders that open an
 * install window and fail. `xcode-select -p` never opens one, but it can name a folder that is gone.
 */
export async function hasXcodeTools({ platform = process.platform, command = '/usr/bin/xcode-select' } = {}) {
  if (platform !== 'darwin') return true
  const folder = await new Promise((done) => {
    execFile(command, ['-p'], { timeout: 5_000 }, (error, stdout) => done(error ? undefined : stdout.trim()))
  })
  return Boolean(folder) && existsSync(posix.join(folder, 'usr/bin/git'))
}

/**
 * PATH for the host. The app's tools come last, so the user's own win. Those in `bin-no-xcode` stand in for the placeholders,
 * so they come right before them; a git from elsewhere that is found earlier still wins.
 * @param {string} app the shell's folder
 * @param {string | undefined} path
 * @param {{ xcodeTools: boolean, globals: string, platform?: NodeJS.Platform }} options `globals`: the prefix of the app's npm
 */
export function toolPath(app, path, { xcodeTools, globals, platform = process.platform }) {
  const { delimiter, join } = platform === 'win32' ? win32 : posix
  // npm for Windows puts commands into the prefix itself.
  const ours = platform === 'win32' ? [join(app, 'bin-windows'), globals] : [join(app, 'bin'), join(globals, 'bin')]
  const folders = (path || (platform === 'win32' ? '' : '/usr/bin:/bin:/usr/sbin:/sbin')).split(delimiter).filter((folder) => folder && !ours.includes(folder))
  if (!xcodeTools) {
    const index = folders.indexOf(PLACEHOLDERS)
    folders.splice(index < 0 ? folders.length : index, 0, join(app, 'bin-no-xcode'))
  }
  return [...folders, ...ours].join(delimiter)
}

/** Puts the app's tools into the environment of the host, and so of all that it starts. `node`: the app's own binary. */
export async function addTools(app, env, node = process.execPath) {
  const windows = process.platform === 'win32'
  env.PATH = toolPath(app, env.PATH, { xcodeTools: await hasXcodeTools(), globals: npmGlobals().replace(/\$\{(\w+)\}/g, (_all, name) => env[name] || homedir()) })
  env.FISHBALL_NODE = node
  // The kernel gives it to DSH as its package manager.
  env.FISHBALL_PNPM = join(app, 'lib/pnpm/bin/pnpm.mjs')
  // Sessions on Windows use PowerShell, and what follows is about bash.
  if (windows) return
  // DSH runs a session's commands with `bash -c`, which reads this file first. See there.
  if (env.BASH_ENV !== undefined) env.FISHBALL_BASH_ENV = env.BASH_ENV
  env.BASH_ENV = posix.join(app, 'bin/lib/session.sh')
  // Without a level, as in an app from the Finder, bash takes a piped input for a network login and reads another file.
  env.SHLVL ||= '1'
}

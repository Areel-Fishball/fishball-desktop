/** What every browser test needs: a throwaway home, the pinned DSH in it, and one way to start the browser. */
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { chromium } from 'playwright-core'
import { PROFILE } from '../../apps/desktop/src/paths.mjs'
import { buildProfile } from '../../scripts/build-profile.mjs'
import { track } from '../../scripts/lib/cleanup.mjs'
import { spawnDsh } from '../../scripts/lib/dsh.mjs'

export const BOOT_TIMEOUT_MS = 45_000
const EXIT_TIMEOUT_MS = 10_000

/** The installed Google Chrome, or the Chromium build that CHROME_PATH names. */
export async function launchBrowser(options = {}) {
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    ...options,
  })
  // Playwright does not tell its PID, but Chrome does.
  const { processInfo } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo')
  track(processInfo.find((item) => item.type === 'browser').id)
  return browser
}

/** A throwaway HOME, with the synthetic transcripts of all four agents in it, and a DSH_HOME. */
export function createHome() {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-browser-'))
  const home = join(temp, 'home')
  mkdirSync(home)
  cpSync(FIXTURE_HOME, home, { recursive: true })
  return {
    home,
    dshHome: join(temp, 'dsh'),
    // Nothing from the caller's shell: no keys, no proxy, no real home.
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR ?? tmpdir(), HOME: home, USERPROFILE: home, DSH_AGENTS_HOME: join(temp, 'agents') },
    remove: () => rmSync(temp, { recursive: true, force: true, maxRetries: 5 }),
  }
}

/** Builds the profile, starts DSH and resolves with its login URL once it prints one. The profile can change between runs. */
export async function startHost(home, { without = [], env = {} } = {}) {
  // The profile remembers which bundles were taken out. Each run here says itself which ones it wants.
  rmSync(join(home.dshHome, 'profiles', PROFILE, 'package.json'), { force: true })
  await buildProfile(home.dshHome, { without })
  const child = spawnDsh({
    dshHome: home.dshHome,
    env: { ...home.env, ...env },
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  track(child.pid)
  let output = ''
  const exit = new Promise((done) => child.once('exit', done))
  const url = await new Promise((done, fail) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error(`the host did not start: ${output}`)) }, BOOT_TIMEOUT_MS)
    const read = (chunk) => {
      output += chunk
      const found = /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.exec(output)?.[0]
      if (found) { clearTimeout(timer); done(found) }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    void exit.then(() => { clearTimeout(timer); fail(new Error(`the host exited early: ${output}`)) })
  })
  return {
    url,
    async stop() {
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), EXIT_TIMEOUT_MS)
      await exit
      clearTimeout(timer)
    },
  }
}

/**
 * Where a DSH of this app keeps its external agents. The plugin dsh-ntr, which Fishball installs when asked, runs them.
 *
 * It keeps its agents and their sessions in one file for the whole computer, reads it once at the start and writes it whole, so two DSHs that run at once undo each other's
 * changes. So Fishball's DSH and the local DSH have a folder each in their own home, which goes with it into a backup and is removed with it. The agents that there are
 * already are taken over once: by Fishball's DSH from the user's own, by the local one from Fishball's. Both is done before DSH starts, as the plugin runs in it.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'

/** dsh-ntr's own names (0.9.2, `state-paths`). */
const VARIABLE = 'DSH_NTR_STATE_DIR'
const COMMON = ['.dsh', 'dsh-ntr']
const LIST = 'agents.json'
/** What each agent has told of its models. Without it they are known only after its first session. */
const CATALOG = 'model-catalog.json'
/** What belongs to the sessions of one DSH (its `persistence-service`). The rest of the file is the user's agents and settings. */
const OF_SESSIONS = ['chatSessions', 'conversations', 'subagents', 'lastUsedAgent']
/** Fishball-core adds an agent of this name for each session of its own (`DEFINITION` in its src/own-agents/constants.js). */
const isFishballs = (id) => id.startsWith('fishball-own-')

/** Gives the DSH at `home` its folder, in `env`. @returns the folder that was there before */
function giveFolder(home, env) {
  const before = env[VARIABLE] || join(homedir(), ...COMMON)
  env[VARIABLE] = join(home, 'dsh-ntr')
  return before
}

/** Writes one file of the folder in one step. Trouble costs the user only setting up the agents again. */
function put(folder, name, write, log) {
  const file = join(folder, name)
  try {
    // The list can hold keys that an agent's program needs.
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    write(`${file}.copy`)
    renameSync(`${file}.copy`, file)
  } catch (error) {
    rmSync(`${file}.copy`, { force: true })
    log(`the external agents were not copied: ${error.message}`)
  }
}

/** For Fishball's own DSH: the user's list as it is, while there is none. */
export function ownAgentsFolder(home, env = process.env, log = console.error) {
  const theirs = join(giveFolder(home, env), LIST)
  const folder = env[VARIABLE]
  if (!existsSync(join(folder, LIST)) && existsSync(theirs)) put(folder, LIST, (file) => copyFileSync(theirs, file), log)
}

/** For the local DSH. `take`: it gets the agents and settings of Fishball's DSH that it does not have yet, and keeps its own. */
export function localAgentsFolder(home, { take, env = process.env, log = console.error }) {
  const from = giveFolder(home, env)
  if (!take) return
  const folder = env[VARIABLE]
  const read = (dir, name) => { try { return JSON.parse(readFileSync(join(dir, name), 'utf8')) } catch { return undefined } }
  const merge = (name, together) => {
    const theirs = read(from, name)
    if (typeof theirs !== 'object' || theirs === null) return
    for (const key of OF_SESSIONS) delete theirs[key]
    const mine = read(folder, name)
    put(folder, name, (file) => writeFileSync(file, JSON.stringify({ ...theirs, ...mine, agents: together(theirs.agents, mine?.agents) }, null, 2), { mode: 0o600 }), log)
  }
  // The plugin writes its own folder into an agent as the place for sessions without a project.
  const moved = (dir) => (dir === from || dir?.startsWith(from + sep) ? folder + dir.slice(from.length) : dir)
  const ours = ({ cwd, allowedCwdRoots, ...agent }) => ({ ...agent, ...cwd && { cwd: moved(cwd) }, ...allowedCwdRoots && { allowedCwdRoots: allowedCwdRoots.map(moved) } })
  merge(LIST, (theirs = [], mine = []) => [...mine, ...theirs.filter(({ id }) => !mine.some((agent) => agent.id === id)).map(ours)].filter(({ id }) => !isFishballs(id)))
  merge(CATALOG, (theirs, mine) => Object.fromEntries(Object.entries({ ...theirs, ...mine }).filter(([id]) => !isFishballs(id))))
}

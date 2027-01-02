/**
 * What the local DSH takes over from Fishball's own DSH, once: what the user has set up there, but nothing of Fishball itself. From then on each of the two has
 * its own. kernel/local-dsh-copy.mjs writes it, into the local DSH's own settings. docs/LOCAL-DSH.md says what is left out, and why.
 */
import { dirname, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import { credentialKeyId, credentialKeyScope, credentialRef, isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-plugin-manager'

const PROVIDERS = 'llm-pi-ai'
const DEFAULT_MODEL = 'agent-default-model'
/** Fishball's packages, and those that only work beside it. */
const FISHBALLS = /^(?:dsh-)?fishball-/
/** The local DSH comes with it. */
const CONNECTOR = 'dsh-agent-connector'
/** The plugin that runs external agents. The connector installs it there, in the version that was tested with that DSH. */
export const AGENTS_PLUGIN = 'dsh-ntr'
/** Fishball's own sessions have an agent as a model of this provider (fishball-shared, `AGENT_PROVIDER`), and in every other DSH the plugin's own provider has the same models. */
const AGENTS = { inFishball: 'fishball-agents', elsewhere: 'acp' }
/** How a setting names a stored secret inside a longer text. */
const REFERENCE = /\$\{credential:([^}]+)\}/g

export interface Plugin {
  name: string
  /** What to install. Without it DSH ships the plugin, or the connector installs it. */
  spec?: string
  version?: string
  enabled: boolean
}
type Config = Record<string, unknown>
interface Row {
  id: string
  /** Each is a setting, or one entry of a setting that is a list by name. Such an entry goes over whole or not at all, so that no two are mixed. */
  changes: { path: string[], value: unknown }[]
}
export interface Copy {
  /** Fishball's DSH home. */
  from: string
  rows: Row[]
  /** Rows that the user has written into the profile. */
  added: { id: string, name: string, config: Config }[]
  /** The default model. Undefined: none is chosen. */
  chosen: Config | undefined
  refs: Record<string, string>
  records: Record<string, unknown>
  /** Providers that Fishball is signed in to with an account. */
  logins: string[]
  plugins: Plugin[]
}

const isObject = (value: unknown): value is Config => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What the user has set in one row. DSH keeps the whole row, with the values that it had before. */
function changesOf(inherited: Config, set: Config): Row['changes'] {
  return Object.entries(set).flatMap(([key, value]) => {
    const before = inherited[key]
    if (isDeepStrictEqual(value, before)) return []
    if (!isObject(value)) return [{ path: [key], value }]
    return Object.entries(value).filter(([name, one]) => !isDeepStrictEqual(one, isObject(before) ? before[name] : undefined)).map(([name, one]) => ({ path: [key, name], value: one }))
  })
}

/** Every text in a setting that can be the name of a stored secret. */
function namesIn(value: unknown): string[] {
  if (typeof value === 'string') return [value, ...Array.from(value.matchAll(REFERENCE), ([, name]) => name!)].filter(isCredentialRefName)
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(namesIn) : []
}

export async function readCopy(ctx: Context, from: string): Promise<Copy> {
  const bundles = await ctx.pluginManager.listBundles()
  // The connector is there for who reaches this one DSH. Fishball sets some of DSH's own rows for itself, such as what its sessions may do. They are about Fishball, also where the user has changed them.
  const fishballs = new Set(bundles.filter(({ name }) => FISHBALLS.test(name) || name === CONNECTOR).flatMap(({ rows, overrides }) => [...rows.map(({ rowId }) => rowId), ...overrides]))
  const rows: Row[] = []
  const added: Copy['added'] = []
  const names = new Set<string>()
  let chosen: Config | undefined
  let providers: Config = {}
  for (const { entry, inherited, override, inserted } of ctx.configEditor.configuration()) {
    const { id, name } = entry.options
    const config = (entry.options.config ?? {}) as Config
    if (id === DEFAULT_MODEL) {
      if (config.provider && config.model) chosen = config.provider === AGENTS.inFishball ? { ...config, provider: AGENTS.elsewhere } : config
      continue
    }
    if (fishballs.has(id) || entry.disabled) continue
    for (const one of namesIn(config)) names.add(one)
    if (id === PROVIDERS && isObject(config.providers)) providers = config.providers
    if (inserted) added.push({ id, name: name.startsWith('.') ? resolve(dirname(ctx.configEditor.documentPath), name) : name, config })
    else {
      const changes = changesOf(inherited, override)
      if (changes.length > 0) rows.push({ id, changes })
    }
  }

  const refs: Record<string, string> = {}
  for (const ref of names) {
    const value = (await ctx.credentials.resolve(credentialRef(ref)))?.value
    // What comes from the environment is there as well.
    if (value !== undefined && value !== process.env[ref]) refs[ref] = value
  }
  const records: Record<string, unknown> = {}
  const logins: string[] = []
  for (const { key, kind } of await ctx.credentials.listRecords()) {
    const scope = credentialKeyScope(key)
    const isProvider = scope === PROVIDERS
    if (FISHBALLS.test(scope) || isProvider && !Object.hasOwn(providers, credentialKeyId(key))) continue
    // A login is renewed by whoever uses it, and two that renew the same one lock each other out.
    if (kind === 'api-key') records[key] = await ctx.credentials.readRecord(key)
    else if (isProvider) logins.push(credentialKeyId(key))
  }

  const plugins = bundles.flatMap(({ name, installed, optional, enabled, source, version, update }): Plugin[] => {
    if (FISHBALLS.test(name) || name === CONNECTOR) return []
    if (name === AGENTS_PLUGIN) return installed && enabled ? [{ name, enabled }] : []
    if (!installed) return optional && enabled ? [{ name, enabled }] : []
    if (source === undefined) return []
    return [{ name, enabled, spec: update === 'registry' && version ? `${name}@${version}` : source, ...version !== undefined && { version } }]
  })
  return { from, rows, added, chosen, refs, records, logins, plugins }
}

/**
 * Writes what comes from Fishball into the local DSH, through DSH's own settings, credentials and plugin manager, as if it had been set here, so its pages can
 * change all of it. Only what is missing is added: whatever the user has set in the local DSH stays. packages/local-dsh/src/host/copy.ts reads it.
 */
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const DEFAULT_MODEL = 'agent-default-model'
const CONNECTOR = 'dsh-connector'
/** These pass. Any other failure comes again, so the plugin is not tried a second time. */
const PASSING = ['network', 'timeout', 'pnpm-missing', 'disk-full']
/** What DSH reads from its home beside its settings: the user's skills and instructions for every session. */
const FILES = ['skills', 'AGENTS.md']
const DONE = ['applied', 'restart-required']

const isFull = (error) => ['ENOSPC', 'EDQUOT'].includes(error.code)
const at = (config, path) => path.reduce((value, key) => value?.[key], config)
function put(config, [key, ...rest], value) {
  if (rest.length === 0) config[key] = value
  else put(config[key] ??= {}, rest, value)
}

export function createCopy(ctx, log) {
  const rowOf = (id) => ctx.configEditor.entries().find(({ options }) => options.id === id)

  /** What is another value than this DSH began with was set here. */
  const isSetHere = (entry, path) => !isDeepStrictEqual(at(entry.options.config, path), at(ctx.configEditor.configuration().find((row) => row.entry === entry)?.inherited, path))

  /** One change at a time: a provider or a value that this DSH does not take must not keep the others out. Rows that are not here are left out. */
  async function settings(rows) {
    for (const { id, changes } of rows) {
      for (const { path, value } of changes) {
        const entry = rowOf(id)
        if (entry === undefined || entry.disabled) break
        if (isSetHere(entry, path)) continue
        try {
          await ctx.configEditor.editRow(entry, (current) => { put(current, path, value); return current })
        } catch (error) {
          if (isFull(error)) throw error
          log(`${[id, ...path].join('.')} was not taken over: ${error.message}`)
        }
      }
    }
  }

  function files(from) {
    for (const name of FILES) {
      try { cpSync(join(from, name), join(process.env.DSH_HOME, name), { recursive: true, force: false }) } catch (error) {
        if (isFull(error)) throw error
        if (error.code !== 'ENOENT') log(`${name} was not taken over: ${error.message}`)
      }
    }
  }

  return {
    /** All but the plugins. `from`: the home of Fishball's DSH. `isNew`: there was no copy before, not even of the models. */
    async all({ from, rows, added, chosen, refs, records, isNew }) {
      files(from)
      // Its sign-in page has one fixed port for every DSH, which belongs to the user's own. 0: any that is free.
      if (isNew && !isSetHere(rowOf(CONNECTOR), ['approval', 'port'])) await ctx.settings.mutate(CONNECTOR, [{ op: 'set', path: ['approval', 'port'], value: 0 }])
      // First the keys: a provider that arrives without its key would be asked for its models in vain.
      for (const [ref, value] of Object.entries(refs)) if (await ctx.credentials.resolve(ref) === undefined) await ctx.credentials.set(ref, value)
      for (const [key, record] of Object.entries(records)) await ctx.credentials.modifyRecord(key, async (current) => (current === undefined ? record : undefined))
      await settings(rows)
      for (const row of added) {
        if (rowOf(row.id) !== undefined) continue
        try { await ctx.configEditor.insert(row) } catch (error) {
          if (isFull(error)) throw error
          log(`the row ${row.id} was not taken over: ${error.message}`)
        }
      }
      // Blank is "nothing chosen". Without it DSH's own default would stand there, which belongs to a provider that is off.
      const isChosenHere = ctx.agentDefaultModel.currentSelection().provider && (!isNew || isSetHere(rowOf(DEFAULT_MODEL), ['provider']))
      if (!isChosenHere && (isNew || chosen !== undefined)) await ctx.settings.replace(DEFAULT_MODEL, chosen ?? { provider: '', model: '' })
    },

    /**
     * One plugin, then the settings of its own rows: the others were copied before, and may have been changed here since. `spec`: what to install; without it DSH ships
     * the plugin, or it came another way. `begins` is called before it can run. @returns `{isThere, isOver}`; `isOver`: there is no point in trying again
     */
    async plugin({ name, spec, version, enabled }, rows, begins) {
      const read = async () => (await ctx.pluginManager.listBundles({ names: [name] }))[0]
      const there = await read()
      if (!there?.installed && !there?.enabled) {
        if (spec === undefined && !there?.optional) return { isThere: false, isOver: false }
        begins()
        const result = spec === undefined ? await ctx.pluginManager.setBundleEnabled(name, true)
          : await ctx.pluginManager.installBundle(spec, { saveExact: true, enabled, ...version !== undefined && { expected: { name, version } } })
        if (!DONE.includes(result.application)) {
          const kind = result.packageResult?.kind
          log(`the plugin ${name} was not taken over: ${kind ?? result.error?.code ?? result.application}`)
          return { isThere: false, isOver: !PASSING.includes(kind) }
        }
      }
      const its = (await read())?.rows.map(({ rowId }) => rowId) ?? []
      await settings(rows.filter(({ id }) => its.includes(id)))
      return { isThere: true, isOver: true }
    },
  }
}

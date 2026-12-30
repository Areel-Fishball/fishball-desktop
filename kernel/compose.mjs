/** What must hold in this kernel before a user gets it: its profile composes, its plugins run, and computer use is off. No I/O. */

/** fishball-core switches off a row that only a hosted Fishball has. The connector first empties its group, which another bundle can have too. */
const EXPECTED_MISSING = ['dsh-instance', 'dsh-connector-group']
const COMPUTER_USE = /(^|[/_-])(cua|computer[_-]?use)([/_-]|$)/i
const COMPUTER_USE_ROWS = ['ui-cua', 'cua-runtime']
const WITHDRAWN = 'fishball-computer-use-off'

/** Top-level rows of a `--dump-config` print, by id. */
export function rowsOf(dump) {
  const blocks = dump.split(/^- /m).slice(1)
  return new Map(blocks.map((block) => [/^\s*id: ['"]?([^'"\s]+)/m.exec(block)?.[1], block]))
}
export const isOff = (row) => /^ {2}disabled: true$/m.test(row)
/** Neither off nor dependent on a condition. */
const isOn = (row) => !/^ {2}disabled: (?!false$)/m.test(row)
/** Rows that a patch names but that no longer exist. */
export const missingRows = (stderr) => [...stderr.matchAll(/entry "([^"]+)" not found/g)].map((match) => match[1])
  .filter((id) => !EXPECTED_MISSING.includes(id))

/**
 * What is wrong with a composed profile. A missing row fails too: DSH may only have renamed it, and then whatever our
 * patches switch off, computer use or a DeepSeek service, would be on.
 */
export function composeProblems(stdout, stderr) {
  const rows = rowsOf(stdout)
  return [
    ...missingRows(stderr).map((id) => `there is no row ${id}`),
    ...[...stderr.matchAll(/skipping profile bundle "([^"]+)"/g)].map((match) => `DSH leaves out ${match[1]}`),
    ...COMPUTER_USE_ROWS.filter((id) => !rows.has(id) || !isOff(rows.get(id))).map((id) => `computer use is not off: ${id}`),
    // Under another name it must not even start here: its helper copies itself out of any temporary home.
    ...[...rows].filter(([id, row]) => id !== WITHDRAWN && !COMPUTER_USE_ROWS.includes(id) && !isOff(row)
      && [...row.matchAll(/^\s*(?:- )?name: (.+)$/gm)].some((match) => COMPUTER_USE.test(match[1].replaceAll(/['"]/g, '')))).map(([id]) => `computer use has another row: ${id}`),
    ...!rows.has(WITHDRAWN) || isOff(rows.get(WITHDRAWN)) ? ['the computer-use instructions are not withdrawn'] : [],
  ]
}

/**
 * What is wrong in a running host, from the answer of `check-probe.mjs`. DSH starts without a plugin that does not say
 * it fits, such as a part of fishball-core with an old `engines.dsh`: its row is on in the composed profile, but not here.
 */
export function runningProblems({ rows, tools }, plugins, dump = '') {
  const composed = rowsOf(dump)
  return [
    ...rows.filter((row) => row.disabled && composed.has(row.id) && isOn(composed.get(row.id))).map((row) => `DSH switched off ${row.id}`),
    ...rows.filter((row) => !row.disabled && row.id !== WITHDRAWN && COMPUTER_USE.test(row.name) && row.active).map((row) => `computer use is running: ${row.id}`),
    ...tools.filter((tool) => COMPUTER_USE.test(tool)).map((tool) => `there is a computer-use tool: ${tool}`),
    ...rows.filter((row) => !row.disabled && !row.active && plugins.some((name) => row.name === name || row.name.startsWith(`${name}/`))).map((row) => `did not load: ${row.id}`),
    ...plugins.filter((name) => !rows.some((row) => row.active && (row.name === name || row.name.startsWith(`${name}/`)))).map((name) => `is not running: ${name}`),
  ]
}

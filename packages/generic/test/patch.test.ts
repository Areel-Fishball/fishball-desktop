import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

test('the README explains every row the patch changes', () => {
  const ids = [...read('cordis.patch.yml').matchAll(/^- (?:\{ )?id: ([\w-]+)/gm)].map((match) => match[1])
  assert.ok(ids.length > 10)
  const readme = read('README.md')
  for (const id of ids) assert.ok(readme.includes(`\`${id}\``), id)
})

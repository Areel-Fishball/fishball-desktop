#!/usr/bin/env node
/**
 * The test release of a repository: what a push to `staging` puts on GitHub, in the prerelease `staging-build`.
 *
 * The same file stands in every Fishball repository: change all of them. It needs Node, git, tar and gh, and nothing from npm.
 * Readers, the desktop app among them, take `staging.json` first. It names the files with their hashes.
 *
 *   node scripts/staging-release.mjs <folder that writeRelease has filled>     puts it on GitHub; GH_TOKEN and GH_REPO are set there
 */
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const RELEASE = Object.freeze({
  format: 1,
  label: 'staging',
  /** Not "staging": git refuses or guesses where a tag and a branch have one name. It stays where `main` was at the first test release. */
  tag: 'staging-build',
  title: 'Test build',
  list: 'staging.json',
  manifest: 'package.json',
})

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

/** The commit a checkout is on. @returns {{ hash: string, time: string }} the time as `2027-01-02T09:30:00Z` */
export function commitOf(folder) {
  const [hash, seconds] = execFileSync('git', ['log', '-1', '--format=%H %ct'], { cwd: folder, encoding: 'utf8' }).trim().split(' ')
  return { hash, time: new Date(seconds * 1000).toISOString().replace('.000', '') }
}

/** The time of the latest of some commits. */
export const latestTime = (commits) => commits.map(({ time }) => time).sort().at(-1)

/** A prerelease of `version`, so it never counts as that release or a later one. It names every commit, and the time of the latest. */
export function stagingVersion(version, commits) {
  const hashes = commits.map(({ hash }) => hash.slice(0, 7)).join('-')
  // Semver takes no number with a zero in front, and one hash alone may look like that.
  const names = /^0\d+$/.test(hashes) ? `g${hashes}` : hashes
  return `${version.split('-')[0]}-${RELEASE.label}.${latestTime(commits).replace(/\D/g, '')}.${names}`
}

/** An npm package with its manifest changed by `edit`, which returns the new one. The rest stays as it was packed. */
export function repack(tarball, target, scratch, edit) {
  const folder = fs.mkdtempSync(path.join(scratch, 'repack-'))
  execFileSync('tar', ['-xzf', tarball, '-C', folder])
  const file = path.join(folder, 'package', RELEASE.manifest)
  fs.writeFileSync(file, JSON.stringify(edit(readJson(file)), null, 2) + '\n')
  execFileSync('tar', ['-czf', target, '-C', folder, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
}

/**
 * Write the list beside the files of a test release.
 * @param {string} folder holds the files
 * @param {{ version: string, commits: Record<string, { hash: string, time: string }>, files: Record<string, string> }} build the files by package name
 */
export function writeRelease(folder, { version, commits, files }) {
  const list = {
    format: RELEASE.format, version, time: latestTime(Object.values(commits)),
    commits: Object.fromEntries(Object.entries(commits).map(([name, { hash }]) => [name, hash])),
    files: Object.fromEntries(Object.entries(files).map(([name, file]) => {
      const bytes = fs.readFileSync(path.join(folder, file))
      return [name, { file, version, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'), size: bytes.length }]
    })),
  }
  fs.writeFileSync(path.join(folder, RELEASE.list), JSON.stringify(list, null, 2) + '\n')
  return list
}

/** Replace the files of the test release. The list goes last: a reader with the old one sees a wrong hash, and asks again. */
export function putRelease(folder, repository) {
  const gh = (...args) => execFileSync('gh', args, { stdio: 'inherit' })
  const { version, files } = readJson(path.join(folder, RELEASE.list))
  const notes = `**Untested code from the branch \`staging\`.** How to install it, and the way back: [README](https://github.com/${repository}/blob/staging/README.md).\n\nNow: \`${version}\``
  if (spawnSync('gh', ['release', 'view', RELEASE.tag], { stdio: 'ignore' }).status !== 0) {
    // No --target, so it is the default branch: GitHub's documentation lets a workflow's token make no release on a commit that changes a workflow.
    gh('release', 'create', RELEASE.tag, '--prerelease', '--latest=false', '--title', RELEASE.title, '--notes', notes)
  }
  gh('release', 'upload', RELEASE.tag, ...Object.values(files).map(({ file }) => path.join(folder, file)), '--clobber')
  gh('release', 'upload', RELEASE.tag, path.join(folder, RELEASE.list), '--clobber')
  gh('release', 'edit', RELEASE.tag, '--prerelease', '--notes', notes)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  putRelease(path.resolve(process.argv[2]), process.env.GH_REPO)
}

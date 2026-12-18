import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { isQualitySource } from './frontend-quality-scope.mjs'

const maxBuffer = 128 * 1024 * 1024

function git(root, args, input, env) {
  const cmd = spawnSync('git', args, { cwd: root, input, maxBuffer, windowsHide: true, env })
  if (cmd.error) throw cmd.error
  if (cmd.status !== 0) throw new Error('Git index read failed: ' + cmd.stderr.toString().trim())
  return cmd.stdout
}

function nulItems(data) {
  return data.toString('utf8').split('\0').filter(Boolean)
}

function indexFiles(root, env) {
  const names = nulItems(git(root, [
    'diff', '--cached', '--name-only', '-z', '--relative', '--no-renames', '--diff-filter=ACMT', '--', '.',
  ], undefined, env)).filter(isQualitySource)
  if (!names.length) return []
  const index = new Map()
  for (const record of nulItems(git(root, ['ls-files', '--stage', '-z', '--', '.'], undefined, env))) {
    const tab = record.indexOf('\t')
    const [mode, id, stage] = record.slice(0, tab).split(' ')
    if (stage === '0') index.set(record.slice(tab + 1), { mode, id })
  }
  return names.map(name => {
    const entry = index.get(name)
    if (!entry || !['100644', '100755'].includes(entry.mode) || !/^[0-9a-f]{40,64}$/.test(entry.id)) {
      throw new Error('Expected a regular staged source file: ' + name)
    }
    return { name, id: entry.id }
  })
}

function safeDestination(scratch, name) {
  const destination = resolve(scratch, name)
  if (relative(scratch, destination).replaceAll('\\', '/') !== name) {
    throw new Error('Unsafe staged path: ' + name)
  }
  return destination
}

function loadBlobs(root, entries, scratch, env) {
  const raw = git(root, ['cat-file', '--batch'], entries.map(entry => entry.id + '\n').join(''), env)
  let cursor = 0
  for (const { name, id } of entries) {
    const headerEnd = raw.indexOf(10, cursor)
    const [actual, type, length] = raw.toString('ascii', cursor, headerEnd).split(' ')
    const size = Number(length)
    const start = headerEnd + 1
    const end = start + size
    if (headerEnd < cursor || actual !== id || type !== 'blob' || !Number.isSafeInteger(size) ||
      size < 0 || raw[end] !== 10) throw new Error('Invalid staged blob: ' + name)
    const destination = safeDestination(scratch, name)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, raw.subarray(start, end))
    cursor = end + 1
  }
  if (cursor !== raw.length) throw new Error('Unexpected extra bytes in staged source')
}

export async function withStagedFrontend(root, run, env = process.env) {
  const entries = indexFiles(root, env)
  if (!entries.length) return run(root, [])
  const scratch = mkdtempSync(join(tmpdir(), 'waylane-staged-front-'))
  try {
    copyFileSync(join(root, 'biome.quality.json'), join(scratch, 'biome.quality.json'))
    loadBlobs(root, entries, scratch, env)
    return await run(scratch, entries.map(entry => entry.name).sort())
  } finally {
    rmSync(scratch, { recursive: true })
  }
}

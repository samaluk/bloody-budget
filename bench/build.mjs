import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const workspace = resolve(import.meta.dirname, '..')

export async function prepare(mode) {
  const lockfile = join(workspace, 'package.lock')
  const locked = await readFile(lockfile)
  const blood = args => execFileSync('blood', args, { cwd: workspace, stdio: ['ignore', 2, 2] })
  blood(['pkg', 'fetch'])
  assert.deepEqual(await readFile(lockfile), locked, 'blood pkg fetch changed package.lock')
  if (!mode) return
  const directory = join(workspace, '.build', mode === 'release' ? '' : 'bench')
  await mkdir(directory, { recursive: true })
  const binary = join(directory, 'bloody-budget')
  blood(['--frozen', 'build', 'budgetcli.main', `--${mode}`, '-o', binary])
  return binary
}

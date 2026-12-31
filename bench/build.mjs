import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const workspace = resolve(import.meta.dirname, '..')

export async function prepare(mode) {
  const start = performance.now()
  const lockfile = join(workspace, 'package.lock')
  const locked = await readFile(lockfile)
  const blood = args => execFileSync('blood', args, { cwd: workspace, stdio: ['ignore', 2, 2] })
  blood(['pkg', 'fetch'])
  assert.deepEqual(await readFile(lockfile), locked, 'blood pkg fetch changed package.lock')
  if (!mode) return
  const directory = join(workspace, '.build', mode === 'release' ? '' : 'bench')
  await mkdir(directory, { recursive: true })
  const binary = join(directory, 'bloody-budget')
  const before = statSync(binary, { bigint: true, throwIfNoEntry: false })
  blood(['--frozen', 'build', 'budgetcli.main', `--${mode}`, '-o', binary])
  const after = statSync(binary, { bigint: true })
  const reused = before?.ino === after.ino && before.ctimeNs === after.ctimeNs
  console.error(`CLI preparation · ${mode} · ${reused ? 'reused existing binary' : 'built binary'} · ${Math.round(performance.now() - start)} ms`)
  return binary
}

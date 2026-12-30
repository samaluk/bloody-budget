import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'

const MiB = 1024 * 1024

async function packageBytes(directory) {
  let bytes = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) bytes += await packageBytes(path)
    if (entry.isFile()) bytes += (await stat(path)).size
  }
  return bytes
}

export async function sizes(binary) {
  const query = '[name="@actual-app/api"], [name="@actual-app/api"] *'
  const packages = JSON.parse(execFileSync('npm', ['query', query], { cwd: import.meta.dirname, maxBuffer: 16 * MiB }))
  assert.ok(packages.some(p => p.name === '@actual-app/api'))
  assert.ok(packages.some(p => p.name === '@actual-app/core'))
  assert.ok(!packages.some(p => p.name === '@actual-app/sync-server'))
  const paths = new Set(packages.map(p => p.path))
  let bytes = 0
  for (const path of paths) bytes += await packageBytes(path)
  return { binary: (await stat(binary)).size, packages: bytes, node: (await stat(process.execPath)).size }
}

export async function measure(server, command, vars) {
  const usage = join(server.root, 'usage')
  const env = { PATH: process.env.PATH, TZ: 'UTC', HOME: server.root, LC_ALL: 'C', ...vars }
  const start = performance.now()
  const child = spawn('time', ['-o', usage, '-f', '%M', '--', ...command], {
    cwd: server.root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  function kill() {
    if (child.pid && child.exitCode == null && child.signalCode == null) process.kill(-child.pid, 'SIGTERM')
  }
  server.track({ kill })
  const timeout = setTimeout(kill, 180000)
  try {
    const [[code, signal], out, err] = await Promise.all([once(child, 'close'), text(child.stdout), text(child.stderr)])
    const ms = performance.now() - start
    assert.equal(code, 0, `Client failed (${signal ?? code}) ${err}`)
    const rssKiB = Number(await readFile(usage, 'utf8'))
    assert.ok(Number.isFinite(rssKiB) && rssKiB > 0)
    return { ms, rssKiB, result: out.trim() ? JSON.parse(out) : undefined }
  } finally {
    clearTimeout(timeout)
    server.track(undefined)
  }
}

function median(values) {
  values.sort((a, b) => a - b)
  const index = Math.floor(values.length / 2)
  return values.length % 2 ? values[index] : (values[index - 1] + values[index]) / 2
}

export function summarize(samples) {
  const summary = []
  for (const group of Object.values(Object.groupBy(samples, s => s.case + '/' + s.client))) {
    const { client, case: name, rows } = group[0]
    const ms = median(group.map(s => s.ms))
    const rss = Math.max(...group.map(s => s.rssKiB))
    const rowsPerSecond = rows ? Math.round(rows * 1000 / ms) : undefined
    const result = { case: name, client, runs: group.length, medianMs: +ms.toFixed(1), peakMiB: +(rss / 1024).toFixed(1) }
    if (rows) result.rowsPerSecond = rowsPerSecond
    summary.push(result)
  }
  return summary
}

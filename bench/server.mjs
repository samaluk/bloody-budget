import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import * as api from '@actual-app/api'

export const host = '127.0.0.1'

export async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

export async function close(server) {
  if (!server.listening) return
  const stopped = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await stopped
}

export async function startServer() {
  const reservation = createServer()
  const port = await listen(reservation)
  await close(reservation)
  const url = `http://${host}:${port}`
  const password = randomBytes(24).toString('hex')
  const root = await mkdtemp(join(tmpdir(), 'bloody-budget-'))
  const server = spawn(process.execPath, [join(import.meta.dirname, 'node_modules/.bin/actual-server')], {
    cwd: root,
    env: { HOME: root, TZ: 'UTC', NO_COLOR: '1', ACTUAL_HOSTNAME: host, ACTUAL_PORT: String(port), ACTUAL_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const stopped = once(server, 'exit')
  const requests = []
  const output = createInterface({ input: server.stdout })
  const { promise, resolve } = Promise.withResolvers()
  output.on('line', line => {
    if (line.includes(`Listening on ${host}:${port}`)) resolve()
    const match = / (?:GET|POST) (\d+) (\/\S+)$/.exec(line)
    if (match) requests.push({ status: Number(match[1]), path: match[2] })
  })

  let active
  function track(child) {
    active = child
  }

  function stop() {
    active?.kill('SIGTERM')
    server.kill('SIGTERM')
  }

  const signals = ['SIGINT', 'SIGTERM', 'exit']
  for (const signal of signals) process.once(signal, stop)

  async function shutdown() {
    stop()
    for (const signal of signals) process.off(signal, stop)
    try {
      await stopped
    } finally {
      await rm(root, { recursive: true })
    }
  }

  async function fixture(directory, action) {
    const dataDir = join(root, directory)
    await mkdir(dataDir)
    const lib = await api.init({ serverURL: url, password, dataDir, verbose: false })
    try {
      return await action(lib)
    } finally {
      await api.shutdown()
    }
  }

  try {
    const timeout = AbortSignal.timeout(15000)
    await Promise.race([
      promise,
      stopped.then(() => { throw Error('actual-server exited during startup') }),
      once(timeout, 'abort').then(() => { throw Error('actual-server startup timed out') }),
    ])
    const boot = await fetch(url + '/account/bootstrap', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }), redirect: 'error',
    })
    assert.equal(boot.status, 200)
    await boot.arrayBuffer()
    return { url, password, root, requests, track, fixture, shutdown }
  } catch (error) {
    await shutdown()
    throw error
  }
}

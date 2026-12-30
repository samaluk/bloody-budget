import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buffer } from 'node:stream/consumers'
import * as api from '@actual-app/api'
import { create, fromBinary, merkle, MessageSchema, SyncRequestSchema, SyncResponseSchema, Timestamp, toBinary } from '@actual-app/crdt'

import { seedRules, verifyApi } from './api.mjs'
import { verifyCli } from './cli.mjs'
import { encryptedTrial } from './encryption.mjs'

process.env.TZ = 'UTC'
const workspace = resolve(import.meta.dirname, '..')
const lockfile = join(workspace, 'package.lock')
const locked = await readFile(lockfile)
execFileSync('blood', ['pkg', 'fetch'], { cwd: workspace, stdio: 'inherit' })
assert.deepEqual(await readFile(lockfile), locked, 'blood pkg fetch changed package.lock')

const encryption = process.argv.includes('--encrypted') ? encryptedTrial() : undefined
const checkingCli = !!encryption || process.argv.includes('--cli')
const binary = join(workspace, '.build', 'bench', 'bloody-budget')
if (checkingCli) {
  await mkdir(join(workspace, '.build', 'bench'), { recursive: true })
  execFileSync('blood', ['--frozen', 'build', 'budgetcli.main', '--dev', '-o', binary], {
    cwd: workspace, stdio: 'inherit',
  })
}

const root = await mkdtemp(join(tmpdir(), 'bloody-budget-'))
const password = randomBytes(24).toString('hex')
const host = '127.0.0.1'
const logs = []
const paths = new Set(['/account/login', '/sync/list-user-files', '/sync/download-user-file', '/sync/sync'])
if (encryption) {
  paths.add('/sync/user-get-key')
  paths.add('/sync/get-user-file-info')
}
const checkingApi = process.argv.includes('--api')
const recovery = process.argv.includes('--recovery')
let interruptWrite = recovery
let retry
let imported
let activeTest

async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

async function close(server) {
  if (!server.listening) return
  server.close()
  server.closeAllConnections()
  await once(server, 'close')
}

async function fixture(url, directory, action) {
  const dataDir = join(root, directory)
  await mkdir(dataDir)
  const lib = await api.init({ serverURL: url, password, dataDir, verbose: false })
  try {
    return await action(lib)
  } finally {
    await api.shutdown()
  }
}

function observer(url) {
  return createServer(async (req, res) => {
    try {
      assert.ok(paths.has(req.url))
      const body = await buffer(req)
      const headers = {}
      for (const key of ['content-type', 'x-actual-token', 'x-actual-file-id']) {
        if (req.headers[key]) headers[key] = req.headers[key]
      }
      encryption?.inspect(req.url, body, headers)
      const reply = await fetch(url + req.url, {
        method: req.method, headers, body: req.method === 'GET' ? undefined : body, redirect: 'error',
      })
      let bytes = Buffer.from(await reply.arrayBuffer())
      if (reply.ok && encryption) bytes = encryption.response(req.url, bytes)
      const call = { path: req.url }
      if (reply.ok && req.url === '/sync/sync') {
        const request = fromBinary(SyncRequestSchema, body)
        const response = fromBinary(SyncResponseSchema, bytes)
        if (encryption) bytes = encryption.exchange(request, response, bytes)
        call.sent = request.messages.length
        call.received = response.messages.length
        call.since = request.since
        if (call.sent) {
          const stamps = request.messages.map(message => message.timestamp)
          imported ??= stamps
          if (interruptWrite) {
            interruptWrite = false
            retry = stamps
            logs.push(call)
            res.writeHead(503).end()
            return
          }
          if (retry) {
            assert.deepEqual(stamps, retry)
            retry = undefined
          }
        }
      }
      logs.push(call)
      res.writeHead(reply.status, { 'content-type': reply.headers.get('content-type') })
      res.end(bytes)
    } catch (error) {
      console.error(error.message)
      res.writeHead(502).end()
    }
  })
}

async function verifyCache(directory, phase, expectedRows) {
  const entries = await readdir(directory, { withFileTypes: true })
  const budgets = entries.filter(entry => entry.isDirectory())
  assert.equal(budgets.length, 1)
  const cache = join(directory, budgets[0].name)
  assert.equal((await stat(cache)).mode & 0o077, 0)
  const path = join(cache, 'db.sqlite')
  const contents = await readFile(path)
  assert.ok(!contents.includes(password))
  encryption?.checkCache(contents)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(db.prepare('SELECT count(*) AS n FROM v_transactions').get().n, expectedRows)
    assert.equal(db.prepare("SELECT value FROM bb_prefs WHERE id = 'budgetName'").get().value, 'Fixture')
    const { clock } = db.prepare('SELECT clock FROM messages_clock').get()
    const { since } = db.prepare('SELECT since FROM bb_sync').get()
    const saved = JSON.parse(clock)
    const stamps = db.prepare('SELECT timestamp FROM messages_crdt ORDER BY timestamp').all()
    const tree = stamps.reduce((tree, row) => merkle.insert(tree, Timestamp.parse(row.timestamp)), {})
    assert.deepEqual(saved.merkle, merkle.prune(tree))
    assert.equal(since < imported.at(-1), phase === 'interrupt')
    assert.notEqual(Timestamp.parse(saved.timestamp).node(), Timestamp.parse(stamps[0].timestamp).node())
  } finally {
    db.close()
  }
}

async function native(port, group, phase, expectedRows = 1) {
  const returning = !['import', 'interrupt', 'api-create'].includes(phase)
  const trial = { port, password, group, phase, directory: join(root, 'blood') }
  const test = spawn('blood', ['--frozen', 'test', '--tag', 'oracle', '--show-output'], {
    cwd: workspace,
    env: { ...process.env, BLOODY_BUDGET_TRIAL: JSON.stringify(trial), BLOOD_NO_VERDICT_CACHE: '1' },
    stdio: 'inherit',
  })
  activeTest = test
  const [code] = await once(test, 'exit')
  activeTest = undefined
  assert.equal(code, 0, 'Blood rehearsal failed')
  await verifyCache(trial.directory, phase, expectedRows)
  const calls = logs.splice(0)
  const downloads = calls.filter(call => call.path === '/sync/download-user-file')
  assert.equal(downloads.length, returning ? 0 : 1)
  const syncs = calls.filter(call => call.path === '/sync/sync')
  if (checkingApi) {
    assert.ok(syncs.some(call => call.sent > 0))
    assert.deepEqual([syncs.at(-1).sent, syncs.at(-1).received], [0, 0])
    console.log(`${phase} · ${downloads.length} ZIP · ${syncs.reduce((n, call) => n + call.sent, 0)} sent · idle sync 0/0`)
    return
  }
  assert.ok(imported?.length === 7)
  if (phase === 'interrupt') {
    assert.deepEqual(syncs.map(call => [call.sent, call.received]), [[0, 1], [7, 0]])
    console.log('Withheld the receipt after the server accepted the import.')
    return
  }
  if (phase === 'repair') {
    assert.equal(syncs.length, 4)
    assert.deepEqual([syncs[0].sent, syncs[0].received], [0, 0])
    const minute = Math.floor(Timestamp.parse(imported[0]).millis() / 60000) * 60000
    assert.equal(Timestamp.parse(syncs[1].since).millis(), minute)
    assert.equal(syncs[1].received, syncs[1].sent + 1)
    assert.deepEqual(syncs.slice(2).map(call => [call.sent, call.received]), [[0, 0], [0, 0]])
    console.log('Merkle repair found the late edit in the divergent minute.')
    return
  }
  assert.equal(syncs.length, 3)
  assert.ok(syncs.every(call => call.since !== Timestamp.zero.toString()))
  const replay = recovery && returning
  assert.deepEqual(syncs.map(call => [call.sent, call.received]), [replay ? [7, 8] : [0, 1], [returning ? 0 : 7, 0], [0, 0]])
  if (replay) {
    assert.equal(retry, undefined)
    console.log('Reopen · 0 ZIP · 7 identical cells retried · 1 new edit · idle sync 0/0')
    return
  }
  console.log(`${returning ? 'Reopen' : 'Download'} · ${downloads.length} ZIP · ${syncs[0].received} received · ${syncs[1].sent} sent · idle sync 0/0`)
}

async function backdate(url, fileId, groupId, row) {
  const auth = await fetch(url + '/account/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
  })
  const { data: { token } } = await auth.json()
  const first = Timestamp.parse(imported[0])
  const timestamp = new Timestamp(first.millis(), first.counter(), '0000000000000001').toString()
  const content = toBinary(MessageSchema, create(MessageSchema, {
    dataset: 'accounts', row, column: 'offbudget', value: 'N:1',
  }))
  const packet = create(SyncRequestSchema, {
    fileId, groupId, since: imported.at(-1), messages: [{ timestamp, content }],
  })
  const reply = await fetch(url + '/sync/sync', {
    method: 'POST', headers: { 'content-type': 'application/actual-sync', 'x-actual-token': token },
    body: toBinary(SyncRequestSchema, packet),
  })
  assert.equal(reply.status, 200)
  await reply.arrayBuffer()
}

async function verify(url, port) {
  const boot = await fetch(url + '/account/bootstrap', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
  })
  assert.equal(boot.status, 200)
  const { id, group, file } = await fixture(url, 'author', async lib => {
    assert.deepEqual(await lib.send('create-budget', { budgetName: 'Fixture', avoidUpload: true }), {})
    const id = await api.createAccount({ name: 'Checking' })
    if (checkingApi || checkingCli) await seedRules()
    assert.deepEqual(await lib.send('upload-budget', {}), {})
    if (encryption) assert.deepEqual(await lib.send('key-make', { password: encryption.password }), {})
    const remote = (await api.getBudgets()).find(file => file.state === 'remote')
    assert.equal(!!remote.encryptKeyId, !!encryption)
    await api.updateAccount(id, { name: 'Everyday' })
    await api.sync()
    return { id, group: remote.groupId, file: remote.cloudFileId }
  })
  if (checkingApi || checkingCli) {
    const run = (phase, rows) => native(port, group, phase, rows)
    const visit = (directory, action) => fixture(url, directory, async () => {
      await api.downloadBudget(group, { password: encryption?.password })
      await action()
    })
    if (checkingCli) {
      return verifyCli({
        binary, root, server: `http://${host}:${port}`, group, password, encryption, account: id, logs, visit, verifyCache,
        track: child => { activeTest = child },
        interrupt: () => { interruptWrite = true },
      })
    }
    return verifyApi(run, visit, id)
  }
  await native(port, group, recovery ? 'interrupt' : 'import')
  await fixture(url, 'reader', async () => {
    await api.downloadBudget(group)
    const rows = await api.getTransactions(id, '2026-06-01', '2026-06-30')
    assert.equal(rows.length, 1)
    const [row] = rows
    assert.equal(row.imported_id, 'bank-1')
    assert.equal(row.amount, -1234)
    assert.equal(row.imported_payee, 'Café Ñandú')
    assert.equal(row.date, '2026-06-05')
    assert.equal(row.cleared, true)
    assert.ok(row.sort_order > 0)
    console.log(`Official read-back · ${row.imported_payee} · ${row.amount} · ${row.imported_id}`)
    await api.updateTransaction(row.id, { notes: 'Edited in Actual' })
    await api.sync()
  })
  await native(port, group, 'resume')
  console.log('The native cache received the official edit and skipped the duplicate import.')
  if (recovery) {
    await backdate(url, file, group, id)
    await native(port, group, 'repair')
    await fixture(url, 'final', async () => {
      await api.downloadBudget(group)
      assert.equal((await api.getAccounts())[0].offbudget, true)
      const rows = await api.getTransactions(id, '2026-06-01', '2026-06-30')
      assert.equal(rows.length, 1)
      assert.equal(rows[0].notes, 'Edited in Actual')
    })
  }
}

const reservation = createServer()
const port = await listen(reservation)
await close(reservation)
const url = `http://${host}:${port}`
const proxy = observer(url)
const server = spawn(process.execPath, [join(import.meta.dirname, 'node_modules/.bin/actual-server')], {
  cwd: root,
  env: { HOME: root, TZ: 'UTC', ACTUAL_HOSTNAME: host, ACTUAL_PORT: String(port), ACTUAL_DATA_DIR: root },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const stopped = once(server, 'exit')
function stop() {
  activeTest?.kill('SIGTERM')
  server.kill('SIGTERM')
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
process.once('exit', stop)
try {
  const ready = new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(Error('actual-server startup timed out')), 15000)
    timer.unref()
    server.stdout.on('data', chunk => {
      output += chunk
      if (output.includes(`Listening on ${host}:${port}`)) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  await Promise.race([ready, stopped.then(() => { throw Error('actual-server exited during startup') })])
  await verify(url, await listen(proxy))
} finally {
  stop()
  await Promise.all([close(proxy), stopped])
  await rm(root, { recursive: true })
}

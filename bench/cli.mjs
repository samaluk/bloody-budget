import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, link, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import * as api from '@actual-app/api'

import { verifyBudgets } from './budgets.mjs'
import { verifyCommands } from './commands.mjs'
import { verifyQueries } from './queries.mjs'

export async function verifyCli({ binary, root, server, group, password, encryption, account, logs, visit, verifyCache, track, interrupt }) {
  const directory = join(root, 'blood')
  const file = join(root, 'password')
  const env = {
    BLOODY_BUDGET_SERVER: server,
    BLOODY_BUDGET_SYNC_ID: group,
    BLOODY_BUDGET_DATA_DIR: directory,
    BLOODY_BUDGET_PASSWORD_FILE: file,
  }
  async function run(args, { input, human = false, status = 0, vars = {} } = {}) {
    const child = spawn(binary, human ? args : ['--json', ...args], {
      cwd: root, env: { ...env, ...vars }, timeout: 30000,
    })
    track(child)
    const finished = once(child, 'close')
    child.stdin.end(input === undefined ? '' : JSON.stringify(input))
    const [[code], out, err] = await Promise.all([finished, text(child.stdout), text(child.stderr)])
    track(undefined)
    assert.ok(!out.includes(password) && !err.includes(password), 'A password was printed')
    if (encryption) assert.ok(!out.includes(encryption.password) && !err.includes(encryption.password))
    assert.equal(code, status, `${args[0]} exited with ${code}. ${err}`)
    assert.equal(status ? out : err, '')
    const result = (status ? err : out).trim()
    return human ? result : JSON.parse(result)
  }

  await writeFile(file, password + '\r\n', { mode: 0o600 })
  const login = ['login']
  assert.equal((await run(login)).authenticated, true)
  assert.equal(await run(login, {
    human: true, vars: { BLOODY_BUDGET_PASSWORD_FILE: undefined, BLOODY_BUDGET_PASSWORD: password },
  }), 'Authenticated')
  assert.match((await run(login, {
    status: 2, vars: { BLOODY_BUDGET_PASSWORD: password },
  })).error, /either/)
  await chmod(file, 0o644)
  assert.match((await run(login, { status: 2 })).error, /0600/)
  await chmod(file, 0o600)
  const alias = join(root, 'alias')
  await link(file, alias)
  await run(login, { status: 2 })
  await unlink(alias)
  await symlink(file, alias)
  await run(['login', '--password-file', alias], { status: 1 })
  assert.ok(logs.length === 2 && logs.every(call => call.path === '/account/login'))
  await encryption?.prepare(run, env, root, logs)
  const downloaded = await run(['download'])
  assert.deepEqual(downloaded, { downloaded: true, sync: { sent: 0, received: 1, rounds: 1 } })
  const accounts = await run(['accounts'])
  assert.equal(accounts.length, 1)
  assert.equal(accounts[0].id, account)
  assert.equal(accounts[0].name, 'Everyday')
  assert.match(await run(['accounts'], { human: true }), /Everyday/)
  console.log('CLI · authenticated · 1 ZIP · received account rename to Everyday')

  const batch = [{ date: '2026-06-05', amount: -1234, payee_name: 'CAFÉ ÑANDÚ', imported_id: 'bank-1' }]
  const load = ['import', '--account', account]
  const list = ['transactions', '--account', account, '--start', '2026-06-01', '--end', '2026-06-30']
  assert.match((await run(load, { status: 2, input: [{ date: '2026-06-05', amount: 'bad' }] })).error, /JSON/)
  assert.match((await run(['query', '--file', '-'], { status: 2, input: { cleard: true } })).error, /JSON/)
  assert.equal((await run([...load, '--dry-run'], { input: batch })).dry_run, true)
  const preview = await run([...load, '--dry-run'], { input: batch, human: true })
  assert.match(preview, /1 added/)
  assert.deepEqual(await run(list), [])
  assert.ok(logs.every(call => !call.sent))
  console.log(preview)
  const result = await run(load, { input: [...batch, ...batch] })
  assert.equal(result.dry_run, false)
  assert.equal(result.added.length, 1)
  assert.equal(result.ignored, 1)
  const path = join(root, 'batch.json')
  await writeFile(path, JSON.stringify(batch))
  const beforeReplay = logs.length
  assert.equal((await run([...load, '--file', path])).ignored, 1)
  assert.equal(logs.slice(beforeReplay).filter(call => call.path === '/sync/sync').length, 1)
  assert.equal(logs.filter(call => call.sent).length, 1)
  await verifyCache(directory, 'cli', 1)
  await visit('cli-reader', async () => {
    const rows = await api.getTransactions(account, '2026-06-01', '2026-06-30')
    assert.equal(rows.length, 1)
    const [row] = rows
    assert.equal(row.id, result.added[0])
    assert.equal(row.amount, -1234)
    assert.equal(row.imported_id, 'bank-1')
    assert.equal(row.imported_payee, 'Café Ñandú')
    assert.equal(row.payee, (await api.getPayees()).find(p => p.name === 'Bodega').id)
    console.log('Official read-back · Café Ñandú → Bodega · -1234 · 1 import · duplicates skipped')
    await api.updateTransaction(row.id, { notes: 'Edited in Actual' })
    await api.sync()
  })
  await encryption?.rejectEdit(run, directory)
  const sync = await run(['sync'])
  assert.deepEqual(sync, { downloaded: false, sync: { sent: 0, received: 1, rounds: 1 } })
  assert.equal((await run(list))[0].notes, 'Edited in Actual')
  assert.deepEqual((await run(['sync'])).sync, { sent: 0, received: 0, rounds: 1 })
  assert.equal(logs.filter(call => call.path === '/sync/download-user-file').length, 1)
  console.log('CLI · received the official edit · 0 more ZIPs · idle sync 0/0')
  await verifyBudgets(run, visit, account)
  await verifyQueries(run, visit, account)
  await verifyCommands(run, visit, account)

  interrupt()
  const problem = await run(['transactions', 'add', '--account', account], {
    status: 1, input: [{ date: '2026-06-06', amount: -77, imported_id: 'retry-once' }],
  })
  assert.match(problem.error, /Saved locally.*sync/)
  assert.equal(problem.saved_locally, true)
  await encryption?.rejectDowngrade(run, logs)
  assert.ok((await run(['sync'])).sync.sent > 0)
  assert.deepEqual((await run(['sync'])).sync, { sent: 0, received: 0, rounds: 1 })
  await visit('retry', async () => {
    const rows = await api.getTransactions(account, '2000-01-01', '2200-01-01')
    assert.equal(rows.filter(row => row.imported_id === 'retry-once').length, 1)
    const count = rows.reduce((n, row) => n + 1 + (row.subtransactions?.length ?? 0), 0)
    await verifyCache(directory, 'cli-final', count)
  })
  console.log('CLI · saved locally after a lost receipt · retried the same timestamps · one official row')
  assert.equal(logs.filter(call => call.path === '/sync/download-user-file').length, 1)
}

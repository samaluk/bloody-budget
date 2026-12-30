import assert from 'node:assert/strict'
import { glob, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as api from '@actual-app/api'

import { measure } from './measure.mjs'
import { startServer } from './server.mjs'

function batch(start, size) {
  return Array.from({ length: size }, (_, index) => {
    const i = start + index
    return {
      date: '2026-06-' + String(i % 28 + 1).padStart(2, '0'),
      amount: -(100 + i), imported_id: 'bank-' + i, imported_payee: 'Market ' + (i % 20), cleared: true,
    }
  })
}

async function seed(server) {
  return server.fixture('author', async lib => {
    assert.deepEqual(await lib.send('create-budget', { budgetName: 'Fixture', avoidUpload: true }), {})
    const account = await api.createAccount({ name: 'Checking' })
    assert.deepEqual(await lib.send('upload-budget', {}), {})
    const remote = (await api.getBudgets()).find(file => file.state === 'remote')
    await api.updateAccount(account, { name: 'Everyday' })
    await api.sync()
    return { account, group: remote.groupId }
  })
}

async function checkCache(directory, account, count, edited) {
  const paths = await Array.fromAsync(glob('*/db.sqlite', { cwd: directory }))
  assert.equal(paths.length, 1)
  const db = new DatabaseSync(join(directory, paths[0]), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT name FROM accounts WHERE id = ?').get(account).name, 'Everyday')
    assert.equal(db.prepare('SELECT count(*) AS n FROM v_transactions').get().n, count)
    if (edited) assert.equal(db.prepare('SELECT notes FROM transactions WHERE financial_id = ?').get('bank-0').notes, 'Remote edit')
  } finally {
    db.close()
  }
}

async function verifyImport(server, group, account, expected, edit) {
  await server.fixture('read-' + expected.length, async () => {
    await api.downloadBudget(group)
    const actual = await api.getTransactions(account, '2026-06-01', '2026-06-30')
    assert.equal(actual.length, expected.length)
    const rows = new Map(actual.map(row => [row.imported_id, row]))
    for (const input of expected) {
      const row = rows.get(input.imported_id)
      assert.ok(row)
      for (const field of Object.keys(input)) assert.equal(row[field], input[field])
    }
    const first = rows.get('bank-0')
    if (edit) {
      await api.updateTransaction(first.id, { notes: 'Remote edit' })
      await api.sync()
    } else {
      assert.equal(first.notes, 'Remote edit')
    }
  })
}

export async function workload(binary, client, round, counts) {
  const server = await startServer()
  try {
    const { root, url, password, requests } = server
    const { account, group } = await seed(server)
    const directory = join(root, 'client')
    const file = join(root, 'transactions.json')
    await mkdir(directory)
    const blood = client === 'bloody-budget'
    const vars = blood ? {
      BLOODY_BUDGET_SERVER: url, BLOODY_BUDGET_PASSWORD: password,
      BLOODY_BUDGET_DATA_DIR: directory, BLOODY_BUDGET_SYNC_ID: group,
    } : { BENCH_SERVER: url, BENCH_PASSWORD: password, BENCH_CACHE: directory, BENCH_GROUP: group }
    const samples = []
    async function run(name, operation, rows) {
      if (rows) await writeFile(file, JSON.stringify(rows))
      const command = blood ? [binary, '--json', operation] : [process.execPath, join(import.meta.dirname, 'official.mjs'), operation]
      if (rows) command.push(...(blood ? ['--account', account, '--file', file] : [account, file]))
      const start = requests.length
      const { ms, rssKiB, result } = await measure(server, command, vars)
      const calls = requests.slice(start)
      const count = suffix => calls.filter(call => call.path.endsWith(suffix)).length
      assert.ok(calls.every(call => call.status === 200), JSON.stringify(calls))
      assert.equal(count('/login'), 1)
      const downloads = count('/download-user-file')
      const syncs = count('/sync/sync')
      assert.equal(downloads, operation === 'download' ? 1 : 0)
      assert.equal(syncs > 0, operation !== 'login')
      if (rows) assert.equal(result.added.length, rows.length)
      if (blood && operation === 'sync') {
        assert.equal(result.downloaded, false)
        assert.equal(result.sync.received, name === 'delta' ? 1 : 0)
      }
      samples.push({ round, client, case: name, rows: rows?.length, ms, rssKiB, downloads, syncs })
      console.error(`Round ${round} · ${client} · ${name} · ${ms.toFixed(1)} ms · ${(rssKiB / 1024).toFixed(1)} MiB`)
    }

    const first = batch(0, counts[0])
    const next = batch(first.length, counts[1])
    await run('login', 'login')
    await run('download', 'download')
    await checkCache(directory, account, 0, false)
    await run('import ' + first.length, 'import', first)
    await verifyImport(server, group, account, first, true)
    await run('delta', 'sync')
    await checkCache(directory, account, first.length, true)
    await run('idle', 'sync')
    await run('import ' + next.length, 'import', next)
    await verifyImport(server, group, account, [...first, ...next], false)
    await checkCache(directory, account, first.length + next.length, true)
    return samples
  } finally {
    await server.shutdown()
  }
}

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import * as api from '@actual-app/api'

const [operation, account, file] = process.argv.slice(2)
const { BENCH_SERVER: serverURL, BENCH_PASSWORD: password, BENCH_CACHE: dataDir, BENCH_GROUP: group } = process.env
assert.match(serverURL, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(password && dataDir && group)
assert.ok(['login', 'download', 'sync', 'import'].includes(operation))

await api.init({ serverURL, password, dataDir, verbose: false })
try {
  if (operation !== 'login') await api.downloadBudget(group)
  if (operation === 'import') {
    const rows = JSON.parse(await readFile(file, 'utf8'))
    const result = await api.importTransactions(account, rows)
    await setImmediate()
    await api.sync()
    process.stdout.write(JSON.stringify(result))
  }
} finally {
  await api.shutdown()
}

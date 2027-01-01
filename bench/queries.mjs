import assert from 'node:assert/strict'
import * as api from '@actual-app/api'

const columns = [
  'id', 'date', 'account', 'amount', 'payee', 'category', 'cleared', 'reconciled', 'notes',
  'imported_id', 'imported_payee', 'is_parent', 'is_child', 'parent_id', 'transfer_id', 'starting_balance_flag',
]
const metrics = [{ count: { $count: '$id' } }, { total: { $sum: '$amount' } }]

function project(row, grouped) {
  const record = Object.fromEntries(columns.map(key => [key, row[key]]))
  if (row._unmatched) record._unmatched = true
  if (grouped) record.subtransactions = row.subtransactions.map(part => project(part, false))
  return record
}

export async function verifyQueries(run, visit, account) {
  const query = (args, input) => run(['query', ...args, '--file', '-'], { input })
  const compare = async (official, input, args = []) => {
    const expected = (await api.aqlQuery(official.select(columns))).data
    const actual = await query(args, input)
    assert.deepEqual(actual.map(row => project(row, input.splits === 'grouped')), expected)
  }
  await visit('queries', async () => {
    const base = api.q('transactions').filter({ account })
    for (const splits of ['inline', 'none', 'grouped', 'all']) {
      const filtered = base.options({ splits })
      await compare(filtered, { account, splits })
      const [summary] = (await api.aqlQuery(filtered.select(metrics))).data
      assert.deepEqual(await query(['totals'], { account, splits }), summary)
    }
    const [child] = (await api.aqlQuery(base.filter({ is_child: true }).select(['category', 'parent_id']))).data
    assert.ok(child.category && child.parent_id)
    const rejected = await run(['transactions', 'update', '--id', child.parent_id], {
      status: 2, input: { subtransactions: [{ amount: -1000, categry: child.category }] },
    })
    assert.match(rejected.error, /JSON/)
    await compare(base.options({ splits: 'grouped' }).filter({ category: child.category }),
      { account, splits: 'grouped', category: child.category })
    await compare(base.filter({ amount: { $gte: -1234 } }).filter({ amount: { $lte: 0 } })
      .filter({ cleared: true }).orderBy({ amount: 'asc' }).offset(1).limit(1),
      { account, min_amount: -1234, max_amount: 0, cleared: true }, ['--order', 'amount-asc', '--offset', '1', '--limit', '1'])
    for (const by of ['account', 'payee', 'category', 'date', 'month']) {
      const key = by === 'month' ? { $month: '$date' } : by
      const grouped = base.groupBy(key).orderBy(key).select([{ key }, ...metrics])
      assert.deepEqual(await query(['group', '--by', by], { account }), (await api.aqlQuery(grouped)).data)
    }
    console.log('ActualQL · 4 split modes · child match · pagination · counts, sums and 5 grouping keys agree')
  })
}

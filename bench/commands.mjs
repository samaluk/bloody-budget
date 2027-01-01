import assert from 'node:assert/strict'
import * as api from '@actual-app/api'

export async function verifyCommands(run, visit, account) {
  const create = async (kind, name, args = []) => (await run([kind, 'create', '--name', name, ...args])).id
  const edit = (kind, id, input) => run([kind, 'update', '--id', id], { input })
  const remove = (kind, id, args = []) => run([kind, 'delete', '--id', id, ...args])
  const period = (await run(['budget', 'months'])).at(-12)
  const groups = await run(['categories', 'groups'])
  const group = groups.find(g => !g.is_income).id
  const reserve = await create('accounts', 'Reserve', ['--initial-balance', '2000'])
  const shop = await create('payees', 'Corner shop')
  const alias = await create('payees', 'Local shop')
  const fuel = await create('categories', 'Fuel', ['--group', group])
  const travel = await create('categories', 'Travel', ['--group', group])
  const input = {
    stage: 'post', conditionsOp: 'and',
    conditions: [{ field: 'payee', op: 'is', value: shop }],
    actions: [{ op: 'set', field: 'notes', value: 'Local purchase' }],
  }
  const rule = await run(['rules', 'create'], { input })
  assert.ok((await run(['rules'])).some(row => row.id === rule.id))
  const [id] = await run(['transactions', 'add', '--account', reserve], {
    input: [{ date: period + '-04', amount: -100, payee: alias, category: fuel, notes: 'Unedited' }],
  })
  for (const [kind, target, patch] of [
    ['accounts', reserve, { name: 'Unexpected', clsoed: true }],
    ['categories', fuel, { name: 'Unexpected', hiden: true }],
    ['transactions', id, { notes: 'Unexpected', amunt: -999 }],
  ]) {
    const failure = await run([kind, 'update', '--id', target], { input: patch, status: 2 })
    assert.match(failure.error, /JSON/)
  }
  const rows = () => api.getTransactions(reserve, '2000-01-01', '2200-01-01')
  await visit('created', async () => {
    assert.equal((await api.getAccounts()).find(a => a.id === reserve).name, 'Reserve')
    assert.equal((await api.getPayees()).find(p => p.id === shop).name, 'Corner shop')
    assert.equal((await api.getCategories()).find(c => c.id === fuel).group_id, group)
    assert.equal((await api.getRules()).find(r => r.id === rule.id).actions[0].value, 'Local purchase')
    assert.equal((await rows()).find(t => t.id === id).notes, 'Unedited')
    assert.equal((await rows()).find(t => t.starting_balance_flag).amount, 2000)
  })

  await edit('accounts', reserve, { name: 'Savings' })
  await run(['payees', 'update', '--id', shop, '--name', 'Kiosk'])
  await edit('categories', travel, { name: 'Transport', hidden: true })
  assert.ok((await run(['categories', '--visibility', 'hidden'])).some(c => c.id === travel))
  await edit('transactions', id, { amount: -125, notes: null, cleared: true })
  assert.equal(await run(['accounts', 'balance', '--id', reserve, '--cutoff', '2200-01-01']), 1875)
  rule.actions[0].value = 'Revised'
  await run(['rules', 'update'], { input: rule })
  await run(['payees', 'merge', '--target', shop, '--source', alias])
  await run(['budget', 'set-amount', '--month', period, '--category', fuel, '--amount', '200'])
  await remove('categories', fuel, ['--transfer', travel])
  await visit('edited', async () => {
    assert.equal((await api.getAccounts()).find(a => a.id === reserve).name, 'Savings')
    const payees = await api.getPayees()
    assert.equal(payees.find(p => p.id === shop).name, 'Kiosk')
    assert.ok(!payees.some(p => p.id === alias))
    const categories = await api.getCategories()
    assert.ok(!categories.some(c => c.id === fuel))
    const transport = categories.find(c => c.id === travel)
    assert.ok(transport.hidden && transport.name === 'Transport')
    assert.equal((await api.getRules()).find(r => r.id === rule.id).actions[0].value, 'Revised')
    const purchase = (await rows()).find(t => t.id === id)
    assert.equal(purchase.payee, shop)
    assert.equal(purchase.category, travel)
    assert.equal(purchase.amount, -125)
    assert.equal(purchase.notes, null)
    const plan = await api.getBudgetMonth(period)
    assert.equal(plan.categoryGroups.flatMap(g => g.categories).find(c => c.id === travel).budgeted, 200)
    assert.deepEqual(await run(['budget', 'month', '--month', period]), JSON.parse(JSON.stringify(plan)))
  })
  console.log('CLI · accounts, rules, payees and categories · edits, merges and transferred allocations verified')

  await run(['accounts', 'close', '--id', reserve, '--transfer-account', account])
  await visit('closed', async () => {
    assert.ok((await api.getAccounts()).find(a => a.id === reserve).closed)
    assert.equal((await rows()).find(t => t.transfer_id).amount, -1875)
  })
  await run(['accounts', 'reopen', '--id', reserve])
  await remove('transactions', id)
  await remove('rules', rule.id)
  await remove('payees', shop)
  await remove('categories', travel)
  await visit('reopened', async () => {
    assert.ok(!(await api.getAccounts()).find(a => a.id === reserve).closed)
    assert.ok(!(await rows()).some(t => t.id === id))
    assert.ok(!(await api.getRules()).some(r => r.id === rule.id))
    assert.ok(!(await api.getPayees()).some(p => p.id === shop))
    assert.ok(!(await api.getCategories()).some(c => c.id === travel))
  })
  await remove('accounts', reserve)
  await visit('deleted', async () => {
    assert.ok(!(await api.getAccounts()).some(a => a.id === reserve))
  })
  console.log('CLI · closing transfer, reopen and deletions verified by fresh official clients')
}

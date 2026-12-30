import assert from 'node:assert/strict'
import * as api from '@actual-app/api'

export async function seedRules() {
  const payee = await api.createPayee({ name: 'Bodega' })
  await api.createRule({
    stage: 'pre', conditionsOp: 'and',
    conditions: [{ field: 'imported_payee', op: 'contains', value: 'Café' }],
    actions: [{ op: 'set', field: 'payee', value: payee }],
  })
}

export async function verifyApi(run, visit, account) {
  await run('api-create', 2)
  await visit('create', async () => {
    const payees = await api.getPayees()
    const shop = payees.find(p => p.name === 'Bodega')
    const other = payees.find(p => p.name === 'Other Shop')
    assert.ok(shop && other && !payees.some(p => p.name === 'Café Ñandú'))
    const coffee = (await api.getCategories()).find(c => c.name === 'Coffee')
    const rules = await api.getRules()
    const rule = rules.find(r => r.actions.some(a => a.value === coffee.id))
    assert.equal(rules.length, 2)
    assert.equal(rule.conditions[0].value, shop.id)
    const rows = await api.getTransactions(account, '2026-06-01', '2026-06-30')
    assert.deepEqual(rows.map(t => t.imported_id), ['bank-1', 'bank-2'])
    const [first, second] = rows
    assert.equal(first.imported_payee, 'Café Ñandú')
    assert.equal(first.payee, shop.id)
    assert.equal(first.amount, -1234)
    assert.equal(first.category, coffee.id)
    assert.equal(first.notes, 'Morning stop')
    assert.equal(second.payee, other.id)
    assert.equal(first.sort_order - second.sort_order, 1024)
    console.log('Official read-back · Café Ñandú → Bodega → Coffee · Morning stop · 2 imports · 2 duplicates skipped')
    const control = await api.importTransactions(account, [{
      date: '2026-06-05', amount: -1234, imported_id: 'official', payee_name: ' CAFÉ ÑANDÚ ',
    }])
    assert.equal(control.added.length, 1)
    const twins = await api.getTransactions(account, '2026-06-05', '2026-06-05')
    const twin = twins.find(t => t.id === control.added[0])
    for (const key of ['date', 'amount', 'imported_payee', 'payee', 'category', 'notes', 'cleared']) {
      assert.equal(first[key], twin[key], `Native import disagrees with Actual on ${key}`)
    }
    await api.deleteTransaction(twin.id)
    await api.updateTransaction(first.id, { reconciled: true })
    await api.addTransactions(account, [{
      date: '2026-06-03', amount: -900, notes: 'Handwritten', cleared: false,
      subtransactions: [{ amount: -700 }, { amount: -200 }],
    }])
    await api.sync()
  })

  let reserve, pantry, store, closing, original
  const month = async () => (await api.getTransactions(account, '2026-06-01', '2026-06-30')).filter(t => !t.transfer_id)
  const all = id => api.getTransactions(id, '2000-01-01', '2200-01-01')
  const balance = id => api.getAccountBalance(id, new Date('2200-01-01T12:00:00Z'))
  await run('api-edit', 9)
  await visit('edit', async () => {
    const accounts = await api.getAccounts()
    assert.equal(accounts.find(a => a.id === account).name, 'Daily')
    reserve = accounts.find(a => a.name === 'Reserve').id
    assert.equal(await balance(reserve), 3500)
    const saved = await all(reserve)
    assert.equal(saved.find(t => t.starting_balance_flag).amount, 4000)
    const split = saved.find(t => t.is_parent)
    store = (await api.getPayees()).find(p => p.name === 'Corner Store').id
    pantry = (await api.getCategories()).find(c => c.name === 'Pantry').id
    assert.equal(split.payee, store)
    assert.deepEqual(split.subtransactions.map(s => s.amount), [-300, -200])
    assert.equal(split.subtransactions[0].category, pantry)
    assert.equal(split.subtransactions[1].notes, 'Remainder')
    const [first, second, third] = await month()
    assert.ok(first.reconciled && first.imported_payee === 'Café Ñandú')
    const coffee = (await api.getCategories()).find(c => c.id === first.category)
    assert.ok(coffee.hidden && coffee.name === 'Coffee beans')
    original = second.id
    assert.equal(second.amount, -1300)
    assert.equal(second.notes, 'Edited')
    assert.equal(second.category, pantry)
    assert.equal((await api.getPayees()).find(p => p.id === second.payee).name, 'Grocery')
    assert.equal(third.imported_id, 'bank-3')
    assert.equal(third.notes, 'Handwritten')
    assert.equal(third.date, '2026-06-04')
    assert.ok(third.cleared && third.subtransactions.every(s => s.cleared && s.date === third.date))
    assert.equal((await api.getRules()).find(r => r.stage === 'post').actions[1].value, 'Revised')
    console.log('Official read-back · account balance 3500 · split promoted · reconciled entry protected · edits visible')
  })
  await run('api-merge', 11)
  await visit('merge', async () => {
    assert.ok((await api.getAccounts()).find(a => a.id === reserve).closed)
    assert.equal(await balance(reserve), 0)
    closing = (await all(account)).find(t => t.notes === 'Closing account')
    assert.equal(closing.amount, 3500)
    assert.ok((await all(reserve)).some(t => t.id === closing.transfer_id && t.transfer_id === closing.id && t.amount === -3500))
    const [first, second] = await month()
    assert.equal(first.category, pantry)
    assert.equal(second.payee, store)
    assert.ok(!(await api.getPayees()).some(p => p.name === 'Grocery'))
    assert.ok(!(await api.getCategories()).some(c => c.name === 'Coffee beans'))
    assert.deepEqual((await api.getRules()).map(r => r.stage), ['pre'])
    console.log('Official read-back · account closed · linked transfer · payees merged · category reassigned · rule removed')
  })
  await run('api-reopen', 8)
  await visit('reopen', async () => {
    assert.equal((await api.getAccounts()).find(a => a.id === reserve).closed, false)
    assert.ok(!(await all(reserve)).some(t => t.is_parent))
    assert.ok(!(await api.getPayees()).some(p => p.id === store))
    assert.ok(!(await api.getCategories()).some(c => c.id === pantry))
    const replaced = (await month()).filter(t => t.imported_id === 'bank-2')
    assert.equal(replaced.length, 1)
    assert.notEqual(replaced[0].id, original)
    console.log('Official read-back · account reopened · split, payee and category deleted · reimport override honored')
  })
  await run('api-delete', 6)
  await visit('delete', async () => {
    assert.deepEqual((await api.getAccounts()).map(a => a.id), [account])
    const kept = (await all(account)).find(t => t.id === closing.id)
    assert.equal(kept.payee, null)
    assert.equal(kept.transfer_id, null)
    assert.equal(kept.amount, 3500)
    console.log('Official read-back · account deleted · surviving entry detached')
  })
}

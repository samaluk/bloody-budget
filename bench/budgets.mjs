import assert from 'node:assert/strict'
import * as api from '@actual-app/api'

export async function verifyBudgets(run, visit, account) {
  const months = await run(['budget', 'months'])
  const month = months.at(-12)
  const next = months.at(-11)
  const read = period => run(['budget', 'month', '--month', period])
  const allocate = (category, amount) => run(['budget', 'set-amount', '--month', month, '--category', category, '--amount', String(amount)])
  const carry = (category, value) => run(['budget', 'set-carryover', '--month', month, '--category', category, '--value', value])
  async function compare(period) {
    const official = await api.getBudgetMonth(period)
    assert.deepEqual(await read(period), JSON.parse(JSON.stringify(official)))
    return official
  }

  let food, income
  await visit('plan', async () => {
    assert.deepEqual(months, await api.getBudgetMonths())
    const categories = await api.getCategories()
    const expenses = categories.filter(c => !c.is_income)
    food = expenses[0].id
    const other = expenses[1].id
    income = categories.find(c => c.is_income).id
    await api.addTransactions(account, [
      { date: month + '-01', amount: 3000, category: income },
      { date: month + '-02', amount: -1000, subtransactions: [
        { amount: -700, category: food }, { amount: -300, category: other },
      ] },
    ])
    await api.setBudgetAmount(month, other, 400)
    await api.sync()
  })
  await allocate(food, 500)
  assert.equal(await run(['budget', 'hold', '--month', month, '--amount', '1000']), true)
  await visit('envelopes', async () => {
    const summary = await compare(month)
    assert.equal(summary.totalSpent, -1000)
    assert.equal(summary.totalBudgeted, -900)
    assert.equal(summary.forNextMonth, 1000)
    assert.equal(summary.toBudget, 1100)
    assert.equal((await compare(next)).lastMonthOverspent, -200)
  })
  await carry(food, 'on')
  await run(['budget', 'reset-hold', '--month', month])
  await visit('carry', async () => {
    assert.equal((await compare(month)).forNextMonth, 0)
    const following = await compare(next)
    assert.equal(following.lastMonthOverspent, 0)
    assert.equal(following.totalBalance, -100)
    await api.setBudgetAmount(month, food, 550)
    await api.setBudgetCarryover(next, food, false)
    assert.ok(await api.holdBudgetForNextMonth(month, 500))
    await api.sync()
  })
  await visit('applied', async () => {
    assert.equal((await compare(month)).forNextMonth, 500)
    assert.equal((await compare(next)).totalBalance, -50)
    assert.equal((await compare(months.at(-10))).lastMonthOverspent, -150)
    console.log('Budget · envelope totals · holds · overspending and carryover match Actual')
    await api.setPreference('budgetType', 'tracking')
    await api.sync()
  })
  await allocate(income, 3200)
  await allocate(food, 1000)
  await carry(food, 'on')
  await visit('tracking', async () => {
    const tracking = await compare(month)
    assert.equal(tracking.totalBudgeted, 1000)
    assert.equal(tracking.totalIncome, 3000)
    assert.equal((await compare(next)).totalBalance, 300)
    console.log('Budget · tracking allocations and balances match Actual')
  })
}

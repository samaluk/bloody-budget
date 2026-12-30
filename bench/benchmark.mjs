import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { prepare } from './build.mjs'
import { sizes, summarize } from './measure.mjs'
import { workload } from './workload.mjs'

process.env.TZ = 'UTC'
const { values } = parseArgs({ options: {
  runs: { type: 'string', default: '6' }, smoke: { type: 'boolean' }, json: { type: 'boolean' },
} })
const runs = values.smoke ? 1 : Number(values.runs)
assert.ok(Number.isSafeInteger(runs) && runs > 0, '--runs must be a positive integer')
const counts = values.smoke ? [10, 20] : [1000, 10000]
const version = command => execFileSync(command, ['--version'], { encoding: 'utf8' }).split('\n')[0]
const time = version('time')
assert.match(time, /GNU [Tt]ime/)
const deps = JSON.parse(await readFile(join(import.meta.dirname, 'package.json'), 'utf8')).dependencies
const environment = {
  date: new Date().toISOString(), platform: process.platform, arch: process.arch, kernel: release(), cpu: cpus()[0].model,
  blood: version('blood'), node: process.version, api: deps['@actual-app/api'], server: deps['@actual-app/sync-server'], time,
}
const binary = await prepare('release')
const bytes = await sizes(binary)
const samples = []
const clients = ['bloody-budget', '@actual-app/api']
for (let round = 1; round <= runs; round++) {
  for (const client of clients) samples.push(...await workload(binary, client, round, counts))
  clients.reverse()
}
const summary = summarize(samples)
if (values.json) {
  const lines = values => values.map(value => '    ' + JSON.stringify(value)).join(',\n')
  console.log(`{
  "environment": ${JSON.stringify(environment)},
  "bytes": ${JSON.stringify(bytes)},
  "summary": [
${lines(summary)}
  ],
  "samples": [
${lines(samples)}
  ]
}`)
} else {
  console.log(environment)
  console.table(summary)
  console.log('Install size in bytes', bytes)
}

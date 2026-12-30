import assert from 'node:assert/strict'
import { pbkdf2Sync, randomBytes } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EncryptedDataSchema, fromBinary, SyncResponseSchema, toBinary } from '@actual-app/crdt'

export function encryptedTrial() {
  const password = ' Ñandú ' + randomBytes(24).toString('hex') + ' '
  const nonces = new Set()
  let key, keyId, damage

  function inspect(path, body, headers) {
    assert.ok(!body.includes(password) && !JSON.stringify(headers).includes(password), 'Sent the budget password')
    if (path === '/sync/sync') assert.ok(!body.includes('bank-1'), 'Sent a plaintext bank ID')
  }

  function response(path, bytes) {
    if (path === '/sync/list-user-files' && damage === 'key') {
      damage = undefined
      const list = JSON.parse(bytes)
      for (const file of list.data) file.encryptKeyId = null
      return Buffer.from(JSON.stringify(list))
    }
    if (path === '/sync/user-get-key' && !key) {
      const { data } = JSON.parse(bytes)
      key = pbkdf2Sync(password, data.salt, 10000, 32, 'sha512')
      keyId = data.id
    }
    if (path === '/sync/download-user-file' && damage === 'zip') {
      damage = undefined
      bytes[0] ^= 1
    }
    return bytes
  }

  function exchange(request, reply, bytes) {
    assert.ok(keyId && request.keyId === keyId)
    for (const message of [...request.messages, ...reply.messages]) {
      assert.equal(message.isEncrypted, true)
      const value = fromBinary(EncryptedDataSchema, message.content)
      assert.equal(value.iv.length, 12)
      assert.equal(value.authTag.length, 16)
      assert.ok(value.data.length > 0)
    }
    for (const message of request.messages) {
      const { iv } = fromBinary(EncryptedDataSchema, message.content)
      const nonce = Buffer.from(iv).toString('hex')
      assert.ok(!nonces.has(nonce), 'Reused an outgoing AES-GCM nonce')
      nonces.add(nonce)
    }
    if (damage === 'receipt' && reply.messages.length) {
      damage = undefined
      const last = reply.messages.at(-1)
      const value = fromBinary(EncryptedDataSchema, last.content)
      value.authTag[0] ^= 1
      last.content = toBinary(EncryptedDataSchema, value)
      return Buffer.from(toBinary(SyncResponseSchema, reply))
    }
    return bytes
  }

  async function prepare(run, env, root, logs) {
    const wrong = { BLOODY_BUDGET_ENCRYPTION_PASSWORD: 'incorrect' }
    assert.match((await run(['download'], { status: 1 })).error, /encryption-password-file/)
    assert.match((await run(['download'], { status: 1, vars: wrong })).error, /verify/)
    assert.equal(logs.filter(call => call.path === '/sync/download-user-file').length, 0)
    const file = join(root, 'encryption-password')
    await writeFile(file, password + '\n', { mode: 0o600 })
    await run(['download', '--encryption-password-file', file], { status: 2, vars: wrong })
    damage = 'zip'
    assert.match((await run(['download', '--encryption-password-file', file], { status: 1 })).error, /authenticate/)
    const entries = await readdir(env.BLOODY_BUDGET_DATA_DIR, { withFileTypes: true })
    assert.ok(entries.every(entry => entry.name.endsWith('.lock')))
    assert.equal(damage, undefined)
    logs.length = 0
    env.BLOODY_BUDGET_ENCRYPTION_PASSWORD_FILE = file
    console.log('Encrypted ZIP · missing and incorrect passwords rejected · damaged ZIP left no cache')
  }

  async function rejectEdit(run, directory) {
    const entries = await readdir(directory, { withFileTypes: true })
    const db = join(directory, entries.find(entry => entry.isDirectory()).name, 'db.sqlite')
    const before = await readFile(db)
    const vars = { BLOODY_BUDGET_ENCRYPTION_PASSWORD_FILE: undefined, BLOODY_BUDGET_ENCRYPTION_PASSWORD: 'incorrect' }
    assert.match((await run(['accounts'], { status: 1, vars })).error, /verify/)
    vars.BLOODY_BUDGET_ENCRYPTION_PASSWORD = password
    damage = 'receipt'
    assert.match((await run(['sync'], { status: 1, vars })).error, /authenticate/)
    assert.equal(damage, undefined)
    assert.ok(before.equals(await readFile(db)), 'An unauthenticated receipt changed the cache')
    console.log('Encrypted delta · bad tag and wrong cached password rejected · cache unchanged')
  }

  async function rejectDowngrade(run, logs) {
    const start = logs.length
    damage = 'key'
    const vars = { BLOODY_BUDGET_ENCRYPTION_PASSWORD_FILE: undefined }
    assert.match((await run(['sync'], { status: 1, vars })).error, /InvalidCache/)
    assert.equal(damage, undefined)
    assert.deepEqual(logs.slice(start).map(call => call.path), ['/account/login', '/sync/list-user-files'])
    console.log('Encrypted retry · refused to send pending edits after the key ID disappeared')
  }

  function checkCache(bytes) {
    assert.ok(!bytes.includes(password) && !bytes.includes(key) && !bytes.includes(key.toString('base64')))
    assert.ok(nonces.size > 0)
  }

  return { password, inspect, response, exchange, prepare, rejectEdit, rejectDowngrade, checkCache }
}

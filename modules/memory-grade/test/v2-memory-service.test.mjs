import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite')

const base = mkdtempSync(join(tmpdir(), 'v2svc-'))
process.env.AURABOT_DATA_DIR = base
const root = join(base, 'v2')
const fw = join(root, 'data', 'framework')
mkdirSync(fw, { recursive: true })
const dbFile = join(fw, 'database.sqlite')
const db = new DatabaseSync(dbFile)
db.exec(`CREATE TABLE bot_memory (scope TEXT PRIMARY KEY, version INTEGER, state TEXT);
  INSERT INTO bot_memory VALUES ('qq-999', 1, '{"items":[{"id":"old","text":"原有","cls":"internal"}]}');`)
db.close()

const { compat } = await import('../lib/compat.mjs')

// 模拟一个 v2 ctx（detect 判 v2）
const ctx = {
  harness: {}, instanceId: 'x', apiVersion: 2,
  baseDir: join(root, 'data', 'plugins', 'memory-grade'),
  config: {},
  logger: { info() {}, warn() {}, debug() {}, error() {} },
  get(name) { return undefined }, // 没有真正的 memory 服务
  has() { return false },
  bots: { list: () => [{ platform: 'qq', id: '999' }] },
  on() { return () => {} },
  server: { get() {}, post() {} },
}

test('v2 下 api.lazy/use(memory) 拿到假服务，add/list/update 读写 bot_memory', () => {
  const api = compat(ctx, { id: 'memory-grade', defaults: {} })
  assert.equal(api.__version, 2)
  const mem = api.lazy('memory')
  assert.ok(mem, '应拿到假 memory 服务')
  assert.equal(typeof mem.add, 'function')
  assert.equal(typeof mem.update, 'function')

  // list 读到原有
  const before = mem.list()
  assert.equal(before.length, 1)
  assert.equal(before[0].id, 'old')

  // add 一条
  const r = mem.add({ text: '新记忆', source: 'session', importance: 0.5 })
  assert.equal(r.ok, true)
  assert.ok(r.id)

  // update 改 cls
  const u = mem.update('old', { cls: 'secret' })
  assert.equal(u.ok, true)

  // 再 list 确认
  const after = mem.list()
  assert.equal(after.length, 2)
  assert.equal(after.find((m) => m.id === 'old').cls, 'secret')
  assert.equal(after.find((m) => m.id === r.id).text, '新记忆')

  // 确认库里 version 涨了（version+1 机制）
  const d2 = new DatabaseSync(dbFile, { readOnly: true })
  const row = d2.prepare('SELECT version FROM bot_memory WHERE scope=?').get('qq-999')
  d2.close()
  assert.ok(row.version >= 3, 'version 应随写入递增')
})

test('v1 ctx 不受影响：compat 原样返回，不造假服务', () => {
  const fakeMem = { add: () => ({ ok: true }) }
  const v1ctx = {
    settings() {}, saveSettings() {}, dataDir() {},
    lazy(name) { return name === 'memory' ? fakeMem : undefined },
    on() {},
  }
  const api = compat(v1ctx, { id: 'memory-grade', defaults: {} })
  // v1 走 compat 的第三分支，原样返回传入对象
  assert.equal(api, v1ctx)
  assert.equal(api.lazy('memory'), fakeMem)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
const req = createRequire('D:/Aurabot/sandbox/aurabot-v2-chatclear/package.json')

const { convertV1ToV2 } = await import('../lib/convert.mjs')

const REAL = 'C:/Users/office/.dsh/plugins-data/aurabot/memory.sqlite'
const dir = mkdtempSync(join(tmpdir(), 'mc-v2int-'))
const v1 = join(dir, 'memory.sqlite')
const dataDir = join(dir, 'data')
const { mkdirSync } = await import('node:fs')
mkdirSync(dataDir, { recursive: true })
const v2 = join(dataDir, 'database.sqlite')
copyFileSync(REAL, v1)
const r = convertV1ToV2({ v1File: v1, v2File: v2, defaultScope: 'qq-default' })
assert.equal(r.ok, true)

test('v2 存储层(minato+sqlite驱动, 照 v2 本体)能读转出的 bot_memory', async () => {
  const { Context } = req('cordis')
  const { Database } = req('minato')
  const SQLiteDriver = req('@minatojs/driver-sqlite').default
  const { pathToFileURL } = await import('node:url')
  const ctx = new Context()
  ctx.baseUrl = import.meta.url
  ctx.provide('logger', ctx.logger)
  const modelFiber = await ctx.plugin(Database)
  const driverFiber = await ctx.plugin(SQLiteDriver, { path: pathToFileURL(v2).href })
  const service = ctx.database
  service.extend('bot_memory', { scope: 'string', version: 'unsigned', state: 'json' }, { primary: 'scope' })
  await service.prepared()
  const rows = await service.get('bot_memory', {})
  assert.equal(rows.length, r.scopes)
  let total = 0, withCls = 0, withPin = 0, withPinOrder = 0
  for (const row of rows) {
    const st = typeof row.state === 'string' ? JSON.parse(row.state) : row.state
    total += (st.items || []).length
    for (const it of st.items || []) {
      if (typeof it.cls === 'string' && it.cls) withCls++
      if (it.pin === true) withPin++
      if (Number.isFinite(it.pinOrder)) withPinOrder++
    }
  }
  assert.equal(total, r.items)
  assert.ok(withCls > 0, 'cls 字段应被 v2 读出')
  assert.ok(withPin > 0, 'pin 字段应被 v2 读出')
  assert.ok(withPinOrder > 0, 'pinOrder 字段应被 v2 读出')
  await driverFiber?.dispose?.()
  await modelFiber?.dispose?.()
})

test('记忆总库模块的 v2db 读路径能从转出的库读到记忆和字段', async () => {
  process.env.AURABOT_DATA_DIR = dataDir
  const { readV2Items } = await import('../lib/v2db.mjs')
  const items = readV2Items(join(dataDir, 'modules-data', 'memory-grade'), '')
  assert.equal(items.length, r.items)
  const withCls = items.filter((x) => typeof x.cls === 'string' && x.cls).length
  const withPin = items.filter((x) => x.pin === true).length
  const withPinOrder = items.filter((x) => Number.isFinite(x.pinOrder)).length
  assert.ok(withCls > 0)
  assert.ok(withPin > 0)
  assert.ok(withPinOrder > 0)
})

// 临时库目录的清理在测试进程退出后由外部脚本统一处理（minato 的 sqlite 句柄随进程退出释放）

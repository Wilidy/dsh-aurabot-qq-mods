import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite')

// 设 AURABOT_DATA_DIR 让 v2db 找到临时库
process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'v2db-'))
const root = join(process.env.AURABOT_DATA_DIR, 'v2')
const fwDir = join(root, 'data', 'framework')
mkdirSync(fwDir, { recursive: true })
const dbFile = join(fwDir, 'database.sqlite')
const db = new DatabaseSync(dbFile)
db.exec(`CREATE TABLE bot_memory (scope TEXT PRIMARY KEY, version INTEGER, state TEXT);
  INSERT INTO bot_memory VALUES
   ('qq-111', 1, '{"items":[{"id":"a","text":"置顶机密","cls":"secret","pin":true,"pinOrder":2,"importance":1}]}'),
   ('qq-222', 3, '{"items":[{"id":"b","text":"另一条","cls":"internal"}]}');`)
db.close()

const { findV2Db, readV2Items, patchV2Item, isV2, currentBotScope } = await import('../lib/v2db.mjs')

test('findV2Db 找到推断路径', () => {
  assert.equal(findV2Db(''), dbFile)
})

test('readV2Items 单 scope / 全部 scope', () => {
  const one = readV2Items('', 'qq-111')
  assert.equal(one.length, 1)
  assert.equal(one[0].cls, 'secret')
  assert.equal(one[0].pin, true)
  assert.equal(one[0].__scope, 'qq-111')
  const all = readV2Items('', '')
  assert.equal(all.length, 2)
})

test('patchV2Item 改字段并 version+1', () => {
  const r = patchV2Item('', 'qq-222', 'b', { importance: 0.9, pin: true })
  assert.equal(r.ok, true)
  assert.equal(r.version, 4)
  const items = readV2Items('', 'qq-222')
  assert.equal(items[0].importance, 0.9)
  assert.equal(items[0].pin, true)
  // 确认库里 version 真的是 4
  const d2 = new DatabaseSync(dbFile, { readOnly: true })
  const row = d2.prepare('SELECT version FROM bot_memory WHERE scope=?').get('qq-222')
  d2.close()
  assert.equal(row.version, 4)
})

test('isV2 / currentBotScope', () => {
  assert.equal(isV2({ __version: 2 }), true)
  assert.equal(isV2({}), false)
  assert.equal(currentBotScope({ __ctx: { bots: { list: () => [{ platform: 'qq', id: '999' }] } } }), 'qq-999')
  assert.equal(currentBotScope({}), '')
})

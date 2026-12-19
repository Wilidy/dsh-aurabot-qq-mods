import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite')

const {
  qqOf, readV1State, splitByScope, convertV1ToV2, convertV2ToV1,
} = await import('../lib/convert.mjs')

function makeV1(file) {
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE items (id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE gists (id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE kv (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE meta (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE memory_links (memory_id TEXT NOT NULL, about TEXT NOT NULL, about_name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'fact', valid_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(memory_id,about));
  `)
  const items = [
    { id: 'a1', text: '私聊记忆', chatId: 'private:111', cls: 'secret', pin: true, pinOrder: 2, gua: { u: '乾', l: '坤' }, hits: 7 },
    { id: 'a2', text: '群聊记忆', chatId: 'group:222', cls: 'public', cls2: 'keep-me' },
    { id: 'a3', text: '无归属记忆', chatId: '', owner: 'boss' },
  ]
  for (const it of items) db.prepare('INSERT INTO items VALUES (?,?)').run(it.id, JSON.stringify(it))
  db.prepare('INSERT INTO gists VALUES (?,?)').run('g1', JSON.stringify({ id: 'g1', text: '摘要', chatId: 'private:111', level: 2 }))
  db.prepare('INSERT INTO kv VALUES (?,?)').run('profiles', JSON.stringify({ p1: { alias: '测试' } }))
  db.prepare('INSERT INTO kv VALUES (?,?)').run('insights', JSON.stringify({ k: ['a'] }))
  db.prepare('INSERT INTO meta VALUES (?,?)').run('collections', JSON.stringify(['gists', 'items']))
  db.prepare('INSERT INTO meta VALUES (?,?)').run('items:order', JSON.stringify(['a3', 'a2', 'a1']))
  db.prepare('INSERT INTO meta VALUES (?,?)').run('gists:order', JSON.stringify(['g1']))
  // 别家模块塞的自定义 meta 字段 + memory_links
  db.prepare('INSERT INTO meta VALUES (?,?)').run('someModuleCustom', JSON.stringify({ hello: 'world' }))
  db.prepare('INSERT INTO memory_links VALUES (?,?,?,?,?,?)').run('a1', '2077975344', '某人', 'fact', 0, 12345)
  db.close()
  return items
}

test('qqOf 抠 QQ 号', () => {
  assert.equal(qqOf('private:111'), '111')
  assert.equal(qqOf('group:222'), '222')
  assert.equal(qqOf('333'), '333')
  assert.equal(qqOf(''), '')
})

test('readV1State 无损读全字段，按 order 排序', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-'))
  const f = join(dir, 'memory.sqlite')
  makeV1(f)
  const r = readV1State(f)
  assert.equal(r.ok, true)
  assert.equal(r.counts.items, 3)
  assert.deepEqual(r.state.items.map((x) => x.id), ['a3', 'a2', 'a1']) // 按 order
  assert.equal(r.state.items[2].cls, 'secret')
  assert.deepEqual(r.state.items[2].gua, { u: '乾', l: '坤' })
  assert.deepEqual(r.state.profiles, { p1: { alias: '测试' } })
})

test('splitByScope 按 chatId 的 QQ 拆，无归属进默认', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-'))
  const f = join(dir, 'memory.sqlite')
  makeV1(f)
  const st = readV1State(f).state
  const groups = splitByScope(st, 'qq-999')
  assert.deepEqual([...groups.keys()].sort(), ['qq-111', 'qq-222', 'qq-999'])
  assert.equal(groups.get('qq-111').items[0].id, 'a1')
  assert.equal(groups.get('qq-222').items[0].id, 'a2')
  assert.equal(groups.get('qq-999').items[0].id, 'a3')
  // kv 全局字段每份都有
  assert.deepEqual(groups.get('qq-111').profiles, { p1: { alias: '测试' } })
  // gists 跟私聊走
  assert.equal(groups.get('qq-111').gists.length, 1)
})

test('V1→V2 无损：所有字段和 scope 都在', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-'))
  const v1 = join(dir, 'memory.sqlite')
  const v2 = join(dir, 'database.sqlite')
  makeV1(v1)
  const r = convertV1ToV2({ v1File: v1, v2File: v2, defaultScope: 'qq-999', mode: 'replace' })
  assert.equal(r.ok, true)
  assert.equal(r.scopes, 3)
  const db = new DatabaseSync(v2, { readOnly: true })
  const rows = db.prepare('SELECT scope, version, state FROM bot_memory').all()
  db.close()
  assert.equal(rows.length, 3)
  const s111 = JSON.parse(rows.find((x) => x.scope === 'qq-111').state)
  assert.equal(s111.items[0].cls, 'secret')
  assert.equal(s111.items[0].pin, true)
  assert.deepEqual(s111.items[0].gua, { u: '乾', l: '坤' })
  assert.equal(rows.find((x) => x.scope === 'qq-111').version, 1)
})

test('往返无损：V1→V2→V1 字段一条不少', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-'))
  const v1 = join(dir, 'memory.sqlite')
  const v2 = join(dir, 'database.sqlite')
  const v1b = join(dir, 'back.sqlite')
  makeV1(v1)
  assert.equal(convertV1ToV2({ v1File: v1, v2File: v2, defaultScope: 'qq-999' }).ok, true)
  assert.equal(convertV2ToV1({ v2File: v2, v1File: v1b, mode: 'replace' }).ok, true)
  const a = readV1State(v1).state
  const b = readV1State(v1b).state
  // 每条 item 原样
  const mapA = new Map(a.items.map((x) => [x.id, x]))
  const mapB = new Map(b.items.map((x) => [x.id, x]))
  assert.equal(mapA.size, mapB.size)
  for (const [id, it] of mapA) assert.deepEqual(mapB.get(id), it, 'id=' + id + ' 字段不一致')
  // kv 原样
  assert.deepEqual(b.profiles, a.profiles)
  assert.deepEqual(b.insights, a.insights)
  // meta 全表（含别家模块的自定义字段）和 memory_links 原样还原
  const { DatabaseSync } = require('node:sqlite')
  const dba = new DatabaseSync(v1, { readOnly: true })
  const dbb = new DatabaseSync(v1b, { readOnly: true })
  const metaA = Object.fromEntries(dba.prepare('SELECT key,json FROM meta').all().map((r) => [r.key, r.json]))
  const metaB = Object.fromEntries(dbb.prepare('SELECT key,json FROM meta').all().map((r) => [r.key, r.json]))
  assert.deepEqual(metaB, metaA, 'meta 全表不一致')
  const linksA = dba.prepare('SELECT * FROM memory_links ORDER BY memory_id,about').all()
  const linksB = dbb.prepare('SELECT * FROM memory_links ORDER BY memory_id,about').all()
  assert.deepEqual(linksB, linksA, 'memory_links 不一致')
  dba.close(); dbb.close()
})

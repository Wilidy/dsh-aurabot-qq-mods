import test from 'node:test'
import assert from 'node:assert/strict'
import { listRestorable, toAddPayload } from '../lib/restore.mjs'

const backup = [
  { id: 'a1', text: '这条还在插件库里', cls: 'internal', at: 300 },
  { id: 'a2', text: '这条被插件删了，能找回', cls: 'secret', tags: ['家人'], at: 200, source: 'tool' },
  { id: 'a3', text: '这条也删了但是明确下架的', cls: 'public', at: 100, invalidAt: 50 },
  { id: 'a4', text: '机密那条长文本需要看看完整内容有多长', cls: 'secret', at: 400, importance: 0.9 },
]
const pluginIds = ['a1']

test('只列出备份有、插件没有的', () => {
  const got = listRestorable(backup, pluginIds)
  assert.deepEqual(got.map((x) => x.id), ['a4', 'a2'])  // 按 at 倒序，排除下架的 a3
})

test('includeInvalid 才显示下架条目', () => {
  const got = listRestorable(backup, pluginIds, { includeInvalid: true })
  assert.ok(got.some((x) => x.id === 'a3'))
})

test('按密级和关键词筛', () => {
  const byCls = listRestorable(backup, pluginIds, { cls: 'secret' })
  assert.deepEqual(byCls.map((x) => x.id), ['a4', 'a2'])
  const byKw = listRestorable(backup, pluginIds, { q: '找回' })
  assert.deepEqual(byKw.map((x) => x.id), ['a2'])
})

test('limit 生效', () => {
  const got = listRestorable(backup, pluginIds, { limit: 1 })
  assert.equal(got.length, 1)
})

test('已找回的不显示', () => {
  const b = [{ id: 'z1', text: '找回了就别再显示', cls: 'internal', at: 500, restoredAt: 123 }]
  assert.deepEqual(listRestorable(b, []), [])
})

test('toAddPayload 转成插件 add 格式，source=restore', () => {
  const p = toAddPayload(backup[3])
  assert.equal(p.text, backup[3].text)
  assert.equal(p.source, 'restore')
  assert.equal(p.cls, 'secret')
  assert.equal(p.importance, 0.9)
  assert.equal(p.saidAt, 400)
})

test('toAddPayload 允许覆盖密级', () => {
  const p = toAddPayload(backup[3], { cls: 'internal' })
  assert.equal(p.cls, 'internal')
})

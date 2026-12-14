import test from 'node:test'
import assert from 'node:assert/strict'
import { previewForget, keepPatch } from '../lib/forget-preview.mjs'

const now = Date.parse('2026-12-11T00:00:00Z')
const daysAgo = (d) => now - d * 86400000

const rows = [
  { id: 'fresh', text: '刚记的很重要', importance: 0.8, at: daysAgo(1), hits: 5 },
  { id: 'old', text: '很久没想起的旧事', importance: 0.3, at: daysAgo(200), hits: 0 },
  { id: 'pin', text: '置顶的不列', importance: 0.1, at: daysAgo(999), pin: true },
  { id: 'secret', text: '机密的默认不列', importance: 0.1, at: daysAgo(999), cls: 'secret' },
  { id: 'invalid', text: '下架的不列', importance: 0.1, at: daysAgo(999), invalidAt: 1 },
  { id: 'compressed', text: '压缩的不列', importance: 0.1, at: daysAgo(999), compressedInto: 'x' },
  { id: 'old2', text: '另一条旧的', importance: 0.2, at: daysAgo(150), hits: 1 },
]

test('只列快遗忘的，排除置顶/机密/下架/压缩', () => {
  const got = previewForget(rows, { now })
  const ids = got.map((x) => x.id)
  assert.ok(ids.includes('old'))
  assert.ok(!ids.includes('fresh'))
  assert.ok(!ids.includes('pin'))
  assert.ok(!ids.includes('secret'))
  assert.ok(!ids.includes('invalid'))
  assert.ok(!ids.includes('compressed'))
})

test('每条都标 estimated=true', () => {
  const got = previewForget(rows, { now })
  assert.ok(got.length > 0)
  assert.ok(got.every((x) => x.estimated === true))
})

test('按强度升序（最该忘的在前）', () => {
  const got = previewForget(rows, { now })
  for (let i = 1; i < got.length; i++) {
    assert.ok(got[i - 1].strength <= got[i].strength)
  }
})

test('includeSecret 才显示机密', () => {
  const got = previewForget(rows, { now, includeSecret: true })
  assert.ok(got.some((x) => x.id === 'secret'))
})

test('limit 生效', () => {
  const got = previewForget(rows, { now, limit: 1 })
  assert.equal(got.length, 1)
})

test('keepPatch 把重要度拉满', () => {
  const p = keepPatch()
  assert.equal(p.importance, 1)
  assert.equal(p.neverForget, true)
})

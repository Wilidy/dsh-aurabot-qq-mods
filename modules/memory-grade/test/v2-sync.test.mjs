import { test } from 'node:test'
import assert from 'node:assert/strict'
import { syncFromPlugin } from '../lib/sync-plugin.mjs'

function makeStore() {
  const map = new Map()
  return {
    map,
    importItems(items) {
      let added = 0, updated = 0
      for (const it of items) {
        if (!it.id) continue
        if (!map.has(it.id)) added++
        else updated++
        map.set(it.id, { ...it })
      }
      return { added, updated, total: map.size }
    },
  }
}

test('v2 srcItems：无 pluginDb 也能同步进 JSON store', async () => {
  const store = makeStore()
  const srcItems = [
    { id: 'a', json: JSON.stringify({ id: 'a', text: '机密记忆', cls: 'secret' }) },
    { id: 'b', json: JSON.stringify({ id: 'b', text: '普通记忆' }) },
  ]
  const r = syncFromPlugin({
    pluginDb: '', // v2 下没有
    srcItems,
    targetDb: 'D:/fake/memory.json', // 不存在 -> JSON 分支
    store,
    log: { info() {}, warn() {} },
    gradeJson: () => null,
  })
  assert.equal(r.ok, true)
  assert.equal(r.added, 2)
  assert.equal(store.map.size, 2)
  assert.equal(store.map.get('a').cls, 'secret')
})

test('v1 老路不受影响：仍读 pluginDb（给空会明确失败）', () => {
  const r = syncFromPlugin({ pluginDb: '', targetDb: 'D:/fake/memory.json', store: makeStore(), gradeJson: () => null })
  assert.equal(r.ok, false)
  assert.match(r.message, /没给路径/)
})

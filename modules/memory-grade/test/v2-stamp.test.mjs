import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite')

const base = mkdtempSync(join(tmpdir(), 'v2stamp-'))
process.env.AURABOT_DATA_DIR = base
const root = join(base, 'v2')
const fw = join(root, 'data', 'framework')
mkdirSync(fw, { recursive: true })
const dbFile = join(fw, 'database.sqlite')
const db = new DatabaseSync(dbFile)
db.exec(`CREATE TABLE bot_memory (scope TEXT PRIMARY KEY, version INTEGER, state TEXT);
  INSERT INTO bot_memory VALUES ('qq-999', 1, '{"items":[]}');`)
db.close()

const { addV2Item, patchV2Item, readV2Items } = await import('../lib/v2db.mjs')
const { wrapMemoryAdd } = await import('../lib/wrap.mjs')

test('v2 内联盖章：add 的 item 带 cls 落库，内部标记不入库', () => {
  // 模拟 compat 的假服务
  const fakeMem = {
    add(item) {
      const r = addV2Item(root, 'qq-999', item)
      return r.ok ? { ok: true, id: r.id } : { ok: false }
    },
  }
  // 模拟 setup 的包一层：v2 传 writeClsInline
  wrapMemoryAdd(fakeMem, () => ({ autoStamp: true }), {
    writeClsInline: (next, cls) => { next.cls = cls },
    log: { debug() {}, warn() {} },
  })
  // 写一条"机密"内容
  const r = fakeMem.add({ text: '账号密码属于私密信息，只能私聊说', source: 'session' })
  assert.equal(r.ok, true)
  const items = readV2Items(root, 'qq-999')
  assert.equal(items.length, 1)
  assert.ok(items[0].cls, '应盖上密级')
  assert.equal(items[0].__stamped, undefined, '__stamped 不该入库')
  assert.equal(items[0].__scope, 'qq-999')
})

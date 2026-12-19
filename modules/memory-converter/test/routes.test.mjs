import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite')

const { default: DEF } = await import('../index.mjs')

// 造一个带几条的 v1 库，读成 base64
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const dir = mkdtempSync(join(tmpdir(), 'mc-route-'))
const v1 = join(dir, 'memory.sqlite')
{
  const db = new DatabaseSync(v1)
  db.exec(`CREATE TABLE items(id TEXT PRIMARY KEY,json TEXT NOT NULL);CREATE TABLE gists(id TEXT PRIMARY KEY,json TEXT NOT NULL);CREATE TABLE kv(key TEXT PRIMARY KEY,json TEXT NOT NULL);CREATE TABLE meta(key TEXT PRIMARY KEY,json TEXT NOT NULL);`)
  db.prepare('INSERT INTO items VALUES(?,?)').run('x1', JSON.stringify({ id: 'x1', text: '测试', chatId: 'private:555', cls: 'secret', pin: true }))
  db.prepare('INSERT INTO kv VALUES(?,?)').run('profiles', JSON.stringify({}))
  db.prepare('INSERT INTO meta VALUES(?,?)').run('collections', JSON.stringify(['items']))
  db.close()
}
const v1b64 = readFileSync(v1).toString('base64')

function makeApi() {
  const routes = {}
  return {
    routes,
    log: { info() {}, warn() {}, debug() {}, error() {} },
    settings: () => ({}),
    dataDir: (...p) => join(dir, ...p),
    route(path, handler) { routes[path] = handler },
    core: { http: { body: async (req) => req._body, query: () => ({}) } },
  }
}

test('probe 识别 v1', async () => {
  const api = makeApi()
  DEF.setup(api)
  const r = await api.routes['/convert/probe']({ _body: { file: v1b64 } })
  assert.equal(r.ok, true)
  assert.equal(r.kind, 'v1')
})

test('v1tov2 转换返回 base64 和统计', async () => {
  const api = makeApi()
  DEF.setup(api)
  const r = await api.routes['/convert/v1tov2']({ _body: { file: v1b64, defaultScope: 'qq-999' } })
  assert.equal(r.ok, true)
  assert.equal(r.items, 1)
  assert.ok(r.base64)
  // 解回来确认是 v2 库且字段在
  const out = join(dir, 'out.sqlite')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(out, Buffer.from(r.base64, 'base64'))
  const db = new DatabaseSync(out, { readOnly: true })
  const rows = db.prepare('SELECT scope,state FROM bot_memory').all()
  db.close()
  assert.equal(rows.length, 1)
  const st = JSON.parse(rows[0].state)
  assert.equal(st.items[0].cls, 'secret')
  assert.equal(st.items[0].pin, true)
})

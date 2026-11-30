// 反向同步测试（乙方案）：临时 sqlite，不碰真实数据
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const { syncReverse } = await import(pathToFileURL(join(here, '..', 'lib', 'sync-reverse.mjs')).href)

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'rev-'))
  const pluginDb = join(dir, 'p.sqlite'), modDb = join(dir, 'm.sqlite')
  const mk = (p) => { const d = new DatabaseSync(p); d.exec('CREATE TABLE items(id TEXT PRIMARY KEY, json TEXT)'); return d }
  const P = mk(pluginDb), M = mk(modDb)
  const put = (db, id, o) => db.prepare('INSERT INTO items(id,json) VALUES(?,?)').run(id, JSON.stringify(o))
  const base = (source, extra = {}) => ({ source, text: 'hello', cls: 'public', hits: 3, lastHit: 100, ...extra })
  const get = (id) => { const d = new DatabaseSync(pluginDb, { readOnly: true }); const r = d.prepare('SELECT json FROM items WHERE id=?').get(id); d.close(); return r ? JSON.parse(r.json) : null }
  const close = () => { P.close(); M.close() }
  const cleanup = () => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch {} }
  return { dir, pluginDb, modDb, P, M, put, base, get, close, cleanup }
}

test('dry-run：只统计不写库，非回灌来源跳过', () => {
  const s = sandbox()
  try {
    s.put(s.M, 'a', s.base('autotelic', { text: '自驱成果' }))
    s.put(s.M, 'b', s.base('session', { text: '同步来的' }))
    s.put(s.M, 'c', s.base('autotelic', { invalidAt: 1 }))
    s.close()
    const r = syncReverse({ pluginDb: s.pluginDb, targetDb: s.modDb, apply: false })
    assert.equal(r.ok, true)
    assert.equal(r.dry, true)
    assert.equal(r.add, 1)            // 只有白名单 autotelic
    assert.equal(r.skipped, 1)        // invalidAt 待删
    assert.equal(r.skippedSource, 1)  // session 非白名单
    assert.equal(s.get('a'), null)    // dry 不写
  } finally { s.cleanup() }
})

test('apply：模块自产写回；用户删的/待删不复活；运行时字段保留', () => {
  const s = sandbox()
  try {
    s.put(s.M, 'a-auto', s.base('autotelic', { text: '自驱成果' }))
    s.put(s.M, 'b-session', s.base('session', { text: '用户删的' }))
    s.put(s.M, 'c-pending', s.base('autotelic', { invalidAt: 1 }))
    s.put(s.M, 'd-upd', s.base('autotelic', { text: '新', cls: 'secret', editedAt: 9 }))
    s.put(s.P, 'd-upd', s.base('autotelic', { text: '旧', cls: 'public', hits: 9, lastHit: 888 }))
    s.put(s.M, 'e-supd', s.base('session', { text: '模块侧', cls: 'secret', editedAt: 9 }))
    s.put(s.P, 'e-supd', s.base('session', { text: '插件侧', cls: 'public', hits: 7, lastHit: 777 }))
    s.close()
    const r = syncReverse({ pluginDb: s.pluginDb, targetDb: s.modDb, apply: true, log: { info() {}, warn() {} } })
    assert.equal(r.ok, true)
    assert.equal(r.rtFieldClobbered, 0)
    assert.equal(s.get('a-auto').text, '自驱成果')       // 白名单独有写回
    assert.equal(s.get('b-session'), null)                // 用户删的不复活
    assert.equal(s.get('c-pending'), null)                // 待删不写回
    assert.equal(s.get('d-upd').cls, 'secret')            // 白名单字段回灌
    assert.equal(s.get('d-upd').hits, 9)                  // 运行时字段保留插件值
    assert.equal(s.get('d-upd').lastHit, 888)
    assert.equal(s.get('e-supd').cls, 'public')           // 非白名单不回灌
  } finally { s.cleanup() }
})

test('apply：生成备份，且只保留最近 5 份', () => {
  const s = sandbox()
  try {
    s.put(s.M, 'a', s.base('autotelic'))
    s.close()
    for (let i = 0; i < 7; i++) syncReverse({ pluginDb: s.pluginDb, targetDb: s.modDb, apply: true, log: { info() {}, warn() {} } })
    const baks = readdirSync(s.dir).filter(n => n.includes('.bak-reverse-') && !/-(wal|shm)$/.test(n))
    assert.equal(baks.length, 5)
  } finally { s.cleanup() }
})

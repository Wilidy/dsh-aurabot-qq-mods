// 对账删除测试：临时双库，验证镜像孤儿清理 + 不误伤模块自产
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const { reconcileDelete } = await import(pathToFileURL(join(here, '..', 'lib', 'sync-plugin.mjs')).href)

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'recon-'))
  const pluginDb = join(dir, 'p.sqlite'), modDb = join(dir, 'm.sqlite')
  const mk = (p) => { const d = new DatabaseSync(p); d.exec('CREATE TABLE items(id TEXT PRIMARY KEY, json TEXT)'); return d }
  const P = mk(pluginDb), M = mk(modDb)
  const put = (db, id, o) => db.prepare('INSERT INTO items(id,json) VALUES(?,?)').run(id, JSON.stringify(o))
  const item = (source, extra = {}) => ({ source, text: 'x', cls: 'public', ...extra })
  const close = () => { P.close(); M.close() }
  const cleanup = () => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch {} }
  const run = (apply) => reconcileDelete({ pluginDb, targetDb: modDb, archiveDir: dir, apply, log: { info() {}, warn() {} } })
  return { dir, P, M, put, item, close, cleanup, run }
}

test('dry：只统计不删，镜像孤儿命中', () => {
  const s = sandbox()
  try {
    s.put(s.M, 'a-auto', s.item('auto'))
    s.put(s.M, 'b-tool', s.item('tool'))
    s.close()
    const r = s.run(false)
    assert.equal(r.ok, true)
    assert.equal(r.dry, true)
    assert.equal(r.matches, 2)
    assert.equal(r.removed, 0)
    const chk = new DatabaseSync(join(s.dir, 'm.sqlite'), { readOnly: true })
    assert.equal(chk.prepare('SELECT count(*) n FROM items').get().n, 2)
    chk.close()
  } finally { s.cleanup() }
})

test('apply：删 auto/tool 孤儿，不碰模块自产/session有效/pin', () => {
  const s = sandbox()
  try {
    // 插件库里有一个 id，模块库也有 → 不该删
    s.put(s.P, 'keep', s.item('auto'))
    s.put(s.M, 'keep', s.item('auto'))
    // 孤儿：auto / tool → 该删
    s.put(s.M, 'orphan-auto', s.item('auto', { text: '被插件清掉的' }))
    s.put(s.M, 'orphan-tool', s.item('tool'))
    // 模块自产孤儿 → 不碰
    s.put(s.M, 'self-auto', s.item('abstract'))
    s.put(s.M, 'self-knowledge', s.item('knowledge'))
    // session 孤儿但没失效标记 → 不碰（保持原口径）
    s.put(s.M, 'session-active', s.item('session'))
    // session 孤儿且已下架 → 该删
    s.put(s.M, 'session-dead', s.item('session', { invalidAt: 1 }))
    // 置顶的 auto 孤儿 → 不碰
    s.put(s.M, 'pinned', s.item('auto', { pin: true }))
    s.close()
    const r = s.run(true)
    assert.equal(r.ok, true)
    assert.equal(r.matches, 3) // orphan-auto, orphan-tool, session-dead
    const chk = new DatabaseSync(join(s.dir, 'm.sqlite'), { readOnly: true })
    const ids = new Set(chk.prepare('SELECT id FROM items').all().map(x => String(x.id)))
    chk.close()
    assert.equal(ids.has('keep'), true)
    assert.equal(ids.has('orphan-auto'), false)
    assert.equal(ids.has('orphan-tool'), false)
    assert.equal(ids.has('self-auto'), true)
    assert.equal(ids.has('self-knowledge'), true)
    assert.equal(ids.has('session-active'), true)
    assert.equal(ids.has('session-dead'), false)
    assert.equal(ids.has('pinned'), true)
    // 归档文件生成
    const arks = readdirSync(s.dir).filter(n => n.startsWith('dropped-'))
    assert.equal(arks.length, 1)
  } finally { s.cleanup() }
})

// 2.1.9：tool/auto 来源的长期记忆（规矩/事实/知识/称呼）不该被当镜像孤儿清掉
test('2.1.9：长期 tool/auto 镜像保住，短期仍清', () => {
  const s = sandbox()
  try {
    // 长期类：规矩标签、事实标签、称呼正文、知识标签 —— 都该保住
    s.put(s.M, 'rule', s.item('tool', { text: '在群里@别人不能用语音', tags: ['规矩'] }))
    s.put(s.M, 'fact', s.item('tool', { text: '妈妈听不进长篇内容', tags: ['事实'] }))
    s.put(s.M, 'title', s.item('tool', { text: '称呼规则补充：在网友面前仍称爸爸为爸爸', tags: ['事实'] }))
    s.put(s.M, 'know', s.item('auto', { text: 'ComfyUI 是节点式生成工具', tags: ['知识'] }))
    // 短期镜像：日程/行情类 judgeFreshness 判 fresh，该清
    s.put(s.M, 'sched', s.item('auto', { text: '明天下午去上班', tags: [] }))
    s.put(s.M, 'market', s.item('tool', { text: '金价又涨了', tags: [] }))
    s.close()
    const r = s.run(true)
    assert.equal(r.ok, true)
    const chk = new DatabaseSync(join(s.dir, 'm.sqlite'), { readOnly: true })
    const ids = new Set(chk.prepare('SELECT id FROM items').all().map(x => String(x.id)))
    chk.close()
    // 长期的全保住
    for (const k of ['rule', 'fact', 'title', 'know']) assert.equal(ids.has(k), true, k + ' 该保住却被清')
    // 短期的被清掉
    assert.equal(ids.has('sched'), false, 'sched 该清')
    assert.equal(ids.has('market'), false, 'market 该清')
  } finally { s.cleanup() }
})
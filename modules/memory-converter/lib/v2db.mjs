/**
 * V2 数据源适配（3.1.0）
 *
 * V2 的插件记忆不在 memory.sqlite 了，而在主库 database.sqlite 的 bot_memory 表里：
 *   bot_memory(scope TEXT, version INT, state TEXT-json)
 *   state = { items: [ {id, text, cls, pin, pinOrder, importance, ...}, ... ], ... }
 * 一个 scope 一行。scope 格式是 `<platform>-<botId>`，如 `qq-123456789`。
 * 人格记忆在 persona_memory 表，结构一样。
 *
 * 读写都用 node:sqlite 同步直连，保持上层 readPluginMemories 的同步签名不变。
 *
 * 关键：写入必须把 version +1。V2 进程把这张表缓存进内存，靠 version 比对做乐观锁。
 *   外部改库若 version 不变，V2 下次写入会用旧快照整份覆盖，我们的字段全丢；
 *   version +1 后，V2 写入时发现版本对不上，会从库里把最新 state 刷回内存再写，
 *   我们写的 cls/pin 就能保住。（实测确认，见维护日志 2026-12-19 条目）
 */

import { statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'

const _require = createRequire(import.meta.url)
let _sqlite = undefined
function getSqlite() {
  if (_sqlite !== undefined) return _sqlite
  try {
    _sqlite = _require('node:sqlite') || null
  } catch {
    _sqlite = null
  }
  return _sqlite
}

function basenameEq(p, name) {
  const parts = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] === name
}

/**
 * 推断 V2 主库 database.sqlite 的路径（推断 + 兜底）。
 * 规则（来自 v2 src/core/store/version-root.ts + layout.ts）：
 *   base = AURABOT_DATA_DIR || <DSH_HOME>/plugins-data/aurabot
 *   root = base 本身叫 v2 就用它，否则 <base>/v2
 *   organized 布局库在 <root>/data/framework/database.sqlite，否则 <root>/database.sqlite
 * 再从模块 dataDir 往上逐层兜底。
 *
 * @param {string} moduleDataDir 模块自己的数据目录
 * @returns {string} 找到的绝对路径，找不到返回空串
 */
export function findV2Db(moduleDataDir) {
  const candidates = new Set()
  const add = (p) => { if (p) candidates.add(resolve(p)) }

  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const base = process.env.AURABOT_DATA_DIR || join(dshHome, 'plugins-data', 'aurabot')
  const root = basenameEq(base, 'v2') ? base : join(base, 'v2')
  add(join(root, 'data', 'framework', 'database.sqlite'))
  add(join(root, 'database.sqlite'))

  let cur = String(moduleDataDir || '').trim()
  for (let i = 0; cur && i < 10; i++) {
    add(join(cur, 'data', 'framework', 'database.sqlite'))
    add(join(cur, 'database.sqlite'))
    const parent = dirname(cur)
    if (!parent || parent === cur) break
    cur = parent
  }

  for (const file of candidates) {
    try {
      if (statSync(file).isFile()) return file
    } catch { /* 试下一个 */ }
  }
  return ''
}

function allMemoryScopes(db, table) {
  try {
    return db.prepare(`SELECT scope FROM ${table}`).all().map((r) => String(r.scope))
  } catch {
    return []
  }
}

/**
 * 读某些 scope 的全部 items（同步）。
 * @param {string} moduleDataDir 模块数据目录
 * @param {string} scope 单个 scope；空串=读所有 bot_memory scope
 * @returns {Array} 记忆数组；读不到返回 []
 */
export function readV2Items(moduleDataDir, scope) {
  const mod = getSqlite()
  if (!mod) return []
  const { DatabaseSync } = mod
  const file = findV2Db(moduleDataDir)
  if (!file) return []
  let db = null
  const rows = []
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const scopes = scope ? [scope] : allMemoryScopes(db, 'bot_memory')
    for (const s of scopes) {
      const got = db.prepare('SELECT state FROM bot_memory WHERE scope = ?').get(s)
      if (!got) continue
      let state
      try { state = JSON.parse(String(got.state)) } catch { continue }
      if (!state || !Array.isArray(state.items)) continue
      for (const m of state.items) {
        if (!m || !m.id) continue
        rows.push({ ...m, id: String(m.id), __scope: s })
      }
    }
  } catch {
    return rows
  } finally {
    try { db?.close() } catch {}
  }
  return rows
}

/**
 * 改一条记忆的任意字段（盖章 cls / 置顶 pin 等），version+1 触发 v2 冲突重读。
 * @returns {{ok:boolean, reason?:string, version?:number}}
 */
export function patchV2Item(moduleDataDir, scope, id, patch) {
  const mod = getSqlite()
  if (!mod) return { ok: false, reason: 'no-sqlite' }
  const { DatabaseSync } = mod
  const file = findV2Db(moduleDataDir)
  if (!file) return { ok: false, reason: 'no-db' }
  let db = null
  try {
    db = new DatabaseSync(file)
    const got = db.prepare('SELECT version, state FROM bot_memory WHERE scope = ?').get(scope)
    if (!got) return { ok: false, reason: 'no-scope' }
    const state = JSON.parse(String(got.state))
    const item = (state.items || []).find((m) => String(m?.id) === String(id))
    if (!item) return { ok: false, reason: 'no-item' }
    Object.assign(item, patch)
    const nextVersion = (Number(got.version) || 0) + 1
    db.prepare('UPDATE bot_memory SET state = ?, version = ? WHERE scope = ?').run(
      JSON.stringify(state), nextVersion, scope,
    )
    return { ok: true, version: nextVersion }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  } finally {
    try { db?.close() } catch {}
  }
}

/**
 * 新增一条记忆到 v2 的 bot_memory 表，version+1。
 * @param {string} moduleDataDir
 * @param {string} scope
 * @param {object} item 记忆内容（text/tags/importance/source/cls/...）
 * @returns {{ok:boolean, id?:string, reason?:string}}
 */
export function addV2Item(moduleDataDir, scope, item) {
  const mod = getSqlite()
  if (!mod) return { ok: false, reason: 'no-sqlite' }
  const { DatabaseSync } = mod
  const file = findV2Db(moduleDataDir)
  if (!file) return { ok: false, reason: 'no-db' }
  let db = null
  try {
    db = new DatabaseSync(file)
    const got = db.prepare('SELECT version, state FROM bot_memory WHERE scope = ?').get(scope)
    if (!got) return { ok: false, reason: 'no-scope' }
    const state = JSON.parse(String(got.state))
    state.items = Array.isArray(state.items) ? state.items : []
    const id = String(item.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    if (state.items.some((m) => String(m?.id) === id)) return { ok: false, reason: 'dup' }
    const now = Date.now()
    // 过滤模块内部标记（__stamped 等），不写进库
    const clean = {}
    for (const [k, v] of Object.entries(item || {})) {
      if (k.startsWith('__')) continue
      clean[k] = v
    }
    const record = {
      id,
      text: String(clean.text || ''),
      at: Number.isFinite(item.at) ? item.at : now,
      ...clean,
    }
    state.items.push(record)
    const nextVersion = (Number(got.version) || 0) + 1
    db.prepare('UPDATE bot_memory SET state = ?, version = ? WHERE scope = ?').run(
      JSON.stringify(state), nextVersion, scope,
    )
    return { ok: true, id, version: nextVersion }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  } finally {
    try { db?.close() } catch {}
  }
}

/** 当前是不是 V2 环境。 */
export function isV2(api) {
  return Boolean(api && (api.__version === 2 || api.__ctx))
}

/** 取当前主账号的 scope（第一个非 sandbox 的 qq 账号）。拿不到返回空串=读所有。 */
export function currentBotScope(api) {
  const ctx = api && api.__ctx
  if (!ctx) return ''
  try {
    const bots = typeof ctx.bots?.list === 'function' ? ctx.bots.list() : []
    const qq = bots.find((b) => String(b.platform) === 'qq') || bots[0]
    if (qq && qq.id != null) return `${qq.platform || 'qq'}-${qq.id}`
  } catch { /* 返回空 */ }
  return ''
}

/**
 * 探测本机记忆库的真实路径（V1/V2 都要，逐层兜底）。
 * 供转换面板「直接写入目标库」用：先把候选和现状摆出来，确认后才写。
 * V1: memory.sqlite；V2: database.sqlite（优先 data/framework/ 下，再根目录）。
 * @param {string} moduleDataDir 模块数据目录，用于向上逐层找
 * @returns {{v1:Array, v2:Array}} 每项 {path, size, mtime, records}
 */
export function findMemoryTargets(moduleDataDir) {
  const seen = new Set()
  const files = []
  const add = (p) => {
    if (!p) return
    const full = resolve(p)
    if (seen.has(full)) return
    seen.add(full)
    try {
      if (!statSync(full).isFile()) return
      const st = statSync(full)
      files.push({ path: full, size: st.size, mtime: st.mtimeMs })
    } catch { /* 不存在，试下一个 */ }
  }
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const base = process.env.AURABOT_DATA_DIR || join(dshHome, 'plugins-data', 'aurabot')
  const root = basenameEq(base, 'v2') ? base : join(base, 'v2')
  // V2 候选
  add(join(root, 'data', 'framework', 'database.sqlite'))
  add(join(root, 'database.sqlite'))
  // V1 候选（老库通常在 plugins-data/aurabot 根，逐层兜底）
  add(join(base, 'memory.sqlite'))
  add(join(dshHome, 'plugins-data', 'aurabot', 'memory.sqlite'))
  let cur = String(moduleDataDir || '').trim()
  for (let i = 0; cur && i < 10; i++) {
    add(join(cur, 'database.sqlite'))
    add(join(cur, 'data', 'framework', 'database.sqlite'))
    add(join(cur, 'memory.sqlite'))
    const parent = dirname(cur)
    if (!parent || parent === cur) break
    cur = parent
  }
  // 分类 + 读记录数
  const stat = (f) => {
    const b = basenameEq(f.path, 'memory.sqlite') ? 'v1' : 'v2'
    let records = -1
    try {
      const mod = getSqlite()
      if (mod) {
        const db = new mod.DatabaseSync(f.path, { readOnly: true })
        try {
          if (b === 'v1') {
            const r = db.prepare("SELECT count(*) n FROM items").get()
            records = Number(r?.n) || 0
          } else {
            const r = db.prepare("SELECT count(*) n FROM bot_memory").get()
            records = Number(r?.n) || 0
          }
        } finally { db.close() }
      }
    } catch { records = -1 }
    return { ...f, kind: b, records }
  }
  const out = { v1: [], v2: [] }
  for (const f of files) {
    const s = stat(f)
    out[s.kind].push(s)
  }
  return out
}

/**
 * 外部直连写完 bot_memory 后，把指定 scope（或全部）的 version +1。
 * V2 进程靠 version 比对做乐观锁，不 +1 会被它的内存旧快照整份覆盖（见 2026-12-19 实测）。
 * @param {string} file database.sqlite 路径
 * @param {string[]} scopes 要 +1 的 scope；空数组=全部
 * @returns {{ok:boolean, changed?:number, reason?:string}}
 */
export function bumpBotMemoryVersion(file, scopes = []) {
  const mod = getSqlite()
  if (!mod) return { ok: false, reason: 'no-sqlite' }
  let db = null
  try {
    db = new mod.DatabaseSync(file)
    const rows = db.prepare('SELECT scope, version FROM bot_memory').all()
    let changed = 0
    const set = db.prepare('UPDATE bot_memory SET version = ? WHERE scope = ?')
    for (const r of rows) {
      const s = String(r.scope)
      if (scopes.length && !scopes.includes(s)) continue
      set.run((Number(r.version) || 0) + 1, s)
      changed++
    }
    return { ok: true, changed }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  } finally {
    try { db?.close() } catch {}
  }
}

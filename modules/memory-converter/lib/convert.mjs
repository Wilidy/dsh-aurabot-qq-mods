/**
 * 记忆库版本转换 —— 核心转换逻辑（纯函数，可单测）
 *
 * V1 memory.sqlite：
 *   items(id, json) / gists(id, json) / kv(key, json) / meta(key, json) / memory_links(...)
 *   一个库汇总所有记忆。
 * V2 database.sqlite：
 *   bot_memory(scope PRIMARY KEY, version INT, state JSON)
 *   state = { items:[...], gists:[...], <kv 的各 key>:<值> }  —— 见 v2 readDatabase()
 *   按 scope 分库。scope 格式 `<platform>-<botId>`，群聊按 chatId 里的 QQ 拆。
 *
 * 目标：无损。字段原样搬运，不套官方有损白名单（collectImpressions 会丢字段、过滤记忆）。
 */

import { createRequire } from 'node:module'
const _require = createRequire(import.meta.url)
function sqlite() {
  try { return _require('node:sqlite') } catch { return null }
}

/** 探测一个 sqlite 是 v1 还是 v2（看表名） */
export function probeVersion(file) {
  const mod = sqlite()
  if (!mod) return 'unknown'
  let db = null
  try {
    db = new mod.DatabaseSync(file, { readOnly: true })
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name))
    if (tables.includes('bot_memory')) return 'v2'
    if (tables.includes('items') && tables.includes('kv')) return 'v1'
    return 'unknown'
  } catch {
    return 'unknown'
  } finally {
    try { db?.close() } catch {}
  }
}

/** 从 chatId 里抠出 QQ 号。支持 "private:123" / "group:123" / 裸数字。 */
export function qqOf(chatId) {
  const s = String(chatId || '').trim()
  const m = s.match(/(?:private|group):(\d+)/) || s.match(/^(\d+)$/)
  return m ? m[1] : ''
}

/**
 * 把 V1 的整库读成一个完整 state（无损，等价于 v2 的 readDatabase）。
 * @param {string} v1File memory.sqlite 路径
 * @returns {{ok:boolean, state?:object, counts?:object, reason?:string}}
 */
export function readV1State(v1File) {
  const mod = sqlite()
  if (!mod) return { ok: false, reason: 'no-sqlite' }
  let db = null
  try {
    db = new mod.DatabaseSync(v1File, { readOnly: true })
    const meta = new Map(
      db.prepare('SELECT key, json FROM meta').all().map((r) => [r.key, JSON.parse(String(r.json))])
    )
    const collections = meta.get('collections') || []
    // kv 全部原样搬进 state 顶层
    const state = {}
    for (const r of db.prepare('SELECT key, json FROM kv ORDER BY rowid').all()) {
      state[r.key] = JSON.parse(String(r.json))
    }
    const counts = {}
    for (const table of ['items', 'gists']) {
      const ranks = new Map((meta.get(table + ':order') || []).map((id, i) => [String(id), i]))
      const rows = db.prepare(`SELECT id, json FROM ${table}`).all()
      rows.sort((a, b) => (ranks.get(String(a.id)) ?? Infinity) - (ranks.get(String(b.id)) ?? Infinity))
      const arr = rows.map((r) => JSON.parse(String(r.json)))
      if (collections.includes(table) || arr.length) state[table] = arr
      counts[table] = arr.length
    }
    if (!Array.isArray(state.items)) state.items = []
    // 3.1.0：meta 全表和 memory_links 不是 state 的一部分，但别家模块可能往里塞了自定义字段。
    // 原样塞进保留字段带走，反向时还原，做到真正的"整库无损"。
    state.__v1_meta = Object.fromEntries(meta)
    try {
      state.__v1_memory_links = db.prepare('SELECT * FROM memory_links').all()
    } catch {
      state.__v1_memory_links = []
    }
    return { ok: true, state, counts }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  } finally {
    try { db?.close() } catch {}
  }
}

/**
 * V2 → V1：把 v2 database.sqlite 的 bot_memory 全部 scope 合并回 v1 memory.sqlite 的 5 张表。
 * 还原 readDatabase 的逆向：state 的非 items/gists 字段 → kv，items/gists → 表，重建 meta 的 order。
 * 多 scope 的记忆按 id 去重合并（同 id 保留先出现的）。
 *
 * @param {object} o
 * @param {string} o.v2File 源 v2 库
 * @param {string} o.v1File 目标 v1 库
 * @param {'merge'|'replace'} [o.mode] replace=先清空 v1 的各表
 */
export function convertV2ToV1({ v2File, v1File, mode = 'replace' }) {
  const mod = sqlite()
  if (!mod) return { ok: false, reason: 'no-sqlite' }
  let src = null
  let dst = null
  try {
    src = new mod.DatabaseSync(v2File, { readOnly: true })
    const states = src.prepare('SELECT scope, state FROM bot_memory').all()
      .map((r) => ({ scope: String(r.scope), st: JSON.parse(String(r.state)) }))
    if (!states.length) return { ok: false, reason: 'v2 库没有 bot_memory 数据' }

    // 合并所有 scope：items/gists 按 id 去重，kv 字段取最后一个 scope 的（全局信息各份相同）
    const items = new Map()
    const gists = new Map()
    const kv = {}
    let v1Meta = null
    let v1Links = null
    for (const { st } of states) {
      for (const it of st.items || []) if (it?.id && !items.has(it.id)) items.set(it.id, it)
      for (const g of st.gists || []) if (g?.id && !gists.has(g.id)) gists.set(g.id, g)
      for (const [k, v] of Object.entries(st)) {
        if (k === '__v1_meta') { if (!v1Meta) v1Meta = v; continue }
        if (k === '__v1_memory_links') { if (!v1Links) v1Links = v; continue }
        if (k !== 'items' && k !== 'gists') kv[k] = v
      }
    }

    dst = new mod.DatabaseSync(v1File)
    dst.exec(`
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS gists (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_links ( memory_id TEXT NOT NULL, about TEXT NOT NULL,
        about_name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'fact',
        valid_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (memory_id, about) );
    `)
    if (mode === 'replace') {
      dst.exec('DELETE FROM items; DELETE FROM gists; DELETE FROM kv; DELETE FROM meta; DELETE FROM memory_links')
    }
    const putItem = dst.prepare('INSERT INTO items (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
    const putGist = dst.prepare('INSERT INTO gists (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
    const putKv = dst.prepare('INSERT INTO kv (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json')
    const putMeta = dst.prepare('INSERT INTO meta (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json')
    const putLink = dst.prepare('INSERT INTO memory_links (memory_id, about, about_name, kind, valid_until, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(memory_id,about) DO UPDATE SET about_name=excluded.about_name, kind=excluded.kind, valid_until=excluded.valid_until, created_at=excluded.created_at')

    dst.exec('BEGIN')
    try {
      for (const [id, it] of items) putItem.run(id, JSON.stringify(it))
      for (const [id, g] of gists) putGist.run(id, JSON.stringify(g))
      for (const [k, v] of Object.entries(kv)) putKv.run(k, JSON.stringify(v))
      // meta：优先还原原样全表；没有保留字段时才重建 order
      if (v1Meta && typeof v1Meta === 'object') {
        for (const [k, v] of Object.entries(v1Meta)) putMeta.run(k, JSON.stringify(v))
      } else {
        putMeta.run('collections', JSON.stringify(['gists', 'items']))
        putMeta.run('items:order', JSON.stringify([...items.keys()]))
        putMeta.run('gists:order', JSON.stringify([...gists.keys()]))
      }
      // memory_links 原样还原
      if (Array.isArray(v1Links)) {
        for (const l of v1Links) {
          putLink.run(String(l.memory_id || ''), String(l.about || ''), String(l.about_name || ''),
            String(l.kind || 'fact'), Number(l.valid_until) || 0, Number(l.created_at) || 0)
        }
      }
      dst.exec('COMMIT')
    } catch (e) {
      try { dst.exec('ROLLBACK') } catch {}
      throw e
    }
    return { ok: true, scopes: states.length, items: items.size, gists: gists.size, kv: Object.keys(kv).length }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  } finally {
    try { src?.close() } catch {}
    try { dst?.close() } catch {}
  }
}

/**
 * 把一个完整 state 按 chatId 的 QQ 拆成多个 scope。
 * 没 chatId / 抠不出 QQ 的进 defaultScope（当前主账号）。
 * @returns {Map<string, object>} scope -> state（各 state 的 items/gists 只含本 scope）
 */
export function splitByScope(state, defaultScope) {
  const groups = new Map()
  const bucket = (scope) => {
    if (!groups.has(scope)) {
      // 非 items/gists 的顶层字段（profiles/insights/...）每个 scope 各拷一份，保全局信息
      const base = {}
      for (const [k, v] of Object.entries(state)) {
        if (k !== 'items' && k !== 'gists') base[k] = JSON.parse(JSON.stringify(v))
      }
      base.items = []
      if (Array.isArray(state.gists)) base.gists = []
      groups.set(scope, base)
    }
    return groups.get(scope)
  }
  const ensure = defaultScope || 'qq-default'
  for (const it of state.items || []) {
    const qq = qqOf(it?.chatId)
    const scope = qq ? 'qq-' + qq : ensure
    bucket(scope).items.push(it)
  }
  for (const g of state.gists || []) {
    const qq = qqOf(g?.chatId)
    const scope = qq ? 'qq-' + qq : ensure
    const b = bucket(scope)
    if (!Array.isArray(b.gists)) b.gists = []
    b.gists.push(g)
  }
  return groups
}

/**
 * V1 → V2：把 v1 memory.sqlite 整库无损写进 v2 database.sqlite 的 bot_memory 表。
 * @param {object} o
 * @param {string} o.v1File 源 v1 库
 * @param {string} o.v2File 目标 v2 库
 * @param {string} o.defaultScope 没 chatId 的记忆归到哪个 scope
 * @param {'merge'|'replace'} [o.mode] merge=按 scope 覆盖写入；replace=先清空 bot_memory
 */
export function convertV1ToV2({ v1File, v2File, defaultScope, mode = 'merge' }) {
  const rd = readV1State(v1File)
  if (!rd.ok) return { ok: false, reason: rd.reason }
  const groups = splitByScope(rd.state, defaultScope)
  const mod = sqlite()
  if (!mod) return { ok: false, reason: 'no-sqlite' }
  let db = null
  try {
    db = new mod.DatabaseSync(v2File)
    db.exec(`CREATE TABLE IF NOT EXISTS bot_memory (scope TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL)`)
    if (mode === 'replace') db.exec('DELETE FROM bot_memory')
    const upsert = db.prepare(
      'INSERT INTO bot_memory (scope, version, state) VALUES (?, ?, ?) ' +
      'ON CONFLICT(scope) DO UPDATE SET version = excluded.version, state = excluded.state'
    )
    let scopes = 0
    let items = 0
    db.exec('BEGIN')
    try {
      for (const [scope, st] of groups) {
        upsert.run(scope, 1, JSON.stringify(st))
        scopes++
        items += (st.items || []).length
      }
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch {}
      throw e
    }
    return { ok: true, scopes, items, v1Counts: rd.counts }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  } finally {
    try { db?.close() } catch {}
  }
}

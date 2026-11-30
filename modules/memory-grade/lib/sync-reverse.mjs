/**
 * 反向同步：模块库 → 插件库（2026-11-30）
 * 聊天召回读的是插件库（插件 api.on('prompt') 里 memoryOf().recallHintAsync()），
 * 模块里消化/盖章的自有记忆不回灌，聊天就看不到。所以要把模块的成果回写插件库。
 *
 * 规则（宁小勿大）：
 *  1) 模块独有：整条回灌（聊天要能召回）
 *  2) 两边都有：只回灌白名单字段 cls / editedAt(及其 text/tags/importance)
 *  3) hits/lastHit/hitDays/__seq/lastHitDay/tierSince 一律保留插件值（插件是运行时新值）
 * 默认 dry；apply 才写，写前备份插件库。
 */
import { readFileSync, copyFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const RUNTIME_FIELDS = ['hits', 'lastHit', 'hitDays', '__seq', 'lastHitDay', 'tierSince', '_lastHitDay']
const MODULE_FIELDS = ['cls', 'editedAt']
const EDIT_FIELDS = ['editedAt', 'text', 'tags', 'importance']

function load(db) {
  const d = new Map()
  for (const r of db.prepare('SELECT id, json FROM items').all()) d.set(String(r.id), String(r.json))
  return d
}

/**
 * @param {{ pluginDb: string, targetDb: string, apply?: boolean, log?: object }} o
 *   targetDb = 模块库(store.file)；pluginDb = 插件 memory.sqlite
 */
export function syncReverse({ pluginDb, targetDb, apply = false, log } = {}) {
  if (!pluginDb || !targetDb) return { ok: false, message: '没给路径' }
  // 只处理 sqlite 后端
  try {
    if (!readFileSync(pluginDb).subarray(0, 16).toString('latin1').startsWith('SQLite format 3')) {
      return { ok: false, message: '插件库不是 sqlite，跳过反向同步' }
    }
  } catch (e) { return { ok: false, message: '读插件库失败：' + e.message } }

  let plugin, mod
  try {
    plugin = new DatabaseSync(pluginDb, { readOnly: !apply })
    mod = new DatabaseSync(targetDb, { readOnly: true })
    const p = load(plugin)
    const m = load(mod)

    const addIds = []
    const updateRows = []
    // 2026-11-30 修：插件库删了、但没跑对账的条目，反向会把"模块有插件没有"当新东西写回，
    // 等于把删掉的又复活。这里跟 reconcileDelete 用同一个口径：source=session 且已失效/归档、
    // 没置顶的条目 = 等着对账删的，反向一律跳过，绝不写回。
    let skipped = 0
    const isPendingDelete = (o) =>
      String(o?.source || '') === 'session' && !o?.pin && !!(o?.invalidAt || o?.archivedAt)
    for (const [k, mj] of m) {
      let mo, po
      try { mo = JSON.parse(mj) } catch { continue }
      if (!p.has(k)) {
        if (isPendingDelete(mo)) { skipped++; continue }
        addIds.push([k, mj]); continue
      }
      try { po = JSON.parse(p.get(k)) } catch { continue }
      const changes = {}
      if (mo.cls && mo.cls !== po.cls) changes.cls = mo.cls
      if (mo.editedAt && mo.editedAt !== po.editedAt) {
        for (const f of EDIT_FIELDS) if (f in mo) changes[f] = mo[f]
      }
      if (!Object.keys(changes).length) continue
      const merged = { ...po, ...changes } // 白名单字段覆盖，运行时字段保留插件值
      updateRows.push([k, JSON.stringify(merged)])
    }

    const result = { ok: true, dry: !apply, pluginTotal: p.size, moduleTotal: m.size, add: addIds.length, update: updateRows.length, skipped }
    if (!apply) { try { plugin.close() } catch {} try { mod.close() } catch {}; return result }

    // apply：关掉只读连接，重新以可写打开，备份后写
    try { plugin.close() } catch {}
    plugin = null
    copyFileSync(pluginDb, pluginDb + '.bak-reverse-' + Date.now())
    const wr = new DatabaseSync(pluginDb)
    wr.exec('PRAGMA busy_timeout = 5000')
    wr.exec('BEGIN IMMEDIATE')
    try {
      const ins = wr.prepare('INSERT INTO items(id,json) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json')
      for (const [k, j] of addIds) ins.run(k, j)
      const upd = wr.prepare('UPDATE items SET json=? WHERE id=?')
      for (const [k, j] of updateRows) upd.run(j, k)
      wr.exec('COMMIT')
    } catch (e) {
      try { wr.exec('ROLLBACK') } catch {}
      try { wr.close() } catch {}
      try { mod.close() } catch {}
      return { ok: false, message: '写入失败：' + e.message }
    }
    // 复核：运行时字段没被误改
    let bad = 0
    for (const [k] of updateRows) {
      const row = wr.prepare('SELECT json FROM items WHERE id=?').get(k)
      if (!row) continue
      const newO = JSON.parse(String(row.json)); const oldO = JSON.parse(p.get(k))
      for (const f of RUNTIME_FIELDS) if (f in oldO && JSON.stringify(newO[f]) !== JSON.stringify(oldO[f])) { bad++; break }
    }
    try { wr.close() } catch {}
    result.rtFieldClobbered = bad
    log?.info?.('[memory-grade] 反向同步：新增 ' + addIds.length + '，字段更新 ' + updateRows.length + '，跳过待删 ' + skipped + '，运行时字段误改 ' + bad)
    return result
  } catch (e) {
    return { ok: false, message: e.message }
  } finally {
    try { plugin?.close() } catch {}
    try { mod?.close() } catch {}
  }
}

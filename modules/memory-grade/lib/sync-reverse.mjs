/**
 * 反向同步：模块库 → 插件库（2026-11-30）
 * 聊天召回读的是插件库（插件 api.on('prompt') 里 memoryOf().recallHintAsync()），
 * 模块里消化/盖章的自有记忆不回灌，聊天就看不到。所以要把模块的成果回写插件库。
 *
 * 规则（宁小勿大）：
 *  1) 模块独有且 source∈{autotelic,abstract,knowledge}：整条回灌（模块自己产的，聊天要能召回）
 *     其余 source 不回灌——插件那边删了就是删了，绝不复活。
 *  2) 两边都有：只回灌白名单字段 cls / editedAt(及其 text/tags/importance)
 *  3) hits/lastHit/hitDays/__seq/lastHitDay/tierSince 一律保留插件值（插件是运行时新值）
 * 默认 dry；apply 才写，写前备份插件库。
 */
import { readFileSync, copyFileSync, rmSync, readdirSync } from 'node:fs'
import { dirname, basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const RUNTIME_FIELDS = ['hits', 'lastHit', 'hitDays', '__seq', 'lastHitDay', 'tierSince', '_lastHitDay']
const MODULE_FIELDS = ['cls', 'editedAt']
const EDIT_FIELDS = ['editedAt', 'text', 'tags', 'importance']
// 乙方案：只有模块自己产出的来源才允许反向写回插件库。
// 其余 source 都是从插件同步过来或用户手动写的——插件那边删了就不该被复活。
const REVERSE_SOURCES = new Set(['autotelic', 'abstract', 'knowledge'])
const KEEP_BAK = 5
const isReversable = (o) => REVERSE_SOURCES.has(String(o?.source || ''))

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
    let skippedSource = 0
    // 任何已失效/归档的条目都不回灌，不管 source（用户删之前可能已标失效）。
    // 置顶(pin)的保留。
    const isPendingDelete = (o) => !o?.pin && !!(o?.invalidAt || o?.archivedAt)
    for (const [k, mj] of m) {
      let mo, po
      try { mo = JSON.parse(mj) } catch { continue }
      // 不是模块自己产出的来源，一律不反向写回：插件删了就是删了，不复活。
      if (!isReversable(mo)) { skippedSource++; continue }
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

    const result = { ok: true, dry: !apply, pluginTotal: p.size, moduleTotal: m.size, add: addIds.length, update: updateRows.length, skipped, skippedSource }
    if (!apply) { try { plugin.close() } catch {} try { mod.close() } catch {}; return result }

    // apply：关掉只读连接。插件库是 WAL 模式，先 checkpoint 把 WAL 并回主库，
    // 否则只拷主库会丢最近写入。再把主库+wal+shm 一起备份，并清理旧备份。
    try { plugin.close() } catch {}
    plugin = null
    try {
      const ck = new DatabaseSync(pluginDb)
      ck.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      try { ck.close() } catch {}
    } catch (e) { log?.warn?.('[memory-grade] 反向同步 checkpoint 失败，仍继续备份：' + e.message) }
    const stamp = Date.now()
    for (const suffix of ['', '-wal', '-shm']) {
      try { copyFileSync(pluginDb + suffix, pluginDb + '.bak-reverse-' + stamp + suffix) } catch {}
    }
    // 只保留最近 KEEP_BAK 份备份（按 .bak-reverse-<数字> 的时间戳）
    try {
      const dir = dirname(pluginDb)
      const base = basename(pluginDb)
      const olds = readdirSync(dir)
        .filter(n => n.startsWith(base + '.bak-reverse-') && !/-(wal|shm)$/.test(n))
        .map(n => ({ n, t: Number((n.split('.bak-reverse-')[1] || '0').split('-')[0]) || 0 }))
        .sort((a, b) => b.t - a.t)
      for (const o of olds.slice(KEEP_BAK)) {
        for (const suffix of ['', '-wal', '-shm']) { try { rmSync(join(dir, o.n + suffix), { force: true }) } catch {} }
      }
    } catch (e) { log?.warn?.('[memory-grade] 反向同步清理旧备份失败：' + e.message) }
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
    log?.info?.('[memory-grade] 反向同步：新增 ' + addIds.length + '，字段更新 ' + updateRows.length + '，跳过待删 ' + skipped + '，非回灌来源 ' + skippedSource + '，运行时字段误改 ' + bad)
    return result
  } catch (e) {
    return { ok: false, message: e.message }
  } finally {
    try { plugin?.close() } catch {}
    try { mod?.close() } catch {}
  }
}

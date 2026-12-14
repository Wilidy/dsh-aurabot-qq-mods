/**
 * 3.0 找回：从备份库（模块库）里找插件库已经没有的条目，写回插件库。
 *
 * 设计要点（A 路线）：
 * - 插件库是运行正主，备份库只做镜像 + 回收站。
 * - 备份定时器只增不删，所以插件删掉的条目会在备份库里留下——这就是可回收的。
 * - 写回必须走插件 api.lazy('memory').add，不直接改 sqlite。
 * - 这里只做纯计算，不碰 IO，方便单测。
 */

/** 备份里有、但插件库里没了的条目（按 id 判定）。可按关键词/密级筛。 */
export function listRestorable(backupRows, pluginIds, opts = {}) {
  const have = new Set((pluginIds || []).map((x) => String(x)))
  const kw = String(opts.q || '').trim().toLowerCase()
  const cls = String(opts.cls || '').trim()
  const limit = Math.max(1, Number(opts.limit) || 100)

  const out = []
  for (const m of backupRows || []) {
    if (!m) continue
    const id = String(m.id || '')
    if (!id || have.has(id)) continue
    // 下架/作废的备份条目默认不展示——那是明确删过的，不是误删
    if (m.invalidAt && opts.includeInvalid !== true) continue
    // 已找回过的不再显示，避免重复写回
    if (m.restoredAt) continue
    if (cls && String(m.cls || '') !== cls) continue
    const text = String(m.text || '')
    if (kw && !text.toLowerCase().includes(kw)) continue
    out.push({
      id,
      text: text.slice(0, 120),
      full: text.length,
      cls: String(m.cls || ''),
      tags: Array.isArray(m.tags) ? m.tags.slice(0, 5) : [],
      source: String(m.source || ''),
      at: Number(m.at) || 0,
      invalidAt: Number(m.invalidAt) || 0,
    })
    if (out.length >= limit) break
  }
  // 最近备份的排前面
  out.sort((a, b) => (b.at || 0) - (a.at || 0))
  return out
}

/** 把备份条目转成插件 memory.add 的参数（去掉备份/运行时专属字段）。 */
export function toAddPayload(item, patch = {}) {
  const text = String(item?.text || '').trim()
  const payload = {
    text,
    tags: Array.isArray(item.tags) ? item.tags.slice() : [],
    importance: typeof item.importance === 'number' ? item.importance : 0.5,
    source: 'restore',
    chatId: String(item.chatId || ''),
    cls: String(item.cls || 'internal'),
    saidAt: Number(item.saidAt || item.at) || 0,
  }
  if (item.about) payload.about = String(item.about)
  if (item.aboutName) payload.aboutName = String(item.aboutName)
  // 调用方可覆盖（比如找回时重新指定的密级/重要度）
  return { ...payload, ...patch }
}

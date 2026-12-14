/**
 * 3.0 遗忘预览：列出插件库里「看起来快被遗忘」的条目，供人决定要不要保。
 *
 * 重要：这是**估算**，不是插件的真实遗忘判定。
 *   - 插件自己的遗忘规则会随版本升级变化，模块没法保证和它一致。
 *   - 所以每条都带 estimated: true，面板必须显式标注「估算，仅供参考」。
 *   - 真要保，走插件写入接口把 importance 提到 1（置顶也行），不是模块直接改库。
 */
import { strengthOf, stateOf } from './forget.mjs'

const DAY = 86400000

/**
 * @param {Array} rows 插件库条目（JSON 解出来的对象数组）
 * @param {object} opts thresholds / limit / now / includeSecret
 * @returns {Array} 快遗忘的条目，按"最该忘"排前面
 */
export function previewForget(rows, opts = {}) {
  const now = Number(opts.now) || Date.now()
  const thresholds = opts.thresholds || {}
  const limit = Math.max(1, Number(opts.limit) || 50)
  const out = []

  for (const it of rows || []) {
    if (!it || !it.text) continue
    if (it.invalidAt) continue                    // 已下架的不算
    if (it.compressedInto || it.supersededBy) continue // 已压缩/被替代的不算
    if (it.pin) continue                          // 置顶永不遗忘
    if (it.cls === 'secret' && opts.includeSecret !== true) continue // 机密默认不列，怕误操作
    // 只看活跃/休眠的，已经归档压缩的不列
    const strength = strengthOf(it, now)
    const state = stateOf(strength, thresholds)
    if (state !== 'sleeping' && state !== 'archived' && strength > (thresholds.sleep ?? 0.12)) continue

    const lastSeen = it.lastHit || it.at || now
    out.push({
      id: String(it.id || ''),
      text: String(it.text).slice(0, 120),
      cls: String(it.cls || ''),
      source: String(it.source || ''),
      importance: typeof it.importance === 'number' ? it.importance : 0.5,
      strength: Math.round(strength * 1000) / 1000,
      state,
      daysIdle: Math.round(Math.max(0, (now - lastSeen) / DAY)),
      estimated: true,
    })
  }

  // 强度最低（最该忘）的排前面
  out.sort((a, b) => a.strength - b.strength)
  return out.slice(0, limit)
}

/** 保住一条：返回要传给插件 update 的补丁（把重要度拉满 + 打永久标记）。 */
export function keepPatch() {
  return { importance: 1, neverForget: true, forgotAt: 0 }
}

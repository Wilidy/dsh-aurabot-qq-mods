/**
 * 把实时大脑流水里"自驱工作会话"的未提炼条目，交给模型整理成记忆写进模块总库。
 * 2026-11-30 爸爸定：自驱思考 → 流水 → 提炼进模块库 →（反向同步）写进插件库。
 *
 * 复用 absorbInbox 的套路：api.ask() 调模型、按行解析「- 【重要度,标签】正文」、写 store。
 * 只处理 system:autotelic* 的流水；普通聊天已有 inbox 消化，不重复提炼。
 * 默认不自动跑，由设置 flowDigestMode 控制（off/manual/auto）。
 */
import { normalizeTags } from './tags.mjs'
import { judgeFreshness } from './freshness.mjs'

/**
 * @param {{ flow: object, api: object, store: object, log?: object, max?: number }} opts
 */
export async function digestFlowToStore({ flow, api, store, log, max = 200 } = {}) {
  if (!flow || !api || !store) return { ok: false, message: 'flow/api/store 不齐' }

  const all = flow.loadAll() || []
  // 只要未提炼的自驱会话
  const pending = all.filter((r) => r.digested !== 1 && String(r?.chatId || '').startsWith('system:autotelic'))
  if (!pending.length) return { ok: true, added: 0, message: '没有待提炼的自驱流水' }
  const batch = pending.slice(0, max)

  const input = flow.digestInput(batch)
  const persona = String(api.settings()?.personaName || '').trim() || '她'
  const system =
    '下面是从「' + persona + '」的几个自驱工作会话里摘出来的原始思考，请挑出值得长期记住的想法、决定、待办，整理成一句话一条的记忆。\n' +
    '重要——人称转换：自驱里有不少句子是第三人称的自我评判（比如「她这样做不对」「本人该检查一下」「这人把事情想复杂了」）。' +
    '原文里的「她」「他」「' + persona + '」「这人」如果指的是本人，写进记忆时一律换成第一人称「我」或直接省掉主语写成客观陈述。\n' +
    '例：原文「她应该先备份再改」→ 写成「我自己定的规矩：先备份再改」；原文「这人把双向同步想岔了」→ 写成「双向同步一度想成全量覆盖，后来改了」。\n' +
    '别把第三人称评判照搬进记忆，否则以后读起来像是别人在说本人。\n' +
    '输出格式：一行一条，每行以「- 」开头，接【重要度,标签】再接正文，例如：\n' +
    '- 【0.7,自驱】决定把双向同步做成只回灌字段、不碰召回统计\n' +
    '要求：一条只说一件事；别编、别推测原文没有的；寒暄和重复丢掉；最多 30 行，不要输出解释。'

  let out = ''
  try {
    out = await api.ask({ system, text: input, maxTokens: 12000 })
  } catch (error) {
    return { ok: false, message: '模型调用失败：' + error.message }
  }

  // 按行解析，和 absorbInbox 一致
  const items = []
  for (const raw of String(out || '').split('\n')) {
    let line = raw.trim()
    if (!line) continue
    line = line.replace(/^[-*•]\s*/, '').replace(/^\d+[.、)]\s*/, '').trim()
    if (!line || !/^【[^】]*】/.test(line)) continue
    const tagMatch = line.match(/^【([^】]*)】\s*(.+)$/)
    if (!tagMatch) continue
    let importance = 0.5
    const tags = []
    for (const p of tagMatch[1].split(/[,，]/).map((x) => x.trim()).filter(Boolean)) {
      const num = Number(p)
      if (Number.isFinite(num) && num >= 0 && num <= 1) importance = num
      else tags.push(p)
    }
    const text = tagMatch[2].trim()
    if (text) items.push({ text, tags, importance })
  }
  if (!items.length) return { ok: true, added: 0, message: '模型没吐出可解析的记忆', raw: String(out || '').slice(0, 200) }

  // 写进模块总库
  let added = 0
  for (const it of items.slice(0, 40)) {
    const text = String(it?.text || '').trim()
    if (!text) continue
    const fresh = judgeFreshness(text)
    try {
      const r = store.add(text, {
        tags: normalizeTags(it?.tags, ''),
        importance: Number.isFinite(it?.importance) ? Math.min(Math.max(it.importance, 0), 1) : fresh.suggestImportance,
        source: 'autotelic',
        cls: 'internal',
        fresh: fresh.fresh ? 1 : 0,
        spanDays: fresh.spanDays || 0,
        freshKind: fresh.kind,
      })
      if (r?.ok !== false) added++
    } catch (e) {
      log?.warn?.('[memory-grade] 自驱提炼写库一条失败：' + e.message)
    }
  }

  // 成功写了才标记这批流水已提炼；一条没写成功就不标记，下次重试
  if (added > 0) {
    try { flow.markDigested({ beforeMs: batch[batch.length - 1].t + 1, chatPrefix: 'system:autotelic' }) } catch (e) {
      log?.warn?.('[memory-grade] 自驱提炼标记失败：' + e.message)
    }
  }
  log?.info?.('[memory-grade] 自驱流水提炼：读 ' + batch.length + ' 条，写成 ' + added + ' 条记忆')
  return { ok: true, added, source: batch.length }
}

/**
 * 事件日历（event-calendar）
 * 每天按设定时间播报当天节日 / 积极意义纪念日 / 用户自定义特殊日子。
 * 可指定多个群或私聊发送；自定义特殊日子按 年-月-日 循环。
 * 「一键配图文」在当天「今天有什么」里选条目生成，产出默认直接发主人私聊。
 * 生图方式二选一：Aurabot 默认生图 / 用户自带 key。
 * 同一份代码通过 lib/compat.mjs 跑在 Aurabot v1 和 v2 两个版本上。
 * 纯本地数据，不含任何私人信息。
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { runCompat } from './lib/compat.mjs'
import { matchEvents, renderPost, BUILTIN_EVENTS } from './lib/events.mjs'
import { generateImage } from './lib/image.mjs'

const ID = 'event-calendar'

const DEF = {
  id: ID,
  name: '事件日历',
  version: '1.0.4',
  api: 1,
  description: '每天播报积极意义的节日与纪念日，支持自定义特殊日子（年-月-日循环）、多群/私聊发送、一键配图文。兼容 Aurabot v1/v2。',
  panel: 'panel.js',
  defaults: {
    enabled: true,
    broadcastTime: '08:00',
    targets: '',          // 一行一个 chatId：private:123 / group:456，留空只发主人私聊
    customEvents: [],     // [{ date: 'YYYY-MM-DD', name, desc, post, enabled }]
    imageMode: 'aurabot', // aurabot=插件默认生图 / own=自带key
    ownImageUrl: '',
    ownImageKey: '',
    ownImageModel: 'gpt-image-1',
    lastPost: '',
  },
  settings: [
    { key: 'enabled', label: '开启每日播报', type: 'switch' },
    { key: 'broadcastTime', label: '播报时刻', type: 'text', hint: 'HH:MM，如 08:00；到点后的 1 分钟内播报一次' },
    { key: 'targets', label: '发送对象', type: 'textarea', hint: '一行一个：private:QQ号 或 group:群号；留空则只发主人私聊' },
  ],

  setup(api) {
    const log = api.log || { info() {}, warn() {}, debug() {}, error() {} }
    const storeFile = api.dataDir('state.json')

    function cfg() {
      return api.settings() || {}
    }

    function state() {
      try {
        return JSON.parse(readFileSync(storeFile, 'utf8')) || {}
      } catch {
        return {}
      }
    }

    function saveState(s) {
      try {
        mkdirSync(dirname(storeFile), { recursive: true })
        writeFileSync(storeFile, JSON.stringify(s, null, 2), 'utf8')
      } catch (e) {
        log.warn?.('[event-calendar] 状态保存失败：' + (e && e.message))
      }
    }

    function targetsOf() {
      const c = cfg()
      const list = String(c.targets || '').split(/[\n,，;；]+/).map(s => s.trim()).filter(Boolean)
      const owner = api.config?.()?.ownerQQ
      if (!list.length && owner) list.push('private:' + owner)
      return [...new Set(list)]
    }

    function todayKey(d = new Date()) {
      const yyyy = d.getFullYear()
      const mm = String(d.getMonth() + 1).padStart(2, '0')
      const dd = String(d.getDate()).padStart(2, '0')
      return `${yyyy}-${mm}-${dd}`
    }

    async function broadcast({ date = new Date(), force = false, targets = null, eventNames = null } = {}) {
      const c = cfg()
      if (!c.enabled && !force) return { ok: false, reason: '未开启' }
      const st = state()
      const day = todayKey(date)
      if (!force && st.lastDay === day) return { ok: false, reason: '今天播报过' }
      const customs = Array.isArray(c.customEvents) ? c.customEvents : []
      let hits = matchEvents(date, customs)
      if (eventNames && eventNames.length) {
        const want = new Set(eventNames.map(s => String(s).trim()).filter(Boolean))
        hits = hits.filter(e => want.has(e.name))
      }
      if (!hits.length) return { ok: false, reason: '今天没有登记的事件' }

      const to = targets && targets.length ? targets : targetsOf()
      const lines = hits.map(e => {
        const head = `【${e.name}】`
        const body = renderPost(e, date)
        return head + '\n' + body + (e.desc && e.desc !== body ? '\n' + e.desc : '')
      })
      const text = lines.join('\n\n')
      let sent = 0
      let failed = 0
      const errors = []
      for (const room of to) {
        try {
          const r = await api.sendText(room, text)
          if (r === null || r === false) throw new Error('被拦或未发出')
          sent++
          for (const e of hits) {
            if (e.image && existsSync(e.image)) {
              try { await api.sendImage(room, e.image, e.name + '.png') } catch (imgErr) {
                log.warn?.('[event-calendar] 配图发送失败：' + (imgErr && imgErr.message))
              }
            }
          }
        } catch (e) {
          failed++
          errors.push(`${room}: ${String((e && e.message) || e)}`)
        }
      }
      st.lastDay = day
      st.lastPost = { day, names: hits.map(e => e.name), sent, failed, at: Date.now() }
      st.history = [st.lastPost, ...(Array.isArray(st.history) ? st.history : [])].slice(0, 60)
      saveState(st)
      log.info?.(`[event-calendar] ${day} 播报 ${hits.map(e => e.name).join('、')}：成功 ${sent} / 失败 ${failed}`)
      return { ok: sent > 0, day, names: hits.map(e => e.name), text, sent, failed, errors, images: hits.filter(e => e.image).map(e => e.image) }
    }

    // 每分钟看一眼到点没（不空转）
    api.every(60_000, async () => {
      const c = cfg()
      if (!c.enabled) return
      const t = String(c.broadcastTime || '08:00').trim()
      const m = /^(\d{1,2}):(\d{2})$/.exec(t)
      if (!m) return
      const now = new Date()
      if (now.getHours() !== Number(m[1]) || now.getMinutes() !== Number(m[2])) return
      await broadcast()
    }, '事件日历播报')

    // 给鱼一个查询当天事件的工具
    api.tool(({ chat }) => {
      if (!chat || chat.kind === 'system') return []
      return [
        api.defineTool({
          name: 'event_calendar_today',
          description: '查看今天有什么节日、积极意义纪念日或用户自定义的特殊日子',
          parameters: { type: 'object', properties: {} },
          execute: async () => {
            const hits = matchEvents(new Date(), cfg().customEvents || [])
            return hits.length ? hits.map(e => `【${e.name}】${renderPost(e, new Date())}`).join('\n') : '今天没有登记的事件'
          },
        }),
      ]
    })

    // 面板路由
    api.route('/state', () => {
      const c = cfg()
      const st = state()
      return {
        enabled: c.enabled,
        broadcastTime: c.broadcastTime,
        targets: c.targets,
        customEvents: c.customEvents || [],
        imageMode: c.imageMode || 'aurabot',
        ownImageUrl: c.ownImageUrl || '',
        ownImageKey: c.ownImageKey || '',
        ownImageModel: c.ownImageModel || '',
        builtinCount: BUILTIN_EVENTS.length,
        customCount: (c.customEvents || []).length,
        lastPost: st.lastPost || null,
        history: (st.history || []).slice(0, 20),
        today: matchEvents(new Date(), c.customEvents || []).map(e => ({ name: e.name, post: renderPost(e, new Date()), image: e.image || '' })),
      }
    }, { access: 'panel' })

    api.route('/set', async (req) => {
      const body = await api.core.http.body(req)
      const patch = body?.patch || {}
      const allowed = ['enabled', 'broadcastTime', 'targets', 'customEvents', 'imageMode', 'freeImageUrl', 'ownImageUrl', 'ownImageKey', 'ownImageModel']
      const out = {}
      for (const k of allowed) if (k in patch) out[k] = patch[k]
      await api.saveSettings(out)
      return { ok: true, settings: out }
    }, { access: 'panel' })

    api.route('/run', async (req) => {
      const body = await api.core.http.body(req)
      const r = await broadcast({
        force: true,
        targets: Array.isArray(body?.targets) && body.targets.length ? body.targets : null,
        eventNames: Array.isArray(body?.eventNames) ? body.eventNames : null,
      })
      return { ok: r.ok, message: r.ok ? `已播报：${r.names.join('、')}，成功 ${r.sent} / 失败 ${r.failed}` : (r.reason || '没发出去'), ...r }
    }, { access: 'panel' })

    // 一键配图文：选当天条目生成图 + 文案，默认直接发主人私聊
    api.route('/postcard', async (req) => {
      const body = await api.core.http.body(req)
      const name = String(body?.name || '').trim()
      const date = new Date()
      const customs = Array.isArray(cfg().customEvents) ? cfg().customEvents : []
      const hit = matchEvents(date, customs).find(e => e.name === name)
      if (!hit) return { ok: false, message: '当天没有这个条目，先刷新一下' }
      const c = cfg()
      const post = renderPost(hit, date)
      const prompt = `纪念主题插画：${hit.name}。${post}。庄重温暖、干净有力量、无文字、适合朋友圈配图，横版构图。`
      try {
        const ig = api.use?.('imagegen')
        const aurabotGenerate = ig && typeof ig.generate === 'function' ? (p) => ig.generate(p) : null
        const r = await generateImage({
          prompt,
          mode: c.imageMode || 'aurabot',
          ownImageUrl: c.ownImageUrl || '',
          ownImageKey: c.ownImageKey || '',
          ownImageModel: c.ownImageModel || 'gpt-image-1',
          outDir: api.dataDir('images'),
          baseName: dayForFile() + '-' + safeName(hit.name) + '-' + Date.now(),
          aurabotGenerate,
        })
        const owner = String(api.config?.()?.ownerQQ || '')
        const to = body?.target ? String(body.target) : (owner ? 'private:' + owner : '')
        let sent = false
        let err = ''
        if (to) {
          try {
            await api.sendText(to, `【${hit.name}】\n${post}`)
            await api.sendImage(to, r.file, hit.name + '.png')
            sent = true
          } catch (e) {
            err = String((e && e.message) || e)
          }
        }
        return { ok: true, file: r.file, sent, target: to, error: err }
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) }
      }
    }, { access: 'panel' })

    log.info?.('[event-calendar] 已加载（v1/v2 兼容）')
    return { dispose() {} }
  },
}

function dayForFile() {
  const d = new Date()
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

function safeName(s) {
  return String(s || 'event').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40)
}

export default DEF
export function apply(ctx, config) {
  return runCompat(ctx, config, DEF)
}

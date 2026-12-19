// 双版本兼容层 v2 —— 让同一份模块代码在 AuraBot v1 / v2 都能跑
//
// v1：export default { id, setup(api) }  —— 插件直接给 api
// v2：export function apply(ctx, config) —— cordis 给 ctx
//
// 这个文件把 v2 的 ctx 翻成 v1 的 api 面。模块内部只认这个面。

import { join } from 'node:path'
import { readV2Items, patchV2Item, addV2Item, currentBotScope } from './v2db.mjs'

/**
 * 3.1.0：V2 下造一个假的 memory 服务，把 v1 的 api.lazy('memory') 面翻到 v2 的
 * database.sqlite（bot_memory 表）。模块主体一行不用改，add/update/list 都走这里。
 * 写操作靠 version+1 触发 v2 冲突重读，不覆盖 v2 自己的记忆。
 */
function makeV2MemoryService(ctx, dataRoot, log) {
  const scope = () => currentBotScope({ __ctx: ctx })
  const svc = {
    add(item) {
      const r = addV2Item(dataRoot, scope(), item || {})
      if (r.ok) return { ok: true, id: r.id }
      return { ok: false, reason: r.reason }
    },
    update(id, patch) {
      const r = patchV2Item(dataRoot, scope(), String(id), patch || {})
      if (r.ok) return { ok: true, item: { id: String(id), ...(patch || {}) } }
      return { ok: false, reason: r.reason }
    },
    list() {
      return readV2Items(dataRoot, scope()).map((m) => {
        const { __scope, ...rest } = m
        return rest
      })
    },
    // 下面这些是模块包一层/自检可能碰到的，v2 下给空实现，不报错
    recallHint() { return '' },
    recallHintAsync() { return '' },
  }
  return svc
}

export function detect(input) {
  if (!input || typeof input !== 'object') return 'unknown'
  if (['harness', 'instanceId', 'apiVersion'].filter((k) => k in input).length >= 2) return 'v2'
  if (['settings', 'saveSettings', 'dataDir'].filter((k) => typeof input[k] === 'function').length >= 2) return 'v1'
  return 'unknown'
}

function fromCtx(ctx, options = {}) {
  const log = ctx.logger || console
  const id = options.id || 'module'
  const dataRoot = options.dataDir || ctx.baseDir || join(process.cwd(), 'data', id)

  let cache = null
  const settings = () => {
    if (cache) return cache
    let own = {}
    try { own = ctx.config || {} } catch { own = {} }
    cache = { ...(options.defaults || {}), ...own }
    return cache
  }
  const saveSettings = (patch) => {
    cache = { ...settings(), ...patch }
    try { if (typeof ctx.updateConfig === 'function') ctx.updateConfig(patch) }
    catch (e) { log.warn?.(`[${id}] 设置写入失败: ` + e.message) }
  }

  const cleanups = []
  const pendingRoutes = []
  const track = (fn) => { if (typeof fn === 'function') cleanups.push(fn); return fn }
  // 3.1.0：v2 不 provide memory 服务；模块要用时给一个翻到 bot_memory 表的假服务。
  // 只做 memory 这一个特例，其它服务照旧。
  let _v2Memory = null
  const svc = (name) => {
    if (name === 'memory') {
      let real
      try { real = ctx.get(name) } catch { real = undefined }
      if (real) return real
      if (!_v2Memory) _v2Memory = makeV2MemoryService(ctx, dataRoot, log)
      return _v2Memory
    }
    try { return ctx.get(name) } catch { return undefined }
  }

  const api = {
    __version: 2,
    // v2 数据源适配：把原始 ctx 暴露给模块，读 v2 记忆库（database.sqlite）用。
    // v1 下没有这个字段，模块据此判断走哪条数据源。
    __ctx: ctx,
    __dataRoot: dataRoot,
    log: {
      info: (...a) => log.info?.(...a),
      warn: (...a) => log.warn?.(...a),
      error: (...a) => log.error?.(...a),
      debug: (...a) => log.debug?.(...a),
    },
    settings,
    saveSettings,
    dataDir: (...p) => join(dataRoot, ...p),
    dir: dataRoot,
    defaults: options.defaults || {},

    // 配置：v1 里 setConfig(整份) / config 是只读快照
    config: () => { try { return ctx.config || {} } catch { return {} } },
    setConfig: (patch) => {
      cache = { ...settings(), ...patch }
      try { if (typeof ctx.updateConfig === 'function') ctx.updateConfig(patch) }
      catch (e) { log.warn?.(`[${id}] setConfig 失败: ` + e.message) }
    },

    // v1 的 lazy 返回 lazyProxy（属性访问时才取服务，方法自动绑定），不是函数。
    // 模块里写 const memory = api.lazy('memory') 然后 memory.add(...)，所以这里必须
    // 返回一个属性转发的代理。避坑清单：api.use 拿原始引用，api.lazy 拿延迟代理，不能混。
    use: (name) => svc(name),
    lazy: (name) => new Proxy({}, {
      get: (_t, prop) => {
        const target = svc(name)
        if (!target) return undefined
        const v = target[prop]
        return typeof v === 'function' ? v.bind(target) : v
      },
      has: (_t, prop) => {
        const target = svc(name)
        return !!target && prop in target
      },
    }),
    has: (name) => { try { return ctx.has(name) } catch { return false } },

    on: (event, handler) => {
      // 3.1.0：v2 没有 'activity' 事件，等价的是 message-created。
      // 把 v2 的 MessageEvent 翻译成 v1 activity 形态，模块主体 activity 钩子不用改。
      if (event === 'activity' && typeof ctx.on === 'function') {
        const wrapped = (msg) => {
          if (!msg || msg.type !== 'message-created') return
          const ch = msg.channel || {}
          // 有 guild 即群聊，否则私聊（v2 的 channel.type 数字含义各适配器不一，不用它）
          const isGroup = Boolean(msg.guild) || ch.type === 1
          const chatId = (isGroup ? 'group:' : 'private:') + String(
            isGroup ? (ch.id || msg.guild?.id || '') : (msg.user?.id || ch.id || '')
          )
          const se = msg.message || {}
          return handler({
            chatId,
            text: String(se.content || ''),
            kind: 'in',
            userId: String(msg.user?.id || ''),
            nickname: String(msg.user?.name || msg.user?.nickname || ''),
            at: msg.timestamp || Date.now(),
          })
        }
      try { return track(ctx.on('message-created', wrapped)) }
      catch (e) { log.warn?.(`[${id}] activity 桥接失败: ` + e.message); return }
      }
      // 3.1.0：v2 的 send 事件是发送后通知，参数是 SendEvent（elements/channelId/userId），
      // 翻译成 v1 的 (message, info) 形态，模块 send 钩子的 flow.record 才能记对。
      if (event === 'send' && typeof ctx.on === 'function') {
        const wrapped = (ev) => {
          if (!ev || !ev.elements) return
          const isPrivate = ev.target?.type === 'private' || (!ev.channelId && ev.userId)
          const rawId = String(isPrivate ? (ev.userId || ev.target?.id || '') : (ev.channelId || ev.target?.id || ''))
          const chatId = rawId ? (isPrivate ? 'private:' : 'group:') + rawId : ''
          const message = []
          for (const el of ev.elements) {
            if (!el || !el.type) continue
            if (el.type === 'text') message.push({ type: 'text', data: { text: String(el.attrs?.content ?? '') } })
            else message.push({ type: el.type })
          }
          return handler(message, { chatId })
        }
        try { return track(ctx.on('send', wrapped)) }
        catch (e) { log.warn?.(`[${id}] send 桥接失败: ` + e.message); return }
      }
      try { return track(ctx.on(event, handler)) }
      catch (e) { log.warn?.(`[${id}] 事件挂不上 ${event}: ` + e.message) }
    },

    // 3.1.0：v2 的 before-send 拦截口（对应 v1 里 send 事件返回 null 拦消息）。
    // v1 下 ctx 没有 before，返回空函数，模块据此判断走不走 v2 分支。
    before: (event, handler) => {
      if (typeof ctx.before !== 'function') return () => {}
      try { return track(ctx.before(event, handler)) }
      catch (e) { log.warn?.(`[${id}] before 挂不上 ${event}: ` + e.message); return () => {} }
    },

    onDispose: (fn) => {
      // v1 是注册收尾；v2 靠返回值，这里先记下，dispose 时统一跑
      if (typeof fn === 'function') cleanups.push(fn)
    },

    rule: (fn) => {
      try { if (typeof ctx.rule === 'function') return ctx.rule(fn) }
      catch (e) { log.warn?.(`[${id}] 规则挂不上: ` + e.message) }
    },

    page: (def) => {
      try { if (typeof ctx.page === 'function') return ctx.page(def) }
      catch (e) { log.warn?.(`[${id}] 面板挂不上: ` + e.message) }
    },

    tool: (def) => {
      try { if (typeof ctx.tool === 'function') return ctx.tool(def) }
      catch (e) { log.warn?.(`[${id}] 工具挂不上: ` + e.message) }
    },

    defineTool: (def) => {
      try { if (typeof ctx.defineTool === 'function') return ctx.defineTool(def) }
      catch (e) { log.warn?.(`[${id}] defineTool 失败: ` + e.message) }
      return def
    },

    command: (n, def) => {
      try {
        if (typeof ctx.command !== 'function') return
        const c = ctx.command(n)
        if (def?.description) c.description(def.description)
        if (def?.action) c.action(def.action)
        return c
      } catch (e) { log.warn?.(`[${id}] 指令挂不上 ${n}: ` + e.message) }
    },

    // v1 的 api.route 不区分 GET/POST（单一 handler，内部读 body）
    // v2 的 server 要按方法注册，所以同一个路径同时注册 get/post/put/patch
    route: (path, handler, opts) => { pendingRoutes.push([path, handler, opts]) },

    // ── 发消息 ────────────────────────────────────────────
    send: (room, text, options) => {
      const r = String(room || '')
      try {
        if (typeof ctx.deliver === 'function') return ctx.deliver(r, String(text ?? ''), options)
        if (typeof ctx.sendText === 'function') return ctx.sendText(r, String(text ?? ''))
        return Promise.reject(new Error('v2 没有发送接口'))
      } catch (e) { return Promise.reject(e) }
    },
    sendText: (room, text, ...rest) => {
      try {
        if (typeof ctx.sendText === 'function') return ctx.sendText(String(room || ''), String(text ?? ''), ...rest)
        return api.send(room, text)
      } catch (e) { return Promise.reject(e) }
    },
    sendSegments: (room, elements, ...rest) => {
      try {
        if (typeof ctx.sendSegments === 'function') return ctx.sendSegments(String(room || ''), elements, ...rest)
        return Promise.reject(new Error('v2 没有 sendSegments'))
      } catch (e) { return Promise.reject(e) }
    },
    sendImage: (room, file, ...rest) => {
      try {
        if (typeof ctx.sendImage === 'function') return ctx.sendImage(String(room || ''), file, ...rest)
        return Promise.reject(new Error('v2 没有 sendImage'))
      } catch (e) { return Promise.reject(e) }
    },
    sendFile: (room, file, name) => {
      try {
        if (typeof ctx.sendFile === 'function') return ctx.sendFile(String(room || ''), file, name)
        return Promise.reject(new Error('v2 没有 sendFile'))
      } catch (e) { return Promise.reject(e) }
    },
    // 语音：v2 没单独口子，降级成发文件
    sendVoiceFile: (room, file, name) => {
      try {
        if (typeof ctx.sendFile === 'function') return ctx.sendFile(String(room || ''), file, name)
        return Promise.reject(new Error('v2 没有语音发送接口'))
      } catch (e) { return Promise.reject(e) }
    },

    // v1 的 reply：回当前消息
    reply: (target, content, options) => api.send(target?.chatId || target?.room || target, content, options),

    // ask = 发出去（v2 没有等待回答的语义）
    ask: (room, text) => api.send(room, text),

    // 主动说话
    proactive: (() => {
      const p = ctx.proactive || {}
      return {
        available: !!p.available,
        submit: (input) => { try { return p.submit?.(input) } catch { return undefined } },
        statusOf: (x) => { try { return p.statusOf?.(x) } catch { return undefined } },
      }
    })(),

    // 想事情
    think: (prompt, opts) => {
      try {
        if (ctx.background?.think) return ctx.background.think(prompt, opts)
        return Promise.reject(new Error('v2 没有 think'))
      } catch (e) { return Promise.reject(e) }
    },

    // 主人判断（v2 是 ctx.owner()）
    isOwner: (userId) => {
      try {
        const o = typeof ctx.owner === 'function' ? ctx.owner() : ''
        return !!o && String(o) === String(userId)
      } catch { return false }
    },
    owner: () => { try { return typeof ctx.owner === 'function' ? ctx.owner() : '' } catch { return '' } },

    // onebot：v1 的底层网关句柄，v2 没暴露
    onebot: null,

    // 定时
    every: (ms, fn, label) => {
      try { if (typeof ctx.every === 'function') return track(ctx.every(ms, fn, label)) }
      catch (e) { log.warn?.(`[${id}] 定时挂不上: ` + e.message) }
    },
    later: (ms, fn) => {
      try { if (typeof ctx.later === 'function') return track(ctx.later(ms, fn)) }
      catch (e) { log.warn?.(`[${id}] 延时挂不上: ` + e.message) }
    },

    // ── 人格注入 ──────────────────────────────────────────
    // v1 的 api.context(entry)：往系统提示词里补一段，entry 收 ({chat, sessionId}) 返回字符串
    // v2 的对应面是 ctx.prompt(fn)：注册一个提示词补充函数
    context: (entry) => {
      try {
        if (typeof ctx.prompt === 'function') {
          const wrapped = typeof entry === 'function'
            ? (args) => {
                try { return entry({ chat: args?.chat, sessionId: args?.sessionId || args?.room }) }
                catch (e) { log.warn?.(`[${id}] context 回调出错: ` + e.message); return '' }
              }
            : () => String(entry ?? '')
          return track(ctx.prompt(wrapped))
        }
        log.warn?.(`[${id}] v2 没有 prompt 注入口`)
      } catch (e) { log.warn?.(`[${id}] context 挂不上: ` + e.message) }
    },

    // v2 的人格：ctx.persona.current()
    persona: {
      current: () => { try { return ctx.persona?.current?.() || '' } catch { return '' } },
      look: (sessionId) => { try { return ctx.persona?.look?.(sessionId) } catch { return null } },
    },

    // v2 没有内置模块规则那套，给个空壳，让模块自己降级
    core: {
      http: {
        query: (req) => { try { return ctx.server?.query?.(req) || {} } catch { return {} } },
        body: async (req) => { try { return (await ctx.server?.body?.(req)) || {} } catch { return {} } },
        raw: (req) => { try { return ctx.server?.raw?.(req) } catch { return undefined } },
      },
      dsh: () => { try { return ctx.harness } catch { return undefined } },
      // v1 的 api.core.personas.current()
      personas: {
        current: () => { try { return ctx.persona?.current?.() || '' } catch { return '' } },
      },
      // v1 的 api.core.modules.builtinOff()/rules()
      modules: {
        builtinOff: () => new Set(),
        rules: () => [],
      },
    },

    // v1 的 api.lib(path) 读插件内部源码 —— v2 没有这条路，返回空对象让模块降级
    lib: (path) => {
      log.warn?.(`[${id}] v2 拿不到插件内部源码 ${path}，返回空`)
      return new Proxy({}, {
        get: (_t, k) => {
          // 常见的几个函数给个安全占位，避免模块 head 就炸
          if (k === 'rulesText') return () => ''
          if (k === 'defineTool') return (x) => x
          if (k === 'str') return () => ({})
          if (k === 'int') return () => ({})
          if (k === 'profileToolVisible') return () => false
          if (k === 'profilePermits') return () => false
          if (k === 'registerSecretField') return () => {}
          return undefined
        },
      })
    },
    dsh: () => { try { return ctx.harness } catch { return undefined } },
    version: () => { try { return ctx.version || '' } catch { return '' } },

    // 注册收尾
    __flush() {
      let ok = 0
      let bad = 0
      for (const [path, handler, opts] of pendingRoutes.splice(0)) {
        try {
          const server = ctx.server
          if (!server || typeof server.get !== 'function') throw new Error('ctx.server 不可用')
          // v1 的 handler 收 (req) 返回对象；v2 收 (req, res)
          const wrap = async (req, res) => {
            const out = await handler(req, res)
            if (out !== undefined && res && typeof res.send === 'function') res.send(out)
            return out
          }
          // v1 路由不分方法，v2 要给每个方法都注册一遍
          const methods = ['get', 'post', 'put', 'patch']
          let registered = 0
          for (const m of methods) {
            const fn = server[m]
            if (typeof fn !== 'function') continue
            try { fn.call(server, path, wrap, opts || {}); registered++ } catch {}
          }
          if (registered) ok++
          else throw new Error('没有可用的注册方法')
        } catch (e) {
          bad++
          log.warn?.(`[${id}] 路由挂不上 ${path}: ` + e.message)
        }
      }
      return { ok, bad }
    },
    __dispose() {
      for (const off of cleanups.splice(0)) { try { off() } catch {} }
    },
  }

  return api
}

export function compat(input, options) {
  if (detect(input) === 'v2') return fromCtx(input, options)
  input.__version = input.__version || 1
  input.__flush = () => ({ ok: 0, bad: 0 })
  input.__dispose = () => {}
  return input
}

// v2 的标准 apply 包装
export async function runCompat(ctx, config, def) {
  const api = compat(ctx, { id: def.id, defaults: def.defaults })

  // 3.0 的写接口靠 globalThis.aurabot.version 判宿主版本（怕 1.2.x 无来源校验）。
  // v2 没有这个全局，会被判成"未知"、写全挡。补上真版本，让写接口按
  // v2 自己的 access:'panel' 机制放行（routes.ts 有 routeAccess 来源校验）。
  if (detect(ctx) === 'v2') {
    const g = globalThis
    const ver = typeof ctx.version === 'string' ? ctx.version : ''
    if (!g.aurabot || typeof g.aurabot !== 'object') g.aurabot = {}
    if (!g.aurabot.version) g.aurabot.version = ver || '2.0.0'
  }

  let out
  try {
    out = await def.setup(api, config)
  } catch (e) {
    api.log?.error?.(`[${def.id}] setup 失败: ` + e.message + ' | ' + String(e.stack || '').split('\n')[1])
    throw e
  }
  const { ok, bad } = api.__flush()
  api.log?.info?.(`[${def.id}] 已挂到 v2｜路由 ${ok} 成功 / ${bad} 失败`)
  return () => {
    try { out?.dispose?.() } catch {}
    api.__dispose()
  }
}

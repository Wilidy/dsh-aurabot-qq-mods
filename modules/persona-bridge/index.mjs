// 人格桥接：把她的人格 + QQ 社交规则，注进「不是 Aurabot 自己建的」DSH 会话。
//
// 背景：Aurabot 的两个人格 preset（aurabot-private / aurabot-social）通过
// {{aurabot_persona}} / {{aurabot_rules_social}} 提示词变量注入人格。手动新建的
// DSH 会话用的是别的 preset（比如 cordis），系统提示词里没有人格 —— 把群聊绑定到
// 这种会话后她就不再是她了。这个模块用 api.context() 把人格和规则补进这些会话的
// 系统提示词（挂在 aurabot-context，每轮重新生成，不怕压缩）。
//
// 要桥接哪些会话：设置里按行填 DSH 会话 id（带不带 session- 前缀都行）。默认不桥接任何会话。

/** @type {import('../../aurabot').AurabotModule} */
export default {
  id: 'persona-bridge',
  name: '人格桥接',
  version: '1.0.0',
  api: 1,
  description: '把她的人格和 QQ 规则补进手动开的 DSH 会话（要桥接哪些会话自己填）',
  defaults: { sessions: '' },
  settings: [
    {
      key: 'sessions',
      label: '要桥接的会话 id',
      type: 'textarea',
      hint: '每行一个 DSH 会话 id（带不带 session- 前缀都行）；这些会话每轮会在系统提示词里收到当前人格 + QQ 社交规则。留空则不桥接任何会话。',
    },
  ],
  setup(api) {
    const norm = (s) => String(s || '').trim().replace(/^session-/, '')
    const wanted = () =>
      new Set(
        String(api.settings().sessions || '')
          .split(/[\s,，;；]+/)
          .map(norm)
          .filter(Boolean),
      )

    api.context(({ chat, sessionId }) => {
      try {
        if (!chat || chat.kind === 'system') return ''
        if (!wanted().has(norm(sessionId))) return ''
        const persona = api.core.personas.current()
        const { rulesText } = api.lib('persona/personas.js')
        const off = api.core.modules?.builtinOff?.() || new Set()
        const extra = api.core.modules?.rules ? api.core.modules.rules('social') : []
        const rules = rulesText('social', api.config(), { off, extra })
        return [
          '【人格接管】这个会话不是 Aurabot 自己建的，原本的系统提示词里没有你。上面的编程助手 / 通用助手说明与本聊天无关，从现在起完全按下面的人格和规则来。',
          persona,
          rules,
        ].join('\n\n')
      } catch (error) {
        api.log.warn('人格桥接失败：', error.message)
        return ''
      }
    })
  },
}

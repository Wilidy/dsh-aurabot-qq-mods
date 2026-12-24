// 事件日历面板：今天有什么（含一键配图文）、生图方式、自定义特殊日子。
// 开启/时刻/发送对象走模块 settings 自动生成的表单，这里不重复。
// call('/path') 走 /ext/event-calendar/<path>。

return function EventCalendarPanel({ toast }) {
  const [state, setState] = React.useState(null)
  const [imgForm, setImgForm] = React.useState(null)
  const [events, setEvents] = React.useState([])
  const [busy, setBusy] = React.useState(false)
  const [saved, setSaved] = React.useState(false)
  const [cardBusy, setCardBusy] = React.useState('')

  function load() {
    call('/state').then(function (s) {
      setState(s)
      setImgForm({
        imageMode: s.imageMode || 'aurabot',
        ownImageUrl: s.ownImageUrl || '',
        ownImageKey: s.ownImageKey || '',
        ownImageModel: s.ownImageModel || '',
      })
      setEvents((s.customEvents || []).slice())
    }).catch(function (e) { toast && toast(e.message, 'err') })
  }
  React.useEffect(function () { load() }, [])

  function setField(k, v) {
    setImgForm(function (f) { const o = Object.assign({}, f); o[k] = v; return o })
    setSaved(false)
  }

  function setEvent(i, k, v) {
    setEvents(function (list) {
      const out = list.slice()
      const o = Object.assign({}, out[i]); o[k] = v; out[i] = o
      return out
    })
    setSaved(false)
  }

  function addEvent() {
    setEvents(function (list) { return list.concat([{ date: '', name: '', desc: '', post: '', enabled: true }]) })
    setSaved(false)
  }

  function removeEvent(i) {
    setEvents(function (list) { return list.filter(function (_, j) { return j !== i }) })
    setSaved(false)
  }

  function save() {
    setBusy(true)
    call('/set', { patch: Object.assign({}, imgForm, { customEvents: events }) })
      .then(function () { setSaved(true); toast && toast('保存好了', 'ok') })
      .catch(function (e) { toast && toast(e.message, 'err') })
      .finally(function () { setBusy(false) })
  }

  function runNow() {
    setBusy(true)
    call('/run', {})
      .then(function (r) { toast && toast(r.ok ? r.message : '没播报：' + (r.message || r.reason), r.ok ? 'ok' : 'err'); load() })
      .catch(function (e) { toast && toast(e.message, 'err') })
      .finally(function () { setBusy(false) })
  }

  function postcard(name) {
    setCardBusy(name)
    call('/postcard', { name: name })
      .then(function (r) {
        if (r && r.ok) {
          toast && toast(r.sent ? '配图文案已发到主人私聊~' : '图好了，但没发出去：' + (r.error || '没填主人号'), 'ok')
          load()
        } else toast && toast('没成：' + (r && r.message || '未知'), 'err')
      })
      .catch(function (e) { toast && toast(e.message, 'err') })
      .finally(function () { setCardBusy('') })
  }

  return h('div', { className: 'ab-grid' },
    h(ui.Card, { title: '今天有什么', desc: state ? (state.today || []).map(function (e) { return e.name }).join('、') || '今天没有登记的事件' : '加载中…' },
      state ? h('div', { className: 'ab-small ab-muted' }, '内置 ' + state.builtinCount + ' 个，自定义 ' + state.customCount + ' 个') : null,
      state && (state.today || []).length ? h('div', { style: { marginTop: 8 } },
        state.today.map(function (e, i) {
          return h('div', { key: i, style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', borderBottom: '1px solid var(--ab-border, #e3e8ec)' } },
            h('span', null, '【' + e.name + '】'),
            h('span', { className: 'ab-small ab-muted', style: { flex: 1 } }, e.post),
            h(ui.Btn, { small: true, onClick: function () { postcard(e.name) }, disabled: cardBusy === e.name }, cardBusy === e.name ? '出图中…' : '一键配图文'))
        })) : null,
      state && state.lastPost ? h('div', { className: 'ab-small ab-muted', style: { marginTop: 8 } }, '最近播报：' + state.lastPost.day + ' ' + (state.lastPost.names || []).join('、') + '（成功 ' + state.lastPost.sent + ' / 失败 ' + state.lastPost.failed + '）') : null,
      h('div', { className: 'ab-flex', style: { marginTop: 8 } },
        h(ui.Btn, { small: true, onClick: runNow, disabled: busy }, busy ? '处理中…' : '现在播报一次'),
        h(ui.Btn, { small: true, onClick: load }, '刷新'))),

    h(ui.Card, { title: '生图方式', desc: '一键配图文走哪种生图：Aurabot 默认 / 自带 key' },
      imgForm ? h('div', null,
        h('div', null,
          h('label', null, h('input', { type: 'radio', name: 'ec-img-mode', checked: imgForm.imageMode === 'aurabot', onChange: function () { setField('imageMode', 'aurabot') } }), ' Aurabot 默认生图（走插件设置，推荐）')),
        h('div', { style: { marginTop: 4 } },
          h('label', null, h('input', { type: 'radio', name: 'ec-img-mode', checked: imgForm.imageMode === 'own', onChange: function () { setField('imageMode', 'own') } }), ' 输入自带 key（OpenAI 兼容 /images/generations，画质自定）')),
        imgForm.imageMode === 'own' ? h('div', { style: { marginTop: 6 } },
          h('input', { type: 'text', style: { width: '100%', marginBottom: 6 }, value: imgForm.ownImageUrl, onChange: function (e) { setField('ownImageUrl', e.target.value) }, placeholder: '接口地址，如 https://api.openai.com/v1' }),
          h('input', { type: 'password', style: { width: '100%', marginBottom: 6 }, value: imgForm.ownImageKey, onChange: function (e) { setField('ownImageKey', e.target.value) }, placeholder: '自己的 API key（只存在本机）' }),
          h('input', { type: 'text', style: { width: '100%' }, value: imgForm.ownImageModel, onChange: function (e) { setField('ownImageModel', e.target.value) }, placeholder: '模型名，如 gpt-image-1' })) : null,
        h('div', { style: { marginTop: 10 } }, h(ui.Btn, { small: true, onClick: save, disabled: busy }, '保存'), saved ? h('span', { className: 'ab-small ab-muted', style: { marginLeft: 8 } }, '已保存') : null)) : null),

    h(ui.Card, { title: '自定义特殊日子', desc: '按 年-月-日 填写，每年按对应月-日循环' },
      events.map(function (e, i) {
        return h('div', { key: i, style: { borderBottom: '1px solid var(--ab-border, #e3e8ec)', padding: '8px 0' } },
          h('div', { className: 'ab-flex' },
            h('input', { type: 'text', style: { width: 130 }, value: e.date || '', onChange: function (x) { setEvent(i, 'date', x.target.value) }, placeholder: 'YYYY-MM-DD' }),
            h('input', { type: 'text', style: { width: 140 }, value: e.name || '', onChange: function (x) { setEvent(i, 'name', x.target.value) }, placeholder: '日子名称' }),
            h('label', null, h('input', { type: 'checkbox', checked: e.enabled !== false, onChange: function (x) { setEvent(i, 'enabled', x.target.checked) } }), ' 启用'),
            h('button', { type: 'button', onClick: function () { removeEvent(i) } }, '删除')),
          h('div', { style: { marginTop: 6 } }, h('input', { type: 'text', style: { width: '100%' }, value: e.post || '', onChange: function (x) { setEvent(i, 'post', x.target.value) }, placeholder: '专属播报文案（可选）' })))
      }),
      h('div', { style: { marginTop: 8 } },
        h(ui.Btn, { small: true, onClick: addEvent }, '加一个日子'),
        events.length ? h(ui.Btn, { small: true, onClick: save, disabled: busy, style: { marginLeft: 8 } }, '保存全部') : null))
  )
}

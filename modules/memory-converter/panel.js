// 记忆库版本转换面板：拖 v1 memory.sqlite 或 v2 database.sqlite 进框，点一下无损互转。
// 契约同其他模块：整份源码给面板执行（React/h/ui/call 四个入参），最后 return 组件函数。
// call('/path') 走 /ext/memory-converter/<path>，和 index.mjs 里 api.route 对上。

function readFileB64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => {
      const s = String(fr.result || '')
      const i = s.indexOf(',')
      resolve(i >= 0 ? s.slice(i + 1) : s)
    }
    fr.onerror = () => reject(fr.error || new Error('读取文件失败'))
    fr.readAsDataURL(file)
  })
}

function download(base64, filename) {
  const a = document.createElement('a')
  a.href = 'data:application/octet-stream;base64,' + base64
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

const DropBox = ({ file, onFile, accept, hint }) => {
  const [over, setOver] = React.useState(false)
  return h('div', {
    onDragOver: (e) => { e.preventDefault(); setOver(true) },
    onDragLeave: () => setOver(false),
    onDrop: (e) => {
      e.preventDefault(); setOver(false)
      const f = e.dataTransfer.files && e.dataTransfer.files[0]
      if (f) onFile(f)
    },
    style: {
      border: '2px dashed ' + (over ? '#409eff' : 'var(--ab-border, #c9d2dc)'),
      borderRadius: 10, padding: 22, textAlign: 'center', cursor: 'pointer',
      background: over ? 'rgba(64,158,255,.08)' : 'transparent', transition: 'all .15s',
    },
    onClick: () => {
      const inp = document.createElement('input')
      inp.type = 'file'
      if (accept) inp.accept = accept
      inp.onchange = () => { if (inp.files && inp.files[0]) onFile(inp.files[0]) }
      inp.click()
    },
  },
    h('div', { style: { fontSize: 28, marginBottom: 6 } }, '📂'),
    h('div', { style: { fontWeight: 600 } }, file ? file.name : '把 sqlite 文件拖到这里，或点一下选择'),
    h('div', { style: { fontSize: 12, opacity: .7, marginTop: 6 } }, hint || ''),
  )
}

return function MemoryConverterPanel({ call, ui }) {
  const [file, setFile] = React.useState(null)
  const [kind, setKind] = React.useState('')
  const [scope, setScope] = React.useState('')
  const [mode, setMode] = React.useState('merge')
  const [busy, setBusy] = React.useState(false)
  const [msg, setMsg] = React.useState('')
  // 「直接写入本机库」相关状态
  const [srcB64, setSrcB64] = React.useState('')       // 转换后留着的源库 base64（供写入用）
  const [targets, setTargets] = React.useState(null)   // 探测到的本机库
  const [target, setTarget] = React.useState('')       // 选中的目标路径
  const [confirmWrite, setConfirmWrite] = React.useState(false) // 是否勾选了确认
  const [writing, setWriting] = React.useState(false)

  const onFile = async (f) => {
    setFile(f); setKind(''); setMsg('')
    setSrcB64(''); setTargets(null); setTarget(''); setConfirmWrite(false)
    try {
      const base64 = await readFileB64(f)
      const r = await call('/convert/probe', { method: 'POST', body: { file: base64 } })
      setKind(r?.kind || 'unknown')
    } catch (e) {
      setMsg('探测失败：' + (e?.message || e))
    }
  }

  const doConvert = async () => {
    if (!file || !kind || kind === 'unknown') {
      setMsg('先拖一个能识别的 sqlite 文件（v1 或 v2）')
      return
    }
    setBusy(true); setMsg('')
    setSrcB64(''); setTargets(null); setTarget(''); setConfirmWrite(false)
    try {
      const base64 = await readFileB64(file)
      const path = kind === 'v1' ? '/convert/v1tov2' : '/convert/v2tov1'
      const body = { file: base64, mode }
      if (kind === 'v1' && scope) body.defaultScope = scope
      const r = await call(path, { method: 'POST', body })
      if (!r?.ok) { setMsg('转换失败：' + (r?.message || '未知错误')); return }
      // 留着源库 base64 和转换统计，供「直接写入」用；同时提供下载备选
      setSrcB64(base64)
      const stat = kind === 'v1'
        ? '拆成 ' + r.scopes + ' 个 scope，' + r.items + ' 条记忆'
        : '合并 ' + r.scopes + ' 个 scope，' + r.items + ' 条记忆 / ' + r.gists + ' 摘要'
      setMsg('转换好了（' + stat + '）。可以下载文件自己放，也可以从下面直接写回本机库。')
      // 探测本机目标库
      try {
        const t = await call('/convert/targets')
        if (t?.ok) setTargets(t)
      } catch (e) { /* 探测失败不影响下载 */ }
      // 下载备选
      download(r.base64, r.filename || (kind === 'v1' ? 'database.sqlite' : 'memory.sqlite'))
    } catch (e) {
      setMsg('转换出错：' + (e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const doWrite = async () => {
    if (!target) { setMsg('先选一个本机目标库'); return }
    if (!confirmWrite) { setMsg('请先勾选「我已确认」再写入'); return }
    setWriting(true); setMsg('')
    try {
      const body = {
        confirm: true,
        target,
        direction: kind === 'v1' ? 'v1tov2' : 'v2tov1',
        mode,
        file: srcB64,
      }
      if (kind === 'v1' && scope) body.defaultScope = scope
      const r = await call('/convert/write', { method: 'POST', body })
      if (!r?.ok) { setMsg('写入失败：' + (r?.message || r?.reason || '未知错误')); return }
      setMsg('写好了：' + target + '。旧库已备份到 ' + (r.backup || '（备份路径未返回）') +
        '。写入 ' + (r.items || 0) + ' 条记忆。' +
        (r.versionBump && !r.versionBump.ok ? '（注意：version+1 失败，V2 进程可能用旧快照覆盖，请留意）' : ''))
      setConfirmWrite(false)
    } catch (e) {
      setMsg('写入出错：' + (e?.message || e))
    } finally {
      setWriting(false)
    }
  }

  const fmtSize = (n) => (Number(n) > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.round(Number(n) / 1024) + ' KB')

  return h('div', { style: { maxWidth: 640, fontFamily: 'inherit' } },
    h('h3', null, '记忆库版本转换'),
    h('p', { style: { fontSize: 13, opacity: .75, lineHeight: 1.6 } },
      '专门用于在 Aurabot V1 与 V2 之间转换记忆库。比较建议装了「记忆总库」的用户在切换插件版本时装上它，把旧记忆无损搬过去。把 V1 的 memory.sqlite 拖进来转成 V2 的 database.sqlite，或反过来。整库无损，按 chatId 的 QQ 号拆 scope，字段一个不丢。转换只生成新文件下载，不覆盖你拖进来的原件。'),
    h(DropBox, {
      file, onFile, accept: '.sqlite,.db',
      hint: kind ? '识别为：' + (kind === 'v1' ? 'V1 memory.sqlite' : kind === 'v2' ? 'V2 database.sqlite' : '未知格式') : '支持 memory.sqlite（V1）和 database.sqlite（V2）',
    }),
    kind === 'v1' && h('div', { style: { marginTop: 12 } },
      h('label', { style: { fontSize: 13 } }, '没写 QQ 号的记忆归到哪个 scope（留空则用默认）：'),
      h('input', {
        value: scope, onChange: (e) => setScope(e.target.value),
        placeholder: '例如 qq-10000',
        style: { marginLeft: 8, padding: '4px 8px' },
      }),
    ),
    h('div', { style: { marginTop: 12, fontSize: 13 } },
      h('label', null,
        h('input', { type: 'radio', name: 'mc-mode', checked: mode === 'merge', onChange: () => setMode('merge') }),
        ' 合并（同 id 跳过/覆盖）'),
      h('label', { style: { marginLeft: 16 } },
        h('input', { type: 'radio', name: 'mc-mode', checked: mode === 'replace', onChange: () => setMode('replace') }),
        ' 覆盖（清空目标记忆表）'),
    ),
    h('button', {
      onClick: doConvert, disabled: busy || !file,
      style: { marginTop: 16, padding: '8px 20px', cursor: busy ? 'not-allowed' : 'pointer' },
    }, busy ? '转换中…' : '一键无损转换'),
    // 「直接写入本机库」区块：转换成功后才出现
    srcB64 && targets && (() => {
      const list = kind === 'v1' ? (targets.v2 || []) : (targets.v1 || [])
      return h('div', {
        style: { marginTop: 18, padding: 14, border: '1px solid var(--ab-border, #c9d2dc)', borderRadius: 10 },
      },
        h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '直接写回本机' + (kind === 'v1' ? ' V2' : ' V1') + '库'),
        h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 10 } },
          '下面是探测到的本机库，选一个写入。点确定前不会动任何文件；写入前会先整库备份。'),
        list.length === 0
          ? h('div', { style: { fontSize: 13, opacity: .8 } }, '没探测到本机' + (kind === 'v1' ? ' V2' : ' V1') + '库，你仍可用上面的下载文件自己放。')
          : list.map((t) => h('label', {
              key: t.path,
              style: { display: 'block', fontSize: 12, marginBottom: 6, lineHeight: 1.5, cursor: 'pointer' },
            },
            h('input', {
              type: 'radio', name: 'mc-target',
              checked: target === t.path,
              onChange: () => { setTarget(t.path); setConfirmWrite(false) },
              style: { marginRight: 6 },
            }),
            t.path + ' · ' + fmtSize(t.size) + ' · ' +
              (t.records >= 0 ? t.records + ' 条记录' : '记录数未知') +
              (t.records > 0 ? '（已有数据，写入会先备份）' : '（空库）'),
          )),
        target && h('div', { style: { marginTop: 10 } },
          h('label', { style: { display: 'block', fontSize: 13, marginBottom: 8, cursor: 'pointer' } },
            h('input', {
              type: 'checkbox', checked: confirmWrite,
              onChange: (e) => setConfirmWrite(e.target.checked),
              style: { marginRight: 6 },
            }),
            '我已确认，写入前会先备份旧库，可以写'),
          h('button', {
            onClick: doWrite, disabled: writing || !confirmWrite,
            style: {
              padding: '8px 20px',
              cursor: writing || !confirmWrite ? 'not-allowed' : 'pointer',
              background: confirmWrite ? '#d93026' : undefined,
              color: confirmWrite ? '#fff' : undefined,
              border: 'none', borderRadius: 6,
            },
          }, writing ? '写入中…' : '确认写入本机库'),
        ),
      )
    })(),
    msg && h('div', {
      style: { marginTop: 12, fontSize: 13, lineHeight: 1.6, opacity: .9 },
    }, msg),
  )
}

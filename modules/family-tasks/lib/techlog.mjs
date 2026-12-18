// techlog.mjs —— 家人代办「本地技术日志」
// 在模块数据目录放一个 技术日志.md，记重复活的口径和坑：
// 干之前先过一遍、干完把新口径/坑追加进去。
// 只用 node:fs / node:path，两版插件运行环境都有。

import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync } from 'node:fs'
import { join, basename } from 'node:path'

const FILE = '技术日志.md'
const DEFAULT = `# 家人代办 · 本地技术日志

给重复性的家人代办活用的，口径和坑位记这里，下次直接过一遍，不用每次重新摸。

（本文件由 family-tasks 模块自动创建，可手动编辑；追加请用 /techlog/append 路由，会自动备份。）
`

/** 日志真实路径，固定在 dataDir 下，不接受外部传入文件名（防目录穿越） */
function logPath(dataDir) {
  return join(String(dataDir || '.'), FILE)
}

/**
 * 创建技术日志读写器。
 * @param {string} dataDir api.dataDir()
 */
export function createTechLog(dataDir) {
  const path = logPath(dataDir)

  function ensure() {
    let dir = String(dataDir || '.')
    mkdirSync(dir, { recursive: true })
    if (!existsSync(path)) writeFileSync(path, DEFAULT, 'utf8')
  }

  /** 读全文 */
  function read() {
    ensure()
    return readFileSync(path, 'utf8')
  }

  /** 追加一段；追加前先备份成 技术日志.md.bak-时间戳 */
  function append(text) {
    ensure()
    const s = String(text ?? '')
    if (!s.trim()) return { ok: false, message: '空内容，不写' }
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const bak = path + '.bak-' + stamp
    try {
      copyFileSync(path, bak)
    } catch {
      /* 备份失败不阻断写入，但尽力而为 */
    }
    const cur = readFileSync(path, 'utf8')
    const sep = cur.endsWith('\n') ? '\n' : '\n\n'
    writeFileSync(path, cur + sep + s.trimEnd() + '\n', 'utf8')
    return { ok: true, file: path, backup: bak, bytes: Buffer.byteLength(s) }
  }

  /** 状态（供 /status 展示） */
  function info() {
    ensure()
    const s = readFileSync(path, 'utf8')
    return { file: path, exists: true, bytes: Buffer.byteLength(s), name: basename(path) }
  }

  return { read, append, info, path }
}

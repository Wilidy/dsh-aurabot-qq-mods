/**
 * 记忆库版本转换 —— 面板入口
 *
 * V1 memory.sqlite ⇄ V2 database.sqlite 一键无损互转。
 * 前端拖拽文件读成 base64 传上来，后端写临时文件、调用 convert.mjs 转换，
 * 转换前自动备份源文件，返回转换后的文件 base64 让前端下载。
 * 代码里没有任何家庭真名/QQ/token。
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync, mkdtempSync, unlinkSync } from 'node:fs'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { runCompat } from './lib/compat.mjs'
import { convertV1ToV2, convertV2ToV1, probeVersion } from './lib/convert.mjs'

const DEF = {
  id: 'memory-converter',
  name: '记忆库版本转换',

  setup(api) {
    const log = api.log || { info() {}, warn() {}, debug() {}, error() {} }
    log.info?.('[记忆库版本转换] 已加载')

    // 从 body 里取 base64，写到临时文件，返回路径
    function saveBody(body, field, suffix) {
      const b64 = String(body?.[field] || '')
      if (!b64) throw new Error('缺少文件内容（' + field + '）')
      const buf = Buffer.from(b64, 'base64')
      if (!buf.length) throw new Error('文件内容为空')
      const dir = mkdtempSync(join(tmpdir(), 'mc-'))
      const file = join(dir, 'input' + suffix)
      writeFileSync(file, buf)
      return { file, dir, buf }
    }

    // 备份源文件（只在真文件存在时；上传的是临时文件，备份到模块数据目录）
    function backup(src, label) {
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const dest = api.dataDir('backups', label + '-' + stamp + '.sqlite')
        copyFileSync(src, dest)
        return dest
      } catch (e) {
        log.warn?.('[记忆库版本转换] 备份失败：' + (e && e.message))
        return ''
      }
    }

    function fileToBase64(file) {
      return Buffer.from(readFileSync(file)).toString('base64')
    }

    // V1 → V2
    api.route('/convert/v1tov2', async (req) => {
      try {
        const body = await api.core.http.body(req)
        const defaultScope = String(body?.defaultScope || '').trim()
        const mode = body?.mode === 'replace' ? 'replace' : 'merge'
        const inFile = saveBody(body, 'file', '.sqlite')
        const outFile = join(inFile.dir, 'database.sqlite')
        const backupPath = backup(inFile.file, 'v1-source')
        const r = convertV1ToV2({ v1File: inFile.file, v2File: outFile, defaultScope, mode })
        if (!r.ok) return { ok: false, message: r.reason }
        const result = {
          ok: true,
          filename: 'database.sqlite',
          base64: fileToBase64(outFile),
          scopes: r.scopes,
          items: r.items,
          v1Counts: r.v1Counts,
          backupNote: backupPath ? '源文件已备份' : '源文件备份失败（上传的文件只在临时目录）',
        }
        try { unlinkSync(inFile.file) } catch {}
        try { unlinkSync(outFile) } catch {}
        return result
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) }
      }
    }, { access: 'panel' })

    // V2 → V1
    api.route('/convert/v2tov1', async (req) => {
      try {
        const body = await api.core.http.body(req)
        const mode = body?.mode === 'merge' ? 'merge' : 'replace'
        const inFile = saveBody(body, 'file', '.sqlite')
        const outFile = join(inFile.dir, 'memory.sqlite')
        const backupPath = backup(inFile.file, 'v2-source')
        const r = convertV2ToV1({ v2File: inFile.file, v1File: outFile, mode })
        if (!r.ok) return { ok: false, message: r.reason }
        const result = {
          ok: true,
          filename: 'memory.sqlite',
          base64: fileToBase64(outFile),
          ...r,
          backupNote: backupPath ? '源文件已备份' : '源文件备份失败（上传的文件只在临时目录）',
        }
        try { unlinkSync(inFile.file) } catch {}
        try { unlinkSync(outFile) } catch {}
        return result
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) }
      }
    }, { access: 'panel' })

    // 探测一个库是什么版本（读文件名/表结构），给前端提示
    api.route('/convert/probe', async (req) => {
      try {
        const body = await api.core.http.body(req)
        const inFile = saveBody(body, 'file', '.sqlite')
        const kind = probeVersion(inFile.file)
        try { unlinkSync(inFile.file) } catch {}
        return { ok: true, kind }
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) }
      }
    }, { access: 'panel' })

    return {
      dispose() {},
    }
  },
}

export default DEF
export function apply(ctx, config) {
  return runCompat(ctx, config, DEF)
}

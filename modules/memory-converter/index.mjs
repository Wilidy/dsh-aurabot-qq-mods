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
import { findMemoryTargets, bumpBotMemoryVersion } from './lib/v2db.mjs'

const DEF = {
  id: 'memory-converter',
  name: '记忆库版本转换',
  version: '1.0.0',
  api: 1,
  panel: 'panel.js',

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

    // 探测本机 V1/V2 记忆库真实路径（逐层兜底），带大小和记录数，给「直接写入」用。
    // 只读，不写盘。前端把候选摆出来，用户确认后才走 /convert/write。
    api.route('/convert/targets', async (req) => {
      try {
        const found = findMemoryTargets(api.dataDir())
        return { ok: true, ...found }
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) }
      }
    }, { access: 'panel' })

    // 把转换结果直接写入本机目标库。必须 confirm===true 才动手。
    // 写前无条件整库备份到模块 backups 目录；失败即中止，不写目标。
    // 只写目标库对应的记忆表（convert 函数保证），不动其他表；V2 写完 version+1 防被进程缓存覆盖。
    api.route('/convert/write', async (req) => {
      let tmpSrc = ''
      try {
        const body = await api.core.http.body(req)
        if (body?.confirm !== true) return { ok: false, message: '没有确认，未写入任何文件' }
        const target = String(body?.target || '').trim()
        const direction = String(body?.direction || '')
        const mode = String(body?.mode || 'merge')
        const b64 = String(body?.file || '')
        const defaultScope = String(body?.defaultScope || '').trim()
        if (!target || !b64) return { ok: false, message: '缺少目标路径或源库内容' }
        if (direction !== 'v1tov2' && direction !== 'v2tov1') {
          return { ok: false, message: '方向不对' }
        }
        // 安全：目标必须在探测白名单里，防止被诱导写到任意路径
        const found = findMemoryTargets(api.dataDir())
        const allowed = [...found.v1, ...found.v2].map((x) => x.path)
        if (!allowed.includes(target)) {
          return { ok: false, message: '目标路径不在本机记忆库候选里，拒绝写入：' + target }
        }
        // 源库落到临时文件
        const dir = mkdtempSync(join(tmpdir(), 'mc-write-'))
        tmpSrc = join(dir, 'input.sqlite')
        writeFileSync(tmpSrc, Buffer.from(b64, 'base64'))
        // 写前整库备份（无条件）
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const backupFile = api.dataDir('backups', 'target-before-write-' + stamp + '.sqlite')
        copyFileSync(target, backupFile)
        // 直接写目标库的记忆表
        let r
        if (direction === 'v1tov2') {
          r = convertV1ToV2({ v1File: tmpSrc, v2File: target, defaultScope, mode: mode === 'replace' ? 'replace' : 'merge' })
          if (r.ok) {
            const bump = bumpBotMemoryVersion(target)
            r.versionBump = bump
          }
        } else {
          r = convertV2ToV1({ v2File: tmpSrc, v1File: target, mode: mode === 'merge' ? 'merge' : 'replace' })
        }
        return { ...r, ok: Boolean(r?.ok), target, backup: backupFile }
      } catch (e) {
        return { ok: false, message: String((e && e.message) || e) }
      } finally {
        if (tmpSrc) { try { unlinkSync(tmpSrc) } catch {} }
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

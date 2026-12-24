// 一键配图：两种模式
// aurabot —— 走插件自己的 imageGen 设置（api.use('imagegen').generate(prompt) → Buffer）
// own     —— 用户自带 key，OpenAI 兼容 POST /images/generations，Authorization: Bearer <key>
// 结果落盘到本地文件，返回 { ok, file }

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function chooseExt(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return '.png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg'
  if (buf[0] === 0x47 && buf[1] === 0x49) return '.gif'
  return '.png'
}

export async function generateImage({ prompt, mode = 'aurabot', ownImageUrl, ownImageKey, ownImageModel, outDir, baseName, fetchImpl, aurabotGenerate }) {
  const fetcher = fetchImpl || globalThis.fetch
  let buf
  if (mode === 'aurabot') {
    if (typeof aurabotGenerate !== 'function') throw new Error('Aurabot 默认生图不可用（插件 imagegen 没启用）')
    const out = await aurabotGenerate(prompt)
    buf = Buffer.isBuffer(out) ? out : (out && out.data ? Buffer.from(out.data) : null)
    if (!buf || !buf.length) throw new Error('Aurabot 默认生图没返回图片')
  } else if (mode === 'own') {
    if (!ownImageUrl || !ownImageKey) throw new Error('自带 key 模式要先填接口地址和 key')
    const url = ownImageUrl.includes('/images/generations') ? ownImageUrl : ownImageUrl.replace(/\/$/, '') + '/images/generations'
    const resp = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ownImageKey },
      body: JSON.stringify({ model: ownImageModel || 'gpt-image-1', prompt, size: '1024x1024', n: 1, response_format: 'b64_json' }),
    })
    if (!resp.ok) throw new Error(`生图接口 ${resp.status}: ${(await resp.text()).slice(0, 200)}`)
    const j = await resp.json()
    const item = j.data?.[0] || {}
    if (item.b64_json) buf = Buffer.from(item.b64_json, 'base64')
    else if (item.url) {
      const r2 = await fetcher(item.url)
      if (!r2.ok) throw new Error('取图失败 ' + r2.status)
      buf = Buffer.from(await r2.arrayBuffer())
    }
    if (!buf || !buf.length) throw new Error('接口没返回图片')
  } else {
    throw new Error('未知生图模式：' + mode)
  }
  mkdirSync(outDir, { recursive: true })
  const file = join(outDir, baseName + chooseExt(buf))
  writeFileSync(file, buf)
  return { ok: true, file, bytes: buf.length }
}

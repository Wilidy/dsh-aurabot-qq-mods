// 本地技术日志单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTechLog } from '../lib/techlog.mjs'

function tmp() { return mkdtempSync(join(tmpdir(), 'ft-techlog-')) }

test('首次读会自动创建带说明的文件', () => {
  const dir = tmp()
  const tl = createTechLog(dir)
  const text = tl.read()
  assert.match(text, /家人代办/)
  assert.ok(existsSync(join(dir, '技术日志.md')))
})

test('append 追加内容并生成备份，正文不丢', () => {
  const dir = tmp()
  const tl = createTechLog(dir)
  tl.append('## 测试口径\n- 计费重取大的\n- 1吨7折')
  const text = tl.read()
  assert.match(text, /测试口径/)
  assert.match(text, /1吨7折/)
  const baks = readdirSync(dir).filter((f) => f.startsWith('技术日志.md.bak-'))
  assert.ok(baks.length >= 1, '应有备份文件')
})

test('中文不乱码', () => {
  const dir = tmp()
  const tl = createTechLog(dir)
  tl.append('韵达运费：泡货按方数，小票加收10元')
  const text = tl.read()
  assert.ok(text.includes('韵达运费：泡货按方数，小票加收10元'))
  assert.ok(!/[\uFFFD]/.test(text), '不能有替换字符')
})

test('空内容不写', () => {
  const dir = tmp()
  const tl = createTechLog(dir)
  const before = tl.read()
  const r = tl.append('   ')
  assert.equal(r.ok, false)
  assert.equal(tl.read(), before)
})

test('info 返回路径和字节数', () => {
  const dir = tmp()
  const tl = createTechLog(dir)
  const info = tl.info()
  assert.equal(info.name, '技术日志.md')
  assert.ok(info.bytes > 0)
  assert.ok(info.exists)
})

test('路径固定在 dataDir，不随传入文件名变化（防穿越）', () => {
  const dir = tmp()
  const tl = createTechLog(dir)
  assert.equal(tl.path, join(dir, '技术日志.md'))
})

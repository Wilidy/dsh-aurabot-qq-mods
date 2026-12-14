// 回归：顶层 readPluginMemories 不能摸 setup 的局部变量（dataDir / api）
// 3.0 bug：readPluginMemories 定义在模块顶层，却用了 setup() 里的 dataDir，
// 导致置顶注入 / 密级自检 / 召回闭口标记全报 "dataDir is not defined" 160+ 次。
// 修法：setup 把 dataDir / log 注入到模块级 _pluginDbDir / _pluginLog，
// 顶层函数改用这两个。本测试锁住这个约束，防止以后改回去。
import { test } from 'node:test'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'index.mjs'), 'utf8')

function bodyOf(signature) {
  const start = src.indexOf(signature)
  assert.ok(start >= 0, '找不到函数：' + signature)
  // 跳过参数列表（含解构 { ... } = {}），找参数闭合后的函数体 '{'
  const openParen = src.indexOf('(', start)
  let p = 0
  let i = openParen
  for (; i < src.length; i++) {
    if (src[i] === '(') p++
    else if (src[i] === ')') {
      p--
      if (p === 0) { i++; break }
    }
  }
  // i 现在在 ')' 之后，找函数体的 '{'
  while (src[i] !== '{' && i < src.length) i++
  const bodyStart = i
  let depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(bodyStart, i + 1)
    }
  }
  assert.fail('函数没闭合：' + signature)
}

test('readPluginMemories 顶层函数体内没有裸 dataDir / api', () => {
  const body = bodyOf('function readPluginMemories(')
  assert.ok(body.includes('_pluginDbDir'), '应改用注入的 _pluginDbDir')
  assert.doesNotMatch(body, /\bfindPluginDb\(dataDir\)/, '不能再摸 setup 的 dataDir')
  assert.doesNotMatch(body, /\bapi\.log\b/, '不能再摸 setup 的 api.log')
  assert.ok(body.includes('_pluginLog?.'), '日志应走注入的 _pluginLog')
})

test('setup 里把 dataDir / log 注入给顶层函数', () => {
  assert.match(src, /_pluginDbDir\s*=\s*dataDir/, 'setup 要给 _pluginDbDir 赋值')
  assert.match(src, /_pluginLog\s*=\s*api\.log/, 'setup 要给 _pluginLog 赋值')
})

test('模块仍能被 ESM 顶层加载（不因注入改动破坏语法/import）', async () => {
  const mod = await import('../index.mjs')
  assert.equal(mod.default?.id, 'memory-grade')
  assert.equal(typeof mod.default?.setup, 'function')
})

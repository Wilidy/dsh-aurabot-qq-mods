import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compat } from '../lib/compat.mjs'

test('v2: api.before 透传 ctx.before，返回取消函数', () => {
  let registered = null
  const ctx = {
    harness: {}, instanceId: 'x', apiVersion: 2,
    config: {}, logger: { info() {}, warn() {}, debug() {}, error() {} },
    get() { return undefined }, has() { return false },
    on() { return () => {} },
    before(event, handler) { registered = { event, handler }; return () => {} },
    server: { get() {}, post() {} },
  }
  const api = compat(ctx, { id: 'memory-grade', defaults: {} })
  assert.equal(typeof api.before, 'function')
  const h = () => false
  api.before('send', h)
  assert.ok(registered, 'ctx.before 应被调用')
  assert.equal(registered.event, 'send')
  assert.equal(registered.handler, h)
})

test('v1: 没有 before，模块用 api.before?.() 可选链安全跳过', () => {
  const v1ctx = { settings() {}, dataDir() {}, lazy() {}, on() {} }
  const api = compat(v1ctx, { id: 'memory-grade', defaults: {} })
  // v1 原样返回，没有 before —— 模块里的 api.before?.(...) 会跳过
  assert.equal(api.before, undefined)
  assert.doesNotThrow(() => api.before?.('send', () => false))
})

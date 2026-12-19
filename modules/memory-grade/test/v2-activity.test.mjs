import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compat } from '../lib/compat.mjs'

function makeV2Ctx(handlers) {
  return {
    harness: {}, instanceId: 'x', apiVersion: 2,
    config: {}, logger: { info() {}, warn() {}, debug() {}, error() {} },
    get() { return undefined }, has() { return false },
    on(event, fn) { (handlers[event] ||= []).push(fn); return () => {} },
    before() { return () => {} },
    server: { get() {}, post() {} },
  }
}

test('v2: activity 桥接到 message-created，翻译成 v1 形态', () => {
  const handlers = {}
  const api = compat(makeV2Ctx(handlers), { id: 'memory-grade', defaults: {} })
  let got = null
  api.on('activity', (ev) => { got = ev })
  assert.ok(handlers['message-created']?.length, '应订阅 message-created')

  // 私聊消息
  handlers['message-created'][0]({
    type: 'message-created',
    timestamp: 12345,
    user: { id: '888', name: '某人' },
    channel: { id: '888', type: 0 },
    message: { content: '你好呀', elements: [] },
  })
  assert.ok(got)
  assert.equal(got.chatId, 'private:888')
  assert.equal(got.text, '你好呀')
  assert.equal(got.kind, 'in')
  assert.equal(got.userId, '888')
  assert.equal(got.at, 12345)

  // 群消息
  handlers['message-created'][0]({
    type: 'message-created', timestamp: 999,
    user: { id: '777', name: '群友' },
    channel: { id: 'grp1', type: 1 },
    guild: { id: 'grp1', name: '某群' },
    message: { content: '群里说话', elements: [] },
  })
  assert.equal(got.chatId, 'group:grp1')
  assert.equal(got.text, '群里说话')
})

test('v2: 非 message-created 事件被忽略', () => {
  const handlers = {}
  const api = compat(makeV2Ctx(handlers), { id: 'memory-grade', defaults: {} })
  let called = false
  api.on('activity', () => { called = true })
  handlers['message-created'][0]({ type: 'other' })
  assert.equal(called, false)
})

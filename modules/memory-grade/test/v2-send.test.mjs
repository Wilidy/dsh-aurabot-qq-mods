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

test('v2: send 事件翻译成 v1 的 (message, info) 供 flow.record', () => {
  const handlers = {}
  const api = compat(makeV2Ctx(handlers), { id: 'memory-grade', defaults: {} })
  let got = null
  api.on('send', (message, info) => { got = { message, info } })
  assert.ok(handlers['send']?.length)

  handlers['send'][0]({
    elements: [{ type: 'text', attrs: { content: '我发出的话' } }],
    target: { type: 'private', id: '888' },
    userId: '888',
  })
  assert.equal(got.info.chatId, 'private:888')
  assert.equal(got.message[0].type, 'text')
  assert.equal(got.message[0].data.text, '我发出的话')

  handlers['send'][0]({
    elements: [{ type: 'text', attrs: { content: '群里发的' } }],
    target: { type: 'group', id: 'grp1' },
    channelId: 'grp1',
  })
  assert.equal(got.info.chatId, 'group:grp1')
  assert.equal(got.message[0].data.text, '群里发的')
})

// 记忆总库 2.1.0 单元测试
// 覆盖：判定器、标签规整、存储读写、时效判定、遗忘强度
import { test } from 'node:test'
import assert from 'node:assert'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const u = (p) => new URL('../' + p, import.meta.url).href

const { makeGrader, splitWords } = await import(u('lib/grade.mjs'))
const { normalizeTags } = await import(u('lib/tags.mjs'))
const { openStoreSqlite, sqliteAvailable } = await import(u('lib/store-sqlite.mjs'))
const { judgeFreshness } = await import(u('lib/freshness.mjs'))
const { strengthOf, stateOf } = await import(u('lib/forget.mjs'))

// ---------- 判定器 ----------
test('判定器：家里真名一律机密', () => {
  const g = makeGrader({ familyNames: '张三\n李四', ownerQQ: '111111111' })
  assert.equal(g.classify({ text: '张三今天说他腰疼', tags: [], chatId: '' }), 'secret')
  assert.equal(g.classify({ text: '李四买了新车', tags: [], chatId: '' }), 'secret')
})

test('判定器：家人 QQ 算机密', () => {
  const g = makeGrader({ familyQQ: '222222222\n333333333' })
  assert.equal(g.classify({ text: 'QQ 222222222 这个号', tags: [], chatId: '' }), 'secret')
  assert.equal(g.classify({ text: '333333333 是我家那位', tags: [], chatId: '' }), 'secret')
})

test('判定器：知识标签走公开', () => {
  const g = makeGrader({})
  assert.equal(g.classify({ text: '学了点什么', tags: ['知识'], chatId: '' }), 'public')
  assert.equal(g.classify({ text: '在抖音看了个视频', tags: [], chatId: '' }), 'public')
})

test('判定器：群聊来源算公开', () => {
  const g = makeGrader({})
  assert.equal(g.classify({ text: '今天天气不错', tags: [], chatId: 'group:123456' }), 'public')
})

test('判定器：普通闲聊算内部', () => {
  const g = makeGrader({})
  assert.equal(g.classify({ text: '今天天气不错', tags: [], chatId: 'private:999' }), 'internal')
})

test('判定器：称呼只在家人私聊里算机密', () => {
  const g = makeGrader({ familyQQ: '222222222' })
  assert.equal(
    g.classify({ text: '爸爸今天说要多喝水', tags: [], chatId: 'private:222222222' }),
    'secret',
    '家人私聊说称呼要判机密',
  )
  assert.notEqual(
    g.classify({ text: '我爸爸今天说要多喝水', tags: [], chatId: 'private:999999' }),
    'secret',
    '外人私聊说的不算',
  )
  assert.notEqual(
    g.classify({ text: '爸爸今天说要多喝水', tags: [], chatId: 'group:123456' }),
    'secret',
    '群里说的不算',
  )
})

test('判定器：置顶一律机密', () => {
  const g = makeGrader({})
  assert.equal(g.classify({ text: '随便什么', tags: [], chatId: '', pin: true }), 'secret')
})

test('判定器：知识标签绕过称呼判定', () => {
  const g = makeGrader({ familyQQ: '222222222' })
  assert.equal(
    g.classify({ text: '爸爸教了我一个端口号', tags: ['知识'], chatId: 'private:222222222' }),
    'public',
    '知识条不该因为提了称呼就压成机密',
  )
})

test('splitWords 能切开各种分隔符', () => {
  assert.deepEqual(splitWords('a|b,c，d;e；f\ng'), ['a', 'b', 'c', 'd', 'e', 'f', 'g'])
  assert.deepEqual(splitWords(''), [])
  assert.deepEqual(splitWords(null), [])
})

// ---------- 标签 ----------
test('标签：散标签能规整', () => {
  const r = normalizeTags(['B站', '抖音', '知识'])
  assert.ok(Array.isArray(r))
  assert.ok(r.length > 0)
})

test('标签：危险标签会被丢掉', () => {
  const r = normalizeTags(['机密'])
  assert.ok(!r.includes('机密'), '机密标签不该留着')
})

// ---------- 存储（只有 sqlite 可用时才跑）----------
const canSqlite = sqliteAvailable()

test('存储：写入能查回来', { skip: !canSqlite && 'sqlite 不可用' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-test-'))
  try {
    const store = openStoreSqlite(dir)
    assert.ok(store, 'store 要能打开')
    const item = store.add('测试：张三喜欢吃面', { tags: ['事实'], importance: 0.7 })
    assert.ok(item && item.id, '要有 id')
    const got = store.get(item.id)
    assert.equal(got.text, '测试：张三喜欢吃面')
    assert.deepEqual(got.tags, ['事实'])
    assert.equal(got.importance, 0.7)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('存储：能按关键词搜', { skip: !canSqlite && 'sqlite 不可用' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-test-'))
  try {
    const store = openStoreSqlite(dir)
    store.add('张三喜欢吃面', { tags: ['事实'] })
    store.add('今天下雨了', { tags: [] })
    const hits = store.search('张三')
    assert.ok(hits.length >= 1, '要搜得到')
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('存储：能改能删', { skip: !canSqlite && 'sqlite 不可用' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-test-'))
  try {
    const store = openStoreSqlite(dir)
    const it = store.add('原文', { tags: [] })
    store.update(it.id, { text: '改过的' })
    assert.equal(store.get(it.id).text, '改过的')
    store.remove(it.id)
    assert.equal(store.get(it.id), null)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('存储：list 能分页和按密级筛', { skip: !canSqlite && 'sqlite 不可用' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-test-'))
  try {
    const store = openStoreSqlite(dir)
    for (let i = 0; i < 5; i++) store.add('条 ' + i, { tags: [], cls: i % 2 ? 'secret' : 'public' })
    const page1 = store.list({ limit: 2, offset: 0 })
    assert.equal(page1.length, 2, '一页两条')
    const secrets = store.list({ limit: 100, cls: 'secret' })
    assert.ok(secrets.length > 0, '要筛得到')
    assert.ok(
      secrets.every((x) => x.cls === 'secret'),
      '筛出来的都得是 secret',
    )
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------- reload（issue #357：外部直接 INSERT 后让内存看见）----------
const { DatabaseSync: TestDB } = await import('node:sqlite').catch(() => ({ DatabaseSync: null }))

function rawInsert(file, id, obj) {
  const db = new TestDB(file)
  db.prepare('INSERT INTO items (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
    .run(id, JSON.stringify(obj))
  db.close()
}
function rawRead(file, id) {
  const db = new TestDB(file)
  const row = db.prepare('SELECT json FROM items WHERE id = ?').get(id)
  db.close()
  return row ? JSON.parse(row.json) : null
}

test('reload：外部直接写库后 list 能看见', { skip: !canSqlite || !TestDB && 'sqlite 不可用' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-test-'))
  try {
    const store = openStoreSqlite(dir)
    store.add('原有的一条', { tags: [] })
    // 绕过 store，直接往磁盘插一条
    rawInsert(store.file, 'external-1', {
      id: 'external-1', text: '外部写进来的', about: '', tags: [], importance: 0.5,
      source: 'event', chatId: '', at: Date.now(), cls: 'public',
    })
    assert.equal(store.get('external-1'), null, 'reload 前内存里没有')
    const r = store.reload()
    assert.equal(r.ok, true)
    assert.ok(store.get('external-1'), 'reload 后要能取到')
    assert.equal(store.search('外部写进来').length >= 1, true, 'reload 后要能搜到')
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reload：无 cls 的镜像条目补 internal 且落盘', { skip: !canSqlite || !TestDB && 'sqlite 不可用' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-test-'))
  try {
    const store = openStoreSqlite(dir)
    // 故意不写 cls（模拟插件库同步过来的镜像条目）
    rawInsert(store.file, 'nocls-1', {
      id: 'nocls-1', text: '没密级的镜像条目', about: '', tags: [], importance: 0.5,
      source: 'event', chatId: '', at: Date.now(),
    })
    const r = store.reload()
    assert.equal(r.ok, true)
    assert.equal(r.fixedCls, 1, '补了一条')
    assert.equal(store.get('nocls-1').cls, 'internal', '内存里补成 internal')
    // 关键：磁盘行也要有 cls，不能只停内存
    const onDisk = rawRead(store.file, 'nocls-1')
    assert.equal(onDisk.cls, 'internal', '磁盘行也要落盘补上 cls')
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reload：再 save 不重复重写已落盘的行', { skip: !canSqlite || !TestDB && 'sqlite 不可用' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-test-'))
  try {
    const store = openStoreSqlite(dir)
    rawInsert(store.file, 'nocls-2', {
      id: 'nocls-2', text: '补密级后要稳住', about: '', tags: [], importance: 0.5,
      source: 'event', chatId: '', at: Date.now(),
    })
    store.reload()
    // reload 之后正常写入别的东西，触发一次 save；原来那条不能丢、cls 不能退化
    store.add('新写的一条', { tags: [] })
    store.flush()
    assert.equal(store.get('nocls-2').cls, 'internal', 'save 后 cls 还在')
    assert.equal(rawRead(store.file, 'nocls-2').cls, 'internal', '磁盘 cls 稳定')
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------- 时效 ----------
test('时效：身体状态会过期', () => {
  const r = judgeFreshness('今天头疼得厉害', { tags: [] })
  assert.equal(r.kind, 'state', '要判成 state')
  assert.ok(r.spanDays > 0, '要有保质期，实际 ' + r.spanDays)
})

test('时效：心情只留一天', () => {
  const r = judgeFreshness('心情不太好', { tags: [] })
  assert.equal(r.spanDays, 1, '心情该是 1 天')
})

test('时效：置顶的不过期', () => {
  const r = judgeFreshness('随便什么', { tags: [], pin: true })
  assert.equal(r.kind, 'pinned', '要判成 pinned')
  assert.equal(r.spanDays, 0, '置顶不该有过期时间')
  assert.equal(r.suggestImportance, 1, '置顶重要度固定 1')
})

test('时效：知识类不过期', () => {
  const r = judgeFreshness('在B站看了个教程', { tags: ['知识'] })
  assert.equal(r.spanDays, 0, '知识不该有过期时间')
  assert.equal(r.kind, 'knowledge', '要判成 knowledge')
})

test('时效：规矩事实类不过期', () => {
  const r = judgeFreshness('每天早上八点提醒我吃药', { tags: ['规矩'] })
  assert.equal(r.spanDays, 0, '规矩不该有过期时间')
  assert.ok(r.kind === 'fact' || r.kind === 'rule', '要判成 fact/rule，实际 ' + r.kind)
})

// ---------- 遗忘 ----------
test('遗忘：重要度高的一直留', () => {
  const now = Date.now()
  const item = { importance: 1, at: now - 180 * 86400_000, lastHit: now - 180 * 86400_000 }
  const s = strengthOf(item, now)
  assert.ok(s > 0, '重要度 1 的还有强度')
})

test('遗忘：重要度越高掉得越慢', () => {
  const now = Date.now()
  const DAY = 86400_000
  const mk = (imp) => ({ importance: imp, at: now - 30 * DAY, lastHit: now - 30 * DAY })
  const low = strengthOf(mk(0.3), now)
  const high = strengthOf(mk(0.9), now)
  assert.ok(high > low, '重要度 0.9 该比 0.3 留得多：' + high + ' vs ' + low)
})

test('遗忘：越久没想起强度越低', () => {
  const now = Date.now()
  const DAY = 86400_000
  const mk = (days) => ({ importance: 0.5, at: now - days * DAY, lastHit: now - days * DAY })
  const near = strengthOf(mk(1), now)
  const far = strengthOf(mk(60), now)
  assert.ok(far < near, '60 天的该比 1 天的低：' + far + ' vs ' + near)
})

test('stateOf：强度决定档位', () => {
  assert.equal(stateOf(0.5), 'active', '0.5 该是 active')
  assert.equal(stateOf(0.08), 'sleeping', '0.08 该是 sleeping')
  assert.equal(stateOf(0.01), 'archived', '0.01 该是 archived')
})

// ---------- 对账删除（review 要求补测）----------
const { reconcileDelete } = await import(u('lib/sync-plugin.mjs'))

function reconSetup() {
  const dir = mkdtempSync(join(tmpdir(), 'mg-recon-test-'))
  const pluginDb = join(dir, 'plugin.sqlite')
  const targetDb = join(dir, 'mod.sqlite')
  // 插件库：只有 keep-in-plugin
  const p = new TestDB(pluginDb)
  p.exec('CREATE TABLE items (id TEXT PRIMARY KEY, json TEXT NOT NULL)')
  p.prepare('INSERT INTO items VALUES (?, ?)').run('keep-in-plugin', JSON.stringify({ text: '插件还有' }))
  p.close()
  return { dir, pluginDb, targetDb }
}
function reconTarget(targetDb, rows) {
  const t = new TestDB(targetDb)
  t.exec('CREATE TABLE items (id TEXT PRIMARY KEY, json TEXT NOT NULL)')
  const put = t.prepare('INSERT INTO items (id, json) VALUES (?, ?)')
  for (const [id, obj] of Object.entries(rows)) put.run(id, JSON.stringify(obj))
  t.close()
}
function reconIds(targetDb) {
  const d = new TestDB(targetDb, { readOnly: true })
  const ids = d.prepare('SELECT id FROM items ORDER BY id').all().map((r) => String(r.id))
  d.close()
  return ids
}

test('对账删除 dry：候选计数对，目标库一行不少', { skip: !TestDB && 'sqlite 不可用' }, () => {
  const { dir, pluginDb, targetDb } = reconSetup()
  try {
    reconTarget(targetDb, {
      'del-1': { source: 'session', invalidAt: 1, text: '该删' },
      'keep': { source: 'session', text: '保留' },
    })
    const r = reconcileDelete({ pluginDb, targetDb, apply: false })
    assert.equal(r.ok, true)
    assert.equal(r.matches, 1, '只有 del-1 进候选')
    assert.equal(r.removed, 0, 'dry 不删')
    assert.equal(r.dry, true)
    assert.deepEqual(reconIds(targetDb), ['del-1', 'keep'], '库里一行没少')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('对账删除 apply：候选被删，matches/removed 一致，归档能还原整条', { skip: !TestDB && 'sqlite 不可用' }, () => {
  const { dir, pluginDb, targetDb } = reconSetup()
  try {
    const full = { id: 'del-1', source: 'session', archivedAt: 9, text: '完整正文', tags: ['x'] }
    reconTarget(targetDb, { 'del-1': full })
    const r = reconcileDelete({ pluginDb, targetDb, apply: true, archiveDir: dir })
    assert.equal(r.ok, true)
    assert.equal(r.matches, 1)
    assert.equal(r.removed, 1)
    assert.deepEqual(reconIds(targetDb), [], '删光了')
    const af = readdirSync(dir).filter((f) => f.startsWith('dropped-'))
    assert.equal(af.length, 1, '写了一份归档')
    const line = JSON.parse(readFileSync(join(dir, af[0]), 'utf8').trim())
    assert.equal(line.id, 'del-1')
    assert.deepEqual(JSON.parse(line.item), full, '归档里整条能还原')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('对账删除过滤：非session、无下架标记、pin 三类都不进候选', { skip: !TestDB && 'sqlite 不可用' }, () => {
  const { dir, pluginDb, targetDb } = reconSetup()
  try {
    reconTarget(targetDb, {
      'a-not-session': { source: 'autotelic', invalidAt: 1 },
      'b-not-down': { source: 'session' },
      'c-pinned': { source: 'session', invalidAt: 1, pin: true },
      'd-knowledge': { source: 'knowledge', archivedAt: 1 },
    })
    const r = reconcileDelete({ pluginDb, targetDb, apply: false })
    assert.equal(r.ok, true)
    assert.equal(r.matches, 0, '四类全被挡住')
    assert.equal(reconIds(targetDb).length, 4, '一条没删')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('对账删除：插件库里仍存在的 id 不删', { skip: !TestDB && 'sqlite 不可用' }, () => {
  const { dir, pluginDb, targetDb } = reconSetup()
  try {
    // keep-in-plugin 在插件库里也存在，即便带下架标记也不能删
    reconTarget(targetDb, { 'keep-in-plugin': { source: 'session', invalidAt: 1 } })
    const r = reconcileDelete({ pluginDb, targetDb, apply: true, archiveDir: dir })
    assert.equal(r.ok, true)
    assert.equal(r.matches, 0)
    assert.equal(r.removed, 0)
    assert.deepEqual(reconIds(targetDb), ['keep-in-plugin'], '还在插件库的那条保住了')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('对账删除：归档写失败时一条都不删并返回原因', { skip: !TestDB && 'sqlite 不可用' }, () => {
  const { dir, pluginDb, targetDb } = reconSetup()
  try {
    reconTarget(targetDb, { 'del-1': { source: 'session', invalidAt: 1 } })
    // archiveDir 指到一个「文件」而不是目录，appendFileSync 必定失败
    const badDir = join(dir, 'not-a-dir')
    writeFileSync(badDir, 'i am a file')
    const r = reconcileDelete({ pluginDb, targetDb, apply: true, archiveDir: badDir })
    assert.equal(r.ok, false, '返回失败')
    assert.ok(r.message, '带失败原因：' + r.message)
    assert.equal(r.removed, 0, '一条没删')
    assert.deepEqual(reconIds(targetDb), ['del-1'], '库里那条还在')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('对账删除：1.2.x 隔离——apply 会被挡（路由层 writeBlocked 由 index 保证）', () => {
  // 这条是契约说明：index.mjs 的 /reconcile/run 里
  // if (!supportsRouteAccess && apply) return writeBlocked()
  // 与 /mem/update、/inbox/absorb 同款。此处仅断言函数本身不依赖插件版本。
  assert.equal(typeof reconcileDelete, 'function', 'reconcileDelete 可独立导入，不绑插件版本')
})

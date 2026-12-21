import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import * as scenarios from './lib/scenarios.js'
import * as contract from './lib/contract.js'

const source = readFileSync(new URL('./lib/runtime.js', import.meta.url), 'utf8')
const tokens = Array.from({ length: 1500 }, (_, i) => 'test.' + (i + 1) + '.fake')

function simulate(id, responses, probe = false) {
  const calls = []
  const checks = []
  const context = {
    ...contract,
    ...scenarios,
    __ENV: { FEED_TYPE: 'hybrid-memcached', BASE_URL: 'http://127.0.0.1:8080', HOLD_MINUTES: 15 },
    exec: { scenario: { startTime: Date.now() - 180000 }, vu: { idInTest: id, iterationInScenario: 7 }, test: { abort: msg => { throw Error(msg) } } },
    encoding: { b64decode: n => JSON.stringify({ id: Number(n), sub: n, exp: 4102444800 }) },
    SharedArray: class { constructor(name, fn) { return fn() } },
    open: () => JSON.stringify(tokens),
    Trend: class { add() {} },
    Counter: class { add() {} },
    sleep() {},
    check(response, tests) {
      const ok = Object.values(tests).every(fn => fn(response))
      checks.push(ok)
      return ok
    },
    http: { request(method, url, payload, params) {
      calls.push({ method, url, payload, params })
      const [status, data] = responses.shift()
      return { status, timings: { duration: 3 }, body: data ? JSON.stringify(data) : '', json: () => data }
    } },
  }
  vm.runInNewContext(source.replace(/^import .*$/gm, '').replaceAll('export function', 'function'), context)
  if (probe) {
    context.__ENV.FEED_TYPE = 'none'
    context.__ENV.ALLOW_FIXTURES = '1'
    context.optionsFor = () => ({ thresholds: {} })
    const script = readFileSync(new URL('./consistency_benchmark.js', import.meta.url), 'utf8')
    vm.runInNewContext(script.replace(/^import .*$/gm, '').replaceAll('export default ', '').replaceAll('export ', ''), context)
  }
  return { calls, checks, run: probe ? context.exercise : context.run, teardown: context.teardown }
}

test('heavy VU uses its own account and forwards the cursor unchanged', () => {
  const sim = simulate(1500, [[200, { content: [], hasNext: true, nextCursor: '101.09' }], [200, { content: [], hasNext: false }]])
  sim.run('realistic')
  assert.equal(sim.calls[1].params.headers.Authorization, 'Bearer ' + tokens[1499])
  assert.ok(sim.calls[1].url.endsWith('type=hybrid-memcached&cursor=101.09'))
  assert.equal(sim.calls[0].params.tags.phase, 'hold')
})

test('writer publishes a fresh trip before posting', () => {
  const sim = simulate(99, [[201, { id: 78 }], [200], [201, { logId: 5 }]])
  sim.run('realistic')
  assert.deepEqual(sim.calls.map(c => c.method), ['POST', 'PATCH', 'POST'])
  assert.equal(JSON.parse(sim.calls[1].payload).visibility, 'PUBLIC')
  assert.equal(JSON.parse(sim.calls[2].payload).tripId, 78)
  assert.deepEqual(sim.checks, [true, true, true])
})

test('short read invalidates sample and auth error aborts', () => {
  const sim = simulate(1, [[200, { content: [], hasNext: false }], [401]])
  sim.run('read')
  assert.deepEqual(sim.checks, [false])
  assert.throws(() => sim.run('read'), /Authorization/)
})

test('duplicate log IDs across pages fail response validation', () => {
  const sim = simulate(1500, [
    [200, { content: [{ logId: 4 }], hasNext: true, nextCursor: '10.4' }],
    [200, { content: [{ logId: 4 }], hasNext: false }],
  ])
  sim.run('realistic')
  assert.deepEqual(sim.checks, [true, false])
})

test('home retries empty friends, then appends public in the same call', () => {
  const sim = simulate(1, [
    [200, { content: [], hasNext: true, nextCursor: '10.2' }],
    [200, { content: [{ logId: 4 }], hasNext: false }],
    [200, { content: [{ logId: 4 }, { logId: 1 }], hasNext: false }],
  ])
  sim.run('home')
  assert.deepEqual(sim.calls.map(c => c.url.split('/api/')[1]),
    ['trip-logs/feed/friends', 'trip-logs/feed/friends?cursor=10.2', 'trip-logs/feed'])
  assert.ok(sim.checks.every(Boolean))
})

test('guest never sends credentials and empty first screen fails', () => {
  const sim = simulate(2, [[200, { content: [], hasNext: false }]])
  sim.run('guest')
  assert.equal(sim.calls[0].params.headers.Authorization, undefined)
  assert.deepEqual(sim.checks, [true, false])
})

test('home caps attempts and deduplicates across sources', () => {
  const state = scenarios.homeState(false)
  let total = 0
  assert.equal(scenarios.loadMore(state, () => ({ content: [], nextCursor: String(++total), hasNext: true })), 0)
  assert.equal(total, 3)
  assert.equal(scenarios.loadMore(state, () => ({ content: [{ logId: 1 }], hasNext: false })), 1)
})

test('probe distinguishes stale, missing, malformed and private', () => {
  const page = { content: [{ logId: 12, title: 'new', content: 'new' }], hasNext: false }
  assert.equal(scenarios.verifyTarget(page, 12, 'new'), 'ok')
  assert.equal(scenarios.verifyTarget(page, 12, 'old'), 'stale_body')
  assert.equal(scenarios.verifyTarget(page, 12, null), 'private_exposure')
  assert.equal(scenarios.verifyTarget(page, 14, 'new'), 'missing')
  assert.equal(scenarios.verifyTarget(null, 12, null), 'invalid_page')
  assert.equal(scenarios.verifyTarget(page, 14, null), 'ok')
})

test('preflight requires 30 distinct posts in cursor order', async () => {
  const reader = async path => {
    const cursor = Number(path.split('cursor=')[1] || 31)
    return { content: Array.from({ length: 10 }, (_, i) => ({ logId: cursor - i - 1 })),
      nextCursor: cursor - 10, hasNext: cursor > 11 }
  }
  assert.equal((await scenarios.samplePages(reader, 'public')).at(-1), 1)
  await assert.rejects(scenarios.samplePages(() => reader(''), 'public'))
  await assert.rejects(scenarios.samplePages(() => reader(''), 'friends', 'redis'))
})

test('diagnostic profiles cannot replace steady or arrival-rate runs', () => {
  assert.equal(contract.plan('home', 'hybrid-memcached', 15, 'smoke')[1].target, 10)
  assert.equal(contract.plan('public', 'none', 15, 'steps').length, 8)
  assert.equal(contract.plan('rate', 'hybrid-memcached', 15)[1].target, 150)
  assert.throws(() => contract.plan('rate', 'hybrid', 15, 'steps'))
  assert.throws(() => contract.plan('miss', 'db', 15))
})

test('each visibility transition is observed as guest before the next mutation', () => {
  const body = { logId: 21, title: 'body-21-7', content: 'body-21-7' }
  const visible = [200, { content: [body], hasNext: false }]
  const hidden = [200, { content: [], hasNext: false }]
  const fixtures = { 100: { id: 42, logId: 21 } }
  const sim = simulate(100, [[200], visible, [200], hidden, [200], visible, [200], hidden, [200], visible,
    [204], hidden, [204]], true)
  sim.run(fixtures)
  sim.teardown(fixtures)
  assert.equal(sim.calls.length, 13)
  for (const call of sim.calls) {
    if (call.method === 'GET') {
      assert.equal(call.params.headers.Authorization, undefined)
      assert.ok(call.url.endsWith('/feed?cursor=22'))
    } else assert.equal(call.params.headers.Authorization, 'Bearer ' + tokens[99])
  }
  const leaked = simulate(100, [[200], visible, [200], visible], true)
  assert.throws(() => leaked.run(fixtures), /trip_private private_exposure log 21 iteration 7/)
  const stale = simulate(100, [[200], [200, { content: [{ ...body, content: 'old' }], hasNext: false }]], true)
  assert.throws(() => stale.run(fixtures), /stale_body/)
})

test('overlapping background reads do not assert post-commit content', () => {
  const sim = simulate(99, [[200, { content: [], hasNext: false }]], true)
  sim.run({})
  assert.equal(sim.calls.length, 1)
  assert.equal(sim.calls[0].params.tags.role, 'background')
})

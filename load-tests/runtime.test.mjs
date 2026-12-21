import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import * as contract from './lib/contract.js'

const source = readFileSync(new URL('./lib/runtime.js', import.meta.url), 'utf8')
const tokens = Array.from({ length: 1500 }, (_, i) => 'test.' + (i + 1) + '.fake')

function simulate(id, responses) {
  const calls = []
  const checks = []
  const context = {
    ...contract,
    __ENV: { FEED_TYPE: 'hybrid-memcached', BASE_URL: 'http://127.0.0.1:8080', HOLD_MINUTES: 15 },
    exec: { scenario: { startTime: Date.now() - 180000 }, vu: { idInTest: id }, test: { abort: msg => { throw Error(msg) } } },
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
  return { calls, checks, run: context.run }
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

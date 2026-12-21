import test from 'node:test'
import assert from 'node:assert/strict'
import { audit, outputConfig, preflight, collect, verifyMask } from './lib/monitor.mjs'

const jobs = ['trit-backend', 'mysql', 'redis', 'memcached', 'windows'].map(job => ({ metric: { job } }))

test('monitoring requires both exporter and backing service health', async () => {
  await preflight(async () => jobs)
  await assert.rejects(preflight(async expr => expr.startsWith('redis_up') ? [] : jobs), /redis_up/)
  await assert.rejects(preflight(async () => jobs.slice(1)), /trit-backend/)
})

test('run labels, native histograms and metric times stay aligned', async () => {
  const { args, env } = outputConfig('r1', 'A', 'read', 'hybrid')
  for (const label of ['variant=A', 'run_id=r1', 'workload=read', 'strategy=hybrid']) assert.ok(args.includes(label))
  assert.equal(env.K6_PROMETHEUS_RW_TREND_AS_NATIVE_HISTOGRAM, 'true')
  const data = await collect('r1', '2026-01-01T00:00:00Z', '2026-01-01T00:15:00Z', async (query, range) => {
    assert.equal(range.end - range.start, 900)
    assert.equal(range.step, 5)
    return query
  })
  assert.ok(data.p95.includes('run_id="r1"'))
  assert.ok(data.requests.includes('by(phase)'))
})

test('reject incomplete or underloaded hold intervals and target failures', () => {
  const values = Array.from({ length: 180 }, (_, i) => [i * 5, '1500'])
  const hold = [{ metric: { phase: 'hold' }, values }]
  const ages = [{ values: values.map(([t]) => [t, "2"]) }]
  const series = {
    vuAge: ages, containerAge: ages, availability: jobs.map(j => ({ ...j, values: [[0, "1"]] })),
    activeVUs: [{ values }], requests: hold, p95: hold, generator: [{}],
    targets: jobs.map(j => ({ ...j, values: [[0, '1']] })),
  }
  assert.deepEqual(audit(series, 15), [])
  assert.ok(audit(series, 60).includes('activeVUs'))
  const increasing = [{ metric: { strategy: 'hybrid-memcached' }, values: values.map(([t]) => [t, String(t)]) }]
  Object.assign(series, { serverStrategies: increasing, mask: [{ values: values.map(([t]) => [t, '10']) }], masked: increasing })
  assert.deepEqual(audit(series, 15, 'miss', 10, 'hybrid-memcached'), [])
  assert.deepEqual(audit(series, 15, 'miss', 50, 'redis'), ['strategy', 'mask'])
  values[100][1] = '1499'
  assert.deepEqual(audit(series, 15, "rate"), [])
  series.targets[1].values[0][1] = '0'
  assert.deepEqual(audit(series, 15), ['activeVUs', 'mysql'])
})

test('forced misses require the correct isolated server', async () => {
  const read = async () => [{ value: [0, '10'] }]
  await verifyMask(10, read)
  await assert.rejects(verifyMask(null, read))
  await assert.rejects(verifyMask(50, read))
  await assert.rejects(verifyMask(0, async () => []))
})

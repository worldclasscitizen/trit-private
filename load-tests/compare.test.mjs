import test from 'node:test'
import assert from 'node:assert/strict'
import { compare } from './compare.mjs'

function series() {
  return [...'ABBAAB'].map((variant, i) => ({
    manifest: {
      variant, runId: String(i), started: new Date(i * 2000).toISOString(), finished: new Date(i * 2000 + 1000).toISOString(),
      dirty: false, accountOrder: 'accounts', hashes: { script: 'v1' }, dataset: 'seed', environment: 'machine', serverBuild: variant, profile: 'steady', users: 1500, status: 'finished', exitCode: 0,
      telemetry: 'collected', telemetryIssues: [], candidates: 'posts', strategy: 'hybrid-memcached', kind: 'read',
    },
    summary: { metrics: {
      'checks{phase:hold}': { value: 1 }, 'http_reqs{phase:hold}': { count: 100 },
      'http_req_failed{phase:hold}': { value: 0 }, 'http_req_duration{phase:hold}': { 'p(95)': [10, 8, 9, 12, 11, 7][i] },
    } },
  }))
}

test('six chronological holds report median and range without inferring gains', () => {
  const report = compare('serverBuild', series())
  assert.equal(report.A.median, 11)
  assert.equal(report.B.median, 8)
  assert.equal(report.overlap, false)
})
test('reject confounders, changed inputs, incomplete runs and failed checks', () => {
  for (const [field, value] of Object.entries({ candidates: 'different', strategy: 'redis', serverBuild: 'C',
    telemetry: 'incomplete', dirty: true, variant: 'B', runId: '1', status: 'failed', environment: null })) {
    const runs = series()
    runs[0].manifest[field] = value
    assert.throws(() => compare('serverBuild', runs))
  }
  const runs = series()
  runs[2].summary.metrics['checks{phase:hold}'].value = 0.99
  assert.throws(() => compare('serverBuild', runs))
})

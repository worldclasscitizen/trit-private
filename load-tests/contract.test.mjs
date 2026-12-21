import test from 'node:test'
import assert from 'node:assert/strict'
import { assignment, plan, phase, validateAccounts } from './lib/contract.js'

const tokens = Array.from({ length: 1500 }, (_, i) => 'test.' + (i + 1) + '.fake')
const decode = id => ({ id: Number(id), sub: 'test' + id, exp: 5000 })

test('all 1500 slots are unique and the workload split is fixed', () => {
  const users = validateAccounts(tokens, decode, 1000)
  const counts = {}
  for (const user of users) {
    const role = assignment(user.id)
    counts[role] = (counts[role] || 0) + 1
  }
  assert.deepEqual(counts, { feed_scroll: 1050, like_burst: 225, comment_activity: 150, post_creation: 60, heavy_influencer_feed: 15 })
  assert.throws(() => assignment(1501))
})

test('missing, duplicate, malformed and expiring credentials stop the run', () => {
  for (const invalid of [tokens.slice(1), tokens.with(1, tokens[0]), tokens.with(1, '')]) {
    assert.throws(() => validateAccounts(invalid, decode, 1000))
  }
  assert.throws(() => validateAccounts(tokens, decode, 5000))
  assert.throws(() => validateAccounts(tokens, i => ({ ...decode(i), sub: 'one' }), 1000))
})

test('explicit strategy and duration are mandatory', () => {
  assert.throws(() => plan('read', undefined, 15))
  assert.throws(() => plan('read', 'none', 15))
  assert.throws(() => plan('read', 'hybrid', 5))
  assert.throws(() => plan('likes', 'redis', 60))
  assert.deepEqual(plan('read', 'hybrid-memcached', 15).map(s => s.target), [1500, 1500, 0])
  assert.equal(plan('likes', 'none', 60)[1].duration, '60m')
})

test('warmup and drain are excluded from steady state', () => {
  assert.deepEqual([119, 120, 1019, 1020].map(t => phase(t, 15)), ['warmup', 'hold', 'hold', 'drain'])
  assert.equal(phase(3719, 60), 'hold')
})

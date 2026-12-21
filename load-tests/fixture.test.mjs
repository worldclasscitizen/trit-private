import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, friends } from '../scripts/generate_feed_fixture.mjs'

test('each account has exactly 30 reciprocal friends and an aligned timeline', () => {
  const anchor = '2026-01-01T00:00:00Z'
  const data = fixture(anchor)
  const rows = data['timeline.redis'].trim().split('\n')
  assert.equal(rows.length, 1500)
  assert.doesNotMatch(data['fixture.sql'], /TRUNCATE|DROP|DELETE|UPDATE\s/i)
  for (let id = 1; id <= 1500; id++) {
    const peers = friends(id)
    assert.equal(new Set(peers).size, 30)
    assert.ok(!peers.includes(id))
    for (const peer of peers) assert.ok(friends(peer).includes(id))
    assert.equal(rows[id - 1], 'ZADD timeline:' + id + ' ' +
      peers.map(peer => (Date.parse(anchor) - (1500 - peer) * 1000) + ' ' + peer).join(' '))
  }
  assert.throws(() => fixture('invalid'))
})

import http from 'k6/http'
import exec from 'k6/execution'
import encoding from 'k6/encoding'
import { SharedArray } from 'k6/data'
import { check, sleep } from 'k6'
import { Counter, Trend } from 'k6/metrics'
import { assignment, phase, plan, validateAccounts } from './contract.js'

const strategy = __ENV.FEED_TYPE
const minutes = Number(__ENV.HOLD_MINUTES)
const base = __ENV.BASE_URL
const accounts = new SharedArray('verified accounts', () => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw Error('Use the local benchmark runner')
  const data = JSON.parse(open('../tokens_1500.json'))
  validateAccounts(data, part => JSON.parse(encoding.b64decode(part, 'rawurl', 's')), Date.now() / 1000 + minutes * 60 + 210)
  return data
})
const validLatency = new Trend('trit_valid_latency', true)
const emptyPages = new Counter('trit_empty_pages')
const duplicates = new Counter('trit_duplicate_posts')
const outcomes = new Counter('trit_responses')
const pages = new Counter('feed_pages')
const holdPages = new Counter('hold_feed_pages')
const holdPosts = new Counter('hold_feed_posts')
const posts = new Counter('feed_posts')

export function optionsFor(kind) {
  const thresholds = {
    'http_reqs{phase:hold}': ['count>0'],
    'http_req_failed{phase:hold}': ['rate<=0.001'],
    'http_req_duration{phase:hold}': ['p(95)<=500'],
    'checks{phase:hold}': ['rate==1'],
  }
  if (kind === 'read') thresholds['http_req_duration{phase:hold}'] = ['p(95)<=250', 'p(99)<=500']
  if (kind === 'realistic') {
    for (const [role, budget] of Object.entries({ feed_scroll: 1500, heavy_influencer_feed: 2500, like_burst: 400 })) {
      thresholds['http_req_duration{phase:hold,role:' + role + '}'] = ['p(95)<' + budget]
    }
  }
  return {
    scenarios: { workload: { executor: 'ramping-vus', startVUs: 0, stages: plan(kind, strategy, minutes) } },
    tags: { workload: kind, strategy },
    systemTags: ['name', 'method', 'status', 'scenario', 'expected_response', 'error_code'],
    summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
    thresholds,
  }
}

function request(method, path, name, role, payload, status, valid) {
  const tags = { name, role, phase: phase((Date.now() - exec.scenario.startTime) / 1000, minutes) }
  const token = accounts[exec.vu.idInTest - 1]
  if (!token) exec.test.abort('Missing assigned account')
  const response = http.request(method, base + '/api/' + path, payload ? JSON.stringify(payload) : null, {
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    redirects: 0, tags,
  })
  if ([401, 403].includes(response.status)) exec.test.abort('Authorization failed')
  let data = {}
  if (response.body) {
    try { data = response.json() } catch { data = null }
  }
  const ok = check(response, { [name]: r => r.status === status && !!data && valid(data, tags) }, tags)
  outcomes.add(1, { ...tags, outcome: ok ? 'valid' : 'invalid' })
  if (ok) validLatency.add(response.timings.duration, tags)
  if (ok && name === 'friends' && tags.phase === 'hold') {
    holdPages.add(1, { role })
    holdPosts.add(data.content.length, { role })
  }
  return ok ? data : null
}

function scroll(role, depth, strict) {
  let cursor = ''
  const seen = new Set()
  for (let i = 0; i < depth; i++) {
    const path = 'trip-logs/feed/friends?type=' + strategy + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
    const page = request('GET', path, 'friends', role, null, 200, (body, tags) => {
      if (!Array.isArray(body.content) || typeof body.hasNext !== 'boolean') return false
      emptyPages.add(body.content.length ? 0 : 1, tags)
      let repeated = 0
      for (const { logId } of body.content) {
        if (!Number.isSafeInteger(logId)) return false
        if (seen.has(logId)) repeated++
        seen.add(logId)
      }
      duplicates.add(repeated, tags)
      return repeated === 0 && (!body.hasNext || (body.nextCursor && String(body.nextCursor) !== cursor)) &&
        (!strict || (body.content.length === 10 && (i === depth - 1 || body.hasNext)))
    })
    if (!page) break
    pages.add(1, { role })
    posts.add(page.content.length, { role })
    if (!page.hasNext || i === depth - 1) break
    cursor = String(page.nextCursor)
    sleep(strict ? 1 : 1 + Math.random() * 2)
  }
}

function publish(role) {
  const trip = request('POST', 'trips', 'create_trip', role, null, 201, b => b.id > 0)
  if (!trip) return
  if (!request('PATCH', 'trips/' + trip.id, 'publish_trip', role, { visibility: 'PUBLIC' }, 200, () => true)) return
  request('POST', 'trip-logs', 'create_log', role, {
    tripId: trip.id, title: 'Benchmark ' + Date.now(), content: 'Benchmark post', visibility: 'PUBLIC',
  }, 201, b => b.logId > 0)
}

export function run(kind) {
  const role = kind === 'realistic' ? assignment(exec.vu.idInTest) : kind
  const start = Date.now()
  if (role === 'likes' || role === 'like_burst') {
    const id = role === 'likes' ? __ENV.TARGET_LOG_ID : Math.floor(Math.random() * 5) + 1
    request(Math.random() < 0.6 ? 'POST' : 'DELETE', 'trip-logs/' + id + '/likes', 'like', role, null, 200,
      b => typeof b.likeCount === 'number')
    sleep(role === 'likes' ? 0.1 + Math.random() * 0.5 : 0.2 + Math.random() * 0.8)
  } else if (role === 'comment_activity') {
    const path = 'trip-logs/' + (Math.floor(Math.random() * 10) + 1)
    if (request('GET', path, 'detail', role, null, 200, () => true)) {
      sleep(0.5 + Math.random())
      request('POST', path + '/comments', 'comment', role, { content: 'Benchmark comment', parentId: null }, 201, () => true)
    }
    sleep(2 + Math.random() * 3)
  } else if (role === 'post_creation' || (role === 'mixed' && Math.random() < 0.2)) {
    publish(role)
    sleep(role === 'mixed' ? 2 + Math.random() * 3 : 4 + Math.random() * 4)
  } else {
    const strict = role === 'read' || role === 'pipeline'
    scroll(role, role === 'mixed' ? 1 : role === 'heavy_influencer_feed' ? 2 : 3, strict)
    sleep(strict ? Math.max(0, 10 - (Date.now() - start) / 1000) : 2 + Math.random() * 3)
  }
}

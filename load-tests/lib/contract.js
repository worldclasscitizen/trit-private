export const USERS = 1500
export const WARMUP = 120
export const DRAIN = 30
export const scripts = {
  read: 'feed_read_benchmark.js',
  mixed: 'feed_mixed_benchmark.js',
  likes: 'like_burst_benchmark.js',
  pipeline: 'influencer_pipeline_benchmark.js',
  realistic: 'feed_realistic_mixed_benchmark.js',
}
export const strategies = ['db', 'db-optimized', 'redis', 'hybrid', 'hybrid-memcached']

export function plan(kind, strategy, minutes) {
  if (!Object.hasOwn(scripts, kind)) throw Error('Unknown workload')
  if (kind === 'likes' ? strategy !== 'none' : !strategies.includes(strategy)) throw Error('Specify FEED_TYPE')
  if (![15, 60].includes(minutes)) throw Error('Hold must be 15 or 60 minutes')
  return [
    { duration: WARMUP + 's', target: USERS },
    { duration: minutes + 'm', target: USERS },
    { duration: DRAIN + 's', target: 0 },
  ]
}

export function phase(elapsedSeconds, minutes) {
  if (elapsedSeconds < WARMUP) return 'warmup'
  return elapsedSeconds < WARMUP + 60 * minutes ? 'hold' : 'drain'
}

export function assignment(id) {
  if (!Number.isInteger(id) || id < 1 || id > USERS) throw Error('Invalid VU')
  if (id > 1485) return 'heavy_influencer_feed'
  const lane = (id - 1) % 99
  if (lane < 70) return 'feed_scroll'
  if (lane < 85) return 'like_burst'
  if (lane < 95) return 'comment_activity'
  return 'post_creation'
}

export function validateAccounts(tokens, decode, until) {
  if (!Array.isArray(tokens) || tokens.length !== USERS) throw Error('Expected 1500 JWTs')
  const ids = new Set()
  const subjects = new Set()
  return tokens.map((token, i) => {
    let user
    try {
      if (typeof token !== 'string' || token.split('.').length !== 3) throw Error()
      user = decode(token.split('.')[1])
    } catch {
      throw Error('Invalid JWT at slot ' + (i + 1))
    }
    if (!Number.isSafeInteger(user?.id) || user.id < 1 || !Number.isFinite(user.exp) ||
        user.exp <= until || typeof user.sub !== 'string' || !user.sub ||
        ids.has(user.id) || subjects.has(user.sub)) throw Error('Invalid, duplicate or expiring account at slot ' + (i + 1))
    ids.add(user.id)
    subjects.add(user.sub)
    return { id: user.id, token }
  })
}

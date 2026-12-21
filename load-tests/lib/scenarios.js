export function pagePath(source, cursor, strategy) {
  const query = []
  if (source === 'friends' && strategy) query.push('type=' + strategy)
  if (cursor != null) query.push('cursor=' + encodeURIComponent(String(cursor)))
  return 'trip-logs/feed' + (source === 'friends' ? '/friends' : '') + (query.length ? '?' + query.join('&') : '')
}

export function validPage(body, cursor, source) {
  if (!body || !Array.isArray(body.content) || body.content.length > 10 ||
      !body.content.every(log => Number.isSafeInteger(log?.logId) && log.logId > 0) ||
      typeof body.hasNext !== 'boolean') return false
  if (!body.hasNext) return true
  if (!body.nextCursor || String(body.nextCursor) === String(cursor)) return false
  return source === 'friends'
    ? typeof body.nextCursor === 'string'
    : Number.isSafeInteger(body.nextCursor) && body.nextCursor > 0 && (cursor == null || body.nextCursor < cursor)
}

export function homeState(guest) {
  return { friends: !guest, public: true, cursors: { friends: null, public: null }, seen: new Set() }
}

export function loadMore(state, fetchPage) {
  const before = state.seen.size
  function append(source) {
    const page = fetchPage(source, state.cursors[source])
    if (!page) return null
    state.cursors[source] = page.nextCursor
    state[source] = page.hasNext
    const previous = state.seen.size
    for (const row of page.content) state.seen.add(row.logId)
    return state.seen.size > previous
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (state.friends) {
      const added = append('friends')
      if (added === null) return null
      if (state.friends && added) break
      if (state.friends) continue
    }
    if (!state.public) break
    const added = append('public')
    if (added === null) return null
    if (added || !state.public) break
  }
  return state.seen.size - before
}

export function verifyTarget(page, id, expected) {
  if (!validPage(page, id + 1, 'public')) return 'invalid_page'
  const matches = page.content.filter(row => row.logId === id)
  if (expected === null) return matches.length ? 'private_exposure' : 'ok'
  if (!matches.length) return 'missing'
  if (matches.length !== 1 || page.content[0].logId !== id) return 'invalid_page'
  return matches[0].title === expected && matches[0].content === expected ? 'ok' : 'stale_body'
}

export async function samplePages(read, source, strategy) {
  const ids = new Set()
  let cursor = null
  for (let i = 0; i < 3; i++) {
    const page = await read(pagePath(source, cursor, strategy))
    if (!validPage(page, cursor, source) || page.content.length !== 10 || (i < 2 && !page.hasNext)) {
      throw Error('Expected three full feed pages')
    }
    for (const row of page.content) ids.add(row.logId)
    cursor = page.nextCursor
  }
  if (ids.size !== 30) throw Error('Duplicate posts in fixture')
  return [...ids]
}

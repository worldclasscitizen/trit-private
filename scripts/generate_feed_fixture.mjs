import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const users = 1500

export function friends(id) {
  return Array.from({ length: 30 }, (_, i) => (id - 1 + users + (i < 15 ? i - 15 : i - 14)) % users + 1)
}

export function fixture(anchor) {
  const end = Date.parse(anchor)
  if (!Number.isFinite(end) || end % 1000 || !anchor.endsWith('Z')) throw Error('Supply a UTC timestamp in whole seconds')
  const epoch = id => end - (users - id) * 1000
  const records = new Map()
  const redis = []
  function add(table, row) {
    if (!records.has(table)) records.set(table, [])
    records.get(table).push('(' + row + ')')
  }
  for (let id = 1; id <= users; id++) {
    const time = 'FROM_UNIXTIME(' + epoch(id) / 1000 + ')'
    const name = 'normal_user_' + id
    add('user (id,role_id,status_id,email,password_hash,nickname,created_at,updated_at)',
      `${id},1,1,'${name}@trit.com','disabled','${name}',${time},${time}`)
    add('user_profile (user_id,bio,intro,home_region_id,travel_style_summary,travel_style_id,is_profile_public,friends_count,created_at,updated_at)',
      `${id},'fixture','fixture',1,'fixture',1,1,30,${time},${time}`)
    add('trip (id,user_id,trip_status_id,title,start_date,end_date,visibility,location_summary,created_at,updated_at)',
      `${id},${id},3,'trip-${id}',DATE(${time}),DATE(${time}),'PUBLIC','Seoul',${time},${time}`)
    add('trip_log (id,trip_id,title,content,visibility,created_at,updated_at)',
      `${id},${id},'title-${id}','body-${id}','PUBLIC',${time},${time}`)
    const peers = friends(id)
    for (const peer of peers) add('friendship (user_id_a,user_id_b,created_at)', `${id},${peer},${time}`)
    redis.push('ZADD timeline:' + id + ' ' + peers.map(peer => epoch(peer) + ' ' + peer).join(' '))
  }
  const sql = ['START TRANSACTION;']
  for (const [table, rows] of records) {
    for (let i = 0; i < rows.length; i += 500) {
      sql.push('INSERT INTO ' + table + ' VALUES\n' + rows.slice(i, i + 500).join(',\n') + ';')
    }
  }
  sql.push('COMMIT;')
  return { 'fixture.sql': sql.join('\n') + '\n', 'timeline.redis': redis.join('\n') + '\n' }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const anchor = process.argv[2]
  const files = fixture(anchor)
  const root = fileURLToPath(new URL('../load-tests/results/', import.meta.url))
  const dir = join(root, 'fixture-' + Date.parse(anchor))
  mkdirSync(root, { recursive: true })
  mkdirSync(dir)
  const hash = createHash('sha256')
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content, { flag: 'wx' })
    hash.update(content)
  }
  console.log(dir, hash.digest('hex'))
}

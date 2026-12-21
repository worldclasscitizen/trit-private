import { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { collect, preflight } from '../load-tests/lib/monitor.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const dir = 'grafana/provisioning/dashboards'
const rules = []
function add(expr) {
  rules.push({ record: 'test:query_' + rules.length, expr: expr.replaceAll('$run', 'check') })
}
const boards = new Set()
for (const file of readdirSync(dir).filter(name => name.endsWith('.json'))) {
  const board = JSON.parse(readFileSync(join(dir, file)))
  if (!board.uid || boards.has(board.uid)) throw Error(file)
  boards.add(board.uid)
  for (const panel of board.panels) {
    for (const target of panel.targets || []) {
      if (target.datasource.uid !== 'trit-prom') throw Error('Unexpected data source')
      add(target.expr)
    }
  }
}
if (boards.size !== 4) throw Error('Expected four dashboards')
await collect('check', new Date(0).toISOString(), new Date().toISOString(), async expr => { add(expr); return [] })
await preflight(async expr => {
  add(expr)
  return ['trit-backend', 'mysql', 'redis', 'memcached', 'windows'].map(job => ({ metric: { job } }))
})
const temp = mkdtempSync(join(tmpdir(), 'trit-promql-'))
try {
  const file = join(temp, 'expressions.yml')
  writeFileSync(file, JSON.stringify({ groups: [{ name: 'check', rules }] }))
  execFileSync('promtool', ['check', 'config', 'prometheus/prometheus.yml'], { stdio: 'inherit' })
  execFileSync('promtool', ['check', 'rules', file], { stdio: 'inherit' })
} finally {
  rmSync(temp, { recursive: true })
}

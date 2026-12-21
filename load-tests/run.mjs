import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { audit, collect, outputConfig, preflight } from './lib/monitor.mjs'
import { plan, scripts, validateAccounts, WARMUP, DRAIN } from './lib/contract.js'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const [kind, strategy, hold, variant, dataset, port = '8080', target = '1'] = process.argv.slice(2)
const monitored = process.env.TRIT_MONITOR !== '0'
if (monitored && port !== '8080') throw Error('Prometheus targets the backend on port 8080')
const minutes = Number(hold)
const stages = plan(kind, strategy, minutes)
for (const field of [variant, dataset]) {
  if (!field || !/^[a-zA-Z0-9_-]{1,64}$/.test(field)) throw Error('Supply variant and dataset labels')
}
if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535 || !/^[1-9]\d*$/.test(target)) throw Error('Invalid port or post')
const base = 'http://127.0.0.1:' + port
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const command = (bin, args) => {
  const result = spawnSync(bin, args, { encoding: 'utf8' })
  if (result.status !== 0) throw Error(bin + ' unavailable')
  return result.stdout.trim()
}
const source = readFileSync('tokens_1500.json')
const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString())
let tokens
try { tokens = JSON.parse(source) } catch { throw Error('Invalid token file') }
const users = validateAccounts(tokens, decode, Date.now() / 1000 + minutes * 60 + WARMUP + DRAIN + 600)
const k6 = command('k6', ['version'])
if (!k6.includes('v1.6.1 ')) throw Error('Use the validated k6 v1.6.1 binary')
const commit = command('git', ['rev-parse', 'HEAD'])
const dirty = command('git', ['status', '--porcelain'])
const paths = [scripts[kind], 'lib/contract.js', 'lib/runtime.js', 'lib/monitor.mjs', 'run.mjs']
const hashes = Object.fromEntries(paths.map(path => [path, hash(readFileSync(path))]))
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + variant
const dir = 'results/' + runId
mkdirSync('results', { recursive: true })
mkdirSync(dir)
const save = data => writeFileSync(dir + '/manifest.json', JSON.stringify(data, null, 2))
const manifest = {
  runId, kind, strategy, variant, dataset, stages, port, commit, dirty: !!dirty, hashes, k6,
  target: kind === 'likes' ? target : null, users: users.length, accountOrder: hash(JSON.stringify(users.map(u => u.id))),
  monitored, status: 'preflight',
}
save(manifest)
try {
  if (monitored) await preflight()
  for (const { id, token } of users) {
    const res = await fetch(base + '/api/users/me', {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(10000),
    })
    if (!res.ok || (await res.json()).id !== id) throw Error('Account verification failed')
  }
} catch (error) {
  save({ ...manifest, status: 'preflight_failed' })
  if (error.message.startsWith('Missing monitoring signals')) throw error
  throw Error('Check Prometheus, test server and account identities')
}
if (!source.equals(readFileSync('tokens_1500.json'))) throw Error('Token file changed during preflight')
const env = { ...process.env }
for (const name of Object.keys(env)) if (name.startsWith('K6_')) delete env[name]
const summary = dir + '/summary.json'
const output = outputConfig(runId, variant, kind, strategy)
if (monitored) Object.assign(env, output.env)
const args = ['run', ...(monitored ? output.args : []), '--summary-export', summary, '-e', 'FEED_TYPE=' + strategy,
  '-e', 'BASE_URL=' + base, '-e', 'TARGET_LOG_ID=' + target, '-e', 'HOLD_MINUTES=' + minutes, scripts[kind]]
manifest.started = new Date().toISOString()
manifest.status = 'running'
manifest.args = args
save(manifest)
const result = spawnSync('k6', args, { stdio: 'inherit', env })
manifest.finished = new Date().toISOString()
manifest.exitCode = result.status
manifest.status = result.status === 0 && existsSync(summary) ? 'finished' : 'failed'
save(manifest)
if (monitored) {
  try {
    const series = await collect(runId, manifest.started, manifest.finished)
    writeFileSync(dir + '/metrics.json', JSON.stringify(series))
    manifest.telemetryIssues = audit(series, minutes)
    if (manifest.telemetryIssues.length) throw Error('Missing or invalid telemetry')
    manifest.telemetry = 'collected'
  } catch {
    manifest.telemetry = 'incomplete'
    manifest.status = 'failed'
    console.error('Incomplete monitoring data. Check Prometheus and windows_exporter.')
  }
  save(manifest)
}
process.exitCode = manifest.status === 'finished' ? 0 : 1

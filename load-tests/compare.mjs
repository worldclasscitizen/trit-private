import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { audit } from './lib/monitor.mjs'

export function compare(axis, runs) {
  const axes = ['serverBuild', 'strategy', 'percent']
  if (!axes.includes(axis)) throw Error('Choose serverBuild, strategy or percent')
  const manifests = runs.map(r => r.manifest)
  if (manifests.map(m => m.variant).join(',') !== 'A,B,B,A,A,B' ||
      new Set(manifests.map(m => m.runId)).size !== 6) throw Error('Expected six distinct AB BA AB runs')
  const common = ['kind', 'profile', 'environment', 'hashes', 'k6', 'dataset', 'stages', 'port',
    'target', 'accountOrder', 'users', 'candidates', ...axes.filter(a => a !== axis)]
  for (const field of common) {
    if (new Set(manifests.map(m => JSON.stringify(m[field]))).size !== 1) throw Error('Mismatch: ' + field)
  }
  const groups = { A: [], B: [] }
  const values = {}
  for (const [index, { manifest: m, summary }] of runs.entries()) {
    if (!m.environment || !m.serverBuild || !m.accountOrder || !m.hashes || !m.dataset || m.dirty !== false ||
        (['read', 'rate', 'miss', 'pipeline', 'public'].includes(m.kind) && !m.candidates) || m.status !== 'finished' ||
        m.telemetry !== 'collected' || m.telemetryIssues?.length !== 0 || m.exitCode !== 0 || m.profile !== 'steady' ||
        m.users !== 1500 || m.kind === 'consistency') throw Error('Ineligible run: ' + m.runId)
    if (!(Date.parse(m.finished) > Date.parse(m.started)) ||
        (index && !(Date.parse(m.started) > Date.parse(manifests[index - 1].finished)))) throw Error('Check run order')
    const key = m.variant
    values[key] ??= m[axis]
    if (values[key] == null || values[key] !== m[axis]) throw Error('Unstable comparison variable')
    const metric = name => summary.metrics[name + '{phase:hold}']
    const p95 = metric(['home', 'guest'].includes(m.kind) ? 'trit_first_screen' : 'http_req_duration')?.['p(95)']
    const requests = metric('http_reqs')?.count
    const failed = metric('http_req_failed')?.value
    if (!Number.isFinite(p95) || p95 < 0 || !Number.isSafeInteger(requests) || requests <= 0 ||
        !Number.isFinite(failed) || failed < 0 || failed > 0.001 || metric('checks')?.value !== 1) throw Error('Invalid hold')
    groups[key].push({ runId: m.runId, p95, requests, failed })
  }
  if (values.A === values.B) throw Error('Comparison variable unchanged')
  const stats = rows => {
    const [min, median, max] = rows.map(r => r.p95).sort((a, b) => a - b)
    return { min, median, max, rows }
  }
  const A = stats(groups.A)
  const B = stats(groups.B)
  return { axis, values, A, B, overlap: A.max >= B.min && B.max >= A.min }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [axis, ...dirs] = process.argv.slice(2)
  const runs = dirs.map(dir => {
    const read = name => JSON.parse(readFileSync(resolve(dir, name + '.json'), 'utf8'))
    const manifest = read('manifest')
    const minutes = Number.parseInt(manifest.stages[1].duration, 10)
    if (audit(read('metrics'), minutes, manifest.kind, manifest.percent, manifest.strategy).length) throw Error('Invalid telemetry')
    return { manifest, summary: read('summary') }
  })
  console.log(JSON.stringify(compare(axis, runs), null, 2))
}

const server = 'http://127.0.0.1:9090'

export function outputConfig(runId, variant, workload, strategy) {
  return {
    args: ['--out', 'experimental-prometheus-rw', '--tag', 'run_id=' + runId, '--tag', 'variant=' + variant, '--tag', 'workload=' + workload, '--tag', 'strategy=' + strategy],
    env: {
      K6_PROMETHEUS_RW_SERVER_URL: server + '/api/v1/write',
      K6_PROMETHEUS_RW_TREND_AS_NATIVE_HISTOGRAM: 'true',
      K6_PROMETHEUS_RW_STALE_MARKERS: 'true',
      K6_PROMETHEUS_RW_PUSH_INTERVAL: '5s',
    },
  }
}

export async function query(expr, range) {
  const params = new URLSearchParams({ query: expr, ...range })
  const res = await fetch(server + '/api/v1/' + (range ? 'query_range' : 'query') + '?' + params, {
    signal: AbortSignal.timeout(15000), redirect: 'error',
  })
  if (!res.ok) throw Error('Prometheus HTTP ' + res.status)
  const response = await res.json()
  if (response.status !== 'success') throw Error('Prometheus query failed')
  return response.data.result
}

export async function preflight(read = query) {
  const required = ['trit-backend', 'mysql', 'redis', 'memcached', 'windows']
  const jobs = await read('up == 1')
  const missing = required.filter(job => !jobs.some(s => s.metric.job === job))
  for (const expr of ['mysql_up == 1', 'redis_up == 1', 'memcached_up == 1',
    'time() - trit_container_last_success_seconds < 30', 'windows_memory_available_bytes', 'hikaricp_connections_max']) {
    if (!(await read(expr)).length) missing.push(expr)
  }
  if (missing.length) throw Error('Missing monitoring signals: ' + missing.join(', '))
}

export async function verifyMask(expected, read = query) {
  const rows = await read('trit_bench_miss_percent{job="trit-backend"}')
  if (expected === null && !rows.length) return
  if (expected === null || rows.length !== 1 || Number(rows[0].value[1]) !== expected) {
    throw Error('Missing monitoring signals or wrong benchmark server for miss experiment')
  }
}

export async function collect(runId, started, finished, read = query) {
  const range = { start: Date.parse(started) / 1000, end: Date.parse(finished) / 1000, step: 5 }
  const selector = '{run_id="' + runId + '"}'
  const series = {}
  for (const [name, expr] of Object.entries({
    mask: 'trit_bench_miss_percent{job="trit-backend"}',
    masked: 'trit_bench_masked_total',
    probes: 'k6_trit_probe_checks_total' + selector,
    failures: 'k6_trit_probe_failures_total' + selector,
    firstScreen: 'histogram_quantile(0.95, sum by(phase)(rate(k6_trit_first_screen_seconds' + selector + '[30s])))',
    dropped: 'k6_dropped_iterations_total' + selector,
    activeVUs: 'k6_vus' + selector,
    vuAge: 'time() - timestamp(k6_vus' + selector + ')',
    availability: 'mysql_up or redis_up or memcached_up',
    containerAge: 'time() - trit_container_last_success_seconds',
    serverStrategies: 'trit_feed_requests_total',
    validP95: 'histogram_quantile(0.95, sum by(phase)(rate(k6_trit_valid_latency_seconds' + selector + '[30s])))',
    requests: 'sum by(phase)(k6_http_reqs_total' + selector + ')',
    p95: 'histogram_quantile(0.95, sum by(phase)(rate(k6_http_req_duration_seconds' + selector + '[30s])))',
    targets: 'up',
    pending: 'hikaricp_connections_pending',
    mapper: 'trit_feed_mapper_seconds_count',
    cache: 'trit_feed_cache_total',
    generator: 'windows_process_working_set_private_bytes{process=~"k6.*"}',
    containers: 'trit_container_cpu_percent',
  })) series[name] = await read(expr, range)
  return series
}

export function audit(series, minutes, kind, percent = null, strategy) {
  const hold = rows => rows.find(s => s.metric.phase === 'hold')?.values || []
  const samples = hold(series.requests)
  const issues = []
  const start = samples[0]?.[0]
  const end = samples.at(-1)?.[0]
  const window = rows => rows.filter(([t]) => t >= start && t <= end && t < start + minutes * 60 - 10)
  const grows = row => {
    const points = window(row.values)
    return Number(points.at(-1)?.[1]) > Number(points[0]?.[1])
  }
  if (strategy && kind !== 'likes') {
    const expected = strategy === 'none' ? 'public' : strategy
    if (!series.serverStrategies.some(s => s.metric.strategy === expected && grows(s))) issues.push('strategy')
  }
  if (kind === 'miss') {
    const mask = window(series.mask.flatMap(s => s.values))
    if (mask.length < (minutes * 60 - 30) / 5 || mask.some(([, v]) => Number(v) !== percent)) issues.push('mask')
    if (percent && !series.masked.some(grows)) issues.push('masked')
  }
  if (!samples.length || !hold(series.p95).some(([, v]) => Number.isFinite(Number(v)))) issues.push('hold')
  if (!series.generator.length) issues.push('generator')
  const active = window(series.activeVUs.flatMap(s => s.values))
  const validVUs = v => kind === 'rate' ? v > 0 && v <= 1500 : v === 1500
  if (active.length < (minutes * 60 - 30) / 5 || active.some(([, v]) => !validVUs(Number(v)))) issues.push('activeVUs')
  for (const [field, limit] of [['vuAge', 15], ['containerAge', 30]]) {
    const points = series[field].flatMap(s => s.values).filter(([t]) => t >= start && t < start + minutes * 60 - 10)
    if (points.length < (minutes * 60 - 30) / 5 || points.some(([, v]) => Number(v) > limit)) issues.push(field)
  }
  for (const job of ['mysql', 'redis', 'memcached']) {
    const points = series.availability.find(s => s.metric.job === job)?.values || []
    if (!points.length || points.some(([, v]) => Number(v) !== 1)) issues.push(job + '_up')
  }
  for (const job of ['trit-backend', 'mysql', 'redis', 'memcached', 'windows']) {
    const values = series.targets.find(s => s.metric.job === job)?.values || []
    if (!values.length || values.some(([, v]) => Number(v) !== 1)) issues.push(job)
  }
  return issues
}

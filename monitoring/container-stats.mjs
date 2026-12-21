import { spawnSync } from 'node:child_process'
import { writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const directory = process.argv[2]
if (!directory) throw Error('Specify the windows_exporter textfile directory')
const output = join(directory, 'trit-containers.prom')
const targets = ['trit-mysql', 'trit-redis', 'trit-memcached']
const units = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 }
while (true) {
  const result = spawnSync('docker', ['stats', '--no-stream', '--format', '{{json .}}', ...targets],
    { encoding: 'utf8', timeout: 12000 })
  try {
    if (result.status !== 0) throw Error('docker stats failed')
    const rows = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    const lines = [
      '# HELP trit_container_cpu_percent Docker CPU percent per logical core.',
      '# TYPE trit_container_cpu_percent gauge',
      '# HELP trit_container_memory_bytes Memory usage reported by docker stats.',
      '# TYPE trit_container_memory_bytes gauge',
      '# HELP trit_container_last_success_seconds Unix time of the last complete sample.',
      '# TYPE trit_container_last_success_seconds gauge',
    ]
    for (const name of targets) {
      const row = rows.find(r => r.Name === name)
      const match = row?.MemUsage.match(/^([\d.]+)\s*([KMGT]?i?B)/)
      const bytes = match && Number(match[1]) * units[match[2]]
      const cpu = Number.parseFloat(row?.CPUPerc)
      if (!Number.isFinite(bytes) || !Number.isFinite(cpu)) throw Error('Missing stats for ' + name)
      lines.push(`trit_container_cpu_percent{container="${name}"} ${cpu}`)
      lines.push(`trit_container_memory_bytes{container="${name}"} ${bytes}`)
    }
    lines.push('trit_container_last_success_seconds ' + Math.floor(Date.now() / 1000))
    writeFileSync(output + '.tmp', lines.join('\n') + '\n')
    renameSync(output + '.tmp', output)
  } catch (error) {
    console.error(error.message)
    try { unlinkSync(output) } catch {}
  }
  await wait(5000)
}

import exec from 'k6/execution'
import { sleep } from 'k6'
import { Counter } from 'k6/metrics'
import { currentPhase, optionsFor, request } from './lib/runtime.js'
import { pagePath, validPage, verifyTarget } from './lib/scenarios.js'

if (__ENV.ALLOW_FIXTURES !== '1') throw Error('Requires disposable test data')
export const options = { ...optionsFor('consistency'), setupTimeout: '3m', teardownTimeout: '2m' }
const probes = new Counter('trit_probe_checks')
const failures = new Counter('trit_probe_failures')
for (const probe of ['body', 'trip_private', 'trip_public', 'post_private', 'post_public']) {
  options.thresholds['trit_probe_checks{phase:hold,probe:' + probe + '}'] = ['count>0']
}
options.thresholds.trit_probe_failures = ['count==0']

function write(slot, method, path, name, payload, status, stage, validate = () => true) {
  const result = request(method, path, name, 'writer', payload, status, validate, slot, stage)
  if (!result) exec.test.abort('Mutation failed at ' + name + ', slot ' + slot)
  return result
}

function verify(id, expected, probe, stage, seq) {
  const page = request('GET', pagePath('public', id + 1), 'probe', 'observer', null, 200,
    body => validPage(body, id + 1, 'public'), 0, stage)
  const result = verifyTarget(page, id, expected)
  const tags = { phase: stage, probe }
  probes.add(1, tags)
  failures.add(result === 'ok' ? 0 : 1, tags)
  if (result !== 'ok') exec.test.abort([probe, result, 'log', id, 'iteration', seq].join(' '))
}

export function setup() {
  const fixtures = {}
  for (let slot = 100; slot <= 1500; slot += 100) {
    const { id } = write(slot, 'POST', 'trips', 'create_trip', null, 201, 'fixture', b => Number.isSafeInteger(b.id) && b.id > 0)
    write(slot, 'PATCH', 'trips/' + id, 'publish_trip', { visibility: 'PUBLIC' }, 200, 'fixture')
    const marker = 'initial-' + id
    const { logId } = write(slot, 'POST', 'trip-logs', 'create_log', {
      tripId: id, visibility: 'PUBLIC', title: marker, content: marker,
    }, 201, 'fixture', b => Number.isSafeInteger(b.logId) && b.logId > 0)
    fixtures[slot] = { id, logId }
    verify(logId, marker, 'initial', 'fixture', 0)
  }
  return fixtures
}

export default function exercise(fixtures) {
  const slot = exec.vu.idInTest
  if (slot % 100 !== 0) {
    request('GET', pagePath('public'), 'public', 'background', null, 200, body => validPage(body, null, 'public'))
  } else {
    const { id, logId } = fixtures[slot]
    const seq = exec.vu.iterationInScenario
    const marker = 'body-' + logId + '-' + seq
    const post = 'trip-logs/' + logId
    function change(path, name, payload) {
      write(slot, 'PATCH', path, name, payload, 200, currentPhase())
      verify(logId, payload.visibility === 'PRIVATE' ? null : marker, name, currentPhase(), seq)
    }
    change(post, 'body', { title: marker, content: marker })
    for (const [name, path] of [['trip', 'trips/' + id], ['post', post]]) {
      change(path, name + '_private', { visibility: 'PRIVATE' })
      change(path, name + '_public', { visibility: 'PUBLIC' })
    }
  }
  sleep(1)
}

export function teardown(fixtures) {
  for (const [slot, { id, logId }] of Object.entries(fixtures)) {
    write(Number(slot), 'DELETE', 'trip-logs/' + logId, 'delete_log', null, 204, 'cleanup')
    verify(logId, null, 'deleted', 'cleanup', 0)
    write(Number(slot), 'DELETE', 'trips/' + id, 'delete_trip', null, 204, 'cleanup')
  }
}

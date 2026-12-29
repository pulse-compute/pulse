import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { host } from './hosts.mjs'

const limit = 2 ** 21
const digest = value => hash('sha256', value)
const size = Buffer.byteLength

// One row separator per row after the first. Keep framing at 233 bytes so
// a single copy has 232 + count * (width + 1) bytes at every density.
function part(key, start, count, width, extra = 0) {
  const data = { key, scope: '', rows: [] }
  data.scope = 'rank-200'.padEnd(233 - size(JSON.stringify(data)), '.')
  for (let i = 0; i < count; i++) {
    const row = { id: String(start + i).padStart(5, '0'), title: 'row', summary: '' }
    row.summary = 'a'.repeat(width - size(JSON.stringify(row)) + (i === count - 1 ? extra : 0))
    data.rows.push(row)
  }
  const wire = JSON.stringify(data)
  assert.equal(size(wire), 232 + count * (width + 1) + extra)
  return { wire, ref: { key, digest: digest(wire) } }
}

function expect(result, status, body) {
  assert.equal(result.status, status)
  // Avoid dumping whole editions if a comparison fails.
  assert.ok(result.body === body, 'unexpected response, SHA-256 ' + digest(result.body))
}

function usage({ memory, linear }) {
  return memory && { bytes: memory.bytes, values: memory.values, linear }
}

async function current(h) {
  const reply = await h.call('/head')
  assert.equal(reply.status, 200)
  const value = JSON.parse(reply.body)
  assert.ok(value.generation)
  return value
}

async function head(h, manifest) {
  const value = await current(h)
  assert.equal(value.wire, JSON.stringify(manifest))
  return value.generation
}

async function edition(h, id, width, step, extra = 0) {
  const staged = []
  const stages = []
  const reads = []
  for (let start = 0; start < 5000; start += step) {
    const item = part(id + '-' + start, start, Math.min(step, 5000 - start), width, extra)
    const result = await h.call('/stage', item.wire)
    expect(result, 200, item.ref.digest)
    assert.ok(h.objects.get(item.ref.key).equals(Buffer.from(item.wire)))
    staged.push(item)
    stages.push(usage(result))
  }
  const manifest = { id, parts: staged.map(item => item.ref) }
  const published = await h.call('/publish', { expected: '', manifest })
  expect(published, 200, 'stored')
  const stored = await current(h)
  const selected = JSON.parse(stored.wire)
  assert.deepEqual(selected, manifest)
  assert.deepEqual(h.writes, ['insert'])

  let rows = 0
  for (const [i, ref] of selected.parts.entries()) {
    const { wire } = staged[i]
    const cold = await h.call('/read', ref)
    expect(cold, 200, wire)
    for (const row of JSON.parse(cold.body).rows) assert.equal(row.id, String(rows++).padStart(5, '0'))
    reads.push(usage(cold))
  }
  assert.equal(rows, 5000)
  const events = method => manifest.parts.map(({ key }) => ({ method, key, status: 200 }))
  const gets = events('GET')
  assert.deepEqual(h.io, [...events('PUT').flatMap((put, i) => [put, gets[i]]), ...gets, ...gets])
  return { id, rows, width, bytes: staged.reduce((a, p) => a + size(p.wire), 0),
    manifestSha256: digest(JSON.stringify(manifest)), puts: gets.length, gets: gets.length * 3,
    ...(stages[0] && { stages, publish: usage(published), reads }) }
}

async function replay(h) {
  const a = part('a', 0, 1, 300)
  const b = part('b', 1, 1, 300)
  const other = part('c', 2, 1, 300)
  const first = { id: 'first', parts: [a.ref] }
  const second = { id: 'second', parts: [a.ref, b.ref] }
  const rival = { id: 'rival', parts: [other.ref] }
  const publish = (manifest, expected = '') => h.call('/publish', { manifest, expected })

  h.losePut('before')
  expect(await h.call('/stage', a.wire), 503, 'readback')
  assert.equal(h.objects.size, 0)
  h.losePut('after')
  expect(await h.call('/stage', a.wire), 200, a.ref.digest)
  expect(await h.call('/stage', a.wire), 200, a.ref.digest)
  expect(await h.call('/stage', part('a', 1, 1, 300).wire), 409, 'mismatch')
  assert.deepEqual(h.io.map(e => e.status), [503, 404, 503, 200, 412, 200, 412, 200])
  assert.ok(h.objects.get('a').equals(Buffer.from(a.wire)))
  expect(await h.call('/head'), 404, 'not-found')
  expect(await publish(first), 200, 'stored')
  const original = await head(h, first)
  expect(await publish(second, original), 409, 'incomplete')
  assert.equal(await head(h, first), original)

  expect(await h.call('/stage', b.wire), 200, b.ref.digest)
  expect(await h.call('/stage', other.wire), 200, other.ref.digest)
  h.objects.set('b', Buffer.from(other.wire))
  expect(await publish(second, original), 409, 'incomplete')
  expect(await h.call('/read', b.ref), 409, 'mismatch')
  assert.deepEqual(h.writes, ['insert'])
  h.objects.set('b', Buffer.from(b.wire))

  // Two publishers hold the same opaque generation. Lose a reply on each
  // side of the commit point. Only fresh, exact readback resolves ambiguity.
  expect(await publish(rival), 200, 'conflict')
  h.loseReply('before')
  expect(await publish(second, original), 200, 'unknown')
  assert.equal(await head(h, first), original)
  h.loseReply('after')
  expect(await publish(second, original), 200, 'unknown')
  const winner = await head(h, second)
  assert.notEqual(winner, original)
  expect(await publish(rival, original), 200, 'conflict')
  expect(await publish(second, original), 200, 'conflict')
  assert.equal(await head(h, second), winner)
  assert.deepEqual(h.writes, ['insert', 'insert', 'cas', 'cas', 'cas', 'cas'])
  // A normal replacement with the fresh generation must still succeed.
  expect(await publish(rival, winner), 200, 'stored')
  assert.notEqual(await head(h, rival), winner)
  return { writes: h.writes, lostPut: ['absent', 'exact'], lostCas: ['unchanged', 'committed'] }
}

async function capacity(make, target) {
  const exact = 'a'.repeat(limit)
  const control = make()
  expect(await control.call('/text', exact), 200, exact)
  assert.deepEqual(control.io.map(e => e.method), ['PUT', 'GET'])
  const overflow = make()
  expect(await overflow.call('/overflow', exact), 200, 'too-large')
  assert.deepEqual(overflow.io, [])

  const stops = []
  for (const [path, wire] of [['/text', exact + 'a'], ['/stage', part('wide', 0, 5000, 419).wire],
    ['/stage', part('dense', 0, 5000, 2000).wire]]) {
    const h = make()
    let outcome
    if (target === 'native') {
      outcome = 'PULSE_BODY_TOO_LARGE'
      await assert.rejects(h.call(path, wire), { code: outcome, detail: { bytes: size(wire), maxBytes: limit } })
    } else {
      const reply = await h.call(path, wire)
      if (target === 'edge') expect(reply, 413, 'Payload Too Large')
      else {
        expect(reply, 500, 'Internal Server Error')
        assert.deepEqual(reply.rejected, [['request.body.text', 'PULSE_BODY_TOO_LARGE']])
      }
      outcome = reply.status
    }
    assert.deepEqual([h.io, h.writes, h.objects.size], [[], [], 0])
    // Seed independently to probe the reader even though staging failed.
    h.objects.set('large', Buffer.from(wire))
    expect(await h.call('/read', { key: 'large', digest: digest(wire) }), 503, 'get')
    assert.deepEqual(h.io, [{ method: 'GET', key: 'large', status: 200 }])
    stops.push({ path, bytes: size(wire), outcome, coldRead: 503,
      ...(target === 'js' && { cause: 'request.body.text/PULSE_BODY_TOO_LARGE' }) })
  }
  return { overflowPut: 'too-large', stops }
}

async function pressure(make, target, key, last, batch, unit, stage) {
  const run = async count => {
    const h = make()
    h.objects.set(key, batch)
    let evidence
    if (count <= last || target === 'js') {
      const res = await h.call('/' + key, { count })
      expect(res, 200, String(count * unit))
      evidence = { count, status: 200, ...usage(res) }
    } else {
      await assert.rejects(h.call('/' + key, { count }), error => {
        assert.equal(error.code, 'PULSE_RUNTIME_MEMORY_LIMIT_EXCEEDED')
        const { bytes, values, errorStage, lastError } = error.detail
        assert.ok(bytes > 0 && bytes <= 2 ** 26 && values > 0 && values <= 2 ** 20)
        if (key === 'values') assert.equal(values, 2 ** 20)
        else assert.ok(bytes + 2 * batch.length > 2 ** 26)
        if (target === 'edge') assert.deepEqual([lastError, errorStage], [1010, stage])
        evidence = { count, code: error.code, bytes, values, errorStage }
        return true
      })
      // Fresh execution must have a new budget.
      expect(await h.call('/head'), 404, 'not-found')
    }
    assert.equal(h.io.length, count)
    assert.ok(h.io.every(e => e.method === 'GET' && e.key === key && e.status === 200))
    assert.deepEqual(h.writes, [])
    return evidence
  }
  return [await run(last), await run(last + 1)]
}

export async function exercise(dir, target) {
  const make = () => host(dir, target)
  return {
    target,
    editions: [
      await edition(make(), 'compact', 300, 5000),
      await edition(make(), 'limit', 418, 5000, limit - 2095232),
      await edition(make(), 'dense', 2000, 900),
    ],
    replay: await replay(make()),
    capacity: await capacity(make, target),
    bytes: await pressure(make, target, 'pressure', 15, Buffer.alloc(limit, 97), limit, 172),
    values: await pressure(make, target, 'values', 34,
      Buffer.from(JSON.stringify({ items: Array(10000).fill(1) })), 10000, 173),
  }
}

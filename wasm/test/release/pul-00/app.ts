import { Pulse } from '@pulse-compute/pulse'
import { s3 } from '@pulse-compute/s3'
import type { Part, Publication, Ref, Pressure, Values } from './schemas.js'

const app = new Pulse({ auto: true })

app.post('/stage', async ctx => {
  const source = await ctx.req.text()
  const part = ctx.decodeJson<Part>(source, 'proof.Part')
  const wire = ctx.encodeJson(part, 'proof.Part')
  if (wire !== source) return ctx.text('codec', { status: 422 })
  const put = await s3.putText(ctx, 'writer', part.key, wire, { ifNoneMatch: '*' })
  if (put.status === 'not-stored' && put.httpStatus !== 412) return ctx.text('put', { status: 503 })
  const read = await s3.getText(ctx, 'reader', part.key)
  if (read.status !== 'found') return ctx.text('readback', { status: 503 })
  if (read.text !== wire) return ctx.text('mismatch', { status: 409 })
  if (put.status === 'stored' && (put.sha256 !== read.sha256 || put.byteLength !== read.byteLength)) {
    return ctx.text('receipt', { status: 409 })
  }
  return ctx.text(read.sha256)
})

app.post('/publish', async ctx => {
  const source = await ctx.req.text()
  const command = ctx.decodeJson<Publication>(source, 'proof.Publication')
  const parts = command.manifest.parts
  if (parts.length < 1 || parts.length > 6) return ctx.text('parts', { status: 422 })
  for (let i = 0; i < 6 && i < parts.length; i++) {
    const read = await s3.getText(ctx, 'reader', parts[i].key)
    if (read.status !== 'found' || read.sha256 !== parts[i].digest) return ctx.text('incomplete', { status: 409 })
  }
  const wire = ctx.encodeJson(command.manifest, 'proof.Manifest')
  const heads = ctx.kv<{ wire: string }>('heads')
  if (command.expected === '') {
    const first = await heads.insertIfAbsent('head', { wire })
    return ctx.text(first.status)
  }
  const next = await heads.compareAndSwap('head', command.expected, { wire })
  return ctx.text(next.status)
})

app.post('/head', async ctx => {
  const head = await ctx.kv<{ wire: string }>('heads').getVersioned('head')
  if (head.status !== 'found') return ctx.text(head.status, { status: 404 })
  return ctx.text(ctx.encodeJson({ generation: head.generation, wire: head.value.wire }, 'proof.Head'))
})

app.post('/read', async ctx => {
  const source = await ctx.req.text()
  const ref = ctx.decodeJson<Ref>(source, 'proof.Ref')
  const read = await s3.getText(ctx, 'reader', ref.key)
  if (read.status !== 'found') return ctx.text('get', { status: 503 })
  if (read.sha256 !== ref.digest) return ctx.text('mismatch', { status: 409 })
  const body = ctx.decodeJson<Part>(read.text, 'proof.Part')
  return ctx.text(ctx.encodeJson(body, 'proof.Part'))
})

// Isolate the provider text ceiling from schema and edition logic.
app.post('/text', async ctx => {
  const body = await ctx.req.text()
  const put = await s3.putText(ctx, 'writer', 'control', body, { ifNoneMatch: '*' })
  if (put.status !== 'stored') return ctx.text(put.status, { status: 413 })
  const read = await s3.getText(ctx, 'reader', 'control')
  if (read.status !== 'found') return ctx.text('get', { status: 503 })
  return ctx.text(read.text)
})

app.post('/pressure', async ctx => {
  const source = await ctx.req.text()
  const input = ctx.decodeJson<Pressure>(source, 'proof.Pressure')
  let total = 0
  for (let i = 0; i < 64 && i < input.count; i++) {
    const read = await s3.getText(ctx, 'reader', 'pressure')
    if (read.status !== 'found') return ctx.text('get', { status: 503 })
    total += read.byteLength
  }
  return ctx.text('' + total)
})

// Grow the value count without large strings.
app.post('/values', async ctx => {
  const source = await ctx.req.text()
  const input = ctx.decodeJson<Pressure>(source, 'proof.Pressure')
  let total = 0
  for (let i = 0; i < 64 && i < input.count; i++) {
    const read = await s3.getText(ctx, 'reader', 'values')
    if (read.status !== 'found') return ctx.text('get', { status: 503 })
    const batch = ctx.decodeJson<Values>(read.text, 'proof.Values')
    total += batch.items.length
  }
  return ctx.text('' + total)
})

// Grow the object past the limit only after the request has been admitted.
app.post('/overflow', async ctx => {
  const source = await ctx.req.text()
  const put = await s3.putText(ctx, 'writer', 'overflow', source + 'x', { ifNoneMatch: '*' })
  if (put.status === 'not-stored') return ctx.text(put.reason)
  return ctx.text(put.status)
})

export default app

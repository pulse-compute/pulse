import { Pulse } from '@pulse-compute/pulse'

const app = new Pulse({ auto: true })
app.post('/echo', async ctx => {
  const body = await ctx.req.text()
  return ctx.text(body)
})
export default app

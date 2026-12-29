import { Pulse } from '@pulse-compute/pulse'
import { s3 } from '@pulse-compute/s3'
const app = new Pulse({auto:true})
app.post('/sign',async ctx=>{
  const input=await ctx.req.json<{key:string; byteLength:number; contentType:string; sha256:string}>()
  const result=await s3.signUpload(ctx,'objects',input.key,{byteLength:input.byteLength,contentType:input.contentType,sha256:input.sha256})
  return ctx.json(result)
})
app.post('/head',async ctx=>{
  const result=await s3.head(ctx,'objects','stage/one')
  return ctx.json(result)
})
app.post('/copy',async ctx=>{
  const input=await ctx.req.json<{source:string; tag:string}>()
  const result=await s3.copyObject(ctx,'objects','objects/new',{source:input.source,copySourceIfMatch:input.tag})
  return ctx.json(result)
})
app.post('/prefix',async ctx=>{
  const input=await ctx.req.json<{byteLength:number; limit:number}>()
  const result=await s3.readPrefix(ctx,'objects','objects/new',{byteLength:input.byteLength,limit:input.limit})
  return ctx.json(result)
})
app.post('/list',async ctx=>{
  const result=await s3.list(ctx,'objects',{maxKeys:1})
  return ctx.json(result)
})
app.post('/delete',async ctx=>{
  const result=await s3.delete(ctx,'objects','objects/new')
  return ctx.json(result)
})
app.post('/delete-pair',async ctx=>{
  const first=await s3.delete(ctx,'objects','first')
  const second=await s3.delete(ctx,'objects','second')
  return ctx.json({first,second})
})
app.post('/get',async ctx=>{
  const result=await s3.getText(ctx,'objects','objects/new')
  return ctx.json(result)
})
app.post('/put',async ctx=>{
  const result=await s3.putText(ctx,'objects','objects/new','hello',{ifNoneMatch:'*'})
  return ctx.json(result)
})
export default app

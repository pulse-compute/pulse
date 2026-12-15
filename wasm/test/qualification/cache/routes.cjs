'use strict';
// Pins reviewed against each private fixture's lookup + fill, including runtime.
const pins = {
  transaction:'6e7616ae21652dc0bfda55cfbfd842473fea01348f43104d1535076f53df3dc1',
  simple:'213ac5533a7a9d90c4753572ab55dca59097a81241586d1d4e0d68e1d5fb1093'
};
const origin = 'https://origin.test';
const names = {transaction:'@outside/cache-fixture',simple:'@outside/simple-fixture'};
const policy = stage => `ctx.fetch('${origin}/${stage}',{headers:{'x-access':ctx.req.header('x-access')}})`;
const recheck = `
    const checked = await ${policy('verify')};
    if (checked.status !== 200) return ctx.text('denied',{status:403});
    if (checked.header('x-winner') !== key) return ctx.text('changed',{status:409});`;

// Synthetic publication has exactly one valid byte string per authoritative
// key. Check the entire string, including revision and representation.
function route(id) {
  const cached = !!pins[id];
  const lookup = `
  const found = await lookup(ctx,key);
  if (found.status === 'hit') {
    ${recheck}
    if (found.text !== expected) return ctx.text('invalid',{status:502});
    return ctx.text(found.text);
  }
  if (found.status !== 'miss') return ctx.text('lookup failed',{status:503});`;
  const fill = `
  const saved = await fill(ctx,key,${id==='transaction'?'found.claim,':''}text,2);
  if (saved.status !== 'filled') return ctx.text('fill failed',{status:503});`;
  const live = `
  const {a,b,c,d} = await ctx.parallel({
    a:ctx.fetch('${origin}/a').text(), b:ctx.fetch('${origin}/b').text(),
    c:ctx.fetch('${origin}/c').text(), d:ctx.fetch('${origin}/d').text()
  });
  const text = a+b+c+d;`;
  const prepared = `
  const text = await ctx.fetch('${origin}/value').text();`;
  return `${cached ? "import {lookup,fill} from '"+names[id]+"';" : ''}
import {Router} from '@pulse-compute/runtime';
const app = new Router();
app.get('/${id}',async ctx=>{
  const current = await ${policy('current')};
  if (current.status !== 200) return ctx.text('denied',{status:403});
  const key = '' + (current.header('x-winner') || '');
  if (!key) return ctx.text('denied',{status:403});
  const expected = 'edition·' + key + '·✓';
  ${cached?lookup:''}
  ${id==='live'?live:prepared}
  if (text !== expected) return ctx.text('invalid',{status:502});
  ${recheck}
  ${cached?fill:''}
  return ctx.text(text);
});
export default app;`;
}
function config(id) {
  const bindings = {backends:{[origin]:'origin'},returningSha256:pins[id]};
  const fastly = ['bare','unused-cache'].includes(id)
    ? {bindings:{backends:{edge:'terminal_origin'}},build:{name:'terminal-qualification'}}
    : {bindings,maxDurationMs:1000,build:{name:'returning-proof'}};
  const profile = {host:'fastly',target:'native',outDir:'out',fastly};
  return "import {defineConfig} from '@pulse-compute/pulse';export default defineConfig((scope)=> ("+
    JSON.stringify({pulse:{entry:'app.ts',defaultProfile:'local',strict:true},local:profile})+"));";
}
module.exports = {pins,names,origin,route,config};

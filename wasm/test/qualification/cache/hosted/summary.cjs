'use strict';
const {schedule}=require('./hosted.cjs');
const {classify}=require('./matrix.cjs');
function group(samples) {
  if (!samples.length) return null;
  const ms=samples.map(x=>x.ms).sort((a,b)=>a-b);
  return {clients:ms.length,p50Ms:ms[Math.ceil(ms.length*.5)-1],p95Ms:ms[Math.ceil(ms.length*.95)-1],
    status:Object.fromEntries([...new Set(samples.map(s=>s.status))].map(code=>[code,samples.filter(s=>s.status===code).length])),
    exact:samples.filter(s=>s.answer==='match').length};
}
function count(events) {
  const current=events.filter(e=>e.op==='current');
  const verify=events.filter(e=>e.op==='verify');
  return {current:current.length,verify:verify.length,content:events.length-current.length-verify.length};
}
function summary(report,events) {
  const output={lane:report.lane,digest:report.digest,completed:report.cases.length,issues:[],roles:{}};
  const planned=schedule();
  if (report.cases.length!==planned.length || report.cases.some((r,i)=>
    ['id','role','phase','mode','n','repeat'].some(k=>r[k]!==planned[i][k]))) output.issues.push('incomplete');
  for (const row of report.cases){
    const {role,phase,id}=row;
    const issue=what=>output.issues.push(id+' '+what);
    if(row.failure){issue('driver');continue;}
    const rows=events[id]||[];
    const first=e=>e.client==='xx'?e.at<row.boundary:Number(e.client)<row.n;
    row.firstOrigin=count(rows.filter(first));
    row.repeatOrigin=count(rows.filter(e=>!first(e)));
    const content=rows.filter(e=>e.client==='xx');
    if (content.some(e=>role==='live'?!/^[abcd]$/.test(e.op):e.op!=='value')) issue('origin-route');
    if (row.mode==='wait'||row.mode==='follower') {
      const start=client=>rows.find(e=>e.op==='current' && e.client===client)?.at;
      const read=content[0]?.at;
      const overlap=row.mode==='wait'?start('01')<start('00') && start('00')<=read && read<start('01')+550:
        start('00')<=read && read<start('01') && start('01')<read+450;
      if (!overlap) issue('overlap-unconfirmed');
    }
    if(row.errors) issue('response');
    if(row.exposure) issue('unsafe');
    row.comparable=classify([...row.first,...row.next])==='single';
    if(!row.comparable) issue('mixed-or-missing-pop');
    const current=rows.filter(e=>e.op==='current').map(e=>e.client).sort();
    const clients=[...row.first,...row.next].map((_,i)=>String(i).padStart(2,'0'));
    if (JSON.stringify(current)!==JSON.stringify(clients)) issue('policy-coverage');
    const verify=rows.filter(e=>e.op==='verify').map(e=>e.client).sort();
    const wanted=['deny','corrupt','interrupt'].includes(row.mode)?[]:row.mode==='wait'?['00']:clients;
    if (JSON.stringify(verify)!==JSON.stringify(wanted)) issue('recheck-coverage');
    row.policyComplete=JSON.stringify(current)===JSON.stringify(clients) &&
      JSON.stringify(verify)===JSON.stringify(wanted);
    const cached=role==='transaction'||role==='simple';
    if(row.phase==='denied' && (row.firstOrigin.content || row.firstOrigin.verify)) issue('denied-work');
    if(cached && row.repeatOrigin.content) issue('repeat-origin-read');
    if(cached && phase!=='denied' && row.firstOrigin.content!==1 &&
      !(phase==='rollback' && row.firstOrigin.content===0) && !phase.startsWith('cold-'))
      issue('unexpected-origin-count');
    if(phase.startsWith('cold-') && (row.firstOrigin.content<1 || row.firstOrigin.content>12 ||
      role==='transaction' && row.firstOrigin.content!==1)) issue('collapse');
    if(role==='live' && phase!=='denied' && [...'abcd'].some(op=>
      content.filter(e=>e.op===op).length!==clients.length)) issue('fragment-coverage');
    if(!cached && phase!=='denied' && content.length!==
      clients.length*(role==='live'?4:1)) issue('baseline-reads');
  }
  for(const role of ['live','prepared','simple','transaction']){
    const cases=report.cases.filter(r=>r.role===role && !r.failure);
    const cold=cases.filter(r=>r.phase.startsWith('cold-'));
    const single=cold.filter(r=>r.comparable);
    const healthy=single.filter(r=>r.policyComplete && r.first.length===12 && r.first.every(s=>s.status===200 && s.answer==='match')
      && r.firstOrigin.current===12 && r.firstOrigin.verify===12);
    const totals=which=>Object.fromEntries(['content','current','verify'].map(k=>[k,
      single.reduce((n,r)=>n+r[which][k],0)]));
    output.roles[role]={responses:group(cases.flatMap(r=>[...r.first,...r.next])),
      errors:cases.reduce((s,r)=>s+r.errors,0),postPublish:group(cases.filter(r=>r.phase==='published').flatMap(r=>r.first)),
      delayed:group(cases.filter(r=>r.phase==='delayed').flatMap(r=>r.first)),
      ...(cold.length?{cold:{...group(single.flatMap(r=>r.first)),...totals('firstOrigin'),
        readsByBurst:single.map(r=>r.firstOrigin.content),healthy:healthy.length,
        healthyWithOneRead:healthy.filter(r=>r.firstOrigin.content===1).length,
        excluded:cold.filter(r=>!r.comparable).map(r=>r.id)},
        warm:{...group(single.flatMap(r=>r.next)),...totals('repeatOrigin')}}:{})};
  }
  // A passing measurement cannot lift the independent CACHE-03B deadline gate.
  output.qualification=output.issues.length?'failed':'observed';
  output.promotion='no-go';
  return output;
}
module.exports={summary,group,count};

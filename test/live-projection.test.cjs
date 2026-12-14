'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {Store, hash} = require('../src/core.cjs');
const {PatternBook} = require('../src/pattern-book.cjs');
const {buildProjection} = require('../src/live-projection.cjs');
const {ProjectionWorker} = require('../src/projection-worker.cjs');
const {apply, updateFor} = require('../media/view-update.js');
const now = Date.now() - 86400000;
const fixture = Array.from({length:5500}, (_, i) => ({
  provider:'codex', account:hash('projection fixture'), plan:i < 4200 ? 'pro' : 'plus', v:1,
  time:now + i * 1000, creditBalance:20000-i, windows:{five:{used:i%100, reset:now+(Math.floor(i/100)+1)*100000}, week:{used:i/100,reset:now+604800000}}
}));
test('warm projection matches full computation across batch and thinning boundaries, edits and input changes', async t => {
  const worker = new ProjectionWorker(); t.after(() => worker.dispose());
  const book = new PatternBook('.'); book.configure([],90);
  const o = {forecastKey:'fixture', enabled:false, forecastOptions:{patternDays:0}, gap:3600000, analysisEnabled:false, capacities:[]};
  async function verify(rows) {
    book.configure(o.capacities,90);
    const result = await worker.compute(rows,book,o);
    assert.deepEqual(result.data, buildProjection(rows,book,{...o,conversion:null}).data);
    Object.assign(book,result.book);
  }
  for (const size of [255,256,257,2048,5500,5499]) await verify(fixture.slice(0,size));
  await verify([...fixture.slice(2), {...fixture.at(-1), time:fixture.at(-1).time+1}]);
  const rows = fixture.slice();
  rows[1040] = {...rows[1040],creditBalance:9999};
  await verify(rows.slice()); rows.splice(502,1); await verify(rows.slice());
  o.gap = 800; await verify(rows.slice());
  o.capacities = [{provider:'codex',account:rows[0].account,plan:'pro',time:now,window:'five',mult:5}];
  await verify(rows.slice());
  await verify([...rows,{...rows.at(-1),account:hash('another account'),time:rows.at(-1).time+1}]);
});
test('forecast inputs stay on the projection worker until requested and superseded generations expire', async t => {
  const w = new ProjectionWorker(); t.after(()=>w.dispose());
  const book=new PatternBook('.'); book.configure([],90);
  const rows=fixture.slice(0,600), o={enabled:true,forecastKey:'forecast',forecastOptions:{patternDays:21},gap:3600000,capacities:[]};
  const full=buildProjection(rows,newBook(),o);
  function newBook(){const value=new PatternBook('.');value.configure([],90);return value;}
  const first=await w.compute(rows,book,o); Object.assign(book, first.book);
  assert.deepEqual(first.data,full.data);
  const previewOptions = {now:rows.at(-1).time, dark:true};
  assert.deepEqual(await w.preview(first.forecastInput.generation,previewOptions),
    require('../src/hover.cjs').preview(rows,{...previewOptions,projection:full.data}));
  assert.deepEqual(await w.training(first.forecastInput.generation),full.forecastInput);
  await w.compute(rows.slice(0,599),book,o);
  assert.equal(await w.training(first.forecastInput.generation),null);
  assert.equal(await w.preview(first.forecastInput.generation,previewOptions),null);
});
test('rewriting a history prefix and growing the same inode refreshes all affected observations',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'atlas-rewrite-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const store=new Store(dir), file=path.join(dir,'history.jsonl');
  const text=rows=>rows.map(row=>JSON.stringify(row)+'\n').join('');
  await fs.writeFile(file,text(fixture.slice(0,2)));await store.read();
  const updated={...fixture[0],creditBalance:5};
  await fs.writeFile(file,text([updated,fixture[1],fixture[2]]));
  assert.deepEqual(await store.read(),await new Store(dir).read());
  await fs.unlink(file);assert.equal((await store.read()).length,0);
});
test('view deltas apply truncation, provider deletion and replacement, rejecting missing or obsolete bases',()=>{
  const old={type:'data',revision:3,data:{codex:{windows:{five:fixture.slice(0,3),week:[]},ledger:[]},claude:{windows:{five:[],week:[]},ledger:[]}}};
  let revision=4;
  for(const rows of [fixture.slice(0,2),[],fixture.slice(5,8)]) {
    const next={type:'data',revision:revision++,data:{codex:{windows:{five:rows,week:[]},ledger:[]}}};
    const patch=updateFor(next,old.data,old.revision);
    assert.deepEqual(apply(old,patch),next);
    assert.equal(apply({...old,revision:2},patch),null);
    const newer={...old,revision:42};assert.equal(apply(newer,patch),newer);
    assert.deepEqual(apply(old,updateFor(next,null,null)),next);
  }
});
test('a correction inside the same quarter invalidates cached forecast pattern cells', () => {
  const {project} = require('../src/core.cjs');
  const start = Math.floor(now/900000)*900000;
  const rows=Array.from({length:65},(_,i)=>({...fixture[0],time:start+i*60000,windows:{week:{used:i,reset:start+604800000},five:null}}));
  const book=new PatternBook('.');book.configure([],90);
  const apply=values=>book.update('codex',values,project(values).codex.windows);
  apply(rows);
  const changed=rows.map((r,i)=>i>=15 && i<30 ? {...r,windows:{...r.windows,week:{...r.windows.week,used:Math.min(20,i)}}}:r);
  apply(changed);
  const fresh=new PatternBook('.');fresh.configure([],90);fresh.update('codex',changed,project(changed).codex.windows);
  assert.deepEqual(book.scopes,fresh.scopes);
});
test('large webview messages remain bounded and a missing chunk never exposes a partial chart',()=>{
  const {messages, receiver}=require('../media/view-update.js');
  const next={type:'data',revision:10,data:{codex:{windows:{five:fixture.slice(0,600),week:[]},ledger:[]}}};
  const parts=[...messages(updateFor(next,null,null),1)], receive=receiver();
  assert.ok(parts.filter(p=>p.rows).every(p=>p.rows.length<=256));
  const copy=p=>structuredClone(p);
  assert.equal(receive(copy(parts[0])),undefined);
  assert.equal(receive(copy(parts[2])),null);
  for(const part of parts.slice(0,-1)) assert.equal(receive(copy(part)),undefined);
  assert.deepEqual(apply({data:{}},receive(copy(parts.at(-1)))),next);
});
test('negotiated deltas omit stable headers and series while retaining deletions and in-place status changes', () => {
  const {deltaState, messages, receiver} = require('../media/view-update.js');
  const row = {time:1}, status = {message:'pending'};
  const old = {type:'data', revision:1, now:10, count:9, optional:true, data:{
    codex:{windows:{five:[row], week:[row]}, ledger:[], status, forecast:{five:{eta:42}}},
    claude:{windows:{five:[],week:[]},ledger:[],status:{message:'ok'}},
    antigravity:{windows:{},ledger:[]}
  }};
  const state = deltaState(old);
  const received = structuredClone(old);
  status.message = 'ok';
  const {optional, ...header} = old;
  const next = {...header, revision:2, now:11, data:{claude:old.data.claude, codex:{...old.data.codex,
    windows:{five:[row, ...fixture.slice(0,600)], week:[row]}, status}}};
  delete next.data.codex.forecast;
  const wire = updateFor(next, state, 1, deltaState(next));
  assert.deepEqual(wire.header, {revision:2,now:11});
  assert.deepEqual(Object.keys(wire.providers), ['codex']);
  assert.deepEqual(Object.keys(wire.providers.codex.fields), ['five']);
  assert.deepEqual(wire.providers.codex.header, {status:{message:'ok'}});
  const receive = receiver();
  let result;
  for (const m of messages(wire, 5)) result = receive(structuredClone(m));
  const actual = apply(received, result);
  assert.deepEqual(actual, next);
  assert.equal(actual.data.claude, received.data.claude);
});

test('empty calibration and its removal match full history across a new debit', () => {
  const rows = fixture.slice(0, 32), cache = {}, book = new PatternBook('.');
  const model = {cohorts:[], paidThrough:{codex:{account:rows[0].account, time:rows.at(-1).time}}};
  const options = {enabled:false, capacities:[], gap:3600000, forecastOptions:{patternDays:0}};
  for (const [history, conversion] of [[rows,null],[rows,model],[fixture.slice(0,33),model],[fixture.slice(0,33),null]]) {
    const params = {...options,conversion};
    assert.deepEqual(buildProjection(history,book,params,cache).data, buildProjection(history,book,params).data);
  }
});

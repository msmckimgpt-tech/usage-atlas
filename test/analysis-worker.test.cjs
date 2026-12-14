'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {queryAnalysis} = require('../src/analysis-worker.cjs');
const {analyze} = require('../src/analytics.cjs');
const {hash} = require('../src/core.cjs');
function fixture(provider) {
  const now = Date.now(), account = hash('worker-fixture');
  return {
      provider
    , account
    , window: 'week'
    , now
    , start: now - 5000
    , end: now
    , cursorTime: now - 1500
    , calls: [{id: 'response-1', provider, account, homeKey: hash('worker-home'), sessionId: 'session-1', turnId: 'turn-1', project: 'fixture', time: now - 1500, startedAt: now - 2000, completedAt: now - 1500, completionState: 'completed', model: provider === 'codex' ? 'gpt-6.1-sol' : 'claude-opus-5-5', effort: 'high', mode: 'Standard', input: 1000, cached: 100, cacheWrite5m: 0, cacheWrite1h: 0, output: 100, reasoning: provider === 'codex' ? 10 : null}]
    , records: [0, 1].map(i => ({v: 1, provider, account, time: now - (i ? 1000 : 3000), plan: 'fixture', source: 'import', windows: {five: null, week: {used: i ? 11 : 10, reset: now + 86400000}}}))
  };
}
test('isolated analysis preserves the exact provider report without mutating source observations', async () => {
  for (const provider of ['codex', 'claude']) {
    const input = fixture(provider), original = structuredClone(input);
    assert.deepEqual(await queryAnalysis(input, {threshold: 0}), analyze(input));
    assert.deepEqual(input, original);
  }
});
test('closing or superseding a detail request cancels the owned analysis worker', async () => {
  const controller = new AbortController();
  const operation = queryAnalysis(fixture('codex'), {threshold: 0, signal: controller.signal});
  controller.abort(); await assert.rejects(operation, error => error.code === 'ABORT_ERR');
  await assert.rejects(queryAnalysis(fixture('claude'), {signal: controller.signal}), error => error.code === 'ABORT_ERR');
});

test('a warmed conversion worker accepts appended rows and invalidates a corrected prefix', async () => {
  const {warmAnalysis, workers} = require('../src/analysis-worker.cjs');
  const {scopeKey, buildConversion} = require('../src/credit-conversion.cjs');
  const input = fixture('codex'), first = input.records[0];
  const records = Array.from({length:512}, (_,i) => ({...first, time:first.time - 512 + i, creditBalance:600-i}));
  try {
    for (const correction of [false, true]) {
      await warmAnalysis(records, scopeKey([], []));
      const current = [...records, {...records.at(-1), time:input.now}];
      if (correction) current[200] = {...current[200], creditBalance:555};
      const request = {...input, records:current, operation:'conversion'};
      assert.deepEqual(await queryAnalysis(request), buildConversion(request));
    }
  } finally {workers.dispose();}
});

test('worker-to-worker warm input remains exact through a rolling history and a corrected row', async () => {
  const {ProjectionWorker} = require('../src/projection-worker.cjs');
  const {PatternBook} = require('../src/pattern-book.cjs');
  const {warmAnalysis, workers} = require('../src/analysis-worker.cjs');
  const {buildConversion, scopeKey} = require('../src/credit-conversion.cjs');
  const input = fixture('codex'), first = input.records[0];
  const records = Array.from({length:600}, (_,i) => ({...first,time:first.time-600+i,creditBalance:800-i}));
  const projection = new ProjectionWorker(), book = new PatternBook('.');
  book.configure([],90);
  try {
    await projection.compute(records,book,{enabled:false,forecastKey:'test',forecastOptions:{patternDays:0},gap:3600000,capacities:[]});
    const transfer = warmAnalysis(records,scopeKey([],[]),projection);
    const current = records.slice(2);
    current[150] = {...current[150],creditBalance:500};
    const request = {...input,operation:'conversion',records:current};
    assert.deepEqual(await queryAnalysis(request),buildConversion(request));
    await transfer;
  } finally {projection.dispose(); workers.dispose();}
});

test('partial warm transfer can be cancelled and fresh conversion bytes include the durable history stamp', {timeout:10000}, async () => {
  const {MessageChannel} = require('node:worker_threads');
  const {warmAnalysis, workers} = require('../src/analysis-worker.cjs');
  const {scopeKey,buildConversion} = require('../src/credit-conversion.cjs');
  const input = fixture('codex'), row = input.records[0];
  const records = Array.from({length:256},(_,i) => ({...row,time:row.time-256+i}));
  const params = {...input,operation:'conversion',records};
  const channels = new MessageChannel(), controller = new AbortController();
  try {
    const warming = warmAnalysis(records,scopeKey([],[]),{rowSource:() => channels.port1});
    channels.port2.postMessage(records.slice(0,8));
    const query = queryAnalysis(params,{signal:controller.signal});
    controller.abort();
    await assert.rejects(query,{code:'ABORT_ERR'});
    await warming;
    const bytes = await queryAnalysis(params,{encodeConversion:true,historyStamp:'test-stamp'});
    assert.deepEqual(JSON.parse(bytes),JSON.parse(JSON.stringify({...buildConversion(params),historyStamp:'test-stamp'})));
  } finally {channels.port2.close(); workers.dispose();}
});

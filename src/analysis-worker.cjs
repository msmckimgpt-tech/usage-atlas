'use strict';
const {isMainThread, parentPort, MessageChannel} = require('node:worker_threads');
const {setImmediate: yieldTurn} = require('node:timers/promises');
const {MaintenanceWorker} = require('./maintenance-worker.cjs');
const workers = new MaintenanceWorker(__filename, {maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 16, stackSizeMb: 4});
const analyze = (data, prefix) => data.operation === 'conversion' ? require('./credit-conversion.cjs').buildConversion(data, prefix) : require('./analytics.cjs').analyze(data);
const cancelled = () => Object.assign(new Error('상세 분석이 취소되었습니다.'), {code: 'ABORT_ERR'});
const warmed = new WeakMap();
async function warmAnalysis(records, scope, projection) {
  const worker = workers.warm();
  if (!worker || warmed.has(worker)) return;
  const sent = {records, count:0};
  warmed.set(worker, sent);
  try {
    const source = projection?.rowSource(records);
    if (source) {
      const {port1, port2} = new MessageChannel();
      sent.transfer = new Promise(resolve => {
        port1.once('message', count => {sent.count = count; resolve(); port1.close();});
        port1.once('close', resolve);
      });
      worker.postMessage({source, scope, count:records.length, receipt:port2}, [source, port2]);
      return await sent.transfer;
    }
    await yieldTurn();
    if (workers.idle !== worker) return;
    worker.postMessage({warm:true, scope, count:records.length});
    while (sent.count < records.length && workers.idle === worker) {
      const batch = records.slice(sent.count, sent.count + 128);
      worker.postMessage({name:'records', rows:batch, warm:true});
      sent.count += batch.length;
      await yieldTurn();
    }
  } catch {if (workers.idle === worker) workers.dispose();}
}
async function queryAnalysis(data, {signal, deadlineMs = 10000, threshold = 128, encodeConversion = false, historyStamp = null} = {}) {
  if (signal?.aborted) throw cancelled();
  if ((data.calls?.length || 0) <= threshold && (data.records?.length || 0) <= 128) return encodeConversion ? JSON.stringify({...analyze(data), historyStamp}) : analyze(data);
  return new Promise((resolve, reject) => {
    const worker = workers.take();
    let settled = false;
    const finish = (error, value) => {
      if (settled) return; settled = true;
      clearTimeout(timeout); signal?.removeEventListener('abort', abort);
      worker.terminate().catch(() => {});
      error ? reject(error) : resolve(value);
    };
    const abort = () => finish(cancelled());
    const timeout = setTimeout(() => finish(new Error('상세 분석 시간 제한에 도달했습니다. 기간이나 조건을 좁혀 다시 조회하세요.')), deadlineMs);
    signal?.addEventListener('abort', abort, {once: true});
    worker.once('message', result => result.error ? finish(new Error(result.error)) : finish(null, result.data));
    worker.once('error', () => finish(new Error('상세 분석 작업을 완료하지 못했습니다. 기간을 좁혀 다시 조회하세요.')));
    worker.once('exit', code => {if (!settled) finish(new Error(`상세 분석 작업이 종료되었습니다 (${code}).`));});
    async function send() {
      const {records, calls, ...options} = data;
      const cached = warmed.get(worker);
      let common = 0;
      if (cached) {
        await cached.transfer;
        if (settled) return;
        while (common < cached.count && records?.[common] === cached.records[common]) common++;
        worker.postMessage({truncate:common});
      }
      for (const [name, rows] of Object.entries({records, calls})) {
        for (let i = name === 'records' ? common : 0; i < (rows?.length || 0); i += 128) {
          if (settled) return;
          worker.postMessage({name, rows:rows.slice(i,i+128)});
          if ((i - (name === 'records' ? common : 0)) % 512 === 0) await yieldTurn();
        }
      }
      if (!settled) worker.postMessage({options, encodeConversion, historyStamp});
    }
    if (signal?.aborted) abort(); else send().catch(finish);
  });
}
if (!isMainThread && require.main === module) {
  const {warmEvidence, extendEvidence} = require('./credit-conversion.cjs');
  let prefix;
  const data = {records:[], calls:[]};
  parentPort.on('message', m => {
    if (m.source) {
      prefix = warmEvidence(m.scope, m.count);
      m.source.on('message', rows => {
        if (rows) {
          data.records.push(...rows);
          extendEvidence(prefix, rows);
        }
      });
      m.source.once('close', () => {
        m.receipt.postMessage(data.records.length);
        m.receipt.close();
      });
      return;
    }
    if (m.warm && !m.rows) {prefix = warmEvidence(m.scope, m.count); return;}
    if (m.truncate !== undefined) {
      data.records.length = m.truncate;
      if (prefix && prefix.count > m.truncate) prefix = undefined;
      return;
    }
    if (m.rows) {
      data[m.name].push(...m.rows);
      if (m.warm) extendEvidence(prefix, m.rows);
      return;
    }
    try {
      const value = analyze({...m.options, ...data}, prefix);
      parentPort.postMessage({data:m.encodeConversion ? JSON.stringify({...value, historyStamp:m.historyStamp}) : value});
    }
    catch {parentPort.postMessage({error: '상세 분석을 완료하지 못했습니다. 기간과 필터를 확인하세요.'});}
  });
}
module.exports = {queryAnalysis, warmAnalysis, workers};

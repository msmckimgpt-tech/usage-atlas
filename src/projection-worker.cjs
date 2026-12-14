'use strict';
const {Worker, isMainThread, parentPort, MessageChannel} = require('node:worker_threads');
const {setImmediate: yieldTurn} = require('node:timers/promises');
const {PatternBook} = require('./pattern-book.cjs');
const {validConversion, scopeKey, matchesConversionSource} = require('./credit-conversion.cjs');
const {buildProjection} = require('./live-projection.cjs');

const batch = 256;
function* bookParts(book, resultOnly = false) {
  const {scopes, ...fields} = book;
  yield {type: 'book', fields: resultOnly ? {revision:book.revision, dirty:book.dirty, anchors:book.anchors} : fields};
  for (const [key, group] of scopes) {
    yield {type: 'scope', key, scope: group.scope};
    let cells = [];
    for (const pair of group.cells) {
      cells.push(pair);
      if (cells.length === batch) {yield {type: 'cells', key, cells}; cells = [];}
    }
    if (cells.length) yield {type: 'cells', key, cells};
  }
}
function receiveBook(book, m) {
  if (m.type === 'book') Object.assign(book, m.fields, {scopes: new Map()});
  else if (m.type === 'scope') book.scopes.set(m.key, {scope: m.scope, cells: new Map()});
  else if (m.type === 'cells') {
    const {cells} = book.scopes.get(m.key);
    for (const [time, cell] of m.cells) cells.set(time, cell);
  } else return false;
  return true;
}

class ProjectionWorker {
  constructor() {this.generation = 0;}
  rowSource(records) {
    if (this.job || !this.worker || this.rows !== records) return;
    const {port1, port2} = new MessageChannel();
    this.worker.postMessage({type:'rowSource', generation:this.generation, port:port2}, [port2]);
    return port1;
  }
  training(generation) {return this.request('training', generation);}
  preview(generation, options) {return this.request('preview', generation, options);}
  async request(type, generation, options) {
    if (!this.worker || this.generation !== generation) return null;
    const {port1, port2} = new MessageChannel();
    try {
      const reply = new Promise((resolve, reject) => {
        port1.once('message', resolve);
        port1.once('close', () => reject(new Error('Projection worker stopped during '+type)));
      });
      reply.catch(() => {});
      this.worker.postMessage({type, generation, options, port:port2}, [port2]);
      return await reply;
    } finally {port1.close(); port2.close();}
  }
  async compute(records, book, options, encodedModel) {
    if (this.job) throw new Error('Concurrent projection request');
    if (!this.worker) {
      const worker = this.worker = new Worker(__filename, {execArgv: []});
      const failed = error => {if (this.worker === worker) this.dispose(error);};
      worker.on('error', failed);
      worker.on('exit', code => failed(new Error('Projection worker exited ' + code)));
    }
    const baseRevision = book.revision, baseScopes = book.scopes;
    const worker = this.worker, result = {data: {}, book: {}};
    const answer = new Promise((resolve, reject) => {this.job = {resolve,reject};});
    // A worker may exit while a large input is being sent.
    answer.catch(() => {});
    const receive = m => {
      if (receiveBook(result.book, m)) return;
      if (m.type === 'anchors') result.book.anchors = m.value;
      else if (m.type === 'reuse') result.data[m.id] = this.previous[m.id];
      else if (m.type === 'provider') result.data[m.id] = {...m.header, windows: {five: [], week: []}, ledger: [], ...(m.hasEvents ? {events: []} : {})};
      else if (m.type === 'prefix') {
        const provider = result.data[m.id], previous = this.previous?.[m.id];
        const target = m.field in provider.windows ? provider.windows : provider;
        const rows = previous?.windows[m.field] || previous?.[m.field] || [];
        target[m.field] = m.all ? rows : rows.slice(0, m.count);
      }
      else if (m.type === 'points') {
        const p = result.data[m.id];
        (p.windows[m.field] || p[m.field]).push(...m.rows);
      } else if (m.type === 'end') this.job?.resolve(Object.assign(result, m.value));
      else if (m.type === 'error') this.job?.reject(new Error(m.message));
    };
    worker.on('message', receive);
    try {
      let from = 0;
      if (this.rows === records) from = records.length;
      let drop = 0;
      if (this.rows && this.rows !== records && records.length) {
        if (this.rows[0] !== records[0]) drop = Math.max(0, this.rows.indexOf(records[0]));
        while (from < records.length && this.rows[drop + from] === records[from]) from++;
      }
      worker.postMessage({type:'truncate', from, drop});
      for (let i = from; i < records.length; i += batch) {
        worker.postMessage({type:'rows', rows:records.slice(i,i+batch)});
        if ((i-from) % (batch * 4) === 0) await yieldTurn();
        if (worker !== this.worker) throw new Error('Projection worker stopped');
      }
      if (this.revision !== book.revision || this.scopes !== book.scopes) {
        let sent = 0;
        for (const part of bookParts(book)) {
          worker.postMessage(part);
          if (++sent % 4 === 0) await yieldTurn();
        }
      }
      const {automatic, ...small} = options;
      if (this.automatic !== automatic) worker.postMessage(encodedModel ? {type:'automatic', encodedModel} : {type:'automatic', value:automatic});
      worker.postMessage({type:'compute', options:small, generation:++this.generation, dirty:book.dirty});
      await answer;
      this.previous = result.data; this.rows = records; this.automatic = automatic;
      this.revision = result.book.revision ?? baseRevision;
      this.scopes = book.revision === baseRevision && book.scopes === baseScopes ? result.book.scopes || baseScopes : undefined;
      return result;
    } catch (error) {
      this.dispose(error); throw error;
    } finally {worker.off('message', receive); this.job = null;}
  }
  dispose(error = new Error('Projection worker stopped')) {
    const worker = this.worker;
    this.worker = this.previous = this.rows = this.scopes = this.revision = this.automatic = undefined;
    this.job?.reject(error); worker?.terminate().catch(() => {});
  }
}

if (!isMainThread && require.main === module) {
  const records = [], cache = {groupsById:new Map(), versions:new Map()}, book = Object.create(PatternBook.prototype);
  let automatic, previousData = {}, training, generation, validKey, validated = false;
  const proof = {};
  parentPort.on('message', m => {
    try {
      if (receiveBook(book, m)) {if (m.type === 'book') cache.completed = new Map(); return;}
      if (m.type === 'rowSource') {
        const snapshot = m.generation === generation ? records.slice() : [];
        (async () => {
          try {
            for (let i = 0; i < snapshot.length; i += batch) {
              m.port.postMessage(snapshot.slice(i, i + batch));
              await yieldTurn();
            }
            m.port.postMessage(null);
          } finally {m.port.close();}
        })().catch(() => {});
        return;
      }
      if (m.type === 'preview') {
        try {m.port.postMessage(m.generation === generation ? require('./hover.cjs').preview(records, {...m.options, projection:previousData}) : null);}
        finally {m.port.close();}
        return;
      }
      if (m.type === 'training') {
        try {
          if (!training || m.generation !== generation) {m.port.postMessage(null); return;}
          const {pack} = require('./forecast-learning.cjs'), providers = {};
          const buffers = [];
          for (const [id, provider] of Object.entries(training.providers)) {
            const windows = {};
            for (const [window, value] of Object.entries(provider.windows)) {
              const {points, ...meta} = value;
              windows[window] = points ? {...meta, ...pack(points)} : meta;
              if (windows[window].data.byteLength) buffers.push(windows[window].data.buffer);
            }
            providers[id] = {...provider, windows};
          }
          m.port.postMessage({...training, providers}, buffers);
        } finally {m.port.close();}
      }
      else if (m.type === 'rows') {
        records.push(...m.rows);
        for (const row of m.rows) {
          const group = cache.groupsById.get(row.provider) || [];
          group.push(row); cache.groupsById.set(row.provider,group);
          cache.versions.set(row.provider,(cache.versions.get(row.provider)||0)+1);
        }
      } else if (m.type === 'truncate') {
        if (m.drop) {
          const removed = new Map();
          for (const row of records.splice(0,m.drop)) removed.set(row.provider, (removed.get(row.provider) || 0) + 1);
          for (const [id, count] of removed) {
            cache.groupsById.get(id).splice(0, count);
            cache.versions.set(id, (cache.versions.get(id) || 0) + 1);
          }
          proof.prefix = proof.lookup = null;
        }
        if (proof.prefix && m.from < proof.prefix.count) proof.prefix = null;
        while (records.length > m.from) {
          const id = records.pop().provider;
          cache.groupsById.get(id).pop();
          cache.versions.set(id,(cache.versions.get(id)||0)+1);
        }
      }
      else if (m.type === 'automatic') {automatic = m.encodedModel ? JSON.parse(m.encodedModel) : m.value; validKey = undefined; proof.lookup = proof.prefix = null;}
      else if (m.type === 'compute') {
        const o = m.options, revision = book.revision;
        book.dirty = m.dirty;
        const scope = scopeKey(o.capacities, o.exclusions);
        if (scope !== validKey) {validated = validConversion(automatic,scope); validKey = scope;}
        const converted = Boolean(o.analysisEnabled && validated &&
          (o.sameFile || matchesConversionSource(automatic, records, o.capacities, o.exclusions, proof)));
        const {data, forecastInput} = buildProjection(records, book, {...o, conversion: converted ? automatic : null}, cache);
        for (const [id, provider] of Object.entries(data)) {
          if (previousData[id] === provider) {
            parentPort.postMessage({type:'reuse', id});
            continue;
          }
          const {windows, ledger, events, ...header} = provider;
          parentPort.postMessage({type:'provider', id, header, hasEvents: !!events});
          for (const [field, rows] of Object.entries({...windows, ledger, events})) {
            if (!rows) continue;
            const old = previousData[id]?.windows[field] || previousData[id]?.[field] || [];
            let from = 0;
            while (from < rows.length && rows[from] === old[from]) from++;
            if (from) parentPort.postMessage({type:'prefix', id, field, count:from, all:from === rows.length && from === old.length});
            for (let i = from; i < rows.length; i += batch) parentPort.postMessage({type:'points', id, field, rows:rows.slice(i,i+batch)});
          }
        }
        previousData = data;
        if (book.revision !== revision) for (const part of bookParts(book, true)) parentPort.postMessage(part);
        // update() can move an anchor without changing the persisted cells.
        else parentPort.postMessage({type:'anchors', value:book.anchors});
        training = forecastInput; generation = m.generation;
        const forecastSummary = training && {key:training.key, observedAt:training.observedAt, generation,
          needsTraining:Object.values(training.providers).some(p => Object.values(p.windows).some(w => w.points?.some(point => Number.isFinite(point.value))))};
        parentPort.postMessage({type:'end', value:{forecastInput:forecastSummary, converted}});
      }
    } catch (error) {parentPort.postMessage({type:'error', message:error.message});}
  });
}
module.exports = {ProjectionWorker};

'use strict';
const crypto = require('node:crypto');
const {project} = require('./core.cjs');
const {converter} = require('./credit-conversion.cjs');
const billing = require('./billing.cjs');
const forecasts = require('../media/forecast.js');
const forecastLearning = require('./forecast-learning.cjs');
const providerCatalog = require('../media/provider-visibility.js');

function buildProjection(records, patternBook, options, cache) {
  const {conversion, capacities, gap, enabled, forecastOptions, forecastKey, learnedForecast, antigravityAvailable} = options;
  const providers = {}, convert = converter(conversion), bill = billing.enricher();
  let incremental;
  if (cache) {
    const key = JSON.stringify([gap, capacities]);
    if (key !== cache.key) {
      cache.key = key;
      cache.variants = new Map();
    }
    if (!cache.variants.has(conversion)) {
      // A model can lose and regain source validity after concurrent history edits.
      for (const prior of cache.variants.keys()) if (prior !== null && conversion !== null) cache.variants.delete(prior);
      // An empty calibration changes only future, uncovered Codex debits.
      const coverage = conversion?.paidThrough?.codex;
      const prior = cache.variants.get(null);
      if (prior && conversion?.cohorts?.length === 0 && !records.some(row =>
          row.provider === 'codex' && row.account === coverage?.account && row.time > coverage.time)) {
        cache.variants.delete(null);
        cache.variants.set(conversion, prior);
      } else {
        cache.variants.set(conversion, {groups:new Map(), patterns:new Map()});
      }
    }
    const {groups, patterns} = cache.variants.get(conversion);
    cache.patterns = patterns;
    if (cache.groups !== groups) {
      cache.groups = groups;
      cache.completed = new Map();
    }
    if (cache.zone !== forecastOptions.timeZone || !cache.slots || cache.slots.size > 40000) {
      cache.zone = forecastOptions.timeZone; cache.slots = new Map();
    }
    const forecastStamp = JSON.stringify([forecastKey, learnedForecast, enabled,
      (records.at(-1)?.time || 0) - (learnedForecast?.observedAt || 0) >= 3600000]);
    incremental = {groups:cache.groups, groupsById:cache.groupsById,
      reuse(id) {
        const entry = cache.completed?.get(id);
        if (!entry || !cache.versions || entry.version !== cache.versions.get(id) || entry.book !== patternBook.revision || entry.forecast !== forecastStamp) return;
        if (entry.training) providers[id] = entry.training;
        return entry.result;
      },
      save(id, result) {
        if (cache.versions) cache.completed.set(id,{result,training:providers[id],forecast:forecastStamp,book:patternBook.revision,version:cache.versions.get(id)});
      },
      enrich(id, mult, state) {
      const estimate = converter(conversion, {states:state.conversions, multipliers:{[id]:mult}});
      const charge = billing.enricher(billing.catalog, state.billing);
      return (...args) => {estimate(...args); charge(...args);};
    }};
  }
  const data = project(records, capacities, gap, (...args) => {convert(...args); bill(...args);}, enabled ? (id, mine, observed, source) => {
    // Antigravity의 1%p 미만 흔들림은 예측 입력에서만 누른다. 차트·저장 기록은 원래 관측값을 유지한다.
    const windows = providerCatalog.isAntigravity(id) ? Object.fromEntries(['five', 'week'].map(w => [w, forecasts.denoise(observed[w])])) : observed;
    const since = mine === source ? null : forecasts.accountStart(source, id, mine.at(-1)?.account, mine.at(-1)?.time), archiveCells = {}, learning = {}, training = {};
    if (forecastOptions.patternDays > 0) patternBook.update(id, mine, windows, since);
    for (const window of ['five','week']) {
      const points = windows[window], last = points.at(-1);
      const scopeKey = crypto.createHash('sha256').update(JSON.stringify([forecastKey, patternBook.capacityKey, id, window, mine.at(-1)?.account, last?.plan, last?.mult, since])).digest('hex');
      archiveCells[window] = patternBook.older(id, mine.at(-1)?.account, window, last, mine[0]?.time, Math.max((last?.time || Date.now()) - forecastOptions.patternDays * 86400000, since ?? -Infinity));
      const model = learnedForecast?.providers?.[id]?.[window]; if (model?.scopeKey === scopeKey) learning[window] = model;
      if (forecastOptions.patternDays > 0) {const needsTraining = (!model || model.scopeKey !== scopeKey || (records.at(-1)?.time || 0) - (learnedForecast?.observedAt || 0) >= 3600000); training[window] = {...(needsTraining ? (cache ? {points} : forecastLearning.pack(points)) : {data: new Float64Array(0), plans: []}), archiveCells: archiveCells[window], scopeKey, sourceTime: mine.at(-1)?.time || 0, priorModel: !needsTraining && model?.scopeKey === scopeKey ? model : undefined};}
    }
    providers[id] = {windows: training, since};
    const prefixes = cache && ((cache.patterns ||= new Map()).get(id) || {});
    if (cache) cache.patterns.set(id, prefixes);
    const projectionPrefix = windows === observed && !providerCatalog.isAntigravity(id) ? cache?.groups.get(id) : undefined;
    return forecasts.provider(windows, {...forecastOptions, projectionPrefix, prefixLength:projectionPrefix?.rows.length, patternPrefixes:prefixes, slots:cache?.slots, since, archiveCells, learning});
  } : undefined, incremental);
  if (antigravityAvailable && !Object.keys(data).some(providerCatalog.isAntigravity)) data.antigravity = {windows: {five: [], week: []}, ledger: [], ledgerAvailable: false};
  const key = crypto.createHash('sha256').update(JSON.stringify([forecastKey, patternBook.capacityKey, Object.values(providers).map(p=>Object.values(p.windows).map(w=>w.scopeKey))])).digest('hex');
  const forecastInput = enabled && forecastOptions.patternDays > 0 ? {key, observedAt: records.at(-1)?.time || 0, providers, config: forecastOptions} : null;
  return {data, forecastInput};
}
module.exports = {buildProjection};

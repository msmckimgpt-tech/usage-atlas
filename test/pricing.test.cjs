'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {priceCall, catalog} = require('../src/pricing.cjs');

function call(extra = {}) {
  return {
    id: 'request'
  , provider: 'codex'
  , model: 'gpt-6.1-sol'
  , mode: 'Standard'
  , input: 1000000
  , cached: 200000
  , cacheWrite5m: 0
  , cacheWrite1h: 0
  , output: 100000
  , reasoning: 60000
  , ...extra
  };
}
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('inclusive cache input is charged once; reasoning stays inside output', () => {
  const result = priceCall(call());
  near(result.costUsd, 2.62);
  near(result.reasoningCostUsd, 0.6);
  near(Object.values(result.costComponents).reduce((a, b) => a + b), result.costUsd);
  assert.equal(result.actualCredits, null);
  assert.equal(result.actualBillingUsd, null);
  assert.equal(result.costKind, 'cost-equivalent');
});

test('Codex uses an explicit included-weighted comparison policy, never purchased-credit multipliers', () => {
  const standard = priceCall(call());
  const fast = priceCall(call({mode: 'Fast'}));
  const ultra = priceCall(call({mode: 'Ultrafast'}));
  near(fast.costUsd, standard.costUsd * 2.5);
  near(ultra.costUsd, standard.costUsd * 8);
  assert.match(fast.pricePolicy, /included-weighted/);
  assert.ok(fast.priceNotes.some(note => note.includes('2배')));
  assert.equal(priceCall(call({model: 'gpt-6-luna', mode: 'Ultrafast'})).costUsd, null);
});

test('unknown mode needs an explicit scenario and never claims an observed mode', () => {
  const original = call({mode: 'unknown'});
  assert.equal(priceCall(original).costUsd, null);
  const scenario = priceCall(original, {assumeMode: 'Standard'});
  assert.equal(scenario.mode, 'unknown');
  assert.equal(scenario.priceMode, 'Standard');
  assert.equal(scenario.priceAssumed, true);
  assert.equal(scenario.estimated, true);
  near(scenario.costUsd, 2.62);
  const confirmed = priceCall(call({mode: 'Fast'}), {assumeMode: 'Standard'});
  assert.equal(confirmed.priceMode, 'Fast');
  assert.equal(confirmed.priceAssumed, false);
});

test('unknown, malformed, negative and contradictory token quantities cannot produce a total', () => {
  for (const extra of [
    {input: null}
  , {cached: undefined}
  , {output: NaN}
  , {input: '100'}
  , {cacheWrite5m: null}
  , {cacheWrite1h: -1}
  , {cached: 1000001}
  , {reasoning: 100001}
  , {input: 1.5}
  , {provenance: {inputConflict: true}}
  ]) {
    const result = priceCall(call(extra));
    assert.equal(result.costUsd, null, JSON.stringify(extra));
    assert.ok(result.priceIssue);
  }
});

test('zero is observed zero; null never becomes zero', () => {
  const result = priceCall(call({input: 0, cached: 0, output: 0, reasoning: 0}));
  assert.equal(result.costUsd, 0);
  assert.equal(priceCall(call({input: 0, cached: null, output: 0})).costUsd, null);
});

test('unsupported model, provider, mode, category and TTL are explicit unknowns', () => {
  for (const extra of [
    {model: 'gpt-6.1-sol-fictional'}
  , {model: '__proto__'}
  , {provider: 'other'}
  , {mode: 'priority'}
  , {tokenCategory: 'audio'}
  , {cacheWrite5m: 100}
  , {cacheWrite1h: 100}
  , {cacheWrite: 100}
  , {missingFields: ['cacheWriteTtl']}
  , {provenance: {cacheWriteTtl: 'unknown'}}
  ]) assert.equal(priceCall(call(extra)).costUsd, null, JSON.stringify(extra));
});

test('known OpenAI cache-write TTL replaces ordinary input pricing', () => {
  const result = priceCall(call({cacheWrite30m: 100000, cacheWrite12h: 100000}));
  near(result.costUsd, 2.97);
  near(result.costComponents.uncachedInput, 1.2);
  near(result.costComponents.cacheWrite30m, 0.25);
  near(result.costComponents.cacheWrite12h, 0.5);
  assert.equal(priceCall(call({cacheWrite30m: 900000})).costUsd, null);
});

test('Claude 5m and 1h writes replace their portion of inclusive input', () => {
  const result = priceCall(call({provider: 'claude', model: 'claude-opus-5-5', cached: 200000, cacheWrite5m: 100000, cacheWrite1h: 100000}));
  near(result.costUsd, 5.74);
  near(result.costComponents.uncachedInput, 2.4);
  near(result.costComponents.cachedInput, 0.04);
  near(result.costComponents.cacheWrite5m, 0.5);
  near(result.costComponents.cacheWrite1h, 0.8);
  near(result.costComponents.output, 2);
  near(priceCall({...result, mode: 'Fast'}).costUsd, 11.48);
});

test('Claude cache-write TTL must be known, including in explicit Standard scenario', () => {
  const original = call({provider: 'claude', model: 'claude-opus-5-5', cacheWrite5m: null, mode: 'unknown'});
  assert.equal(priceCall(original, {assumeMode: 'Standard'}).costUsd, null);
  assert.equal(priceCall({...original, cacheWrite5m: 0}, {assumeMode: 'Standard'}).costUsd, 5.24);
});

test('observed zero write total proves zero cost without inventing missing TTL token fields', () => {
  const original = call({provider: 'claude', model: 'claude-opus-5-5', cacheWrite5m: null, cacheWrite1h: null, mode: 'unknown', provenance: {cacheWriteTotal: 0}, missingFields: ['cacheWriteTTL']});
  const result = priceCall(original, {assumeMode: 'Standard'});
  near(result.costUsd, 5.24);
  assert.equal(result.cacheWrite5m, null);
  assert.equal(result.cacheWrite1h, null);
  const unknown = priceCall({...original, provenance: {cacheWriteTotal: 100}}, {assumeMode: 'Standard'});
  assert.equal(unknown.costUsd, null);
  const conflict = priceCall(call({provenance: {cacheWriteTotal: 10}}));
  assert.equal(conflict.costUsd, null);
});

test('Claude Haiku long threshold counts all inclusive input; boundary is strict', () => {
  const original = call({provider: 'claude', model: 'claude-haiku-5-5', input: 100000, cached: 50000, output: 0, reasoning: 0});
  near(priceCall(original).costUsd, 0.0055);
  near(priceCall({...original, input: 100001}).costUsd, (50001 * 0.1 + 50000 * 0.01) * 5 / 1000000);
  assert.equal(priceCall({...original, model: 'claude-haiku-4-5', input: 200001}).costUsd, null);
});

test('catalog is immutable, versioned and retains official verification metadata', () => {
  assert.ok(Object.isFrozen(catalog.models['gpt-6.1-sol']));
  assert.match(catalog.version, /^2026-12-14\./);
  const original = call();
  const snapshot = structuredClone(original);
  const result = priceCall(original);
  assert.deepEqual(original, snapshot);
  assert.equal(result.pricePolicyRef, `${catalog.version}/${result.pricePolicy}`);
  for (const source of catalog.sources) {
    assert.match(source.url, /^https:\/\/(?:developers\.openai\.com|learn\.chatgpt\.com|platform\.claude\.com|code\.claude\.com)\//);
    assert.match(source.verifiedAt, /^2026-(?:10-22|11-25|12-14)$/);
    assert.equal(source.documentVersion, null);
    assert.ok(source.rawMetadata.section || source.rawMetadata.sections);
  }
});

const M = 1000000;
const U = 60000; // codex GPT-6.x short-context limit is 272000 input tokens; keep fixtures below it
const per = (rate, tokens = U) => rate * tokens / M;

test('newly observed models are priced from official first-party rates (verified 2026-11-25)', () => {
  const usage = {reasoning: null, input: U, cached: 0, output: U, cacheWrite30m: 0, cacheWrite12h: 0};
  for (const [model, input, output] of [['gpt-6.2-astra', 8, 40], ['gpt-6.2-sol', 2, 10], ['gpt-6.1-terra', 1, 5]]) {
    const result = priceCall(call({model, ...usage}));
    near(result.costUsd, per(input) + per(output));
    assert.ok(result.priceSource.some(url => url.includes("developers.openai.com/api/docs/pricing") || url.includes("platform.claude.com/docs/en/about-claude/pricing")), model);
  }
  const cache = priceCall(call({model: 'gpt-6.2-astra', reasoning: null, input: 4 * U, cached: U, output: 0, cacheWrite30m: U, cacheWrite12h: U}));
  near(cache.costUsd, per(8) + per(0.4) + per(10) + per(20));
  const claude = {reasoning: null, provider: 'claude', model: 'claude-fable-5-2', input: 4 * M, cached: M, cacheWrite5m: M, cacheWrite1h: M, output: M, mode: 'Standard'};
  near(priceCall(call(claude)).costUsd, 8 + 0.2 + 10 + 16 + 40);
  near(priceCall(call({...claude, mode: 'Fast'})).costUsd, 2 * (8 + 0.2 + 10 + 16 + 40));
});

test('GPT-6.2 Fast uses its own 2x multipliers while GPT-6.1 Terra keeps the policy 2.5x, and long context stays unpriced', () => {
  const usage = {reasoning: null, input: U, cached: 0, output: 0, cacheWrite30m: 0, cacheWrite12h: 0, mode: 'Fast'};
  near(priceCall(call({model: 'gpt-6.2-sol', ...usage})).costUsd, per(2) * 2);
  near(priceCall(call({model: 'gpt-6.1-terra', ...usage})).costUsd, per(1) * 2.5);
  assert.equal(priceCall(call({model: 'gpt-6.2-sol', ...usage, input: 272001, mode: 'Standard'})).costUsd, null);
  assert.equal(priceCall(call({model: 'gpt-6.2-astra', ...usage, mode: 'Ultrafast'})).costUsd, null);
  near(priceCall(call({model: 'gpt-6.2-astra', ...usage, mode: 'Standard'})).purchasedCredits, per(200));
  const fast = priceCall(call({model: 'gpt-6.2-astra', ...usage}));
  near(fast.purchasedCredits, per(200) * 2); near(fast.subscriptionCredits, per(200) * 2);
  near(priceCall(call({model: 'gpt-6.1-terra', ...usage})).subscriptionCredits, per(25) * 2.5);
  near(priceCall(call({model: 'gpt-6.1-terra', ...usage})).purchasedCredits, per(25) * 2);
});

test('GPT-6.3 Astra bundled with Codex 0.177.4 uses its official API and credit rates (verified 2026-12-14)', () => {
  const usage = {reasoning: null, input: U, cached: 0, output: U, cacheWrite30m: 0, cacheWrite12h: 0, mode: 'Standard'};
  const standard = priceCall(call({model: 'gpt-6.3-astra', ...usage}));
  near(standard.costUsd, per(8) + per(40));
  assert.ok(standard.priceSource.some(url => url.includes('developers.openai.com/api/docs/pricing')));
  near(standard.purchasedCredits, per(200) + per(1000));
  const cache = priceCall(call({model: 'gpt-6.3-astra', reasoning: null, input: 4 * U, cached: U, output: 0, cacheWrite30m: U, cacheWrite12h: U, mode: 'Standard'}));
  near(cache.costUsd, per(8) + per(0.4) + per(10) + per(20));
  const fast = priceCall(call({model: 'gpt-6.3-astra', ...usage, mode: 'Fast'}));
  near(fast.costUsd, 2 * (per(8) + per(40)));
  near(fast.purchasedCredits, 2 * (per(200) + per(1000))); near(fast.subscriptionCredits, 2 * (per(200) + per(1000)));
  assert.equal(priceCall(call({model: 'gpt-6.3-astra', ...usage, mode: 'Ultrafast'})).costUsd, null);
  assert.equal(priceCall(call({model: 'gpt-6.3-astra', ...usage, input: 272001})).costUsd, null);
});

test('model IDs still absent from the price catalog (including unconfirmed aliases) stay unpriced instead of borrowing a neighbour rate', () => {
  for (const model of ['gpt-sol-6.2', 'gpt-6.2-terra']) {
    assert.ok(!Object.hasOwn(catalog.models, model), model);
    assert.equal(priceCall(call({model})).costUsd, null, model);
  }
});

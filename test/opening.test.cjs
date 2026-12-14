const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const core = require('../src/core.cjs');
const root = path.resolve(__dirname, '..');
async function harness(t, options = {}) {
  const optionsHarness = options;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-atlas-opening-'));
  const now = Date.now(), plan = '</script><script>throw "unsafe"</script>';
  let records = options.records || ['codex', 'claude'].map(provider => ({v: 1, provider, account: core.hash(provider), plan, time: now, windows: {five: null, week: {used: 30, reset: now + 604800000}}}));
  await fs.writeFile(path.join(dir, 'metadata.json'), JSON.stringify({capacities: [], creditConversions: [], goals: {}, collectors: {}, ...options.metadata}));
  if (options.automatic) await fs.writeFile(path.join(dir, 'automatic-conversion.json'), JSON.stringify(options.automatic));
  const commands = new Map(), panels = [], calls = [], changes = [], previewOptions = [], markdowns = [];
  let release;
  const gate = new Promise(resolve => {release = resolve;});
  const adapters = Object.fromEntries(['codex', 'claude'].map(provider => [provider, async () => {calls.push(provider); await gate; return {...records.find(r => r.provider === provider), time: now + 1, windows: {five: null, week: {used: 31, reset: now + 604800000}}};}]));
  adapters.dispose = () => {};
  const settings = {enabled: true, retentionDays: 90, intervalSeconds: 300, claudeCompatibilityApi: true, ...options.settings};
  const cfg = {get: (key, fallback) => settings[key] ?? fallback, update: async (key, value) => {settings[key] = value; await Promise.all(changes.map(change => change({affectsConfiguration: section => section === 'usageAtlas' || section === 'usageAtlas.' + key})));}};
  const disposable = () => ({dispose() {}});
  const vscode = {
    ConfigurationTarget: {Global: 1, Workspace: 2, WorkspaceFolder: 3},
    workspace: {getConfiguration: () => cfg, isTrusted: true, onDidChangeConfiguration: fn => {changes.push(fn); return disposable();}}
    , env: {}, extensions: {getExtension: id => id === 'google.google-antigravity' && options.antigravity ? {isActive: true, exports: {port: 12345, csrfToken: 'fixture-token-1234567890'}} : null}, StatusBarAlignment: {Right: 1}, ViewColumn: {Active: 1}, ColorThemeKind: {Dark: 2, HighContrast: 3}
    , Uri: {joinPath: (uri, ...parts) => ({toString: () => path.join(uri.fsPath, ...parts)})}
    , MarkdownString: class {constructor() {this.value = ""; markdowns.push(this);} appendMarkdown(value) {this.value += value; return this;}}
    , commands: {registerCommand: (name, fn) => {commands.set(name, fn); return disposable();}, executeCommand: async () => {}}
    , window: {
      activeColorTheme: {kind: 2}, createOutputChannel: () => ({appendLine() {}, dispose() {}}), createStatusBarItem: () => ({show() {}, dispose() {}})
      , registerUriHandler: disposable, onDidChangeActiveColorTheme: disposable, onDidChangeWindowState: disposable
      , createWebviewPanel: () => {
        const panel = {visible: true, messages: [], reveal() {this.visible = true; this.view();}, dispose() {this.disposed();}, onDidDispose(fn) {this.disposed = fn;}, onDidChangeViewState(fn) {this.view = fn;}};
        panel.webview = {cspSource: 'test-resource:', asWebviewUri: uri => uri, onDidReceiveMessage(fn) {panel.receive = fn;}, postMessage: async m => {panel.messages.push(m); return true;}};
        panels.push(panel); return panel;
      }
    }
  };
  class Store {constructor() {this.dir = dir; this.archive = optionsHarness.archive;} async read() {return records;} async withLock(fn) {return fn();} async commit(additions) {records = [...records, ...additions].sort((a, b) => a.time - b.time); return records;}}
  let StoreClass = Store;
  if (options.diskHistory) {
    await new core.Store(dir).append(records);
    StoreClass = class extends core.Store {
      constructor(...args) { super(...args); this.archive = options.archive; }
    };
  }
  const localRequire = createRequire(path.join(root, 'src', 'extension.cjs'));
  const requireMock = name => name === 'vscode' ? vscode : name === './core.cjs' ? {...core, Store:StoreClass} : name === './adapters.cjs' ? adapters : name === './antigravity.cjs' && options.antigravity ? {dataDir: value => value, dispose() {}, collect: async (...args) => {calls.push('antigravity'); return options.antigravity(...args);}} : name === './hover.cjs' ? {summaryTable: localRequire('./hover.cjs').summaryTable, preview: (records, options) => {previewOptions.push(options); return optionsHarness.realPreview ? localRequire('./hover.cjs').preview(records, options) : {svg: '<svg/>', summaries: []};}} : localRequire(name);
  const mod = {exports: {}};
  vm.runInNewContext(`(function(require,module,exports){${await fs.readFile(path.join(root, 'src', 'extension.cjs'), 'utf8')}\n})`, {AbortController, process, Buffer, setTimeout: () => 1, clearTimeout() {}, ...(options.timer ? {setTimeout:options.timer} : {})})(requireMock, mod, mod.exports);
  const api = await mod.exports.activate({globalStorageUri: {fsPath: dir}, extensionUri: {fsPath: root}, extensionPath: root, extension: {id: 'local-tools.usage-atlas', packageJSON: require('../package.json')}, subscriptions: []});
  t.after(async () => {
    release(); await mod.exports.deactivate();
    if (path.dirname(path.resolve(dir)) !== path.resolve(os.tmpdir()) || !path.basename(dir).startsWith('usage-atlas-opening-')) throw Error('Unsafe cleanup');
    await fs.rm(dir, {recursive: true, force: true, maxRetries: 3, retryDelay: 50});
  });
  const bootstrap = panel => JSON.parse(panel.webview.html.match(/id="ua-initial-data"[^>]*>(.*?)<\/script>/s)[1]);
  return {api, theme: vscode.window.activeColorTheme, commands, replaceStored(value) {records = value;}, open: commands.get('usageAtlas.open'), panels, calls, release, bootstrap, plan, changes, settings, previewOptions, markdowns, appendStored() {records = [...records, {...records[0], time: now + 2, windows: {five: null, week: {used: 33, reset: now + 604800000}}}];}};
}
test('an in-flight historical read cannot block a new collection or accumulate parallel view reads', async t => {
  let finishHistory; const gate = new Promise(resolve => {finishHistory = resolve;}); let queries = 0;
  const archive = {retentionDays: 365, dispose() {finishHistory();}, async release() {}, async query() {queries++; await gate; return {data: {}, first: null, count: 0};}};
  const h = await harness(t, {archive}); await h.open(); const panel = h.panels[0]; await panel.receive({type: 'ready'});
  const now = Date.now(), expanding = panel.receive({type: 'historyExtend', from: now - 365 * 86400000, end: now + 7 * 86400000});
  while (!queries) await new Promise(resolve => setImmediate(resolve));
  let timer;
  try {
    h.release();
    await Promise.race([h.api.refresh(), new Promise((_, reject) => {timer = setTimeout(() => reject(Error('collection waited for historical view')), 20000);})]);
    assert.ok(h.calls.length > 0); assert.equal(queries, 1);
  } finally {clearTimeout(timer); finishHistory(); await expanding;}
});

test('archive history loads only on request, survives tab hiding and releases the view on close', async t => {
  const now = Date.now(), source = ['codex', 'claude'].flatMap(provider => [60, 0].map(days => ({v: 1, provider, account: core.hash(provider), plan: 'fixture', time: now - days * 86400000, windows: {five: null, week: {used: 30, reset: now + 86400000}}})));
  const queries = [], archive = {retentionDays: 365, releases: 0, dispose() {}, async release() {this.releases++;}, async query(values) {queries.push(values); return {data: core.project(source), first: source[0].time, count: source.length};}};
  const h = await harness(t, {archive}); await h.open(); const panel = h.panels[0]; await panel.receive({type: 'ready'});
  assert.equal(queries.length, 0); assert.equal(h.api.snapshot().historyArchive, true);
  const end = now + 7 * 86400000; await panel.receive({type: 'historyExtend', from: now - 365 * 86400000, end});
  assert.equal(queries.length, 1); assert.equal(h.api.snapshot().firstObserved, now - 60 * 86400000);
  const selection = h.api.snapshot().historySelection; assert.deepEqual(Array.from(selection.range), [now - 365 * 86400000, end]);
  panel.visible = false; panel.view(); panel.visible = true; panel.view(); await panel.receive({type: 'ready'});
  assert.equal(h.api.snapshot().historySelection.version, selection.version); assert.equal(queries.length, 1);
  panel.dispose(); assert.equal(archive.releases, 1); await h.open();
  const fresh = h.bootstrap(h.panels[1]); assert.equal(fresh.historySelection, undefined); assert.equal(fresh.count, 2); assert.equal(queries.length, 1);
  assert.equal(h.calls.length, 0);
});

test('AGY smoothing settings update both views immediately without recollection or changing projection data', async t => {
  const h = await harness(t);
  await h.open(); const panel = h.panels[0]; await panel.receive({type: 'ready'});
  const before = JSON.stringify(h.api.snapshot().data);
  assert.equal(h.api.snapshot().antigravitySmoothingMinutes, 5);
  for (const minutes of [0, 15, 60]) {
    h.settings.antigravitySmoothingMinutes = minutes;
    for (const change of h.changes) await change({affectsConfiguration: key => key === 'usageAtlas' || key === 'usageAtlas.antigravitySmoothingMinutes'});
    assert.equal(h.api.snapshot().antigravitySmoothingMinutes, minutes);
    assert.equal(panel.messages.at(-1).antigravitySmoothingMinutes, minutes);
    assert.equal(h.previewOptions.at(-1).antigravitySmoothingMinutes, minutes);
    assert.equal(JSON.stringify(h.api.snapshot().data), before);
  }
  assert.equal(h.calls.length, 0);
});

// 호버의 SVG 이미지(base64)를 풀어 글자까지 검사한다.
const decoded = markdown => markdown + [...markdown.matchAll(/base64,([^)]+)\)/g)].map(m => Buffer.from(m[1], 'base64').toString('utf8')).join('\n');
test('preview model cells contain only compact names without collector errors or record-delay text', async t => {
  const now = Date.now(), message = 'Claude 구독 계정 로그인이 필요합니다.';
  const records = ['codex', 'claude', 'antigravity-5d72436256ada538'].map(provider => ({v: 1, provider, account: core.hash(provider), plan: 'fixture', time: now - 3600000, ...(provider.startsWith('antigravity-') ? {label: 'Gemini'} : {}), windows: {five: null, week: {used: 42, reset: now + 86400000}}}));
  const h = await harness(t, {realPreview: true, records, metadata: {collectors: {claude: {message}}}});
  await h.open();
  const markdown = h.markdowns.at(-1).value;
  const table = [...markdown.matchAll(/!\[모델별 5시간·주간 사용량\]\(data:image\/svg\+xml;base64,([^)]+)\)/g)].map(match => Buffer.from(match[1], 'base64').toString('utf8'))[0];
  assert.ok(table, '모델별 표 SVG 가 있어야 한다');
  const cells = [...table.matchAll(/<text x="15" y="[\d.]+">(.*?)<\/text>/g)].map(match => match[1]);
  assert.deepEqual(cells, ['Codex', 'Claude Code', 'AGY Gemini']);
  assert.doesNotMatch(markdown + table, /구독 계정|기록 지연|기록지연|<small>/);
  assert.equal(h.api.snapshot().data.claude.status.message, message);
  assert.equal(h.api.snapshot().data.claude.last.windows.week.used, 42);
  assert.equal(h.calls.length, 0);
});

test('independent decimal settings enter the snapshot and invalidate the preview cache immediately', async t => {
  const h = await harness(t);
  h.settings.codexCreditDecimals = 2; h.settings.claudeUsdDecimals = 6;
  await h.open();
  const panel = h.panels[0], initial = h.bootstrap(panel);
  assert.equal(initial.codexCreditDecimals, 2); assert.equal(initial.claudeUsdDecimals, 6);
  await panel.receive({type: 'ready', revision: initial.revision});
  const count = h.previewOptions.length;
  h.settings.codexCreditDecimals = 0; h.settings.claudeUsdDecimals = 8;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.previewOptions.length > count);
  assert.equal(h.previewOptions.at(-1).codexCreditDecimals, 0); assert.equal(h.previewOptions.at(-1).claudeUsdDecimals, 8);
  assert.equal(panel.messages.at(-1).codexCreditDecimals, 0); assert.equal(panel.messages.at(-1).claudeUsdDecimals, 8);
  assert.equal(h.calls.length, 0);
});
test('page size settings enter the first snapshot and update the open page without provider requests', async t => {
  const h = await harness(t);
  h.settings.pageWidth = 1200; h.settings.pageHeight = 800;
  await h.open();
  const panel = h.panels[0], initial = h.bootstrap(panel);
  assert.equal(initial.pageWidth, 1200); assert.equal(initial.pageHeight, 800);
  await panel.receive({type: 'ready', revision: initial.revision});
  h.settings.pageWidth = 0; h.settings.pageHeight = 600;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.messages.at(-1).pageWidth, 0); assert.equal(panel.messages.at(-1).pageHeight, 600);
  assert.equal(h.calls.length, 0);
});
test('first open never waits for provider collection and updates made before ready are not lost', async t => {
  const h = await harness(t), collecting = h.api.refresh();
  while (!h.calls.length) await new Promise(resolve => setImmediate(resolve));
  let timeout;
  try {await Promise.race([h.open(), new Promise((_, reject) => {timeout = setTimeout(() => reject(Error('Open waited for collection')), 1000);})]);} finally {clearTimeout(timeout);}
  const panel = h.panels[0], initial = h.bootstrap(panel);
  assert.equal(initial.data.codex.last.windows.week.used, 30);
  h.release(); await collecting;
  await panel.receive({type: 'ready', revision: initial.revision});
  assert.equal(panel.messages.length, 1);
  assert.equal(panel.messages[0].data.codex.last.windows.week.used, 31);
});
test('bootstrap preserves CSP escaping and ready acknowledgement skips duplicate data', async t => {
  const h = await harness(t); await h.open();
  assert.equal(h.calls.length, 0, 'opening does not start an extra network request');
  const panel = h.panels[0], initial = h.bootstrap(panel);
  assert.equal(initial.data.codex.last.plan, h.plan);
  assert.ok(!panel.webview.html.includes(h.plan), 'untrusted values cannot close the JSON script element');
  assert.match(panel.webview.html, /script-src 'nonce-/);
  await panel.receive({type: 'ready', revision: initial.revision});
  await panel.receive({type: 'ready', revision: initial.revision});
  panel.view();
  assert.equal(panel.messages.length, 0);
});
test('hidden and existing views refresh data without a range reset', async t => {
  const h = await harness(t); await h.open();
  const panel = h.panels[0], initial = h.bootstrap(panel);
  await panel.receive({type: 'ready', revision: initial.revision});
  panel.visible = false; panel.view(); assert.equal(h.api.isUiReady(), false);
  panel.visible = true; panel.view();
  await panel.receive({type: 'ready', revision: initial.revision});
  assert.equal(panel.messages.length, 1); assert.equal(panel.messages[0].resetView, undefined);
  await h.open(); assert.equal(panel.messages.length, 2); assert.equal(panel.messages[1].resetView, undefined);
  panel.dispose(); await h.open();
  await panel.receive({type: 'ready', revision: -1});
  assert.equal(h.panels[1].messages.length, 0, 'a disposed view cannot publish into the new one');
});
test('a message rejected during view teardown is retried without changing the range', async t => {
  const h = await harness(t); await h.open();
  const panel = h.panels[0]; await panel.receive({type: 'ready', revision: h.bootstrap(panel).revision});
  const post = panel.webview.postMessage;
  panel.webview.postMessage = async () => false;
  await h.open(); await new Promise(resolve => setImmediate(resolve));
  panel.webview.postMessage = post;
  panel.view(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.messages.length, 1); assert.equal(panel.messages[0].resetView, undefined);
});
test('opening follows records saved by another window without starting provider requests', async t => {
  const h = await harness(t); assert.equal(h.api.snapshot().data.codex.last.windows.week.used, 30);
  h.appendStored(); await h.open();
  assert.equal(h.bootstrap(h.panels[0]).data.codex.last.windows.week.used, 33);
  assert.equal(h.calls.length, 0);
});
test('graph detail messages read local reports without provider requests and diagnostics respond to settings', async t => {
  const h = await harness(t); await h.open();
  const panel = h.panels[0], now = Date.now();
  const message = {type: 'details', requestId: 'details-codex', provider: 'codex', window: 'week', time: now, start: now - 3600000, end: now + 1000};
  await panel.receive(message);
  let reply = panel.messages.at(-1);
  assert.equal(reply.type, 'details'); assert.equal(reply.requestId, message.requestId);
  assert.equal(reply.data.summary.provider, 'codex'); assert.equal(reply.data.diagnostics.enabled, true);
  assert.equal(reply.data.attribution.author, 'jisoq'); assert.equal(h.calls.length, 0);
  h.settings.diagnosticsEnabled = false;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  await panel.receive({...message, provider: 'claude', requestId: 'details-claude'});
  reply = panel.messages.at(-1);
  assert.equal(reply.type, 'details'); assert.equal(reply.data.summary.provider, 'claude');
  assert.deepEqual(reply.data.diagnostics, {enabled: false}); assert.equal(h.calls.length, 0);
  await panel.receive({...message, requestId: 'invalid-request', provider: 'external'});
  assert.equal(panel.messages.at(-1).type, 'detailsError'); assert.equal(h.calls.length, 0);
});
test('analysis exclusion preview is read-only, then commit and restoration preserve official quota observations', async t => {
  const h = await harness(t); await h.open();
  const panel = h.panels[0], first = h.api.snapshot().data.codex.last.time;
  h.appendStored();
  const deadline = Date.now() + 1000;
  while (Date.now() < first + 3 && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
  const base = {provider: 'codex', window: 'week', time: first + 1, start: first - 1, end: Date.now(), excludeStart: first, excludeEnd: first + 2, reason: 'test workload'};
  await panel.receive({...base, type: 'analysisPreviewExclude', requestId: 'preview-1'});
  assert.equal(panel.messages.at(-1).type, 'details'); assert.ok(panel.messages.at(-1).data.exclusionPreview);
  const file = path.join(h.api.storagePath, 'metadata.json');
  assert.equal((JSON.parse(await fs.readFile(file, 'utf8')).exclusions || []).length, 0);
  await panel.receive({...base, type: 'analysisExclude', requestId: 'exclude-1'});
  assert.equal(panel.messages.at(-1).type, 'details');
  let exclusions = JSON.parse(await fs.readFile(file, 'utf8')).exclusions;
  assert.equal(exclusions.length, 1); assert.equal(exclusions[0].restoredAt, null);
  assert.equal(h.api.snapshot().data.codex.last.windows.week.used, 33);
  await panel.receive({...base, type: 'analysisRestore', requestId: 'restore-1', exclusionId: exclusions[0].id});
  assert.equal(panel.messages.at(-1).type, 'details');
  exclusions = JSON.parse(await fs.readFile(file, 'utf8')).exclusions;
  assert.ok(exclusions[0].restoredAt); assert.equal(h.api.snapshot().data.codex.last.windows.week.used, 33);
  assert.equal(h.calls.length, 0);
});

test('storage recovery failure preserves a longer server backoff and starts no provider read', async t => {
  const now = Date.now(), next = now + 900000;
  const collectors = Object.fromEntries(['codex', 'claude'].map(id => [id, {last: now, next, errors: 1, message: 'limited'}]));
  const h = await harness(t, {metadata: {collectors}, settings: {intervalSeconds: 60}});
  await fs.mkdir(path.join(h.api.storagePath, 'pending-observations.jsonl'));
  for (const change of h.changes) change({affectsConfiguration: section => ['usageAtlas', 'usageAtlas.intervalSeconds'].includes(section)});
  await h.api.refresh();
  const metadata = JSON.parse(await fs.readFile(path.join(h.api.storagePath, 'metadata.json'), 'utf8'));
  for (const id of ['codex', 'claude']) assert.equal(metadata.collectors[id].next, next);
  assert.equal(h.calls.length, 0); assert.match(h.api.pendingStatus().issue, /복구 대기/);
});
test('disabling analysis immediately retimes an idle reservation to the configured base interval', async t => {
  const now = Date.now();
  const collectors = Object.fromEntries(['codex', 'claude'].map(id => [id, {last: now, next: now + 240000, errors: 0, message: '정상'}]));
  const h = await harness(t, {metadata: {collectors}, settings: {intervalSeconds: 60, analysisEnabled: true}});
  h.settings.analysisEnabled = false;
  for (const change of h.changes) change({affectsConfiguration: section => ['usageAtlas', 'usageAtlas.analysisEnabled'].includes(section)});
  await h.api.refresh();
  const metadata = JSON.parse(await fs.readFile(path.join(h.api.storagePath, 'metadata.json'), 'utf8'));
  for (const id of ['codex', 'claude']) assert.equal(metadata.collectors[id].next, now + 60000);
  assert.equal(h.calls.length, 0);
});

test('automatic cache powers first open, ignores legacy arbitrary rates and rejects changed observation contents', async t => {
  const {buildConversion} = require('../src/credit-conversion.cjs');
  const base = Date.now() - 180000, account = core.hash('cache-fixture');
  const records = [0, 1, 2].map(i => ({v: 1, provider: 'codex', account, plan: 'pro', time: base + i * 60000, creditBalance: i < 2 ? 1000 : 900, windows: {five: {used: i ? 10 : 0, reset: base + 18000000}, week: {used: i ? 2 : 0, reset: base + 604800000}}}));
  const capacities = ['five', 'week'].map(window => ({provider: 'codex', account, plan: 'pro', window, mult: 5, time: base}));
  const calls = [1, 2].map(i => ({id: 'call-' + i, provider: 'codex', account, homeKey: 'fixture', startedAt: base + (i - 1) * 60000 + 1000, completedAt: base + i * 60000 - 1000, time: base + i * 60000 - 1000, completionState: 'completed', model: 'gpt-6.1-sol', mode: i === 1 ? 'unknown' : 'Fast', input: 1000000, cached: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0}));
  const automatic = buildConversion({records, calls, capacities});
  const h = await harness(t, {records, automatic, metadata: {capacities, creditConversions: [{provider: 'codex', rate: 999999}]}, settings: {codexCreditPercentPerCredit: 999999, creditPercentPerUsd: 999999}});
  await h.open();
  const payload = h.bootstrap(h.panels[0]);
  assert.equal(payload.data.codex.windows.five.at(-1).creditEstimate.usage, 125);
  assert.equal(payload.data.codex.creditRate, undefined); assert.equal(payload.codexCreditPercentPerCredit, undefined); assert.equal(payload.creditPercentPerUsd, undefined); assert.equal(h.commands.has('usageAtlas.creditSetup'), false);
  assert.equal(h.calls.length, 0);
  assert.equal(h.previewOptions.at(-1).projection.codex.windows.five.at(-1).creditEstimate.nativeUsage, 25);
  const nextAutomatic = structuredClone(automatic); for (const cohort of nextAutomatic.cohorts) cohort.unitsPerPercent *= 2;
  const file = path.join(h.api.storagePath, 'automatic-conversion.json');
  await fs.writeFile(file + '.next', JSON.stringify(nextAutomatic)); await fs.rename(file + '.next', file);
  const beforePreviewCount = h.previewOptions.length;
  await h.open();
  assert.ok(h.previewOptions.length > beforePreviewCount, 'conversion-only updates invalidate the status preview without waiting for a minute');
  assert.equal(h.previewOptions.at(-1).projection.codex.windows.five.at(-1).creditEstimate.nativeUsage, 12.5);
  assert.equal(h.api.snapshot().data.codex.windows.five.at(-1).creditEstimate.nativeUsage, 12.5);
  assert.equal(h.calls.length, 0);
  h.replaceStored(records.map((r, i) => i === 2 ? {...r, creditBalance: 800} : r));
  await h.open(); assert.equal(h.api.snapshot().data.codex.windows.five.at(-1).creditEstimate.usage, null);
  assert.equal(h.calls.length, 0);
});

test('retention head trimming preserves calibrated credits in page and preview without allowing changed source contents', async t => {
  const {buildConversion} = require('../src/credit-conversion.cjs');
  const base = Date.now() - 600000, account = core.hash('trimmed-cache');
  const records = Array.from({length: 6}, (_, i) => ({v: 1, provider: 'codex', account, plan: 'pro', time: base + i * 60000, creditBalance: 1000 - Math.max(0, i - 1) * 100, windows: {five: null, week: {used: i ? 2 : 0, reset: base + 604800000}}}));
  const calls = [{id: 'calibration', provider: 'codex', account, homeKey: 'fixture', time: base + 59000, startedAt: base + 1000, completedAt: base + 59000, completionState: 'completed', model: 'gpt-6.1-sol', mode: 'Standard', input: 1000000, cached: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0}];
  const automatic = buildConversion({records, calls}), h = await harness(t, {records, automatic});
  await h.open();
  h.replaceStored(records.slice(2)); await h.open();
  const page = h.api.snapshot().data.codex.windows.week.at(-1).creditEstimate.nativeUsage;
  assert.ok(page > 0); assert.equal(h.previewOptions.at(-1).projection.codex.windows.week.at(-1).creditEstimate.nativeUsage, page);
  assert.equal(h.api.snapshot().data.codex.windows.five.at(-1).creditEstimate.nativeUsage, null);
  h.replaceStored(records.slice(2).map((r, i) => i === 1 ? {...r, creditBalance: 799} : r)); await h.open();
  assert.equal(h.api.snapshot().data.codex.windows.week.at(-1).creditEstimate.nativeUsage, null);
  assert.equal(h.calls.length, 0);
});

test('page color mode immediately controls preview image palette regardless of editor theme', async t => {
  const h = await harness(t, {settings: {colorMode: 'light'}}); await h.open();
  assert.equal(h.api.snapshot().colorMode, 'light'); assert.equal(h.previewOptions.at(-1).dark, false);
  const count = h.previewOptions.length;
  h.theme.kind = 1; h.settings.colorMode = 'dark';
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  assert.ok(h.previewOptions.length > count); assert.equal(h.previewOptions.at(-1).dark, true);
  assert.equal(h.api.snapshot().colorMode, 'dark');
  h.settings.colorMode = 'system';
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  assert.equal(h.previewOptions.at(-1).dark, false); assert.equal(h.calls.length, 0);
});

test('forecast settings share a cached unthinned estimate between page and preview without provider reads', async t => {
  const end = Date.now() - 1000;
  const records = Array.from({length: 61}, (_, i) => ({v: 1, provider: 'codex', account: core.hash('forecast-host'), plan: 'test', time: end - (60 - i) * 60000, windows: {five: {used: 20 + i / 2, reset: end + 18000000}, week: {used: 20 + i / 2, reset: end + 1800000}}, creditBalance: 1000}));
  const h = await harness(t, {records, realPreview: true}); await h.open();
  const payload = h.api.snapshot(), value = payload.data.codex.forecast.five;
  assert.equal(payload.forecastEnabled, true); assert.equal(value.state, 'predicted');
  assert.equal(value.eta, h.previewOptions.at(-1).projection.codex.forecast.five.eta);
  assert.match(decoded(h.markdowns.at(-1).value), /사용 가능 ≈1h 40m/);
  assert.match(decoded(h.markdowns.at(-1).value), /도달 사용량 ≈65%/);
  assert.doesNotMatch(h.markdowns.at(-1).value, /초기화 우선|만료 우선/);
  assert.equal(h.api.snapshot().data.codex.forecast, payload.data.codex.forecast, 'unchanged observations reuse the forecast object');
  h.settings.forecastFiveLookbackMinutes = 30;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  assert.equal(h.api.snapshot().data.codex.forecast.five.lookbackMs, 1800000);
  h.settings.forecastEnabled = false;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  assert.equal(h.api.snapshot().data.codex.forecast, undefined); assert.equal(h.api.snapshot().forecastEnabled, false);
  assert.doesNotMatch(decoded(h.markdowns.at(-1).value), /사용 가능|도달 사용량|초기화 잔여/); assert.equal(h.calls.length, 0);
});


test('pattern period and timezone settings invalidate the cached forecast without collecting providers', async t => {
  const records = require('./pattern-fixture.cjs').records(Date.now());
  const h = await harness(t, {records, realPreview: true}); await h.open();
  const first = h.api.snapshot().data.codex.forecast.five;
  assert.equal(first.pattern.days, 21); assert.equal(first.pattern.timeZone, 'Asia/Seoul');
  h.settings.forecastPatternDays = 0;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  assert.equal(h.api.snapshot().data.codex.forecast.five.pattern, undefined);
  h.settings.forecastPatternDays = 28; h.settings.forecastPatternTimeZone = 'UTC';
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  const next = h.api.snapshot().data.codex.forecast.five;
  assert.equal(next.pattern.days, 28); assert.equal(next.pattern.timeZone, 'UTC');
  assert.equal(h.previewOptions.at(-1).projection.codex.forecast.five, next); assert.equal(h.calls.length, 0);
});


test('chart history period enters initial HTML and updates the page without querying providers', async t => {
  const h = await harness(t, {settings: {chartHistoryDays: 30}}); await h.open();
  const panel = h.panels[0], first = h.bootstrap(panel);
  assert.equal(first.chartHistoryDays, 30); await panel.receive({type: 'ready', revision: first.revision});
  const previewCount = h.previewOptions.length; h.settings.chartHistoryDays = 90;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas' || section === 'usageAtlas.chartHistoryDays'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.messages.at(-1).chartHistoryDays, 90); assert.equal(h.previewOptions.length, previewCount); assert.equal(h.calls.length, 0);
});


test('weekly lookback defaults to 72 hours and preserves an explicitly configured 24-hour value', async t => {
  const h = await harness(t); await h.open();
  assert.equal(h.api.snapshot().data.codex.forecast.week.lookbackMs, 72 * 3600000);
  h.settings.forecastWeekLookbackHours = 24;
  for (const change of h.changes) change({affectsConfiguration: section => section === 'usageAtlas'});
  assert.equal(h.api.snapshot().data.codex.forecast.week.lookbackMs, 24 * 3600000);
  assert.equal(h.previewOptions.at(-1).projection.codex.forecast.week.lookbackMs, 24 * 3600000); assert.equal(h.calls.length, 0);
});


test('append-only observed credit debits update page and preview immediately while a changed prefix stays rejected', async t => {
  const {fixture} = require('./credit-gap-fixture.cjs'), engine = require('../src/credit-conversion.cjs');
  const input = fixture(), automatic = engine.buildConversion(input);
  const h = await harness(t, {records: input.records, automatic, metadata: {capacities: input.capacities}, realPreview: true});
  await h.open(); const initial = h.api.snapshot().data.codex.windows.week.at(-1).creditEstimate.nativeTotal;
  const last = input.records.findLast(row => row.provider === 'codex');
  const appended = [...input.records, {...last, time: last.time + 1000, creditBalance: last.creditBalance - 25}];
  h.replaceStored(appended); await h.open();
  const value = h.api.snapshot().data.codex.windows.week.at(-1).creditEstimate;
  assert.ok(value.nativeTotal > initial); assert.equal(value.standardPending, true);
  assert.equal(h.previewOptions.at(-1).projection.codex.windows.week.at(-1).creditEstimate.nativeTotal, value.nativeTotal);
  assert.equal(h.calls.length, 0);
  h.replaceStored(appended.map((row, i) => i === 0 ? {...row, creditBalance: row.creditBalance + 1} : row));
  await h.open(); assert.equal(h.api.snapshot().data.codex.windows.week.at(-1).creditEstimate.nativeTotal, null);
});


test('vertical credit basis persists immediately to the shared page/preview setting and rejects other settings', async t => {
  const h = await harness(t, {realPreview: true}); await h.open(); const panel = h.panels[0];
  const initial = h.bootstrap(panel); await panel.receive({type: 'ready', revision: initial.revision});
  const count = h.previewOptions.length; await panel.receive({type: 'creditBasis', value: 'billing'});
  assert.equal(h.api.snapshot().creditBasis, 'billing'); assert.ok(h.previewOptions.length > count); assert.equal(h.previewOptions.at(-1).creditBasis, 'billing');
  assert.match(h.markdowns.at(-1).value, /data:image/);
  await panel.receive({type: 'creditBasis', value: 'unexpected'}); assert.equal(h.settings.creditBasis, 'billing');
  await Promise.all([panel.receive({type: 'creditBasis', value: 'subscription'}), panel.receive({type: 'creditBasis', value: 'billing'})]);
  assert.equal(h.settings.creditBasis, 'billing'); assert.equal(h.calls.length, 0);
});


test('data updated while hidden reaches the resumed view without resetting its range', async t => {
  const h = await harness(t); await h.open();
  const panel = h.panels[0], initial = h.bootstrap(panel);
  await panel.receive({type: 'ready', revision: initial.revision});
  panel.visible = false; panel.view(); h.appendStored();
  await h.open(); assert.equal(panel.messages.length, 0, 'wait for the resumed document acknowledgement');
  await panel.receive({type: 'ready', revision: initial.revision});
  assert.equal(panel.messages.at(-1).data.codex.last.windows.week.used, 33);
  assert.equal(panel.messages.at(-1).resetView, undefined);
  const count = panel.messages.length;
  panel.visible = false; panel.view(); panel.visible = true; panel.view();
  await panel.receive({type: 'ready', revision: panel.messages.at(-1).revision});
  assert.equal(panel.messages.length, count + 1, 'returning refreshes the clock even at the same data revision');
  assert.equal(panel.messages.at(-1).resetView, undefined); assert.equal(h.calls.length, 0);
});


test('Antigravity joins the configured collection schedule atomically and both views without starting Codex or Claude', async t => {
  const now = Date.now(), quota = {response: {groups: [{displayName: 'Gemini Models', buckets: [{bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: .6, resetTime: new Date(now + 86400000).toISOString()}]}]}};
  const values = require('../src/antigravity.cjs').snapshots(quota, {account: core.hash('google-fixture'), plan: 'g1-pro-tier'}, now);
  const h = await harness(t, {settings: {intervalSeconds: 60}, metadata: {collectors: Object.fromEntries(['codex', 'claude'].map(id => [id, {last: now, next: now + 3600000, backoffUntil: now + 3600000, message: 'fixture'}]))}, antigravity: async (_dir, _signal, options) => {assert.equal(options.connection().port, 12345); return values;}});
  await h.open(); const before = h.bootstrap(h.panels[0]); assert.ok(before.data.antigravity); assert.equal(h.calls.length, 0);
  await h.api.refresh(); assert.deepEqual(h.calls, ['antigravity']);
  const after = h.api.snapshot(), id = values[0].provider;
  assert.equal(after.data.antigravity, undefined); assert.equal(after.data[id].last.windows.week.used, 40);
  assert.equal(after.data[id].status.message, '정상'); assert.equal(after.data[id].status.effectiveIntervalSeconds, 60);
  assert.ok(h.previewOptions.at(-1).projection[id]);
  h.settings.antigravityEnabled = false;
  for (const change of h.changes) await change({affectsConfiguration: section => section === 'usageAtlas' || section === 'usageAtlas.antigravityEnabled'});
  await h.api.refresh(); assert.deepEqual(h.calls, ['antigravity']); assert.equal(h.api.snapshot().data[id].status.message, '수집 중지');
});


test('display settings update both views immediately without changing collected history or querying providers', async t => {
  const h = await harness(t, {realPreview: true}); await h.open(); const panel = h.panels[0], initial = h.bootstrap(panel);
  await panel.receive({type: 'ready', revision: initial.revision});
  const before = h.api.snapshot(); assert.equal(before.visibility.showCodex, true);
  const apply = async key => {for (const change of h.changes) await change({affectsConfiguration: section => section === 'usageAtlas' || section === 'usageAtlas.' + key});};
  h.settings['display.codex'] = false; await apply('display.codex');
  assert.equal(h.api.snapshot().visibility.showCodex, false); assert.equal(panel.messages.at(-1).visibility.showCodex, false);
  assert.equal(h.previewOptions.at(-1).visibility.showCodex, false);
  const rendered = require('../src/hover.cjs').preview([], {projection: h.previewOptions.at(-1).projection, visibility: h.previewOptions.at(-1).visibility});
  assert.deepEqual(rendered.summaries.map(row => row.name), ['Claude Code']);
  assert.deepEqual(h.api.snapshot().data, before.data); assert.equal(h.api.snapshot().count, before.count);
  h.settings['display.claude'] = false; await apply('display.claude');
  assert.deepEqual(require('../src/hover.cjs').preview([], h.previewOptions.at(-1)).summaries, []);
  h.settings['display.codex'] = true; await apply('display.codex');
  assert.equal(h.api.snapshot().visibility.showCodex, true); assert.equal(h.calls.length, 0);
});

test('same-provider detail filter refresh keeps an open conversation reader alive until provider change, tab hide or close', async t => {
  const now = Date.now(), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-atlas-conv-keep-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const codexHome = path.join(dir, 'codex'), claudeDir = path.join(dir, 'claude'), sessionFile = path.join(codexHome, 'sessions', 's-keep.jsonl');
  await fs.mkdir(path.dirname(sessionFile), {recursive: true});
  await fs.mkdir(claudeDir, {recursive: true});
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  t.after(() => {if (previousCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previousCodexHome;});
  const stamp = offset => new Date(now + offset).toISOString();
  await fs.writeFile(sessionFile, [
    {type: 'session_meta', timestamp: stamp(-20000), payload: {id: 's-keep', cwd: '/fixture/ usage-atlas', account_hash: core.hash('codex')}}
  , {type: 'response_item', timestamp: stamp(-19000), payload: {type: 'message', role: 'user', content: [{type: 'input_text', text: '질문 유지 확인'}]}}
  , {type: 'response_item', timestamp: stamp(-18000), payload: {type: 'message', role: 'assistant', content: [{type: 'output_text', text: '답변 유지 확인'}]}}
  , {type: 'response.completed', timestamp: stamp(-17000), response: {id: 'resp-keep', model: 'gpt-6.1-sol', usage: {input_tokens: 100, cached_input_tokens: 0, output_tokens: 20}}}
  ].map(item => JSON.stringify(item)).join('\n') + '\n');
  const h = await harness(t, {settings: {analysisEnabled: true, claudeConfigDir: claudeDir}});
  // 스캔 한 번의 예산은 50ms 라 부하에서는 고정 횟수로 끝나지 않는다. 제한 시간까지 반복한다.
  for (const until = Date.now() + 60000; !h.api.analysisSnapshot().calls.some(row => row.sessionId === 's-keep') && Date.now() < until;) await h.api.maintainAnalysis(true);
  await h.open();
  const panel = h.panels[0], initial = h.bootstrap(panel);
  await panel.receive({type: 'ready', revision: initial.revision});
  const callRow = h.api.analysisSnapshot().calls.find(row => row.sessionId === 's-keep');
  assert.ok(callRow);
  await panel.receive({type: 'conversation', requestId: 'conv-1', provider: 'codex', window: 'week', time: now - 10000, start: now - 60000, end: now, filters: {}, conversationSessionId: 's-keep', conversationHomeKey: callRow.homeKey, cursor: null});
  assert.equal(panel.messages.at(-1).type, 'conversation');
  assert.ok(h.api.conversationStatus().sources > 0);
  await panel.receive({type: 'details', requestId: 'det-same', provider: 'codex', window: 'week', time: now - 10000, start: now - 60000, end: now, filters: {model: 'gpt-6.1-sol'}});
  assert.equal(panel.messages.at(-1).type, 'details');
  assert.ok(h.api.conversationStatus().sources > 0, 'same-provider detail refresh preserves open conversation reader');
  await panel.receive({type: 'details', requestId: 'det-other', provider: 'claude', window: 'week', time: now - 10000, start: now - 60000, end: now, filters: {}});
  assert.equal(h.api.conversationStatus().sources, 0, 'switching provider releases previous conversation reader');
});

test('maintenance retries at release of its own collector lock even while webview delivery is blocked', {timeout:60000}, async t => {
  const h = await harness(t, {diskHistory:true, settings:{forecastEnabled:false}});
  await h.open();
  const panel = h.panels[0];
  await panel.receive({type:'ready'});
  const delivered = Promise.withResolvers(), releaseView = Promise.withResolvers();
  t.signal.addEventListener('abort', () => {h.release(); releaseView.resolve();}, {once:true});
  const send = panel.webview.postMessage.bind(panel.webview);
  panel.webview.postMessage = async packet => {
    if (packet.type === 'data') {delivered.resolve(); await releaseView.promise;}
    return send(packet);
  };
  const acquired = Promise.withResolvers(), busy = Promise.withResolvers(), scanned = Promise.withResolvers();
  const withLock = core.Store.prototype.withLock;
  t.mock.method(core.Store.prototype, 'withLock', async function(fn) {
    if (this.dir !== h.api.storagePath) return withLock.call(this,fn);
    const result = await withLock.call(this, () => {acquired.resolve(); return fn();});
    if (result === null) busy.resolve();
    return result;
  });
  t.mock.method(require('../src/session-index.cjs').SessionIndex.prototype, 'scan', async function() {
    scanned.resolve();
    return this.snapshot();
  });
  const collection = h.api.refresh();
  let analysis;
  try {
    await acquired.promise;
    analysis = h.api.maintainAnalysis();
    await busy.promise;
    h.release();
    assert.equal(await Promise.race([scanned.promise.then(() => 'scanned'), analysis.then(() => 'skipped')]), 'scanned');
    await delivered.promise;
  } finally {
    h.release(); releaseView.resolve();
    await Promise.all([analysis, collection]);
  }
});

for (const fail of [false, true]) test('observation preview stays outside confirmed history until journal sync ' + (fail ? 'fails' : 'succeeds'), async t => {
  const archiveCalls = [];
  const h = await harness(t, {diskHistory:true, archive:{
    async append(rows) { archiveCalls.push(...rows); }, async release() {}, async dispose() {}
  }});
  const old = h.api.snapshot().data.codex.last;
  await h.open();
  const panel = h.panels[0];
  await panel.receive({type:'ready', observations:true});
  const file = path.join(h.api.storagePath, 'pending-observations.jsonl');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args);
    if (args[0] === file && args[1] === 'a') {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        entered.resolve();
        await resume.promise;
        if (fail) throw Object.assign(new Error('journal sync failed'), {code:'EIO'});
        await sync();
      };
    }
    return handle;
  });
  const collecting = h.api.refresh();
  h.release();
  try {
    await entered.promise;
    const preview = panel.messages.filter(message => message.type === 'observationPreview').at(-1);
    assert.deepEqual(Array.from(preview.rows, row => row.provider).sort(), ['claude','codex']);
    assert.equal(preview.rows.find(row => row.provider === 'codex').windows.week.used, 31);
    assert.equal(h.api.snapshot().data.codex.last.time, old.time);
    assert.ok(archiveCalls.every(row => row.time <= old.time));
    const stored = await fs.readFile(path.join(h.api.storagePath, 'history.jsonl'), 'utf8');
    assert.ok(stored.trim().split('\n').map(line => JSON.parse(line)).every(row => row.time <= old.time));
    assert.equal(h.api.forecastLearningStatus().model, undefined);
    await h.open();
    assert.equal(h.api.snapshot().data.codex.last.time, old.time);
  } finally { resume.resolve(); }
  await collecting;
  const confirmed = h.api.snapshot();
  assert.equal(confirmed.observationPreview.rows.length, 0);
  assert.equal(confirmed.data.codex.last.windows.week.used, fail ? old.windows.week.used : 31);
  if (fail) {
    assert.equal(confirmed.observationPreview.errors.codex, '저장 재시도 대기');
    assert.ok(h.api.pendingStatus().pending > 0);
    assert.ok(archiveCalls.every(row => row.time <= old.time));
  } else {
    assert.equal(h.api.pendingStatus().pending, 0);
    assert.ok(archiveCalls.some(row => row.time === old.time + 1));
  }
});

test('a reserved forecast installs after a new projection of equivalent observations', {timeout:20000}, async t => {
  const end = Date.now() - 60000, timers = new Map();
  const records = Array.from({length:300}, (_,i) => ({
    v:1, provider:'codex', account:core.hash('forecast-reservation'), plan:'test', time:end-(300-i)*60000,
    windows:{five:{used:i/4,reset:end+18000000}, week:{used:i/4,reset:end+604800000}}
  }));
  const learning = require('../src/forecast-learning.cjs');
  const fit = learning.fitWorker;
  const fitted = Promise.withResolvers();
  t.mock.method(learning,'fitWorker',async (...args) => {
    const model = await fit(...args);
    fitted.resolve(model);
    return model;
  });
  const h = await harness(t,{records,timer(fn,delay){timers.set(delay,fn);return 1;}});
  timers.get(1000)();
  assert.ok(await fitted.promise);
  await new Promise(resolve => setImmediate(resolve));
  await h.api.maintainAnalysis(true, () => {});
  const saved = JSON.parse(await fs.readFile(path.join(h.api.storagePath,'metadata.json'),'utf8'));
  assert.ok(saved.forecastFitKey);
  h.replaceStored(records.slice());
  await h.open(); await h.api.maintainForecast();
  assert.equal(h.api.forecastLearningStatus().model?.key,saved.forecastFitKey);
});

for (const boundary of ['fit','write']) test('disabling forecasting during '+boundary+' prevents installation', async t => {
  const h = await harness(t);
  let reached = false;
  const disable = () => {h.settings.forecastEnabled = false; reached = true;};
  if (boundary === 'fit') {
    const learning = require('../src/forecast-learning.cjs'), fit = learning.fitWorker;
    t.mock.method(learning,'fitWorker',async (...args) => {const model = await fit(...args); disable(); return model;});
  } else {
    const write = fs.writeFile;
    t.mock.method(fs,'writeFile',async (file,...args) => {
      const result = await write(file,...args);
      if (String(file).endsWith('forecast-learning.json.'+process.pid+'.tmp')) disable();
      return result;
    });
  }
  await h.api.maintainForecast();
  assert.equal(reached,true);
  assert.equal(h.api.forecastLearningStatus().model,undefined);
  await assert.rejects(fs.stat(path.join(h.api.storagePath,'forecast-learning.json')),{code:'ENOENT'});
});

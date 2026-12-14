(() => {
  'use strict';
  const api = acquireVsCodeApi();
  const root = document.getElementById('usage-atlas');
  const el = id => document.getElementById('ua-' + id);
  const ids = ['codex', 'claude'];
  const providerKeys = [...ids].sort((a, b) => b.length - a.length);
  const names = {codex: 'Codex', claude: 'Claude Code'};
  const labels = {five: '5시간', week: '주간'};
  const eventLabels = {'early-reset': '예정 전 초기화', 'scheduled-reset': '초기화', decrease: '사용률 하락', 'schedule-change': '예정 변경'};
  const colors = {codex: 'var(--ua-a)', claude: 'var(--ua-b)'};
  const week = 7 * 86400000, minSpan = 60000;
  const providerVisibility = globalThis.usageAtlasProviderVisibility;
  const defaults = {version: 6, mode: 'usage', basis: 'current', theme: 'system', hiddenProviders: [], credit: false, creditMode: 'money', creditBasis: 'subscription', refs: false, paceRecord: false, recordMode: 'asof', recordAt: null, recordPin: null, recordEase: 'smooth', recordFive: false, range: null, details: null};
  let state = {...defaults}, model = {now: Date.now(), data: {}}, raf, view, gesture = null, chartDrag = null, historyBusy = false;
  const initialNode = document.getElementById('ua-initial-data');
  if (initialNode) {const initial = JSON.parse(initialNode.textContent); if (initial?.type === 'data' && initial.data && Number.isFinite(initial.now)) model = initial; initialNode.remove();}
  const save = () => api.setState(state);
  const details = globalThis.usageAtlasDetails?.({api, root, getModel: () => model, onStateChange: value => {state.details = value || null; save();}});
  const saved = api.getState();
  if ([3, 4, 5, 6].includes(saved?.version)) {
    for (const [key, values] of Object.entries({mode: ['usage', 'delta', 'total'], basis: ['current', 'base'], theme: ['system', 'light', 'dark'], creditMode: ['money', 'estimate']})) if (values.includes(saved[key])) state[key] = saved[key];
    for (const key of ['credit', 'refs', 'paceRecord', 'recordFive']) if (typeof saved[key] === 'boolean') state[key] = saved[key];
    for (const key of ['recordAt', 'recordPin']) if (Number.isFinite(saved[key])) state[key] = saved[key];
    if (['asof', 'base'].includes(saved.recordMode)) state.recordMode = saved.recordMode;
    if (['smooth', 'linear', 'late'].includes(saved.recordEase)) state.recordEase = saved.recordEase;
    if (Array.isArray(saved.range) && saved.range.length === 2 && saved.range.every(Number.isFinite) && saved.range[0] < saved.range[1]) state.range = [...saved.range];
    if (Number.isSafeInteger(saved.historyVersion) && saved.historyVersion >= 0) state.historyVersion = saved.historyVersion;
    if (saved.details && typeof saved.details === 'object' && saved.details.open === true && saved.details.selection && typeof saved.details.selection === 'object') state.details = saved.details;
  }
  let legacySelection = saved && [3, 4, 5].includes(saved.version) && !initialNode ? saved : null;
  state.hiddenProviders = providerVisibility.restore([...new Set([...ids, ...Object.keys(model.data)])], saved);
  state.creditBasis = ['subscription', 'billing'].includes(model.creditBasis) ? model.creditBasis : defaults.creditBasis;
  let basisPending = null;
  const displayCreditMode = () => state.creditBasis === 'billing' ? 'money' : state.creditMode;
  // 예측 기록은 원단위 사용률로 저장하므로 같은 축을 쓰는 사용률 보기에서만 겹쳐 그릴 수 있다.
  const recordUsable = () => state.mode === 'usage' && !(state.credit && displayCreditMode() === 'estimate');
  // 예측 시각 보기: 고른 시각에 기록돼 있던 예측을 보이고, 패널에서 시각·고정 비교·이어 붙이는 곡선·5시간 창을 조절한다.
  let recordShownAt = null;
  const recordAgo = ms => {const hours = Math.max(0, Math.round(ms / 3600000)); return hours < 48 ? hours + '시간 전' : Math.floor(hours / 24) + '일 ' + hours % 24 + '시간 전';};
  const syncRecordPanel = (range, at, lines, domain) => {
    const panel = el('record-panel'), asof = state.recordMode !== 'base';
    panel.hidden = !(state.paceRecord && model.forecastEnabled !== false && recordUsable());
    el('record-asof').setAttribute('aria-pressed', String(asof)); el('record-base').setAttribute('aria-pressed', String(!asof));
    el('record-controls').hidden = !asof;
    if (panel.hidden || !asof) return;
    const slider = el('record-time'), usable = !!range && at !== null;
    slider.disabled = !usable; el('record-latest').disabled = !usable;
    // 10분 간격 눈금. 끝 눈금은 최신 예측을 뜻한다(눈금에 안 맞는 최신 시각 때문에 끝에 못 닿지 않게 끝을 눈금에 맞춘다).
    if (usable) {slider.min = String(range.lo); slider.step = '600000'; slider.max = String(range.lo + Math.floor((range.hi - range.lo) / 600000) * 600000); slider.value = String(at);}
    const pin = state.recordPin !== null && range && state.recordPin >= range.lo && state.recordPin <= range.hi ? state.recordPin : null;
    el('record-pin').setAttribute('aria-pressed', String(pin !== null)); el('record-pin').textContent = pin !== null ? '고정 해제' : '고정해 비교';
    el('record-ease').value = state.recordEase; el('record-five').checked = state.recordFive;
    recordShownAt = at;
    el('record-label').textContent = !usable ? '기록된 예측이 아직 없습니다.' : '예측 시각 ' + fmt(at) + ' (' + recordAgo(model.now - at) + ')' + (lines.some(l => !l.pin && l.blended) ? ' · 저장된 두 예측 사이를 보정한 값' : '') + (pin !== null ? ' · 고정 ' + fmt(pin) : '') + (domain && at < domain[0] ? ' · 표시 기간 밖' : '');
  };
  const recordTitleBase = count => !recordUsable() ? '예측 기록은 사용률 보기에서 표시합니다. 추가 크레딧을 사용량에 누적하는 보기에서는 표시하지 않습니다.' : state.paceRecord && !count ? '표시 구간에 기준 예측이 아직 없습니다. 5시간 창은 주기 시작 30분 뒤, 주간 창은 6시간 뒤의 예측을 기준으로 남깁니다.' : '주기마다 하나로 고정한 기준 예측(5시간 창은 주기 시작 30분 뒤, 주간 창은 6시간 뒤의 예측)을 실제 사용량 위에 겹쳐 소진 모양을 비교합니다.' + (state.paceRecord ? ' 표시 중 ' + count + '개.' : '');
  const recordTitle = count => state.recordMode === 'base' || !recordUsable() ? recordTitleBase(count) : state.paceRecord && !count ? '고른 시각에 기록된 예측이 표시 구간에 없습니다. 주간 창은 6시간, 5시간 창은 1시간마다 예측을 남깁니다.' : '고른 시각에 기록돼 있던 예측을 실제 사용량 위에 겹쳐 소진 모양을 비교합니다. 패널에서 예측 시각을 바꿉니다.' + (state.paceRecord ? ' 표시 중 ' + count + '개.' : '');
  let hoveredProvider = null, emphasizedTarget = null, hoverPosition = null, lastEmphasizedSeries = null;
  let lastTipKey = '', tipW = 0, tipH = 0;
  // 기호 경로 문자열은 모양·크기마다 한 번만 만든다. 위치는 transform으로 옮긴다.
  const symbolTypes = {circle: d3.symbolCircle, diamond: d3.symbolDiamond, triangle: d3.symbolTriangle}, symbolCache = new Map();
  const symbolPath = (type, size) => {const key = type + size; let d = symbolCache.get(key); if (d === undefined) symbolCache.set(key, d = d3.symbol().type(symbolTypes[type]).size(size)()); return d;};
  // 강조 색인은 그릴 때 DOM 탐색 없이 직접 채우고, 바뀐 노드만 갱신한다.
  let traceIndex = [];

  function emphasize(provider, series = null) {
    const target = providerVisibility.visible(ids, state.hiddenProviders).includes(provider) ? provider : null;
    const stamp = series ? 'series:' + series : 'provider:' + (target || '');
    lastEmphasizedSeries = series;
    if (stamp === emphasizedTarget) return;
    emphasizedTarget = stamp;
    const chart = el('chart');
    if (series) chart.dataset.highlightSeries = series; else delete chart.dataset.highlightSeries;
    if (!traceIndex.length) return;
    for (const item of traceIndex) {
      const muted = Boolean(series ? item.owner && item.key !== series : target && item.owner && item.owner !== target);
      const highlighted = Boolean(series && item.key === series && item.highlightable);
      if (muted !== item.muted) {
        item.muted = muted;
        if (muted && !item.opSet) {item.opSet = true; item.node.style.setProperty('--ua-trace-opacity', String(item.op));}
        item.node.classList.toggle('ua-muted-trace', muted);
      }
      if (highlighted !== item.highlighted) {item.highlighted = highlighted; item.node.classList.toggle('ua-highlight-trace', highlighted);}
    }
  }
  const clockFormat = new Intl.DateTimeFormat('ko-KR', {hour:'2-digit', minute:'2-digit', hour12:false});
  const fmtFormat = new Intl.DateTimeFormat('ko-KR', {month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false});
  const fmt = time => fmtFormat.format(new Date(time));
  const round = n => Math.round(n * 10) / 10;
  const dash = w => w === 'week' ? '7 4' : w === 'money' ? '1 5' : null;
  const command = name => api.postMessage({type: 'command', command: name});
  const number = n => typeof n === 'number' && Number.isFinite(n);
  const gaps = globalThis.usageAtlasGaps;
  const creditGraphs = globalThis.usageAtlasCreditSeries;
  const chartGraphs = globalThis.usageAtlasChartSeries;
  const forecasts = globalThis.usageAtlasForecast;
  const seriesKey = s => s.key || `${s.id}-${s.w}`;
  const axisCanvas = document.createElement('canvas'); axisCanvas.width = axisCanvas.height = 1;
  const axisContext = axisCanvas.getContext('2d');
  const axisWidths = new Map();
  function measureAxis(text) {
    if (!axisWidths.has(text)) {
      if (axisWidths.size >= 1024) axisWidths.clear();
      axisWidths.set(text, axisContext.measureText(text).width);
    }
    return axisWidths.get(text);
  }
  const creditAt = (id, time) => {const l = model.data[id]?.ledger || []; const n = d3.bisector(x => x.time).right(l, time) - 1; return n >= 0 ? l[n].credit?.[state.mode] ?? null : null;};
  const creditPoints = id => (model.data[id]?.ledger || []).map(p => ({...p, amount: p.credit?.[state.mode] ?? null, reset:p.credit?.reset, gapContext:state.mode === 'total' ? p.credit?.cumulativeSegment ?? p.credit?.segment : p.credit?.segment, gapPolicy:state.mode === 'total' ? 'cumulative' : 'cycle', continuous: !!p.credit?.[state.mode + 'Continuous']}));
  const creditUnit = id => model.data[id]?.ledgerUnit || 'USD';
  const creditAvailable = id => model.data[id]?.ledgerAvailable ?? number(model.data[id]?.last?.spentUsd);
  const canEstimate = id => {
    if (state.creditBasis === 'billing') return number(model.data[id]?.ledger?.at(-1)?.billing?.[state.mode]);
    const windows = Object.values(model.data[id]?.windows || {}).filter(points => number(points.at(-1)?.value));
    return creditAvailable(id) && windows.length > 0 && windows.every(points => number(creditGraphs.value(points.at(-1), state.mode, state.basis, points.at(-1)?.mult).y));
  };
  const feeNumber = n => globalThis.usageAtlasAmountFormat.format(n, state.mode === 'delta' ? 8 : 4);
  const creditNumber = (n, providerOrUnit) => globalThis.usageAtlasAmountFormat.format(n, providerOrUnit === 'codex' || providerOrUnit === 'credits' ? model.codexCreditDecimals : model.claudeUsdDecimals);
  // 범위만 바뀐 프레임은 공급자 표시줄·컨트롤 동기화를 건너뛴다. 전체 갱신이 같은 프레임에 요청되면 그쪽이 우선한다.
  let fullPending = false, rangeOnly = false, navWidth = 0, axisFont = '';
  let frameTicket = 0, rangeBatch;
  const requestDraw = () => {rangeBatch = undefined; frameTicket++; fullPending = true; cancelAnimationFrame(raf); raf = requestAnimationFrame(draw);};
  let drawingUpdate = false;
  function drawUpdate() {
    if (drawingUpdate || fullPending || rangeOnly || rangeBatch || document.hidden) {requestDraw(); return;}
    cancelAnimationFrame(raf);
    fullPending = true;
    const work = draw();
    if (work) {
      drawingUpdate = true;
      work.finally(() => {drawingUpdate = false;});
    }
  }
  function requestRangeDraw() {
    if (fullPending || document.hidden) {
      requestDraw();
      return;
    }
    rangeOnly = true;
    const ticket = ++frameTicket;
    if (rangeBatch) {
      rangeBatch.ticket = ticket;
      return;
    }
    const batch = rangeBatch = {ticket, work:undefined};
    function flush() {
      if (batch.ticket === frameTicket) batch.work = draw();
      return batch.work;
    }
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (rangeBatch !== batch) return;
      rangeBatch = undefined;
      return flush();
    });
    queueMicrotask(() => {
      if (rangeBatch === batch && !document.hidden) flush();
    });
  }
  const historyDays = value => Number.isInteger(value) && value >= 1 && value <= 365 ? value : 7;
  const defaultRange = extent => bounded([model.now - historyDays(model.chartHistoryDays) * 86400000, model.now + week], extent);
  const resetRange = () => {state.range = null; if (view) view.domain = defaultRange(view.extent); save(); requestRangeDraw();};
  function bounded(range, extent) {
    const span = Math.min(extent[1] - extent[0], Math.max(minSpan, range[1] - range[0]));
    const start = Math.max(extent[0], Math.min(extent[1] - span, range[0]));
    return [start, start + span];
  }
  function setRange(range, persist = true) {
    const next = bounded(range, view.extent);
    if (view.domain && next[0] === view.domain[0] && next[1] === view.domain[1]) return;
    state.range = next;
    view.domain = next;
    if (persist) save();
    requestRangeDraw();
  }
  function navigator() {
    const {extent, domain} = view, duration = extent[1] - extent[0];
    const position = time => (time - extent[0]) / duration * 100;
    el('nav-thumb').style.left = position(domain[0]) + '%';
    el('nav-thumb').style.width = (domain[1] - domain[0]) / duration * 100 + '%';
    el('nav-thumb').dataset.compact = String((domain[1] - domain[0]) / duration * (navWidth || el('navigator').clientWidth) < 36);
    el('nav-now').style.left = position(model.now) + '%';
    el('history-controls').setAttribute('aria-busy', String(historyBusy));
    for (const button of el('history-controls').querySelectorAll('button')) {
      button.disabled = historyBusy || domain[0] <= extent[0] + 1 && model.historyHasMore !== true;
      if (historyBusy) button.title = '과거 기록을 불러오는 중입니다';
      else if (button.disabled) button.title = '보관된 가장 오래된 기록까지 표시 중입니다';
      else button.title = `표시 시작일을 ${button.textContent} 이전으로 확장`;
    }
    for (const [part, value, min, max] of [
      ['start', domain[0], extent[0], domain[1] - minSpan]
      , ['end', domain[1], domain[0] + minSpan, extent[1]]
      , ['pan', (domain[0] + domain[1]) / 2, extent[0] + (domain[1] - domain[0]) / 2, extent[1] - (domain[1] - domain[0]) / 2]
    ]) {
      const node = el('nav-' + part);
      node.setAttribute('aria-valuemin', min); node.setAttribute('aria-valuemax', max); node.setAttribute('aria-valuenow', value);
      node.setAttribute('aria-valuetext', part === 'pan' ? `${fmt(domain[0])} – ${fmt(domain[1])}` : fmt(value));
      node.setAttribute('aria-describedby', 'ua-nav-help');
    }
  }
  function earlier(time, unit) {
    const date = new Date(time);
    if (unit === 'week') date.setDate(date.getDate() - 7);
    else {
      const day = date.getDate(); date.setDate(1);
      if (unit === 'month') date.setMonth(date.getMonth() - 1);
      else date.setFullYear(date.getFullYear() - 1);
      const end = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
      date.setDate(Math.min(day, end));
    }
    return date.getTime();
  }
  const historyControls = el('history-controls');
  for (const type of ['pointerdown', 'dblclick', 'keydown']) historyControls.addEventListener(type, event => event.stopPropagation());
  historyControls.addEventListener('click', event => {
    const button = event.target.closest('button[data-history-unit]');
    if (!button || !view || button.disabled) return;
    event.stopPropagation();
    const from = earlier(view.domain[0], button.dataset.historyUnit);
    if (model.historyArchive && from < view.extent[0]) {
      historyBusy = true; el('history-status').textContent = '불러오는 중…'; navigator();
      api.postMessage({type: 'historyExtend', from, end: view.domain[1]});
    } else setRange([Math.max(view.extent[0], from), view.domain[1]]);
  });
  let observationSequence = -1, observationRows = new Map(), observationErrors = {};
  function receiveObservations(packet) {
    if (!packet || !Number.isSafeInteger(packet.sequence) || packet.sequence <= observationSequence || !Array.isArray(packet.rows)) return false;
    observationSequence = packet.sequence;
    observationRows = new Map(packet.rows.filter(row => row && providerVisibility.valid(row.provider) && number(row.time)).map(row => [row.provider, row]));
    observationErrors = packet.errors || {};
    return true;
  }
  receiveObservations(model.observationPreview);
  const providerSummary = new WeakMap();
  function providerInfo() {
    for (const id of ids) {
      const p = model.data[id], pendingRow = observationRows.get(id), last = pendingRow || p?.last;
      const message = pendingRow ? '저장 중' : observationErrors[id] || p?.status?.message || '수집 대기';
      const stale = Boolean(last && model.now - last.time > (number(model.staleAfterMs) ? model.staleAfterMs : 900000));
      const plan = last?.plan || '요금제 미확인';
      const status = `${message}${stale ? ' · 기록 지연' : ''}${last ? ' · ' + clockFormat.format(last.time) : ''}`;
      const detail = `${plan} · ${status} · 최근 관측 ${last ? fmt(last.time) : '없음'}${p?.status?.next ? ' · 다음 조회 ' + fmt(p.status.next) : ''}`;
      const button = el(id), total = creditAt(id, model.now), available = creditAvailable(id);
      const pending = state.credit && !canEstimate(id);
      const key = JSON.stringify([detail, stale, message, names[id], state.hiddenProviders.includes(id), last?.windows,
        state.mode, state.credit, state.creditMode, state.creditBasis, total, available, pending, last?.creditBalance,
        creditUnit(id), model.codexCreditDecimals, model.claudeUsdDecimals, p?.ledger?.at(-1)?.billing]);
      if (providerSummary.get(button) === key) continue;
      providerSummary.set(button, key);
      const descriptions = [];
      if (pendingRow) button.dataset.observationTime = String(last.time);
      else delete button.dataset.observationTime;
      for (const w of ['five', 'week']) {
        const v = last?.windows[w]?.used, cell = root.querySelector(`[data-legend-cell="${id}-${w}"]`);
        cell.textContent = number(v) ? `${round(v)}% · 잔여 ${round(100 - v)}%` : '-';
        cell.parentElement.style.setProperty('--u', (number(v) ? Math.max(0, Math.min(100, v)) : 0) + '%');
        cell.title = `${labels[w]} ${number(v) ? `사용 ${round(v)}% · 잔여 ${round(100 - v)}%` : '-'}`;
        descriptions.push(cell.title);
      }
      el(id + '-plan').textContent = plan; el(id + '-plan').title = '현재 요금제 ' + plan; el(id + '-status').textContent = status; el(id + '-status').title = detail;
      el(id).title = (state.hiddenProviders.includes(id) ? names[id] + ' 그래프 표시' : names[id] + ' 그래프 숨기기') + ' · ' + detail; el(id).dataset.stale = String(stale || message !== '정상');
      el(id).setAttribute('aria-label', `${names[id]} 그래프 ${state.hiddenProviders.includes(id) ? '표시' : '숨기기'}. ${descriptions.join('. ')}. ${detail}`);
      if (pendingRow && state.credit) {
        const native = number(last.creditBalance) ? '잔액 ' + creditNumber(last.creditBalance, id) + ' 크레딧'
          : number(last.spentUsd) ? '관측 지출 $' + creditNumber(last.spentUsd, id) : '';
        el(id + '-credit').textContent = native; el(id + '-credit').title = native;
        el(id).dataset.creditState = 'pending';
        continue;
      }
      const unit = creditUnit(id);
      const summary = !available || !number(total) ? '-' : unit === 'credits' ? `관측 감소 ${creditNumber(total, id)} 크레딧${number(last?.creditBalance) ? ' · 잔액 ' + creditNumber(last.creditBalance, id) : ''}` : `관측 지출 $${creditNumber(total, id)}`;
      if (providerVisibility.isAntigravity(id) || id === 'antigravity') {el(id + '-credit').textContent = state.credit ? '-' : ''; el(id + '-credit').title = '추가 크레딧 소비 자료 없음'; el(id).dataset.creditState = state.credit ? 'unavailable' : 'off'; continue;}
      const conversion = state.creditBasis === 'billing' ? (pending ? '금액 기준 · 가격 미확인' : '공식 월 기본 구독료 대비 지출 비율') : pending ? `자동 환산 대기 · ${!creditAvailable(id) ? '원단위 기록 없음' : state.mode === 'usage' && !number(total) ? '주간 기준 미확인' : '관측 근거 부족'} · 합산 대기` : state.creditMode === 'estimate' ? '사용률에 추정 합산' : '크레딧·금액 ' + ({usage: '주간 사용', delta: '변화량', total: '전체 누적'}[state.mode]);
      el(id).dataset.creditState = !state.credit ? 'off' : pending ? 'pending' : displayCreditMode() === 'estimate' ? 'estimated' : 'native';
      el(id + '-credit').textContent = !state.credit ? '' : pending ? (state.creditMode === 'money' ? summary + ' · 환산 대기' : conversion) : state.creditMode === 'estimate' ? '추정 합산 · ' + summary : summary;
      if (state.credit && state.creditBasis === 'billing') {const value = p?.ledger?.at(-1)?.billing?.[state.mode]; el(id + '-credit').textContent = (number(value) ? '금액 ' + feeNumber(value) + '% · ' : '금액 - · ') + summary;}
      el(id + '-credit').title = conversion + ' · ' + summary + (state.creditBasis === 'billing' ? ' · 기본 월 요금 ' + (number(p?.ledger?.at(-1)?.billing?.monthlyUsd) ? '$' + p.ledger.at(-1).billing.monthlyUsd : '-') + ' · 공식 가격 확인 ' + (p?.ledger?.at(-1)?.billing?.priceVerifiedAt || '-') + ' · 실제 청구액 아님' : '') + (unit === 'credits' ? ' · 잔액 감소 관측값이며 충전·만료·조정을 구분하는 결제 내역은 아닙니다.' : '');
      if (state.credit) el(id).setAttribute('aria-label', el(id).getAttribute('aria-label') + '. ' + summary + conversion);
    }
    const environment = `${model.host || '로컬'} · 기록 ${model.count ?? 0}건`;
    el('environment').textContent = environment; el('environment').title = environment;
  }
  const quota = (id, w, memo) => chartGraphs.quota(model.data[id], id, w, {...state, antigravitySmoothingMinutes: model.antigravitySmoothingMinutes, credit: state.credit && state.creditBasis !== 'billing'}, memo);

  function syncProviders() {
    for (const name of pointCaches.keys()) if (!model.data[name.split('/')[0]]) pointCaches.delete(name);
    const extra = [...new Set([...Object.keys(model.data), ...observationRows.keys()])].filter(id => providerVisibility.isAntigravity(id) || id === 'antigravity');
    const available = ['codex', 'claude', ...extra];
    ids.splice(0, ids.length, ...available.filter(id => providerVisibility.enabled(id, observationRows.has(id) ? {last:observationRows.get(id)} : model.data[id], model.visibility)));
    for (const id of ['codex', 'claude']) el(id).hidden = !ids.includes(id);
    providerKeys.splice(0, providerKeys.length, ...[...ids].sort((a, b) => b.length - a.length));
    for (const node of root.querySelectorAll('[data-antigravity]')) if (!ids.includes(node.dataset.antigravity)) node.remove();
    for (const id of extra.filter(id => ids.includes(id))) {
      const label = observationRows.get(id)?.label || model.data[id]?.last?.label;
      names[id] = providerVisibility.name(id, label);
      colors[id] = 'light-dark(' + providerVisibility.color(id, false) + ',' + providerVisibility.color(id, true) + ')';
      let button = el(id);
      if (!button) {
        button = el('codex').cloneNode(true); button.hidden = false; button.id = 'ua-' + id; button.dataset.antigravity = id;
        button.querySelector('strong').textContent = names[id];
        button.querySelector('.ua-dot').className = 'ua-dot ua-dot-antigravity';
        for (const node of button.querySelectorAll('[id]')) node.id = node.id.replace('codex', id);
        for (const window of ['five', 'week']) button.querySelector('[data-legend-cell="codex-' + window + '"]').dataset.legendCell = id + '-' + window;
        root.querySelector('.ua-providers').append(button); bindProvider(id);
      }
      button.querySelector('strong').textContent = names[id]; button.style.setProperty('--c', colors[id]);
    }
    root.querySelector('.ua-providers').dataset.expanded = String(ids.length > 2);
    root.querySelector('.ua-providers').dataset.count = ids.length;
    root.querySelector('.ua-providers').hidden = ids.length === 0;
  }
  let controlsKey;
  function sync() {
    const key = JSON.stringify([state.mode, state.basis, state.credit, state.creditMode, state.creditBasis, state.refs, state.paceRecord,
      state.hiddenProviders, model.visibility, model.forecastEnabled, model.colorMode, model.theme, model.tooltipTransparency,
      model.pageWidth, model.pageHeight, [...observationRows].map(([id, row]) => [id,row.label]), Object.entries(model.data).map(([id,p]) => [id,p.last?.label])]);
    if (key === controlsKey) return;
    controlsKey = key;
    syncProviders();
    for (const k of ['mode', 'basis']) el(k).value = state[k];
    for (const k of ['credit', 'refs']) el(k).checked = state[k];
    const visible = providerVisibility.visible(ids, state.hiddenProviders);
    root.dataset.visibleProviders = visible.join(',');
    for (const id of ids) {el(id).setAttribute('aria-pressed', String(visible.includes(id))); el(id).dataset.visible = String(visible.includes(id));}
    el('credit-mode').value = displayCreditMode(); el('credit-mode').disabled = !state.credit;
    el('credit-mode').querySelector('[value=estimate]').disabled = state.creditBasis === 'billing';
    for (const value of ['subscription', 'billing']) {el('credit-' + value).checked = state.creditBasis === value; el('credit-' + value).disabled = !state.credit;}
    root.dataset.creditBasis = state.creditBasis;
    root.dataset.creditMode = state.credit ? displayCreditMode() : 'off';
    el('refs').disabled = state.basis !== 'base' || state.mode === 'delta';
    el('pace-record').setAttribute('aria-pressed', String(state.paceRecord)); el('pace-record').hidden = model.forecastEnabled === false;
    el('pace-record').setAttribute('aria-disabled', String(!recordUsable()));
    state.theme = model.colorMode || 'system';
    root.style.setProperty('--ua-tooltip-opacity', (100 - (number(model.tooltipTransparency) ? Math.max(0, Math.min(100, model.tooltipTransparency)) : 14)) + '%');
    for (const [key, fallback, automatic] of [
        ['pageWidth', 1440, '100%']
      , ['pageHeight', 0, '100%']
    ]) {
      const value = Number.isInteger(model[key]) && model[key] >= 0 && model[key] <= 16384 ? model[key] : fallback;
      root.style.setProperty(key === 'pageWidth' ? '--ua-page-width' : '--ua-page-height', value === 0 ? automatic : value + 'px');
    }
    root.style.colorScheme = state.theme === 'system' ? ([2, 3].includes(model.theme) ? 'dark' : 'light') : state.theme;
    document.documentElement.style.colorScheme = root.style.colorScheme;
  }
  // 점 전체에 대한 O(N) 계산은 데이터·보기 모드가 바뀔 때만 한다. 확대·이동 프레임은 이 결과를 재사용한다.
  const chunkify = (points, broken) => {
    const chunks = []; let chunk = [];
    for (const p of points) {if (broken(p) && chunk.length) {chunks.push(chunk); chunk = [];} if (number(p.y)) chunk.push(p); else if (chunk.length) {chunks.push(chunk); chunk = [];}}
    if (chunk.length) chunks.push(chunk);
    return chunks;
  };
  let derived = null, drawSeq = 0;
  const windowCache = new WeakMap();
  const pointCaches = new Map();
  function preparedWindow(id, window, key) {
    const input = model.data[id]?.windows?.[window], available = creditAvailable(id);
    const cached = input && windowCache.get(input);
    if (cached && cached.key === key && cached.available === available && cached.id === id && cached.window === window) return cached.series;
    const name = id + '/' + window;
    let memo = pointCaches.get(name);
    if (!memo || memo.key !== key || memo.available !== available) {
      pointCaches.set(name, memo = {key, available});
    }
    const series = quota(id, window, memo).map(s => ({...s, hasData:s.points.some(p => number(p.y)),
      hasEstimated:s.points.some(p => p.estimated), bridges:gaps.bridges(s.points, 'y'), chunks:chunkify(s.points, p => !p.continuous)}));
    if (input) windowCache.set(input, {key, available, id, window, series});
    return series;
  }
  function derive() {
    const visible = providerVisibility.visible(ids, state.hiddenProviders);
    const key = [state.mode, state.basis, state.credit, state.creditMode, state.creditBasis, displayCreditMode(), model.antigravitySmoothingMinutes, visible.join()].join('|');
    const sources = ids.flatMap(id => {
      const p = model.data[id];
      return [id, p?.windows?.five, p?.windows?.week, p?.events, p?.ledger, p?.ledgerAvailable, number(p?.last?.spentUsd)];
    });
    if (derived && derived.key === key && derived.firstObserved === model.firstObserved &&
        sources.length === derived.sources.length && sources.every((value, i) => value === derived.sources[i])) return derived;
    const quotas = new Map(visible.flatMap(id => ['five', 'week'].map(w => [id + '-' + w, preparedWindow(id, w, key)])));
    const data = [...quotas.values()].flat();
    const firstPoints = ids.flatMap(id => Object.values(model.data[id]?.windows || {}).filter(rows => rows.length).map(rows => rows[0].time));
    const events = visible.flatMap(id => chartGraphs.events(model.data[id], id, {...state, antigravitySmoothingMinutes: model.antigravitySmoothingMinutes}).map(e => ({...e, id, w: e.window}))).filter(e => e.kind !== 'scheduled-reset');
    const nativeCredits = visible.filter(id => state.credit && creditAvailable(id) && displayCreditMode() === 'money' && model.data[id]?.ledger.some(p => number(p.credit?.[state.mode])));
    const nativeData = nativeCredits.flatMap(id => creditGraphs.series(model.data[id], id, state)).map(s => ({...s, hasData: s.points.some(p => number(p.y)), hasEstimated: s.points.some(p => p.estimated), bridges: gaps.bridges(s.points, 'y'), chunks: chunkify(s.points, p => p.continuous === false)}));
    const hasEstimated = data.some(s => s.hasEstimated) || nativeData.some(s => s.hasEstimated);
    const nativePoints = Object.fromEntries(nativeCredits.map(id => [id, creditPoints(id)]));
    const nativeBridges = Object.fromEntries(nativeCredits.map(id => [id, gaps.bridges(nativePoints[id], 'amount')]));
    const cycleEnds = [];
    for (const s of data) {
      const byTime = new Map(s.points.map(p => [p.time, p]));
      for (const next of s.points) if (['scheduled-reset', 'early-reset'].includes(next.event?.kind)) {
        const p = byTime.get(next.event.fromTime);
        if (!p || !number(p.y)) continue;
        cycleEnds.push({s, p, event: next.event});
      }
    }
    const firstTime = model.firstObserved ?? Math.min(...firstPoints);
    derived = {sources, firstObserved:model.firstObserved, key, visible, quotas, data, hasPoints: firstPoints.length > 0, events, nativeCredits, nativeData, nativePoints, nativeBridges, cycleEnds, hasEstimated, firstTime: Number.isFinite(firstTime) ? firstTime : undefined};
    return derived;
  }
  // The active frame stays interactive until commit. Update the preceding detached layers for the next swap.
  let spareTicks, spareEnds, spareEvents, activeTicks, activeEnds, activeEvents;
  const svgNode = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
  function attribute(node, name, value) {
    const text = String(value);
    if (node.getAttribute(name) !== text) node.setAttribute(name, text);
  }
  function timeTicks(group, axis, left, bottom) {
    let index = 0;
    const children = group.tickNodes ||= [];
    const take = tag => {
      let node = children[index++];
      if (node?.localName !== tag) {
        const next = svgNode(tag);
        if (node) node.replaceWith(next); else group.appendChild(next);
        node = children[index-1] = next;
      }
      return node;
    };
    for (const [kind, ticks, length] of [['day', axis.dayTicks, 8], ['hour', axis.hourTicks, 4]]) {
      const node = take('path');
      attribute(node, 'data-' + kind + '-ticks', ticks.length);
      attribute(node, 'd', ticks.map(px => `M${left + px},${bottom}v${length}`).join(''));
      attribute(node, 'stroke', 'var(--ua-muted)');
      attribute(node, 'stroke-width', kind === 'day' ? 1 : .6);
      attribute(node, 'opacity', kind === 'day' ? .8 : .5);
      attribute(node, 'fill', 'none');
    }
    for (const [ticks, isDate] of [[axis.hours, false], [axis.dates, true]]) for (const tick of ticks) {
      const node = take('text');
      attribute(node, 'x', left + tick.x);
      attribute(node, 'y', bottom + (isDate ? (axis.hours.length ? 35 : 19) + tick.row * 16 : 19));
      node.toggleAttribute('data-hour-label', !isDate);
      node.toggleAttribute('data-date-tick', isDate);
      if (isDate) attribute(node, 'data-date-keys', tick.keys.join(','));
      else node.removeAttribute('data-date-keys');
      attribute(node, 'data-axis-time', tick.time);
      attribute(node, 'data-axis-context', !!tick.context);
      attribute(node, 'text-anchor', tick.anchor);
      if (node.textContent !== tick.text) node.textContent = tick.text;
    }
    while (children.length > index) children.pop().remove();
  }
  function drawObservations() {
    const chart = el('chart');
    chart.querySelector('[data-observations]')?.remove();
    if (!observationRows.size || !view || state.mode !== 'usage' || state.basis !== 'current' ||
        state.credit && displayCreditMode() === 'estimate' || !view.observationY) return;
    const group = svgNode('g');
    group.setAttribute('data-observations', '');
    group.setAttribute('pointer-events', 'none');
    for (const [id, row] of observationRows) {
      if (!ids.includes(id) || state.hiddenProviders.includes(id) || row.time < view.domain[0] || row.time > view.domain[1]) continue;
      for (const w of ['five', 'week']) {
        const value = row.windows?.[w]?.used;
        if (!number(value)) continue;
        const cy = view.observationY(value);
        if (cy < view.top || cy > view.bottom) continue;
        const dot = svgNode('circle');
        attribute(dot, 'data-observation-time', row.time); attribute(dot, 'data-provider', id); attribute(dot, 'data-window', w);
        attribute(dot, 'cx', view.observationX(row.time)); attribute(dot, 'cy', cy); attribute(dot, 'r', w === 'week' ? 4 : 3);
        attribute(dot, 'stroke', colors[id]); attribute(dot, 'fill', 'var(--ua-bg)'); attribute(dot, 'stroke-width', 2);
        group.appendChild(dot);
      }
    }
    if (group.childElementCount) chart.appendChild(group);
  }
  let renderChannel;
  function resumeRender() {
    if (globalThis.scheduler?.yield) return globalThis.scheduler.yield();
    if (typeof MessageChannel === 'undefined') return new Promise(resolve => setTimeout(resolve, 0));
    if (!renderChannel) {
      renderChannel = new MessageChannel();
      renderChannel.port1.onmessage = () => renderContinuations.shift()?.();
    }
    return new Promise(resolve => {renderContinuations.push(resolve); renderChannel.port2.postMessage(0);});
  }
  const renderContinuations = [];
  function draw() {
    const ticket = ++frameTicket, frame = renderFrame();
    function advance() {
      const start = performance.now();
      while (ticket === frameTicket) {
        if (frame.next().done) return;
        if (model.count >= 256 && performance.now() - start >= 8) {
          const resume = resumeRender();
          return resume.then(advance);
        }
      }
    }
    return advance();
  }
  function* renderFrame() {
    const nextTraces = [], lines = [], trends = [], markers = [], axisLabels = [];
    const addTrace = (sel, key, owner, highlightable, op = 1) => {
      const node = sel.node();
      node.classList.add('ua-trace');
      if (node.hasAttribute('data-series') || node.hasAttribute('data-interpolated')) lines.push(node);
      else if (node.hasAttribute('data-forecast-trend')) trends.push(node);
      else if (node.hasAttribute('data-forecast-marker')) markers.push(node);
      nextTraces.push({node, key, owner, highlightable, op, opSet: op === 1, muted: false, highlighted: false});
      return sel;
    };
    const previousHover = hoverPosition;
    const chartFocused = document.activeElement?.hasAttribute('data-chart-hit');
    const focusedLine = document.activeElement?.dataset?.detailsLine;
    const focusedForecast = document.activeElement?.dataset?.forecastMarker;
    const focusedForecastTrend = document.activeElement?.dataset?.forecastTrend;
    // 레이아웃 읽기는 DOM을 바꾸기 전에 한 번에 모아 강제 레이아웃을 피한다.
    drawSeq++;
    const skipChrome = rangeOnly && !fullPending; rangeOnly = fullPending = false;
    const chartBox = el('chart').getBoundingClientRect();
    navWidth = el('navigator').clientWidth;
    if (!axisFont) axisFont = `12px ${getComputedStyle(root).fontFamily}`;
    if (!skipChrome) {sync(); providerInfo();}
    el('tooltip').hidden = true; el('guide').hidden = true; el('selection').hidden = true; lastTipKey = '';
    yield;
    const chartRoot = d3.select(el('chart'));
    const svg = d3.select(document.createElementNS('http://www.w3.org/2000/svg','g'));
    const width = Math.max(240, chartBox.width), narrow = width < 700;
    const height = Math.max(200, chartBox.height), left = narrow ? 42 : 58, right = Math.max(left + 60, width - 12), top = 32;
    const {visible, quotas, data, hasPoints, events, nativeCredits, nativeData, nativePoints, nativeBridges, cycleEnds: cycleEndList, hasEstimated, firstTime} = derive();
    yield;
    const resets = visible.flatMap(id => ['five', 'week'].map(w => ({id, w, time: model.data[id]?.last?.windows[w]?.reset}))).filter(r => number(r.time) && r.time > model.now);
    const start = firstTime ?? model.now;
    // 첫 기록이 최근이어도 현재를 중앙에 놓도록 과거 빈 구간을 확보한다.
    const full = [Math.min(start, model.now - week), model.now + week];
    const domain = state.range ? bounded(state.range, full) : defaultRange(full);
    axisContext.font = axisFont;
    const axis = globalThis.usageAtlasTimeAxis.layout(domain, right - left, measureAxis);
    const dateRows = Math.max(1, ...axis.dates.map(tick => tick.row + 1)), axisRows = dateRows + (axis.hours.length ? 1 : 0);
    const bottom = height - 112 - Math.max(0, axisRows - 2) * 16;
    const nextView = {extent: full, domain, left, right, width, top, bottom, height};
    const x = d3.scaleLinear().domain(domain).range([left, right]);
    const forecastTrends = model.forecastEnabled === false ? [] : visible.flatMap(id => ['five', 'week'].map(w => {
      const provider = model.data[id], last = provider?.windows?.[w]?.at(-1), curve = forecasts.curve(provider?.forecast?.[w], last, state, model.now);
      if (!curve) return null;
      // 추정 합산 보기에서는 관측선과 같은 기준(구독 + 추가 크레딧 환산)에서 예상선을 잇는다.
      if (state.credit && displayCreditMode() === 'estimate') {
        const observed = quotas.get(id + '-' + w).flatMap(s => s.points).find(p => p.time === last.time && number(p.y));
        if (!observed) return null;
        const offset = observed.y - curve.points[0].y;
        if (offset) {curve.points = curve.points.map(p => ({...p, y: p.y + offset})); curve.range = curve.range.map(p => ({...p, low: p.low + offset, high: p.high + offset}));}
      }
      return {id, w, ...curve};
    })).filter(s => s && s.points.at(-1).time >= domain[0] && s.points[0].time <= domain[1]);
    // 예측 기록: 지나간 시간의 과거 예측선을 실제 사용량 위에 겹친다. 사용률 보기에서만 같은 축으로 비교할 수 있다.
    yield;
    const recordOn = state.paceRecord && model.forecastEnabled !== false && recordUsable();
    // 기준 고정: 주기마다 하나로 고정한 기준 예측. 예측 시각: 고른 시각에 기록돼 있던 예측(스냅샷 사이는 베지어로 보정).
    let recordLines = [], recordRange = null, recordAtTime = null;
    if (recordOn && state.recordMode === 'base') recordLines = visible.flatMap(id => ['five', 'week'].flatMap(w => forecasts.baseline(model.forecastRecord?.[id]?.[w], {now: model.now, domain, basis: state.basis, window: w}).map(line => ({id, w, ...line}))));
    else if (recordOn) {
      const windows = state.recordFive ? ['five', 'week'] : ['week'];
      recordRange = forecasts.asOfRange(visible.flatMap(id => windows.map(w => model.forecastRecord?.[id]?.[w] || [])), model.now);
      if (recordRange) {
        recordAtTime = state.recordAt === null || state.recordAt >= recordRange.hi ? recordRange.hi : Math.max(recordRange.lo, state.recordAt);
        const ease = forecasts.easings[state.recordEase] || forecasts.easings.smooth, pinTime = state.recordPin !== null && state.recordPin >= recordRange.lo && state.recordPin <= recordRange.hi ? state.recordPin : null;
        const linesAt = (at, pin) => visible.flatMap(id => windows.flatMap(w => forecasts.asOf(model.forecastRecord?.[id]?.[w], at, {now: model.now, domain, basis: state.basis, window: w, ease}).map(line => ({id, w, pin, ...line}))));
        recordLines = [...linesAt(recordAtTime, false), ...(pinTime === null ? [] : linesAt(pinTime, true))];
      }
    }
    const recordTrends = recordLines.flatMap(line => ['past', 'future'].filter(part => line[part].length).map(part => ({id: line.id, w: line.w, known: line.known, at: line.at, pin: !!line.pin, blended: !!line.blended, part, points: line[part].map((p, i) => ({...p, continuous: i > 0}))})));
    const rangeExtents = forecastTrends.flatMap(s => ['low','high'].map(field => ({...s, points: (s.range || []).map((p,i)=>({time:p.time,y:p[field],continuous:i>0}))})));
    el('pace-record').title = recordTitle(recordLines.length); el('pace-record').dataset.recordCount = recordLines.length;
    syncRecordPanel(recordRange, recordAtTime, recordLines, domain);
    const plotted = [...data, ...nativeData.filter(s => !s.billing), ...forecastTrends, ...rangeExtents, ...recordTrends.filter(s => s.part === 'past')];
    const {rawTotal, split, refs, maximum, unscaledMaximum} = chartGraphs.limits(plotted, domain, state);
    const units = [...new Set(nativeCredits.map(creditUnit))];
    const y = d3.scaleLinear().domain([0, maximum]).range([bottom, top]);
    nextView.observationX = x; nextView.observationY = y;
    const uy = d3.scaleLinear().domain([0, unscaledMaximum]).range([bottom, top]);
    const feeMaximum = chartGraphs.billingMaximum(nativeData, domain, state.mode);
    const by = d3.scaleLinear().domain([0, feeMaximum]).range([bottom, top]);
    const scale = s => s.billing ? by : split && !s.known ? uy : y;
    const inView = (points, bridges) => {
      const values = [], lo = chartGraphs.lowerBound(points, domain[0]), hi = chartGraphs.upperBound(points, domain[1], lo);
      for (let i = lo; i < hi; i++) if (number(points[i].amount)) values.push(points[i].amount);
      for (const edge of domain) {
        const i = chartGraphs.lowerBound(points, edge), a = points[i - 1], b = points[i];
        if (a && b && b.continuous && number(a.amount) && number(b.amount)) values.push(a.amount + (b.amount - a.amount) * (edge - a.time) / (b.time - a.time));
      }
      return values.concat(gaps.visible(bridges, 'amount', domain));
    };
    const creditRanges = Object.fromEntries(units.map(unit => {
      const values = nativeCredits.filter(id => creditUnit(id) === unit).flatMap(id => inView(nativePoints[id], nativeBridges[id]));
      let lo = d3.min(values) ?? 0, hi = d3.max(values) ?? 1;
      return [unit, [lo, hi]];
    }));
    yield;
    const text = (s, px, py, cls = '') => svg.append('text').attr('x', px).attr('y', py).attr('class', cls).text(s);
    const marker = (g, id, px, py, size = 40) => g.append('path').attr('d', symbolPath(id === 'codex' ? 'circle' : 'diamond', size)).attr('transform', `translate(${px},${py})`).attr('fill', colors[id]).attr('stroke', 'var(--ua-bg)').attr('vector-effect', 'non-scaling-stroke');
    const estimated = hasEstimated || forecastTrends.length > 0;
    const pendingEstimate = state.credit && state.creditBasis !== 'billing' && visible.some(id => !canEstimate(id));
    const rawAxis = state.mode === 'total' ? '미환산 pp' : state.mode === 'delta' ? '원본 pp' : '원본 %';
    text((state.mode === 'delta' ? '변화량 pp' : state.mode === 'total' ? rawTotal && !split ? '관측 누적 pp' : '관측 누적 %' : split ? '기본 용량 %' : '사용률 %') + (estimated ? pendingEstimate ? ' (일부 추정)' : ' (추정)' : pendingEstimate ? ' · 환산 대기' : ''), left, top - 14, 'ua-axis');
    const insideAxis = (value, px, py) => {
      const label = text(value, px, py, 'ua-inside-axis').attr('text-anchor', 'end').attr('data-inside-axis', '');
      axisLabels.push(label.node());
      return label;
    };
    if (split) {insideAxis(rawAxis, right - 5, top - 14).append('title').text(state.mode === 'total' ? '배율 이력이 없는 관측 증가분은 원본 퍼센트포인트로 유지' : '배율 미확인: 해당 요금제 한도 기준'); for (const n of uy.ticks(3)) insideAxis(round(n), right - 5, uy(n) + 4);}
    if (state.credit && state.creditBasis === 'billing') {
      const offset = split ? Math.max(measureAxis(rawAxis), ...uy.ticks(3).map(value => measureAxis(String(round(value))))) + 16 : 0;
      const axisX = right - 5 - offset;
      insideAxis('금액 %', axisX, top - 14).attr('data-billing-axis', '').append('title').text('공식 월 기본 요금 대비 비율. 100%는 구독 한도 소진이 아닙니다.');
      for (const value of by.ticks(3)) insideAxis(feeNumber(value) + '%', axisX, by(value) + 4).attr('data-billing-tick', '');
    }
    const creditLegendRight = right - 5 - (state.creditBasis === 'billing' && state.credit ? 120 : 0) - (split ? Math.max(48, measureAxis(rawAxis)) + 10 : 0);
    let creditAxisRight = state.creditBasis === 'billing' ? left : creditLegendRight, creditLegendRow = 0;
    for (const unit of units) {
      const [lo, hi] = creditRanges[unit], name = unit === 'credits' ? '크레딧' : 'USD';
      const legendWidth = measureAxis(name + ' ' + creditNumber(lo, unit) + '–' + creditNumber(hi, unit));
      if (state.creditBasis !== 'billing' && creditAxisRight - legendWidth < left && creditAxisRight !== creditLegendRight) {creditAxisRight = creditLegendRight; creditLegendRow++;}
      const legend = insideAxis('', creditAxisRight, state.creditBasis === 'billing' ? top + 32 + creditLegendRow * 14 : top - 14 + creditLegendRow * 14).attr('text-anchor', state.creditBasis === 'billing' ? 'start' : 'end');
      legend.append('tspan').text(name + ' ');
      legend.append('tspan').attr('data-credit-minmax', unit).attr('data-value', lo).text(creditNumber(lo, unit));
      legend.append('tspan').text('–');
      legend.append('tspan').attr('data-credit-minmax', unit).attr('data-value', hi).text(creditNumber(hi, unit));
      legend.append('title').text(state.creditBasis === 'billing' ? '표시 구간 원단위 범위. 선 높이는 공식 월 구독료 대비 지출 비율입니다.' : '표시 구간 원단위 범위. 선 높이는 5시간·주간 구독 환산 사용률입니다.');
      if (state.creditBasis === 'billing') creditLegendRow++; else creditAxisRight -= legendWidth + 14;
    }
    // 기본 용량 기준선 외에도 일반 눈금을 더해 기준선보다 큰 값의 축을 읽을 수 있게 한다.
    const ticks = state.basis === 'base' && state.mode !== 'delta' ? [...new Set([0, ...refs, ...y.ticks(4).filter(n => refs.every(r => Math.abs(y(n) - y(r)) >= 14))])].sort((a, b) => a - b) : y.ticks(4);
    for (const n of ticks) {svg.append('line').attr('x1', left).attr('x2', right).attr('y1', y(n)).attr('y2', y(n)).attr('stroke', refs.includes(n) ? 'var(--ua-border)' : 'var(--ua-grid)'); text(round(n), left - 7, y(n) + 4).attr('text-anchor', 'end');}
    const frame = svg.append('rect').attr('data-chart-frame', '').attr('x', left).attr('y', top).attr('width', right - left).attr('height', bottom - top).attr('fill', 'none').attr('stroke', 'var(--ua-border)');
    svg.append('defs').append('clipPath').attr('id', 'ua-clip').append('rect').attr('x', left).attr('y', top).attr('width', right - left).attr('height', bottom - top);
    yield;
    const g = svg.append('g').attr('clip-path', 'url(#ua-clip)');
    // 가까운 사건은 화면 좌표별로 묶어 긴 이력에서도 DOM 크기를 제한한다.
    const eventGroups = new Map();
    const latestChanges = new Map();
    for (const e of events) if (e.kind === 'schedule-change') {
      const key = `${e.id}-${e.w}`;
      if (!latestChanges.has(key) || latestChanges.get(key).time < e.time) latestChanges.set(key, e);
    }
    for (const e of events.filter(e => e.time >= domain[0] && e.time <= domain[1] && (e.kind !== 'schedule-change' || latestChanges.get(`${e.id}-${e.w}`) === e))) {
      const key = `${e.id}-${e.w}-${Math.round(x(e.time) / 8)}`;
      if (!eventGroups.has(key)) eventGroups.set(key, []);
      eventGroups.get(key).push(e);
    }
    const eventMarks = [...eventGroups.values()].map(group => ({...(group.findLast(e => e.kind === 'early-reset') || group.at(-1)), count: group.length}));
    const eventLayer = spareEvents || svgNode('g'), marksByIndex = eventLayer.eventMarks ||= [];
    spareEvents = null;
    const eventTrace = (tag, op) => {
      const node = svgNode(tag);
      node.setAttribute('class','ua-trace');
      return {node, op, opSet:op === 1, muted:false, highlighted:false};
    };
    const guides = new Map();
    for (let i = 0; i < eventMarks.length; i++) {
      if (i && i % 64 === 0) yield;
      const e = eventMarks[i], px = x(e.time), py = top + 12 + (e.w === 'week' ? 12 : 0), key = e.id + '-' + e.w;
      let item = marksByIndex[i];
      if (!item) {
        marksByIndex[i] = item = {mark:eventTrace('path',1)};
        item.mark.node.setAttribute('stroke','var(--ua-bg)');
        eventLayer.appendChild(item.mark.node);
      }
      if (e.kind === 'early-reset') {
        let guide = guides.get(key);
        if (!guide) guides.set(key, guide = {id:e.id, segments:[]});
        guide.segments.push(`M${px},${top}V${bottom}`);
      }
      const mark = item.mark, node = mark.node;
      if (mark.key !== key) {mark.key = key; mark.owner = e.id; node.setAttribute('data-event',key);}
      if (item.kind !== e.kind) {
        item.kind = e.kind;
        node.setAttribute('data-event-kind',e.kind);
        node.setAttribute('d',symbolPath(e.kind === 'early-reset' ? 'triangle' : 'diamond',50));
      }
      attribute(node,'data-event-count',e.count); attribute(node,'data-time',e.time);
      attribute(node,'transform',`translate(${px},${py})`); attribute(node,'fill',colors[e.id]);
      nextTraces.push(mark);
    }
    while (marksByIndex.length > eventMarks.length) {
      const item = marksByIndex.pop();
      item.mark.node.remove();
    }
    const guideLayer = svgNode('g');
    for (const [key, guide] of guides) {
      const line = eventTrace('path', .38);
      line.key = key; line.owner = guide.id;
      attribute(line.node, 'data-event-line', key);
      attribute(line.node, 'fill', 'none'); attribute(line.node, 'stroke', colors[guide.id]);
      attribute(line.node, 'stroke-dasharray', '2 5'); attribute(line.node, 'opacity', .38);
      attribute(line.node, 'd', guide.segments.join(''));
      guideLayer.appendChild(line.node);
      nextTraces.push(line);
    }
    g.node().append(guideLayer, eventLayer);
    const pointMarks = [], inDomain = points => points[0].time <= domain[1] && points.at(-1).time >= domain[0];
    for (const s of data) {
      yield;
      const key = `${s.id}-${s.w}`, op = s.w === 'week' ? .95 : .82, ys = scale(s), lineGen = d3.line().x(p => x(p.time)).y(p => ys(p.y));
      const dParts = [], combined = [], singles = [];
      for (const points of s.chunks) {
        if (!inDomain(points)) continue;
        if (points.length === 1) singles.push(points);
        else {dParts.push(lineGen(chartGraphs.decimate(points, domain, p => x(p.time), p => ys(p.y)))); for (const p of points) combined.push(p);}
      }
      const lastLineTime = combined.length ? combined.at(-1).time : -Infinity;
      const emitSingle = points => {addTrace(marker(g, s.id, x(points[0].time), ys(points[0].y), 25).datum(points).attr('data-series', key).attr('data-series-known', s.known), key, s.id, true, 1); pointMarks.push({s, p: points[0], ys});};
      for (const points of singles) if (points[0].time < lastLineTime) emitSingle(points);
      if (dParts.length) addTrace(g.append('path').datum(combined).attr('data-series', key).attr('data-series-known', s.known).attr('data-chunks', dParts.length).attr('d', dParts.join('')).attr('fill', 'none').attr('stroke', colors[s.id]).attr('stroke-width', s.w === 'week' ? 1.1 : .9).attr('opacity', op).attr('stroke-dasharray', dash(s.w)).attr('vector-effect', 'non-scaling-stroke').attr('stroke-linecap', 'round').attr('stroke-linejoin', 'round'), key, s.id, true, op);
      for (const points of singles) if (points[0].time >= lastLineTime) emitSingle(points);
    }
    for (const s of nativeData) {
      yield;
      const cy = scale(s), key = seriesKey(s), lineGen = d3.line().x(p => x(p.time)).y(p => cy(p.y));
      const dParts = [], combined = [], singles = [];
      for (const points of s.chunks) {
        if (!inDomain(points)) continue;
        if (points.length === 1) singles.push(points);
        else {dParts.push(lineGen(chartGraphs.decimate(points, domain, p => x(p.time), p => cy(p.y)))); for (const p of points) combined.push(p);}
      }
      const lastLineTime = combined.length ? combined.at(-1).time : -Infinity;
      const emitSingle = points => {
        addTrace(marker(g, s.id, x(points[0].time), cy(points[0].y), 25).datum(points).attr('data-series', key).attr('data-series-known', s.known).attr('data-credit-unit', creditUnit(s.id)).attr('data-credit-window', s.creditWindow), key, s.id, true, 1);
        pointMarks.push({s, p: points[0], ys: cy});
      };
      for (const points of singles) if (points[0].time < lastLineTime) emitSingle(points);
      if (dParts.length) addTrace(g.append('path').datum(combined).attr('d', dParts.join('')).attr('stroke', colors[s.id]).attr('stroke-width', .8).attr('stroke-dasharray', s.creditWindow === 'week' ? '5 3 1 3' : dash('money')).attr('fill', 'none').attr('opacity', .68).attr('vector-effect', 'non-scaling-stroke').attr('stroke-linecap', 'round').attr('stroke-linejoin', 'round').attr('data-series', key).attr('data-series-known', s.known).attr('data-chunks', dParts.length).attr('data-credit-unit', creditUnit(s.id)).attr('data-credit-window', s.creditWindow), key, s.id, true, .68);
      for (const points of singles) if (points[0].time >= lastLineTime) emitSingle(points);
    }
    const interpolated = [];
    const bridgeLine = (s, segments, field, ys) => {
      if (!segments.length) return;
      const visibleSegments = segments.filter(pair => pair[1].time >= domain[0] && pair[0].time <= domain[1]);
      if (!visibleSegments.length) return;
      const key = seriesKey(s);
      addTrace(g.append('path').attr('data-interpolated', key).attr('data-series-known', s.known).datum(visibleSegments).attr('d', visibleSegments.map(pair => `M${x(pair[0].time)},${ys(pair[0][field])}L${x(pair[1].time)},${ys(pair[1][field])}`).join('')).attr('fill','none').attr('stroke',colors[s.id]).attr('stroke-width',.85).attr('stroke-dasharray','3 5').attr('opacity',.5).attr('vector-effect','non-scaling-stroke'), key, s.id, true, .5);
      interpolated.push({...s, bridges:visibleSegments, field, ys, interpolated:true});
    };
    for (const s of data) bridgeLine(s, s.bridges, 'y', scale(s));
    for (const s of nativeData) bridgeLine(s, s.bridges, 'y', scale(s));
    const cycleEnds = new Map();
    for (const {s, p, event} of cycleEndList) {
      if (event.time > model.now || p.time < domain[0] || p.time > domain[1]) continue;
      cycleEnds.set(`${s.id}-${s.w}-${Math.round(x(p.time) / 8)}`, {s, p, event});
    }
    // 완료 주기의 실제 마지막 관측점만 표시하며 경계의 마커도 잘리지 않게 한다.
    svg.select('defs').append('clipPath').attr('id', 'ua-marker-clip').append('rect').attr('x', left - 5).attr('y', top - 5).attr('width', right - left + 10).attr('height', bottom - top + 10);
    yield;
    const endsLayer = spareEnds || svgNode('g');
    spareEnds = null;
    attribute(endsLayer, 'clip-path', 'url(#ua-marker-clip)');
    const marks = endsLayer.markNodes ||= [];
    let index = 0;
    for (const {s, p, event} of cycleEnds.values()) {
      const key = `${s.id}-${s.w}`;
      if (index && index % 64 === 0) yield;
      let node = marks[index++];
      if (!node) {
        node = svgNode('path');
        attribute(node, 'fill', 'var(--ua-bg)');
        attribute(node, 'vector-effect', 'non-scaling-stroke');
        attribute(node, 'stroke-width', 1);
        endsLayer.appendChild(node);
        marks.push(node);
      }
      node.__data__ = p;
      attribute(node, 'class', 'ua-trace');
      attribute(node, 'd', symbolPath(s.id === 'codex' ? 'circle' : 'diamond', 30));
      attribute(node, 'stroke', colors[s.id]);
      attribute(node, 'transform', `translate(${x(p.time)},${scale(s)(p.y)})`);
      attribute(node, 'data-cycle-end', key);
      attribute(node, 'data-time', p.time);
      attribute(node, 'data-reset-kind', event.kind);
      node.removeAttribute('opacity');
      nextTraces.push({node, key, owner:s.id, highlightable:true, op:1, opSet:true, muted:false, highlighted:false});
    }
    while (marks.length > index) marks.pop().remove();
    svg.node().appendChild(endsLayer);
    const markerBuckets = new Map();
    for (const point of [...cycleEnds.values()].map(p => ({...p, ys: scale(p.s)})).concat(pointMarks)) {
      if (point.p.time < domain[0] || point.p.time > domain[1]) continue;
      const px = x(point.p.time), py = point.ys(point.p.y), key = Math.floor(px / 8);
      if (!markerBuckets.has(key)) markerBuckets.set(key, []);
      markerBuckets.get(key).push({...point, px, py});
    }
    for (const r of resets) if (r.time >= domain[0] && r.time <= domain[1]) {const key = `${r.id}-${r.w}`; addTrace(g.append('line').attr('data-reset', key).attr('x1', x(r.time)).attr('x2', x(r.time)).attr('y1', top).attr('y2', bottom).attr('stroke', colors[r.id]).attr('stroke-dasharray', r.w === 'five' ? '3 4' : '9 5'), key, r.id, false, 1);}
    const predictions = model.forecastEnabled === false ? [] : visible.flatMap(id => ['five', 'week'].map(w => ({id, w, ...forecasts.present(model.data[id]?.forecast?.[w], model.now)}))).filter(p => p.state === 'predicted' && p.eta >= domain[0] && p.eta <= domain[1]);
    const forecastTrendMap = new Map(forecastTrends.map(s => [s.id + '-' + s.w, s]));
    const predictionY = p => {
      const curve = forecastTrendMap.get(p.id + '-' + p.w);
      return curve ? scale(curve)(curve.points.at(-1).y) : Math.min(bottom - 6, top + 40 + (p.w === 'week' ? 14 : 0));
    };
    const recordGroups = new Map();
    for (const s of recordTrends) {const group = s.id + '-' + s.w + '-' + (split && !s.known ? 'raw' : 'scaled') + '-' + s.part + (s.pin ? '-pin' : ''); if (!recordGroups.has(group)) recordGroups.set(group, []); recordGroups.get(group).push(s);}
    for (const [group, lines] of recordGroups) {
      // 지나간 구간은 실제선과 비교할 수 있게 진하게, 지금 이후 구간은 남은 예상 모양만 흐리게 그린다.
      const s = lines[0], ys = scale(s), key = s.id + '-' + s.w, lineGen = d3.line().x(p => x(p.time)).y(p => ys(p.y)), op = s.part === 'past' ? .8 : .35;
      addTrace(g.append('path').attr('data-forecast-record', key).attr('data-record-group', group).attr('data-record-part', s.part).attr('data-record-count', lines.length).attr('d', lines.map(line => lineGen(line.points)).join('')).attr('fill', 'none').attr('stroke', colors[s.id]).attr('stroke-width', 1.3).attr('stroke-dasharray', s.pin ? '7 3' : s.w === 'week' ? '4 2 1 2' : '1 2').attr('data-record-pin', s.pin ? 'true' : null).attr('data-record-blended', lines.some(line => line.blended) ? 'true' : null).attr('opacity', op).attr('vector-effect', 'non-scaling-stroke').attr('stroke-linecap', 'round').attr('pointer-events', 'none').attr('aria-hidden', 'true'), key, s.id, false, op);
      // 기준 예측을 만든 시점을 작은 점으로 표시한다.
      if (s.part === 'past') for (const line of lines) {const p = line.points[0]; if (p.time >= domain[0] && p.time <= domain[1]) addTrace(g.append('circle').attr('data-record-anchor', key).attr('data-record-at', p.time).attr('cx', x(p.time)).attr('cy', ys(p.y)).attr('r', 2.5).attr('fill', colors[s.id]).attr('opacity', .8).attr('pointer-events', 'none').attr('aria-hidden', 'true'), key, s.id, false, .8);}
    }
    for (const s of forecastTrends) {
      const ys = scale(s), a = s.points[0], b = s.points.at(-1), key = s.id + '-' + s.w;
      if (s.range?.length > 1) {const points = [...s.range.map(p=>[x(p.time),ys(p.high)]), ...s.range.slice().reverse().map(p=>[x(p.time),ys(p.low)])]; addTrace(g.append('path').datum(s.range).attr('data-forecast-range',key).attr('d','M'+points.map(p=>p.join(',')).join('L')+'Z').attr('fill',colors[s.id]).attr('opacity',.09).attr('stroke','none').attr('role','img').attr('aria-label',names[s.id]+' '+labels[s.w]+' 과거 예측 오차 범위. 신뢰구간이 아닙니다.'), key, s.id, false, .09);}

      addTrace(g.append('path').datum(s).attr('data-forecast-trend', key).attr('data-start-time', a.time).attr('data-end-time', b.time).attr('data-start-value', a.y).attr('data-end-value', b.y).attr('data-end-kind', s.endKind).attr('d', d3.line().x(p => x(p.time)).y(p => ys(p.y))(s.points)).attr('fill', 'none').attr('stroke', colors[s.id]).attr('stroke-width', 1).attr('stroke-dasharray', s.w === 'week' ? '9 4 2 4' : '5 4').attr('opacity', .65).attr('vector-effect', 'non-scaling-stroke').attr('stroke-linecap', 'round').attr('tabindex', 0).attr('role', 'img').attr('aria-label', names[s.id] + ' ' + labels[s.w] + ' 구독 사용량 예측. ' + (s.endKind === 'exhaustion' ? '100% 소진 예상 ' : '초기화 전 예상 ') + fmt(b.time)), key, s.id, true, .65);
      if (s.endKind === 'reset' && b.time >= domain[0] && b.time <= domain[1]) addTrace(marker(g, s.id, x(b.time), ys(b.y), 28).attr('data-forecast-boundary', key).attr('fill', 'var(--ua-bg)').attr('stroke', colors[s.id]).attr('stroke-width', 1), key, s.id, true, 1);
    }
    for (const p of predictions) {
      const title = names[p.id] + ' / ' + labels[p.w] + ' / 100% 소진 예상 ' + fmt(p.eta), key = p.id + '-' + p.w;
      addTrace(g.append('line').attr('data-forecast', key).attr('data-time', p.eta).attr('x1', x(p.eta)).attr('x2', x(p.eta)).attr('y1', top).attr('y2', bottom).attr('stroke', colors[p.id]).attr('stroke-width', .8).attr('stroke-dasharray', '1 6').attr('opacity', .7), key, p.id, false, .7);
      const fm = marker(g, p.id, x(p.eta), predictionY(p), 28).datum(p).attr('data-forecast-marker', key).attr('fill', 'var(--ua-bg)').attr('stroke', colors[p.id]).attr('stroke-width', 1).attr('tabindex', 0).attr('role', 'img').attr('aria-label', title);
      addTrace(fm, key, p.id, true, 1); fm.append('title').text(title);
    }
    if (model.now >= domain[0] && model.now <= domain[1]) {g.append('line').attr('data-now', '').attr('x1', x(model.now)).attr('x2', x(model.now)).attr('y1', top).attr('y2', bottom).attr('stroke', 'var(--ua-focus)').attr('stroke-dasharray', '2 4'); text('현재', Math.max(left + 14, Math.min(right - 14, x(model.now))), state.credit && state.creditBasis === 'billing' && narrow ? Math.min(bottom - 8, top + 76) : units.length || state.credit && displayCreditMode() === 'estimate' ? top + 14 : top - 14, 'ua-inside-axis').attr('text-anchor', 'middle').attr('fill', 'var(--ua-focus)');}
    const ticksLayer = spareTicks || svgNode('g');
    spareTicks = null;
    timeTicks(ticksLayer, axis, left, bottom);
    svg.node().appendChild(ticksLayer);
    // 초기화 표시는 그래프의 선에 직접 연결한다. 별도 목록은 만들지 않는다.
    const placed = [];
    for (const r of resets.filter(r => r.time >= domain[0] && r.time <= domain[1]).sort((a, b) => a.time - b.time)) {
      const label = text(`${names[r.id]} ${labels[r.w]}`, 0, 0); const w = measureAxis(label.text()); const px = Math.max(4, Math.min(width - w - 4, x(r.time) - w));
      let row = 0; while (placed.some(p => p.row === row && px < p.end + 8 && px + w > p.start - 8)) row++;
      placed.push({row, start: px, end: px + w}); const py = bottom + 23 + axisRows * 16 + row * 16;
      label.attr('x', px).attr('y', py).attr('fill', colors[r.id]).attr('data-reset-label', `${r.id}-${r.w}`).append('title').text(fmt(r.time));
      svg.append('line').attr('x1', x(r.time)).attr('x2', px + w).attr('y1', bottom + 3).attr('y2', py - 5).attr('stroke', colors[r.id]).attr('opacity', .5);
    }
    if (!hasPoints) text('사용량 수집 대기', (left + right) / 2, (top + bottom) / 2).attr('text-anchor', 'middle');
    const guide = el('guide'), selection = el('selection');
    guide.style.height = (bottom - top) + 'px'; selection.style.height = (bottom - top) + 'px';
    yield;
    const hit = svg.append('rect').attr('data-chart-hit', '').attr('tabindex', 0).attr('role', 'application').attr('aria-label', '사용량 그래프. 중간 버튼 드래그 수평 이동, 우클릭 드래그 중앙 기준 핀치 확대 축소, Ctrl 휠 마우스 위치 기준 확대 축소, Shift 휠 수평 이동. 좌우 방향키 탐색, 더하기 빼기 확대 축소, Home 설정한 기본 기간').attr('x', left).attr('y', top).attr('width', right - left).attr('height', bottom - top).attr('fill', 'transparent').style('touch-action', 'pan-y');
    let down = null, press = null, cursor = Math.min(model.now, domain[1]), tipRows = [];
    const clear = () => {hoverPosition = null; lastTipKey = ''; el('tooltip').hidden = true; delete el('tooltip').dataset.series; delete el('tooltip').dataset.detail; guide.hidden = true; emphasize(hoveredProvider);};
    const tipLine = (text, active = false) => {tipRows.push({text, active});};
    const traces = [...data.map(s => ({...s, ys: scale(s), value: p => p.y})), ...nativeData.map(s => ({...s, ys: scale(s), value: p => p.y})), ...interpolated];
    const near = (s, px, py, time) => {
      if (s.interpolated) {
        const pair = s.bridges[d3.bisector(pair => pair[1].time).left(s.bridges, time)];
        if (!pair || time < pair[0].time || pair[1].time > model.now) return;
        const value = gaps.at(pair, s.field, time);
        return {s, p:{time, value, amount: s.w === 'credit' && pair.every(p => number(p.amount)) ? gaps.at(pair, 'amount', time) : null}, distance:Math.abs(py - s.ys(value))};
      }
      const index = d3.bisector(p => p.time).left(s.points, time), a = s.points[index - 1], b = s.points[index];
      const valid = p => p && p.time <= model.now && number(s.value(p));
      const candidates = [a, b].filter(valid).map(p => ({s, p, distance: Math.hypot(px - x(p.time), py - s.ys(s.value(p)))}));
      if (valid(a) && valid(b) && b.continuous) {
        const ax = x(a.time), ay = s.ys(s.value(a)), dx = x(b.time) - ax, dy = s.ys(s.value(b)) - ay;
        const ratio = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
        candidates.push({s, p: ratio < .5 ? a : b, distance: Math.hypot(px - ax - ratio * dx, py - ay - ratio * dy)});
      }
      return candidates.sort((a, b) => a.distance - b.distance)[0];
    };
    const openDetails = (s, time, target) => {
      details?.open({provider: s.id, window: s.creditWindow || s.w, time, start: domain[0], end: domain[1]}, target);
    };
    // The hit layer keeps pointer gestures; rendered lines are separate keyboard targets.
    const lineTargets = new Set(), traceMap = new Map();
    for (const s of traces) {
      const k = `${seriesKey(s)}|${Boolean(s.interpolated)}|${String(s.known)}`;
      if (!traceMap.has(k)) traceMap.set(k, s);
      const anyK = `${seriesKey(s)}|${Boolean(s.interpolated)}|*`;
      if (!traceMap.has(anyK)) traceMap.set(anyK, s);
    }
    svg.selectAll(() => lines).each(function() {
      const key = this.dataset.series || this.dataset.interpolated;
      if (!details || lineTargets.has(key)) return;
      const trace = traceMap.get(`${key}|${Boolean(this.dataset.interpolated)}|${this.dataset.seriesKnown ?? '*'}`);
      if (!trace) return;
      const segments = trace.interpolated ? trace.bridges : [this.__data__ || []];
      const points = segments.find(segment => segment.length && segment[0].time <= Math.min(model.now, domain[1]) && segment.at(-1).time >= domain[0]);
      if (!points) return;
      lineTargets.add(key);
      const time = Math.max(domain[0], Math.min(model.now, domain[1], points.at(-1).time));
      d3.select(this).attr('data-details-line', key).attr('tabindex', 0).attr('role', 'button').attr('aria-haspopup', 'dialog').attr('aria-label', `${names[trace.id]} ${trace.w === 'credit' ? trace.billing ? '금액' : labels[trace.creditWindow] + ' 환산 ' + (creditUnit(trace.id) === 'credits' ? '크레딧' : 'USD') : labels[trace.w]} 선 상세 분석. Enter 또는 Space로 열기`).on('keydown.details', function(event) {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault(); event.stopPropagation(); openDetails(trace, time, this);
      }).on('focus.highlight', () => emphasize(hoveredProvider, key)).on('blur.highlight', () => emphasize(hoveredProvider));
    });
    const usageText = (s, value, estimated = false) => {
      const credit = s.w === 'credit';
      const unit = credit ? ` ${creditUnit(s.id) === 'credits' ? '크레딧' : 'USD'}` : state.mode === 'delta' || state.mode === 'total' && !s.known ? 'pp' : '%';
      return number(value) ? `${estimated ? '≈' : ''}${credit ? creditNumber(value, s.id) : round(value)}${unit}` : '-';
    };
    const periodText = s => s.billing ? '금액' : s.w === 'credit' ? labels[s.creditWindow] + ' 환산' : labels[s.w];
    const seriesTip = (s, value, estimated = false, normalized) => tipLine(`${names[s.id]} / ${periodText(s)} / ${s.w === 'credit' && number(normalized) ? '≈' + (s.billing ? feeNumber(normalized) : round(normalized)) + (s.billing ? '% (구독료)' : state.mode === 'delta' || state.mode === 'total' && !s.known ? 'pp' : '%') + ' · ' : ''}${usageText(s, value, s.w === 'credit' ? s.interpolated : estimated)}`, true);
    const timeRange = (a, b) => {
      if (!number(a)) return number(b) ? fmt(b) : '-';
      if (!number(b) || a === b) return fmt(a);
      const end = new Date(a).toDateString() === new Date(b).toDateString() ? clockFormat.format(b) : fmt(b);
      return `${fmt(a)} → ${end}`;
    };
    const detailTips = items => {
      const groups = new Map();
      for (const {s, p, event} of items) {
        const e = event || p?.event, rows = [], notes = [], credit = s.w === 'credit';
        const transition = e ? `${round(e.before)}% → ${round(e.after)}%` : '';
        const merged = e && (!p || state.mode === 'usage' && !p.estimated && p.y === p.value && [e.before, e.after].includes(p.value));
        let header = `${periodText(s)} / ${merged ? transition : s.billing ? feeNumber(p.y) + '% (구독료) · ' + usageText(s, p.amount) : usageText(s, credit ? p.amount : p.y, !credit && p?.estimated)}`;
        if (e) {
          header += ` · ${eventLabels[e.kind]}${e.count > 1 ? ' · ' + e.count + '건' : ''}`;
          rows.push(`${merged ? '' : transition + ' · '}관측 ${timeRange(e.fromTime, e.time)}`);
          if (p && ![e.fromTime, e.time].includes(p.time)) rows.push(`마커 ${fmt(p.time)}`);
          if (number(e.previousReset) && number(e.reset) && e.previousReset !== e.reset) rows.push(`예정 ${timeRange(e.previousReset, e.reset)}`);
          else if (number(e.reset)) rows.push(`초기화 ${fmt(e.reset)}`);
          if (['early-reset', 'scheduled-reset'].includes(e.kind)) {
            if (e.after > 0) notes.push(`0% 가정 · 첫 ${round(e.after)}% 포함`);
            if (s.w === 'week') notes.push('크레딧 재시작(누적 유지)');
          } else if (e.kind === 'decrease') notes.push('사유 미확인 · 최고값까지 회복 제외 · 크레딧 주기 유지');
        } else {
          rows.push(`관측 ${fmt(p.time)}${credit && state.mode !== 'delta' ? ' · 변화 ' + usageText(s, p.delta) : ''}`);
          if (number(p.reset)) rows.push(`초기화 ${fmt(p.reset)}`);
          if (p.resetEstimated) notes.push('초기화 0% 가정 포함');
        }
        if (!credit && p) {
          if (!e && (state.mode !== 'usage' || p.y !== p.value)) header += ` · 원본 ${round(p.value)}%`;
          if (number(p.mult) && p.mult !== 1) header += ` · ×${p.mult}`;
          if (p.estimated) header += ' · 크레딧 포함';
          if (p.recoveryExcluded > 0) notes.push(`회복 ${round(p.recoveryExcluded)}pp 제외(최고 ${round(p.recoveryPeak)}%)`);
        }
        if (notes.length) rows.push(notes.join(' · '));
        const key = JSON.stringify([header, rows]);
        if (!groups.has(key)) groups.set(key, {ids: new Set(), header, rows});
        groups.get(key).ids.add(s.id);
      }
      for (const group of groups.values()) {tipLine(`${[...group.ids].map(id => names[id]).join(' · ')} / ${group.header}`, true); for (const row of group.rows) tipLine(row);}
    };
    const nearForecast = (s, px, py, time) => {
      if (!number(py) || time < s.points[0].time || time > s.points.at(-1).time) return null;
      const index = Math.max(1, Math.min(s.points.length - 1, d3.bisector(p => p.time).left(s.points, +time)));
      const a = s.points[index - 1], b = s.points[index];
      const ys = scale(s), ax = x(a.time), ay = ys(a.y), dx = x(b.time) - ax, dy = ys(b.y) - ay;
      const ratio = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      return {s, value: gaps.at([a, b], 'y', time), distance: Math.hypot(px - ax - ratio * dx, py - ay - ratio * dy)};
    };
    const show = (px, py) => {
      const time = x.invert(px); cursor = time; guide.style.transform = `translate3d(${px}px,${top}px,0)`; guide.hidden = false;
      const matches = number(py) ? traces.map(s => near(s, px, py, time)).filter(p => p && p.distance <= 8).sort((a, b) => a.distance - b.distance) : [];
      const selectedBySeries = new Map();
      for (const match of matches.filter(p => p.distance <= matches[0].distance + .75)) {
        const key = seriesKey(match.s), previous = selectedBySeries.get(key);
        if (!previous || previous.s.interpolated && !match.s.interpolated) selectedBySeries.set(key, match);
      }
      const selected = [...selectedBySeries.values()];
      tipRows = [];
      let tipSeries = null, tipDetail = null;
      tipLine(fmt(time));
      const eventHit = number(py) ? eventMarks.filter(e => Math.hypot(px - x(e.time), py - top - 12 - (e.w === 'week' ? 12 : 0)) <= 9 || e.kind === 'early-reset' && Math.abs(px - x(e.time)) < 4) : [];
      const pointHit = [];
      if (number(py)) for (let key = Math.floor((px - 6) / 8); key <= Math.floor((px + 6) / 8); key++) for (const point of markerBuckets.get(key) || []) {
        const distance = Math.hypot(px - point.px, py - point.py);
        if (distance <= 6) pointHit.push({...point, distance});
      }
      pointHit.sort((a, b) => a.distance - b.distance);
      const forecastHit = number(py) ? predictions.filter(p => Math.abs(x(p.eta) - px) < 4 && (time >= model.now || Math.hypot(px - x(p.eta), py - predictionY(p)) <= 8)) : [];
      const trendHits = forecastTrends.map(s => nearForecast(s, px, py, time)).filter(p => p && p.distance <= 8).sort((a, b) => a.distance - b.distance);
      const resetHit = number(py) ? resets.filter(r => r.time >= domain[0] && r.time <= domain[1] && Math.abs(x(r.time) - px) < 4) : [];
      let activeSeries = null;
      if (eventHit.length) {
        activeSeries = eventHit[0].id + '-' + eventHit[0].w;
        tipSeries = 'event'; tipDetail = 'event';
        detailTips(eventHit.map(e => ({s: {id: e.id, w: e.w}, event: e})));
      } else if (pointHit.length) {
        activeSeries = seriesKey(pointHit[0].s);
        tipSeries = seriesKey(pointHit[0].s); tipDetail = 'marker';
        const uniquePoints = new Map();
        for (const point of pointHit) if (!uniquePoints.has(seriesKey(point.s))) uniquePoints.set(seriesKey(point.s), point);
        detailTips(uniquePoints.values());
      } else if (forecastHit.length) {
        activeSeries = forecastHit[0].id + '-' + forecastHit[0].w;
        tipSeries = 'forecast'; tipDetail = 'forecast';
        const groups = new Map();
        for (const p of forecastHit) {const key = p.id + '-' + p.eta; if (!groups.has(key)) groups.set(key, {...p, windows: []}); groups.get(key).windows.push(labels[p.w]);}
        for (const p of groups.values()) tipLine(names[p.id] + ' / ' + p.windows.join('·') + ' / 100% 소진 예상 ≈' + fmt(p.eta), true);
      } else if (trendHits.length && (!selected.length || trendHits[0].distance <= matches[0].distance + .75)) {
        activeSeries = seriesKey(trendHits[0].s);
        tipSeries = 'forecast-trend'; tipDetail = 'forecast-trend';
        for (const {s, value} of trendHits.filter(p => p.distance <= trendHits[0].distance + .75)) {
          const unit = state.mode === 'total' && !s.known ? 'pp' : '%'; let range = '';
          const band = s.range || [];
          if (band.length > 1 && time >= band[0].time && time <= band.at(-1).time) {const index=Math.max(1,d3.bisector(p=>p.time).left(band,time)),pair=[band[index-1],band[index]];range=' · 과거 오차 '+round(gaps.at(pair,'low',time))+'–'+round(gaps.at(pair,'high',time))+unit;}
          tipLine(names[s.id] + ' / ' + labels[s.w] + ' 구독 예측 / ≈' + round(value) + unit + range, true);
        }
      } else if (resetHit.length) {
        tipSeries = 'reset'; tipDetail = 'reset';
        const resetGroups = new Map();
        for (const r of resetHit) {const key = `${r.id}-${r.time}`; if (!resetGroups.has(key)) resetGroups.set(key, {id: r.id, time: r.time, windows: []}); resetGroups.get(key).windows.push(labels[r.w]);}
        for (const r of resetGroups.values()) tipLine(`${names[r.id]} / ${r.windows.join('·')} / 초기화 ${fmt(r.time)}`, true);
      } else if (selected.length) {
        activeSeries = seriesKey(selected[0].s);
        tipSeries = seriesKey(selected[0].s);
        for (const {s, p} of selected) seriesTip(s, s.w === 'credit' ? p.amount : s.interpolated ? p.value : s.value(p), s.interpolated || p.estimated, s.interpolated ? p.value : s.value(p));
      }
      const tip = el('tooltip');
      const tipKey = `${tipSeries || ''}\0${tipDetail || ''}\0${tipRows.map(r => (r.active ? '1' : '0') + r.text).join('\n')}`;
      if (tipKey !== lastTipKey || tip.hidden) {
        lastTipKey = tipKey;
        if (tipSeries) tip.dataset.series = tipSeries; else delete tip.dataset.series;
        if (tipDetail) tip.dataset.detail = tipDetail; else delete tip.dataset.detail;
        tip.replaceChildren(...tipRows.map(r => {const div = document.createElement('div'); div.textContent = r.text; if (r.active) div.className = 'ua-tip-active'; return div;}));
        tip.hidden = false;
        tipW = tip.offsetWidth; tipH = tip.offsetHeight;
      }
      const tx = Math.max(4, Math.min(width - tipW - 4, px + tipW + 12 > width ? px - tipW - 12 : px + 12));
      const ty = Math.max(top, Math.min(bottom - tipH, number(py) ? py + 12 : top + 12));
      tip.style.transform = `translate3d(${tx}px,${ty}px,0)`;
      emphasize(hoveredProvider, activeSeries);
    };
    svg.selectAll(() => trends).on('focus.forecast', function() {
      const s = this.__data__, time = (Math.max(domain[0], s.points[0].time) + Math.min(domain[1], s.points.at(-1).time)) / 2;
      const index = Math.max(1, Math.min(s.points.length - 1, d3.bisector(p => p.time).left(s.points, time)));
      show(x(time), scale(s)(gaps.at([s.points[index - 1], s.points[index]], 'y', time)));
    }).on('blur.forecast', clear).on('keydown.forecast', event => {if (event.key === 'Escape') clear();});
    svg.selectAll(() => markers).on('focus.forecast', function() {const p = this.__data__; show(x(p.eta), predictionY(p));}).on('blur.forecast', clear).on('keydown.forecast', event => {if (event.key === 'Escape') clear();});
    const pt = e => {const [rx, ry] = d3.pointer(e, chartRoot.node()); return [Math.max(left, Math.min(right, rx)), ry];};
    hit.on('pointerdown', function(e) {
      if (e.button !== 0 || chartDrag) {if (e.button === 1 || e.button === 2) clear(); return;}
      if (press) return;
      const [p, py] = pt(e);
      down = p; press = {id: e.pointerId, x: e.clientX, y: e.clientY, movement: 0}; this.setPointerCapture(e.pointerId); show(down, py);
    });
    hit.on('pointermove', e => {
      if (chartDrag) return;
      hoverPosition = {x: e.clientX, y: e.clientY};
      const [p, py] = pt(e); show(p, py);
      if (press && e.pointerId === press.id) press.movement = Math.max(press.movement, Math.hypot(e.clientX - press.x, e.clientY - press.y));
      if (down !== null) {selection.style.transform = `translate3d(${Math.min(p, down)}px,${top}px,0)`; selection.style.width = Math.abs(p - down) + 'px'; selection.hidden = false;}
    });
    hit.on('pointerup', e => {
      if (!press || e.pointerId !== press.id || e.button !== 0) return;
      const [p, py] = pt(e), movement = Math.max(press.movement, Math.hypot(e.clientX - press.x, e.clientY - press.y));
      if (down !== null && Math.abs(p - down) > 12) setRange([x.invert(Math.min(p, down)), x.invert(Math.max(p, down))]);
      else if (movement <= 6 && !chartDrag) {
        const match = traces.map(s => near(s, p, py, x.invert(p))).filter(value => value && value.distance <= 8).sort((a, b) => a.distance - b.distance)[0];
        const predicted = forecastTrends.map(s => nearForecast(s, p, py, x.invert(p))).filter(value => value && value.distance <= 8).sort((a, b) => a.distance - b.distance)[0];
        if (match && (!predicted || match.distance <= predicted.distance + .01)) {
          const target = svg.node().querySelector(`[data-details-line="${seriesKey(match.s)}"]`) || hit.node();
          target.focus({preventScroll: true}); clear(); openDetails(match.s, match.p.time, target);
        }
      }
      down = null; press = null; selection.hidden = true;
      if (hit.node().hasPointerCapture(e.pointerId)) hit.node().releasePointerCapture(e.pointerId);
    });
    const cancelPress = () => {down = null; press = null; selection.hidden = true; clear();};
    hit.on('pointercancel', cancelPress); hit.on('lostpointercapture', () => {if (press) cancelPress();});
    hit.on('pointerleave', () => {if (down === null) clear();});
    hit.on('dblclick', e => {if (e.button === 0) resetRange();});
    hit.on('focus', () => frame.classed('ua-focus', hit.node().matches(':focus-visible'))); hit.on('blur', () => {frame.classed('ua-focus', false); clear();});
    hit.on('keydown', e => {
      const span = domain[1] - domain[0];
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') show(x(Math.max(domain[0], Math.min(domain[1], cursor + span / 100 * (e.key === 'ArrowLeft' ? -1 : 1)))));
      else if (['+', '=', '-', '_', 'Home'].includes(e.key)) {
        const next = Math.min(full[1] - full[0], Math.max(60000, span * (['+', '='].includes(e.key) ? .5 : 2)));
        const lo = Math.max(full[0], Math.min(full[1] - next, cursor - next / 2));
        state.range = e.key === 'Home' ? null : [lo, lo + next]; save(); draw(); el('chart').querySelector('[data-chart-hit]')?.focus();
      } else if (e.key === 'Escape') clear(); else return; e.preventDefault();
    });
    const note = `${fmt(domain[0])} – ${fmt(domain[1])}`;
    el('range').textContent = note; el('range').title = note; el('range').setAttribute('aria-label', note);
    svg.selectAll(() => axisLabels).raise();
    chartRoot.attr('viewBox', `0 0 ${width} ${height}`).attr('height', height);
    chartRoot.attr('data-domain-start', domain[0]).attr('data-domain-end', domain[1]).attr('data-extent-start', full[0]).attr('data-extent-end', full[1]);
    chartRoot.attr('data-y-billing-max', state.creditBasis === 'billing' && state.credit ? feeMaximum : null);
    chartRoot.attr('data-y-max', y.domain()[1]).attr('data-y-unscaled-max', uy.domain()[1]);
    view = nextView; navigator(); traceIndex = nextTraces;
    chartRoot.node().replaceChildren(svg.node()); if (observationRows.size) drawObservations(); emphasizedTarget = null;
    spareTicks = activeTicks; spareTicks?.remove(); activeTicks = ticksLayer;
    spareEnds = activeEnds; spareEnds?.remove(); activeEnds = endsLayer;
    spareEvents = activeEvents; spareEvents?.remove(); activeEvents = eventLayer;
    if (previousHover && !chartDrag && !gesture) {
      // 방금 만든 SVG의 레이아웃을 강제하지 않도록 그리기 시작 때 읽어 둔 상자로 계산하고, 강조는 첫 페인트 전에 동기 복원해 재페이드 깜빡임을 막는다.
      const px = (previousHover.x - chartBox.left) * width / chartBox.width, py = (previousHover.y - chartBox.top) * height / Math.max(chartBox.height, 1);
      if (px >= left && px <= right && py >= top && py <= bottom) {
        emphasize(hoveredProvider, lastEmphasizedSeries);
        hoverPosition = previousHover; const seq = ++drawSeq;
        requestAnimationFrame(() => {if (seq === drawSeq && hoverPosition === previousHover) show(px, py);});
      } else {hoverPosition = null; emphasize(hoveredProvider);}
    } else emphasize(hoveredProvider);
    if (focusedForecastTrend) (svg.node().querySelector('[data-forecast-trend="' + focusedForecastTrend + '"]') || hit.node()).focus({preventScroll: true});
    else if (focusedForecast) svg.node().querySelector('[data-forecast-marker="' + focusedForecast + '"]')?.focus({preventScroll: true});
    else if (chartFocused) hit.node().focus({preventScroll: true});
    else if (focusedLine && !details?.isOpen()) svg.node().querySelector(`[data-details-line="${focusedLine}"]`)?.focus({preventScroll: true});
  }
  for (const key of ['mode', 'basis']) el(key).addEventListener('change', () => {state[key] = el(key).value; save(); requestDraw();});
  for (const key of ['credit', 'refs']) el(key).addEventListener('change', () => {state[key] = el(key).checked; save(); requestDraw();});
  el('pace-record').addEventListener('click', () => {state.paceRecord = !state.paceRecord; save(); requestDraw();});
  const recordChange = update => {update(); save(); requestDraw();};
  el('record-asof').addEventListener('click', () => recordChange(() => {state.recordMode = 'asof';}));
  el('record-base').addEventListener('click', () => recordChange(() => {state.recordMode = 'base';}));
  el('record-time').addEventListener('input', event => recordChange(() => {const input = event.currentTarget; state.recordAt = +input.value >= +input.max ? null : +input.value;}));
  el('record-latest').addEventListener('click', () => recordChange(() => {state.recordAt = null;}));
  el('record-pin').addEventListener('click', () => recordChange(() => {state.recordPin = state.recordPin === null && recordShownAt !== null ? recordShownAt : null;}));
  el('record-ease').addEventListener('change', event => recordChange(() => {state.recordEase = event.currentTarget.value;}));
  el('record-five').addEventListener('change', event => recordChange(() => {state.recordFive = event.currentTarget.checked;}));
  for (const basis of ['subscription', 'billing']) el('credit-' + basis).addEventListener('change', event => {if (!event.target.checked) return; state.creditBasis = basis; basisPending = basis; save(); api.postMessage({type: 'creditBasis', value: basis}); requestDraw();});
  el('credit-mode').addEventListener('change', () => {state.creditMode = el('credit-mode').value; save(); requestDraw();});
  function bindProvider(id) {
    el(id).addEventListener('click', event => {state.hiddenProviders = (event.ctrlKey || event.metaKey ? providerVisibility.solo : providerVisibility.toggle)(ids, state.hiddenProviders, id); hoveredProvider = null; save(); requestDraw();});
    for (const event of ['pointerenter', 'focus']) el(id).addEventListener(event, () => {hoveredProvider = id; emphasize(id);});
    for (const event of ['pointerleave', 'blur']) el(id).addEventListener(event, () => {hoveredProvider = null; emphasize(null);});
  }
  for (const id of ids) bindProvider(id);
  el('settings').addEventListener('click', () => command('settings'));
  const chart = el('chart');
  chart.addEventListener('pointerdown', e => {
    if (![1, 2].includes(e.button) || !view || gesture || chartDrag || !e.target.closest('[data-chart-hit]')) return;
    const box = chart.getBoundingClientRect(), range = [...view.domain];
    const center = {x: box.left + (view.left + view.right) / 2 * box.width / view.width, y: box.top + (view.top + view.bottom) / 2 * box.height / view.height};
    const radius = Math.hypot(e.clientX - center.x, e.clientY - center.y), span = range[1] - range[0], maxSpan = view.extent[1] - view.extent[0];
    chartDrag = {type: e.button === 1 ? 'pan' : 'zoom', pointerId: e.pointerId, x: e.clientX, range, original: state.range && [...state.range], width: (view.right - view.left) * box.width / view.width, center, radius, anchor: (range[0] + range[1]) / 2, maxSpan, rate: radius < 16 ? Math.LN2 / 80 : Math.max(Math.log(maxSpan / span), Math.LN2) / radius};
    if (chartDrag.type === 'pan') chart.dataset.pan = 'true'; else chart.dataset.zoom = 'in';
    chart.setPointerCapture(e.pointerId); e.preventDefault();
  });
  chart.addEventListener('pointermove', e => {
    if (!chartDrag || e.pointerId !== chartDrag.pointerId) return;
    const {type, x, range, width, center, radius, anchor, maxSpan, rate} = chartDrag;
    if (type === 'pan') {
      const offset = (e.clientX - x) / width * (range[1] - range[0]);
      setRange(range.map(t => t - offset), false);
    } else {
      const distance = Math.hypot(e.clientX - center.x, e.clientY - center.y);
      // A pointer reported in whole CSS pixels can miss the chart center by half a pixel on each axis.
      const atCenter = radius >= 16 && distance <= Math.SQRT1_2;
      const span = atCenter ? maxSpan : Math.exp(Math.max(Math.log(minSpan), Math.min(Math.log(maxSpan), Math.log(range[1] - range[0]) + (radius - distance) * rate)));
      chart.dataset.zoom = span > view.domain[1] - view.domain[0] ? 'out' : 'in';
      setRange([anchor - span / 2, anchor + span / 2], false);
    }
    e.preventDefault();
  });
  const finishChartDrag = e => {
    if (!chartDrag || e.pointerId !== chartDrag.pointerId) return;
    if (e.type === 'pointercancel') state.range = chartDrag.original;
    chartDrag = null; delete chart.dataset.pan; delete chart.dataset.zoom; save(); requestRangeDraw();
    if (chart.hasPointerCapture(e.pointerId)) chart.releasePointerCapture(e.pointerId);
  };
  chart.addEventListener('pointerup', finishChartDrag); chart.addEventListener('pointercancel', finishChartDrag); chart.addEventListener('lostpointercapture', finishChartDrag);
  chart.addEventListener('auxclick', e => {if (e.button === 1 || e.button === 2) e.preventDefault();});
  chart.addEventListener('contextmenu', e => e.preventDefault());
  el('chart').addEventListener('wheel', e => {
    if (!view || (!e.ctrlKey && !e.shiftKey)) return;
    e.preventDefault();
    if (gesture || chartDrag || e.buttons) return;
    const {domain, extent, left, right, width} = view, span = domain[1] - domain[0];
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (e.ctrlKey ? el('chart').clientHeight : right - left) : 1;
    const delta = (e.ctrlKey ? e.deltaY || e.deltaX : e.deltaX || e.deltaY) * unit;
    if (!Number.isFinite(delta) || delta === 0) return;
    if (e.ctrlKey) {
      const box = el('chart').getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, ((e.clientX - box.left) * width / box.width - left) / (right - left)));
      const anchor = domain[0] + ratio * span;
      const next = Math.min(extent[1] - extent[0], Math.max(minSpan, span * Math.exp(Math.max(-500, Math.min(500, delta)) * .002)));
      setRange([anchor - ratio * next, anchor + (1 - ratio) * next]);
    } else {
      const offset = span * Math.max(-1, Math.min(1, delta / (right - left)));
      setRange(domain.map(t => t + offset));
    }
  }, {passive: false});
  const nav = el('navigator');
  nav.addEventListener('dblclick', resetRange);
  nav.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !view || gesture) return;
    const part = e.target.closest('[role=slider]')?.id.replace('ua-nav-', '') || 'pan';
    const box = nav.getBoundingClientRect(), range = [...view.domain], original = state.range && [...state.range];
    if (!e.target.closest('#ua-nav-thumb')) {
      const middle = view.extent[0] + (e.clientX - box.left) / box.width * (view.extent[1] - view.extent[0]);
      const span = range[1] - range[0]; range.splice(0, 2, ...bounded([middle - span / 2, middle + span / 2], view.extent));
      setRange(range, false);
    }
    gesture = {part, pointerId: e.pointerId, x: e.clientX, range, original, extent: [...view.extent], width: box.width};
    nav.dataset.drag = part; nav.setPointerCapture(e.pointerId); el('nav-' + part).focus(); e.preventDefault();
  });
  nav.addEventListener('pointermove', e => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const {part, x, range, extent, width} = gesture, delta = (e.clientX - x) / width * (extent[1] - extent[0]);
    const next = part === 'start' ? [Math.max(extent[0], Math.min(range[1] - minSpan, range[0] + delta)), range[1]] : part === 'end' ? [range[0], Math.min(extent[1], Math.max(range[0] + minSpan, range[1] + delta))] : bounded(range.map(t => t + delta), extent);
    setRange(next, false);
  });
  const finish = e => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    if (e.type === 'pointercancel') state.range = gesture.original;
    gesture = null; delete nav.dataset.drag; save(); requestRangeDraw();
  };
  nav.addEventListener('pointerup', finish); nav.addEventListener('pointercancel', finish); nav.addEventListener('lostpointercapture', finish);
  nav.addEventListener('keydown', e => {
    const part = e.target.id.replace('ua-nav-', ''), {domain, extent} = view, span = domain[1] - domain[0], step = Math.max(minSpan, span / 20);
    if (e.key === 'Home') resetRange();
    else if (['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(e.key)) {
      const delta = (['ArrowLeft', 'PageUp'].includes(e.key) ? -1 : 1) * (e.key.startsWith('Page') ? span : step);
      setRange(part === 'start' ? [Math.max(extent[0], Math.min(domain[1] - minSpan, domain[0] + delta)), domain[1]] : part === 'end' ? [domain[0], Math.min(extent[1], Math.max(domain[0] + minSpan, domain[1] + delta))] : domain.map(t => t + delta));
    } else if (['+', '=', '-', '_'].includes(e.key)) {
      const next = Math.max(minSpan, span * (['+', '='].includes(e.key) ? .5 : 2)), center = (domain[0] + domain[1]) / 2;
      setRange([center - next / 2, center + next / 2]);
    } else return;
    e.preventDefault();
  });
  nav.addEventListener('wheel', e => {
    const delta = e.deltaX || (e.shiftKey ? e.deltaY : 0);
    if (!delta || !view) return;
    const span = view.domain[1] - view.domain[0];
    setRange(view.domain.map(t => t + Math.sign(delta) * span / 10)); e.preventDefault();
  }, {passive: false});
  const receivePart = globalThis.usageAtlasViewUpdate?.receiver();
  window.addEventListener('message', e => {
    if (!e.data) return;
    if (e.data.type === 'observationPreview') {
      if (receiveObservations(e.data)) {sync(); providerInfo(); drawObservations();}
      return;
    }
    let incoming = receivePart ? receivePart(e.data) : e.data;
    if (incoming === null) {api.postMessage({type:'ready', patches:true, compact:true, observations:true, resync:true}); return;}
    if (!incoming) return;
    const delta = incoming?.type === 'dataUpdate' && incoming.base !== null;
    if (incoming?.type === 'dataUpdate') {
      incoming = globalThis.usageAtlasViewUpdate.apply(model, incoming);
      if (incoming === model) return;
      if (!incoming) {api.postMessage({type:'ready', patches:true, compact:true, observations:true, resync:true}); return;}
    }
    if (incoming?.type === 'data' && incoming.data && number(incoming.now)) {
      const changed = historyDays(model.chartHistoryDays) !== historyDays(incoming.chartHistoryDays);
      if (changed) {
        if (chartDrag) finishChartDrag({type: 'pointercancel', pointerId: chartDrag.pointerId});
        if (gesture) {const pointerId = gesture.pointerId; finish({type: 'pointercancel', pointerId}); if (nav.hasPointerCapture(pointerId)) nav.releasePointerCapture(pointerId);}
      }
      model = incoming;
      receiveObservations(model.observationPreview);
      if (model.historySelection?.version > (state.historyVersion || 0) && Array.isArray(model.historySelection.range) && model.historySelection.range.length === 2 && model.historySelection.range.every(number) && model.historySelection.range[0] < model.historySelection.range[1]) {
        state.range = [...model.historySelection.range]; state.historyVersion = model.historySelection.version; historyBusy = false; el('history-status').textContent = ''; save();
      }
      if (legacySelection) {state.hiddenProviders = providerVisibility.restore([...new Set(['codex', 'claude', ...Object.keys(model.data)])], legacySelection); legacySelection = null; save();}
      if (['subscription', 'billing'].includes(model.creditBasis) && (!basisPending || model.creditBasis === basisPending)) {state.creditBasis = model.creditBasis; basisPending = null;}
      if (changed) {state.range = null; save();}
      details?.modelChanged?.(model);
      if (delta && !changed) drawUpdate(); else requestDraw();
    } else if (e.data?.type === 'historyError') {historyBusy = false; el('history-status').textContent = '불러오지 못함'; el('history-controls').title = e.data.message || '과거 기록을 불러오지 못했습니다.'; requestDraw();}
    else if (e.data?.type === 'creditBasisRejected') {state.creditBasis = e.data.value === 'billing' ? 'billing' : 'subscription'; basisPending = null; save(); requestDraw();}
    else if (e.data?.type === 'resetView') resetRange();
  });
  let lastWidth, lastHeight;
  const resize = new ResizeObserver(entries => {const {width, height} = entries[0].contentRect; if (width !== lastWidth || height !== lastHeight) {lastWidth = width; lastHeight = height; requestDraw();}}); resize.observe(el('chart'));
  const resetFontWidths = () => {axisWidths.clear(); requestDraw();};
  document.fonts?.addEventListener('loadingdone', resetFontWidths);
  const fonts = new MutationObserver(() => {
    const font = `12px ${getComputedStyle(root).fontFamily}`;
    if (font !== axisFont) {axisWidths.clear(); axisFont = font; requestDraw();}
  });
  fonts.observe(document.head, {subtree:true, childList:true, characterData:true});
  fonts.observe(document.documentElement, {attributes:true, attributeFilter:['class','style']});
  for (const element of [document.body,root]) fonts.observe(element, {attributes:true, attributeFilter:['class','style']});
  window.addEventListener('pagehide', () => {rangeBatch = undefined; frameTicket++; save(); document.fonts?.removeEventListener('loadingdone', resetFontWidths); fonts.disconnect(); resize.disconnect(); cancelAnimationFrame(raf);});
  const ready = () => api.postMessage({type: 'ready', patches:!!globalThis.usageAtlasViewUpdate, compact:true, observations:true, revision: model.revision});
  document.addEventListener('visibilitychange', () => {if (document.hidden) save(); else ready();});
  draw();
  if (state.details) details?.restore?.(state.details);
  ready();
})();


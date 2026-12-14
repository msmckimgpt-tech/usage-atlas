((scope, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else scope.usageAtlasViewUpdate = api;
})(globalThis, () => {
  'use strict';
  // Reconstruct a complete model before exposing the next revision. Share the immutable prefix of each chart series.
  function headerOf(provider) {
    const {windows, ledger, events, ...header} = provider;
    return header;
  }
  const fieldRows = provider => ({...provider?.windows, ledger:provider?.ledger, events:provider?.events});
  const signatures = object => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, JSON.stringify(value)]));
  function deltaState(model) {
    const {data, ...header} = model;
    return {data, header:signatures(header), providers:Object.fromEntries(
      Object.entries(data).map(([id, provider]) => [id, signatures(headerOf(provider))]))};
  }
  function changedHeader(header, current, previous) {
    return Object.fromEntries(Object.entries(header).filter(([key]) => current[key] !== previous?.[key]));
  }
  function removedKeys(current, previous) {
    return Object.keys(previous || {}).filter(key => previous[key] !== undefined && current[key] === undefined);
  }
  function updateFor(model, previous, base, state) {
    const {data, ...header} = model;
    const compact = base !== null && !!state && !!previous?.providers;
    const before = state ? previous?.data : previous;
    const providers = {};
    for (const [id, provider] of Object.entries(data)) {
      const head = headerOf(provider), fields = {}, oldFields = fieldRows(before?.[id]);
      const newFields = fieldRows(provider);
      for (const [name, rows] of Object.entries(newFields)) {
        if (!rows) continue;
        const old = oldFields[name];
        let start = 0;
        if (old === rows) start = rows.length;
        else if (old) while (start < rows.length && rows[start] === old[start]) start++;
        if (compact && old && start === old.length && start === rows.length) continue;
        fields[name] = {start, tail:start ? rows.slice(start) : rows};
      }
      if (compact) {
        const old = previous.providers[id], current = state.providers[id];
        const changed = changedHeader(head, current, old);
        const removed = removedKeys(current, old).concat(removedKeys(newFields, oldFields));
        if (!old || Object.keys(changed).length || Object.keys(fields).length || removed.length)
          providers[id] = {header:changed, fields, removed};
      } else providers[id] = {header:head, fields};
    }
    if (!compact) return {type:'dataUpdate', header, providers, base};
    return {type:'dataUpdate', compact:true, header:{...changedHeader(header, state.header, previous.header), revision:header.revision},
      removed:removedKeys(state.header, previous.header), removedProviders:removedKeys(data, before), providers, base};
  }
  function apply(model, incoming) {
    if (Number.isSafeInteger(model.revision) && incoming.header.revision < model.revision) return model;
    if (incoming.base !== null && incoming.base !== model.revision) return null;
    const data = incoming.compact ? {...model.data} : {};
    for (const id of incoming.removedProviders || []) delete data[id];
    for (const [id, provider] of Object.entries(incoming.providers)) {
      const prior = incoming.compact ? model.data[id] : null;
      const next = data[id] = {...prior, ...provider.header, windows:{...prior?.windows}};
      for (const key of provider.removed || []) {
        if (key === 'five' || key === 'week') delete next.windows[key];
        else delete next[key];
      }
      for (const [field, {start, tail}] of Object.entries(provider.fields)) {
        const target = field === 'five' || field === 'week' ? next.windows : next;
        const old = model.data[id]?.windows?.[field] || model.data[id]?.[field];
        if (start && (!Array.isArray(old) || start > old.length)) return null;
        target[field] = start === 0 ? tail : start === old?.length && !tail.length ? old : old.slice(0, start).concat(tail);
      }
    }
    const next = {...(incoming.compact ? model : {}), ...incoming.header, data};
    for (const key of incoming.removed || []) delete next[key];
    return next;
  }
  function* messages(update, serial, limit = 256) {
    const fields = Object.entries(update.providers).flatMap(([id, p]) =>
      Object.entries(p.fields).map(([field, {tail}]) => ({id, field, tail})));
    if (fields.reduce((n, f) => n + f.tail.length, 0) <= limit) {yield update; return;}
    const providers = {};
    for (const [id, p] of Object.entries(update.providers)) {
      providers[id] = {...p, fields:Object.fromEntries(Object.entries(p.fields).map(([field, v]) => [field, {start:v.start,tail:[]}]))};
    }
    yield {type:'dataStart', serial, update:{...update, providers}};
    let sequence = 0;
    for (const {id, field, tail} of fields) {
      for (let i = 0; i < tail.length; i += limit) yield {type:'dataRows',serial,sequence:sequence++,id,field,rows:tail.slice(i,i+limit)};
    }
    yield {type:'dataEnd',serial,sequence};
  }
  function receiver() {
    let pending, serial, sequence;
    return message => {
      if (message.type === 'dataStart') {pending = message.update; serial = message.serial; sequence = 0; return;}
      if (!['dataRows','dataEnd'].includes(message.type)) return message;
      if (!pending) return;
      if (serial !== message.serial || sequence !== message.sequence) {pending = null; return null;}
      if (message.type === 'dataEnd') {const complete = pending; pending = null; return complete;}
      pending.providers[message.id].fields[message.field].tail.push(...message.rows); sequence++;
    };
  }
  return {deltaState, updateFor, apply, messages, receiver};
});

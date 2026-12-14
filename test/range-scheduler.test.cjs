'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

function fixture() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'media', 'app.js'), 'utf8');
  const start = source.indexOf('  let frameTicket ='), end = source.indexOf('  const historyDays', start);
  assert.ok(start >= 0 && end > start, 'range scheduler is present');
  const microtasks = [], frames = new Map(), continuations = [], starts = [], commits = [];
  let id = 0;
  const context = vm.createContext({
    document: {hidden: false},
    queueMicrotask: callback => microtasks.push(callback),
    requestAnimationFrame(callback) {frames.set(++id, callback); return id;},
    cancelAnimationFrame(handle) {frames.delete(handle);},
    starts, commits, continuations,
  });
  // Hold the render continuation to deliver another input between slices deterministically.
  const api = vm.runInContext(`
    let fullPending = false, rangeOnly = false, raf, value;
    ${source.slice(start, end)}
    function draw() {
      const ticket = ++frameTicket, range = value;
      starts.push(range); fullPending = rangeOnly = false;
      continuations.push(() => {if (frameTicket === ticket) commits.push(range);});
    }
    ({
      input(range) {value = range; requestRangeDraw();},
      update(range) {value = range; drawUpdate();},
      keyboard(range) {value = range; draw();},
      hide() {document.hidden = true;},
      show() {document.hidden = false;},
      requestDraw,
    });
  `, context);
  return {...api, starts, commits,
    micro() {while (microtasks.length) microtasks.shift()();},
    frame() {const current = [...frames.values()]; frames.clear(); current.forEach(run => run());},
    finish() {while (continuations.length) continuations.shift()();},
  };
}

test('the first range starts before rAF and a synchronous wheel burst draws only its last range', () => {
  const f = fixture();
  f.input(1); f.input(2); f.input(3); f.micro();
  assert.deepEqual(f.starts, [3]);
  f.frame(); f.finish(); f.input(4); f.micro(); f.frame(); f.finish();
  assert.deepEqual(f.starts, [3, 4]);
  assert.deepEqual(f.commits, [3, 4]);
});

test('later inputs invalidate a sliced leading draw and share a trailing frame', () => {
  const f = fixture();
  f.input(1); f.micro(); f.input(2); f.input(3); f.finish();
  assert.deepEqual(f.commits, []);
  f.frame(); f.finish();
  assert.deepEqual(f.starts, [1, 3]);
  assert.deepEqual(f.commits, [3]);
});

test('a full data update wins before or during a range draw', () => {
  for (const startLeading of [true, false]) {
    const f = fixture();
    f.input(1);
    if (startLeading) f.micro();
    f.update(2); f.micro(); f.frame(); f.finish();
    assert.deepEqual(f.starts, startLeading ? [1, 2] : [2]);
    assert.deepEqual(f.commits, [2]);
  }
});

test('keyboard rendering supersedes a queued range and full or hidden frames defer work', () => {
  const f = fixture();
  f.input(1); f.keyboard(2); f.micro(); f.frame(); f.finish();
  assert.deepEqual(f.starts, [2]);
  f.hide(); f.input(3); f.input(4); f.micro();
  assert.deepEqual(f.starts, [2]);
  f.show(); f.frame(); f.finish();
  f.input(5); f.requestDraw(); f.input(6); f.micro(); f.frame(); f.finish();
  assert.deepEqual(f.commits, [2, 4, 6]);
});

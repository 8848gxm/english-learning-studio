import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isProgressConflict} from '../src/lib/progress-conflict.mjs';

const row=(page,percent,time)=>({unitId:'u',page,percent,lastStudied:time});
const original=row(2,10,'2026-01-01T00:00:00Z');
const remote=row(3,10,'2026-01-01T00:00:02Z');
const queue={id:'progress:u',kind:'progress',unitId:'u',progressBase:original};

test('detects independent progress edits regardless of clock order',()=>{
  assert.equal(isProgressConflict(queue,row(4,10,'2026-01-01T00:00:01Z'),remote,original),true);
  assert.equal(isProgressConflict(queue,row(4,10,'2026-01-01T00:00:03Z'),remote,original),true);
  assert.equal(isProgressConflict(queue,row(4,10,'2026-01-01T00:00:03Z'),original,original),false);
  assert.equal(isProgressConflict(queue,remote,remote,original),false);
});

test('legacy and held progress queues preserve conflict behavior',()=>{
  assert.equal(isProgressConflict({...queue,progressBase:null},original,remote,original),true);
  assert.equal(isProgressConflict({...queue,progressBase:undefined},original,remote,original),true);
  assert.equal(isProgressConflict({...queue,progressConflict:remote},original,undefined,original),true);
});

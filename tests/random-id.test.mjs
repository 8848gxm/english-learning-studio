import test from 'node:test';
import assert from 'node:assert/strict';
import {randomId} from '../src/lib/random-id.mjs';

test('uses native randomUUID when available',()=>{assert.equal(randomId({randomUUID:()=> 'native'}),'native')});
test('fallback uses random bytes and sets UUIDv4 version and variant',()=>{
 let requested=0;const id=randomId({getRandomValues:bytes=>{requested=bytes.length;bytes.fill(255);return bytes}});
 assert.equal(requested,16);assert.equal(id,'ffffffff-ffff-4fff-bfff-ffffffffffff');
});
test('never falls back to weak random numbers',()=>{assert.throws(()=>randomId({}),/无法安全生成标识/)});

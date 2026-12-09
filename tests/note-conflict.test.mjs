import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNoteConflict } from '../src/lib/note-conflict.mjs';

const note=(body,updatedAt)=>({id:'n',unitId:'u',body,updatedAt});
const base=note('original','2026-01-01T00:00:00.000Z');
const cloud=note('other device','2026-01-01T00:00:02.000Z');
const queue={id:'note:u',kind:'note',unitId:'u',updatedAt:base.updatedAt,noteBase:{body:base.body,updatedAt:base.updatedAt}};

test('independent edits conflict regardless of device clock order',()=>{
  assert.equal(isNoteConflict(queue,note('mine','2026-01-01T00:00:01.000Z'),cloud,base),true);
  assert.equal(isNoteConflict(queue,note('mine','2026-01-01T00:00:03.000Z'),cloud,base),true);
  assert.equal(isNoteConflict(queue,note('mine','2026-01-01T00:00:03.000Z'),base,base),false);
  assert.equal(isNoteConflict(queue,cloud,cloud,base),false);
});

test('new local notes and legacy pending records remain conservative',()=>{
  assert.equal(isNoteConflict({...queue,noteBase:null},note('mine',base.updatedAt),cloud,base),true);
  assert.equal(isNoteConflict({...queue,noteBase:null},note('mine',base.updatedAt),undefined,base),false);
  const legacy={...queue,noteBase:undefined};
  assert.equal(isNoteConflict(legacy,note('mine',base.updatedAt),cloud,note('mine',base.updatedAt)),true);
  assert.equal(isNoteConflict({...legacy,noteConflict:cloud},note('mine',base.updatedAt),undefined,base),true);
});

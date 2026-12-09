import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesOutboxSnapshot, mergeBookCatalog, mergeLatestByUnit, nextMonotonicTimestamp, normalizePageNumber } from '../src/lib/merge-data.mjs';

test('catalog preserves edits to existing units while retaining units from both copies', () => {
  const older = [{id:'b',updatedAt:'2026-01-01T00:00:00Z',units:[{id:'u',title:'old'},{id:'other',title:'retained'}]}];
  const newer = [{id:'b',updatedAt:'2026-01-02T00:00:00Z',units:[{id:'u',title:'new'},{id:'extra',title:'added'}]}];
  for (const [a,b] of [[older,newer],[newer,older]]) {
    const result=mergeBookCatalog(a,b)[0];
    assert.equal(result.units.find(unit=>unit.id==='u').title,'new');
    assert.equal(result.units.length,3);
  }
});

test('keeps the newer record per unit when merging local and cloud data', () => {
  const cloud=[{unitId:'u1',body:'cloud-new',updatedAt:'2026-10-28T10:00:00.000Z'},{unitId:'u2',body:'keep-cloud',updatedAt:'2026-10-27T10:00:00.000Z'}];
  const local=[{unitId:'u1',body:'local-old',updatedAt:'2026-10-28T09:00:00.000Z'},{unitId:'u2',body:'local-new',updatedAt:'2026-10-28T11:00:00.000Z'},{unitId:'u3',body:'local-only',updatedAt:'2026-10-28T11:30:00.000Z'}];
  assert.deepEqual(mergeLatestByUnit(cloud,local,'unitId','updatedAt').map(row=>row.body),['cloud-new','local-new','local-only']);
});

test('uses local values for identical timestamps and preserves cloud-only units', () => {
  const result=mergeLatestByUnit([{unitId:'a',value:'cloud',time:'2026-01-01'},{unitId:'b',value:'other',time:'2026-01-01'}],[{unitId:'a',value:'local',time:'2026-01-01'}],'unitId','time');
  assert.deepEqual(result,[{unitId:'a',value:'local',time:'2026-01-01'},{unitId:'b',value:'other',time:'2026-01-01'}]);
});

test('keeps a local edit made after a sync snapshot when the older response returns', () => {
  const response = [{ unitId: 'u1', body: 'snapshot', updatedAt: '2026-10-28T09:00:00.000Z' }];
  const latestLocal = [{ unitId: 'u1', body: 'edited during sync', updatedAt: '2026-10-28T09:00:00.010Z' }];
  assert.deepEqual(mergeLatestByUnit(response, latestLocal, 'unitId', 'updatedAt'), latestLocal);
});

test('does not treat a missing local timestamp as newer than a cloud timestamp', () => {
  const cloud = [{ id: 'b1', title: 'Cloud edit', updatedAt: '2026-10-28T09:00:00.000Z' }];
  const local = [{ id: 'b1', title: 'Unstamped seed' }];
  assert.deepEqual(mergeLatestByUnit(cloud, local, 'id', 'updatedAt'), cloud);
});

test('generates strictly increasing timestamps when edits share one clock millisecond', () => {
  const first=nextMonotonicTimestamp(undefined,0,1761645600000);
  const second=nextMonotonicTimestamp(first,Date.parse(first),1761645600000);
  assert.equal(Date.parse(second),Date.parse(first)+1);
});

test('normalizes PDF page values to positive PostgreSQL integer range', () => {
  assert.equal(normalizePageNumber(8), 8);
  assert.equal(normalizePageNumber(8.9), 8);
  assert.equal(normalizePageNumber(0), 1);
  assert.equal(normalizePageNumber(Number.NaN), 1);
  assert.equal(normalizePageNumber(9e20), 2147483647);
});

test('keeps a newer outbox revision when its timestamp matches the sync snapshot', () => {
  const snapshot={updatedAt:'2026-10-28T10:00:00.000Z',revision:'first'};
  const current={updatedAt:snapshot.updatedAt,revision:'second'};
  assert.equal(matchesOutboxSnapshot(current,snapshot),false);
  assert.equal(matchesOutboxSnapshot(snapshot,snapshot),true);
  assert.equal(matchesOutboxSnapshot({updatedAt:snapshot.updatedAt},snapshot),false);
});

test('merges units from concurrent catalog edits without losing the newer book metadata', () => {
  const cloud=[{id:'book',title:'Cloud title',updatedAt:'2026-10-28T10:00:00.000Z',units:[{id:'u1',title:'Unit 1'},{id:'u3',title:'Unit 3'}]}];
  const local=[{id:'book',title:'Stale title',updatedAt:'2026-10-28T09:00:00.000Z',units:[{id:'u1',title:'Old Unit 1'},{id:'u2',title:'Unit 2'}]}];
  const [result]=mergeBookCatalog(cloud,local);
  assert.equal(result.title,'Cloud title');
  assert.deepEqual(result.units.map(unit=>unit.id),['u1','u3','u2']);
  assert.equal(result.units[0].title,'Unit 1');
  assert.ok(Date.parse(result.updatedAt)>Date.parse(cloud[0].updatedAt));
});

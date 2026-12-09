import test from 'node:test';
import assert from 'node:assert/strict';
import { canImportDeviceWorkspace, planDeviceImport, workspaceDatabaseName } from '../src/lib/workspace-scope.mjs';

test('keeps the existing device database name and gives every account a separate database', () => {
  assert.equal(workspaceDatabaseName('device'), 'english-learning-studio');
  assert.equal(workspaceDatabaseName('user-a'), 'english-learning-studio-user-user-a');
  assert.notEqual(workspaceDatabaseName('user-a'), workspaceDatabaseName('user-b'));
  assert.throws(() => workspaceDatabaseName('user/a'));
});

test('only the first account or the existing device-data owner can import the device workspace', () => {
  assert.equal(canImportDeviceWorkspace(null, 'user-a'), true);
  assert.equal(canImportDeviceWorkspace('user-a', 'user-a'), true);
  assert.equal(canImportDeviceWorkspace('user-a', 'user-b'), false);
  assert.equal(canImportDeviceWorkspace(null, ''), false);
});

test('device import is retried only while pending and legacy consent requires a decision', () => {
  assert.equal(planDeviceImport(null, true), 'ask-first');
  assert.equal(planDeviceImport(null, false), 'copy');
  assert.equal(planDeviceImport('pending', true), 'copy');
  assert.equal(planDeviceImport('completed', true), 'skip');
  assert.equal(planDeviceImport('declined', true), 'skip');
  assert.equal(planDeviceImport('accepted', true), 'ask-legacy');
  assert.equal(planDeviceImport('accepted', false), 'complete');
  assert.equal(planDeviceImport('unknown', true), 'skip');
});

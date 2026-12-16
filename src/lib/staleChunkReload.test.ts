import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldReloadForStaleChunk } from './staleChunkReload';

test('처음 실패하면 새로고침', () => {
  assert.equal(shouldReloadForStaleChunk(0, 1_000_000), true);
});

test('1분 안에 또 실패하면 반복하지 않음', () => {
  assert.equal(shouldReloadForStaleChunk(1_000_000, 1_030_000), false);
});

test('1분 지나면 다시 새로고침 가능', () => {
  assert.equal(shouldReloadForStaleChunk(1_000_000, 1_061_000), true);
});

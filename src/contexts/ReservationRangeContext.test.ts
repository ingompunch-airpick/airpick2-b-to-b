import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rangeAroundToday, monthRange } from './ReservationRangeContext';

test('rangeAroundToday: 정상 날짜', () => {
  assert.deepEqual(rangeAroundToday('2026-12-01', 31), ['2026-10-31', '2026-12-01']);
  assert.deepEqual(rangeAroundToday('2026-12-16', 30, 1), ['2026-11-16', '2026-12-17']);
});

test('rangeAroundToday: 날짜 칸을 지우거나 이상한 값이면 멈추지 않고 빈 값', () => {
  assert.deepEqual(rangeAroundToday('', 31), ['', '']);
  assert.deepEqual(rangeAroundToday('2026-1', 31), ['', '']);
  assert.deepEqual(rangeAroundToday(undefined as unknown as string, 31), ['', '']);
  assert.deepEqual(rangeAroundToday('abcd-ef-gh', 31), ['', '']);
});

test('monthRange: 그대로', () => {
  assert.deepEqual(monthRange('2026-12', 0), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(monthRange('', 0), ['', '']);
});

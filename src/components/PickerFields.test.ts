import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPickedDate } from './PickerFields';

test('날짜 선택 칸은 2026. 12. 01. 형식으로 보인다', () => {
  assert.equal(formatPickedDate('2026-12-01'), '2026. 12. 01.');
  assert.equal(formatPickedDate('2026-12-01T10:00'), '2026. 12. 01.');
  assert.equal(formatPickedDate(''), '');
});

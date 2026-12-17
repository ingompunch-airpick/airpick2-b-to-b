/** 본사 점수 조정 값 검사 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeAdjustmentPoints, adjustmentPointsMap } = require('../lib/partnerScore/adjustments.js');

test('조정 점수는 -50~+50, 소수 첫째 자리까지', () => {
  assert.equal(normalizeAdjustmentPoints(5), 5);
  assert.equal(normalizeAdjustmentPoints('-3.26'), -3.3);
  assert.equal(normalizeAdjustmentPoints(50), 50);
  assert.equal(normalizeAdjustmentPoints(51), null);
  assert.equal(normalizeAdjustmentPoints('abc'), null);
});

test('저장된 문서 → 업체별 점수 (0점·이상한 값은 뺀다)', () => {
  assert.deepEqual(
    adjustmentPointsMap({ companies: { a: { points: 3, memo: 'x' }, b: { points: 0 }, c: { points: 999 } } }),
    { a: 3 }
  );
  assert.deepEqual(adjustmentPointsMap(undefined), {});
});
